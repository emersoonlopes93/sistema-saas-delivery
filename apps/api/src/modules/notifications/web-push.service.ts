import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  WEB_PUSH_DEFAULT_CATEGORIES,
  registerWebPushSubscriptionSchema,
  revokeCurrentWebPushSubscriptionSchema,
  type GenericWebPushPayload,
  type OperationalNotificationEventType,
  type OperationalNotificationRecord,
  type RoleCode,
  type WebPushPublicConfig,
  type WebPushSubscriptionSummary,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  webPushDeliveriesTotal,
  webPushSubscriptionsTotal,
} from '../../core/observability/metrics.js';
import {
  assertSafePushEndpoint,
  buildVapidAuthorizationHeader,
  encryptWebPushPayload,
  sha256Hex,
} from './web-push.crypto.js';

export type PushTransportResult = { status: number; retryAfterSeconds?: number };
export type PushTransportFn = (params: {
  endpoint: string;
  body: Buffer;
  headers: Record<string, string>;
  timeoutMs: number;
}) => Promise<PushTransportResult>;

const ALLOWED_PUSH_EVENTS = new Set<OperationalNotificationEventType>([
  'order.created',
  'order.canceled',
  'order.ready',
  'courier.arrived_at_store',
  'integration.degraded',
  'integration.recovered',
]);

const GENERIC_LOCK_SCREEN_MESSAGES: Record<OperationalNotificationEventType, { title: string; body: string }> = {
  'order.created': { title: 'PedeHub', body: 'Você tem um novo pedido.' },
  'order.canceled': { title: 'PedeHub', body: 'Há um cancelamento de pedido para conferir.' },
  'order.ready': { title: 'PedeHub', body: 'Há um pedido pronto aguardando atenção.' },
  'courier.arrived_at_store': { title: 'PedeHub', body: 'Há um entregador aguardando na loja.' },
  'integration.degraded': { title: 'PedeHub', body: 'Há um alerta operacional de integração.' },
  'integration.recovered': { title: 'PedeHub', body: 'Uma integração operacional foi restabelecida.' },
};

const MAX_ATTEMPTS = 5;
const WORKER_INTERVAL_MS = 10_000;
const CONCURRENCY_LIMIT = 5;

export function sanitizeTargetPath(rawPath: string | null | undefined): string {
  if (!rawPath || typeof rawPath !== 'string') return '/orders';
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/orders';
  return trimmed.slice(0, 120);
}

/** Builds a generic, PII-free lock-screen payload. Never includes customer data, tokens or money. */
export function buildGenericPushPayload(eventType: OperationalNotificationEventType, targetPath: string): GenericWebPushPayload {
  const copy = GENERIC_LOCK_SCREEN_MESSAGES[eventType] ?? { title: 'PedeHub', body: 'Você tem uma atualização operacional.' };
  return {
    title: copy.title,
    body: copy.body,
    eventType,
    targetPath: sanitizeTargetPath(targetPath),
    tag: `pedehub-${eventType}`,
  };
}

function maskEndpointHint(endpoint: string): string {
  try {
    const u = new URL(endpoint);
    return `${u.origin}/...${endpoint.slice(-8)}`;
  } catch {
    return 'https://...';
  }
}

export function isAssistedUser(user: any): boolean {
  return Boolean(
    user?.isAssisted ||
      user?.assistedSessionId ||
      user?.userMetadata?.assisted_session_id ||
      user?.app_metadata?.assisted_session_id,
  );
}

@Injectable()
export class WebPushService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebPushService.name);
  private workerTimer: NodeJS.Timeout | null = null;
  private processing = false;
  private readonly transport: PushTransportFn;

  constructor(private readonly supabase: SupabaseService) {
    this.transport = async ({ endpoint, body, headers, timeoutMs }) => {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: new Uint8Array(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const retryAfterHeader = res.headers.get('retry-after');
      const parsedRetry = retryAfterHeader ? Number(retryAfterHeader) : NaN;
      return {
        status: res.status,
        retryAfterSeconds: Number.isFinite(parsedRetry) && parsedRetry > 0 ? Math.min(3600, Math.floor(parsedRetry)) : undefined,
      };
    };
  }

  onModuleInit(): void {
    if (this.isEnabled() && process.env.WEB_PUSH_WORKER_ENABLED === 'true') {
      this.workerTimer = setInterval(() => {
        void this.processPendingBatch().catch((err) => {
          this.logger.warn(`Ciclo de Web Push falhou: ${err instanceof Error ? err.message : 'erro'}`);
        });
      }, WORKER_INTERVAL_MS);
      this.workerTimer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.workerTimer) {
      clearInterval(this.workerTimer);
      this.workerTimer = null;
    }
  }

  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return env.WEB_PUSH_ENABLED === 'true';
  }

  getPublicConfig(env: NodeJS.ProcessEnv = process.env): WebPushPublicConfig {
    const enabled = this.isEnabled(env);
    const vapidPublicKey = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim() || null;
    return {
      enabled: enabled && Boolean(vapidPublicKey),
      workerEnabled: enabled && env.WEB_PUSH_WORKER_ENABLED === 'true',
      vapidPublicKey: enabled ? vapidPublicKey : null,
    };
  }

  async listSubscriptions(tenantId: string, storeId: string, userId: string): Promise<WebPushSubscriptionSummary[]> {
    const db = this.supabase.getAdminClient();
    const { data, error } = await db
      .from('web_push_subscriptions')
      .select('id, endpoint, user_agent_label, categories, status, last_seen_at, last_delivered_at, created_at')
      .eq('user_id', userId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(20);
    if (error) throw new Error('Falha ao listar assinaturas Web Push');
    return (data ?? []).map((row: any) => ({
      id: row.id,
      endpointHint: maskEndpointHint(row.endpoint),
      userAgentLabel: row.user_agent_label ?? null,
      categories: Array.isArray(row.categories) ? row.categories : [...WEB_PUSH_DEFAULT_CATEGORIES],
      status: row.status,
      lastSeenAt: row.last_seen_at,
      lastDeliveredAt: row.last_delivered_at ?? null,
      createdAt: row.created_at,
    }));
  }

  async registerSubscription(params: {
    tenantId: string;
    storeId: string;
    user: any;
    body: unknown;
  }): Promise<WebPushSubscriptionSummary> {
    if (isAssistedUser(params.user)) {
      throw new ForbiddenException('Sessões assistidas não podem registrar notificações push.');
    }
    if (!this.isEnabled() || !process.env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim()) {
      throw new ServiceUnavailableException('Web Push está desativado neste ambiente.');
    }
    const parsed = registerWebPushSubscriptionSchema.safeParse(params.body);
    if (!parsed.success) throw new BadRequestException('Dados inválidos para assinatura Web Push.');

    try {
      await assertSafePushEndpoint(parsed.data.endpoint);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Endpoint de Web Push inválido.');
    }

    const endpointHash = sha256Hex(parsed.data.endpoint);
    const categories = parsed.data.categories?.length ? parsed.data.categories : [...WEB_PUSH_DEFAULT_CATEGORIES];
    const nowIso = new Date().toISOString();
    const db = this.supabase.getAdminClient();

    const { data, error } = await db
      .from('web_push_subscriptions')
      .upsert(
        {
          user_id: params.user.id,
          tenant_id: params.tenantId,
          store_id: params.storeId,
          app_code: 'merchant-web',
          endpoint: parsed.data.endpoint,
          endpoint_sha256: endpointHash,
          p256dh: parsed.data.keys.p256dh,
          auth: parsed.data.keys.auth,
          user_agent_label: parsed.data.userAgentLabel ?? null,
          categories,
          status: 'active',
          revoked_reason: null,
          revoked_at: null,
          last_seen_at: nowIso,
          failure_count: 0,
          updated_at: nowIso,
        },
        { onConflict: 'user_id,tenant_id,store_id,endpoint_sha256' },
      )
      .select('id, endpoint, user_agent_label, categories, status, last_seen_at, last_delivered_at, created_at')
      .single();

    if (error || !data) throw new Error('Falha ao registrar assinatura Web Push');
    webPushSubscriptionsTotal.inc({ action: 'registered' });
    return {
      id: data.id,
      endpointHint: maskEndpointHint(data.endpoint),
      userAgentLabel: data.user_agent_label ?? null,
      categories: data.categories,
      status: data.status,
      lastSeenAt: data.last_seen_at,
      lastDeliveredAt: data.last_delivered_at ?? null,
      createdAt: data.created_at,
    };
  }

  async revokeSubscriptionById(tenantId: string, storeId: string, userId: string, id: string): Promise<{ revoked: boolean }> {
    const db = this.supabase.getAdminClient();
    const nowIso = new Date().toISOString();
    const { data, error } = await db
      .from('web_push_subscriptions')
      .update({ status: 'revoked', revoked_reason: 'user_revoked', revoked_at: nowIso, updated_at: nowIso })
      .eq('id', id)
      .eq('user_id', userId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('status', 'active')
      .select('id');
    if (error) throw new Error('Falha ao revogar assinatura Web Push');
    if (!data || data.length === 0) throw new NotFoundException('Assinatura Web Push não encontrada.');
    webPushSubscriptionsTotal.inc({ action: 'revoked' });
    return { revoked: true };
  }

  async revokeCurrentEndpoint(tenantId: string, storeId: string, userId: string, body: unknown): Promise<{ revokedCount: number }> {
    const parsed = revokeCurrentWebPushSubscriptionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Endpoint inválido para revogação.');
    const endpointHash = sha256Hex(parsed.data.endpoint);
    const nowIso = new Date().toISOString();
    const db = this.supabase.getAdminClient();
    let query = db
      .from('web_push_subscriptions')
      .update({
        status: 'revoked',
        revoked_reason: parsed.data.allStoresForUser ? 'logout' : 'device_disabled',
        revoked_at: nowIso,
        updated_at: nowIso,
      })
      .eq('user_id', userId)
      .eq('endpoint_sha256', endpointHash)
      .eq('status', 'active');
    if (!parsed.data.allStoresForUser) {
      query = query.eq('tenant_id', tenantId).eq('store_id', storeId);
    }
    const { data, error } = await query.select('id');
    if (error) throw new Error('Falha ao revogar dispositivo Web Push');
    const count = data?.length ?? 0;
    if (count > 0) webPushSubscriptionsTotal.inc({ action: 'revoked' }, count);
    return { revokedCount: count };
  }

  /** Called after transactional persistence of an operational notification. Never throws to caller. */
  async enqueueForNotification(notification: OperationalNotificationRecord): Promise<number> {
    if (!this.isEnabled() || !ALLOWED_PUSH_EVENTS.has(notification.eventType)) return 0;
    try {
      const db = this.supabase.getAdminClient();
      const { data: subs, error } = await db
        .from('web_push_subscriptions')
        .select('id, user_id, categories')
        .eq('tenant_id', notification.tenantId)
        .eq('store_id', notification.storeId)
        .eq('status', 'active')
        .limit(200);
      if (error || !subs?.length) return 0;

      const eligible = subs.filter(
        (s: any) => !Array.isArray(s.categories) || s.categories.includes(notification.eventType),
      );
      if (!eligible.length) return 0;

      const rows = eligible.map((s: any) => ({
        notification_id: notification.id,
        subscription_id: s.id,
        tenant_id: notification.tenantId,
        store_id: notification.storeId,
        event_type: notification.eventType,
        status: 'pending',
      }));
      const { data: inserted, error: insertErr } = await db
        .from('web_push_deliveries')
        .upsert(rows, { onConflict: 'notification_id,subscription_id', ignoreDuplicates: true })
        .select('id');
      if (insertErr) {
        this.logger.warn(`Falha ao enfileirar Web Push (${notification.eventType}): ${insertErr.message}`);
        return 0;
      }
      return inserted?.length ?? 0;
    } catch (err) {
      this.logger.warn(`Erro ao enfileirar Web Push: ${err instanceof Error ? err.message : 'erro'}`);
      return 0;
    }
  }

  /** Re-validates active membership + role + permission + preferences right before sending. */
  private async isRecipientStillAuthorized(sub: {
    user_id: string;
    tenant_id: string;
    store_id: string;
    event_type: OperationalNotificationEventType;
  }): Promise<boolean> {
    const db = this.supabase.getAdminClient();
    const { data: membership, error } = await db
      .from('tenant_memberships')
      .select('status, roles!inner(code), tenants!inner(status)')
      .eq('tenant_id', sub.tenant_id)
      .eq('user_id', sub.user_id)
      .eq('status', 'active')
      .maybeSingle();
    if (error || !membership || (membership as any).tenants?.status !== 'active') return false;

    const role = ((membership as any).roles?.code ?? 'attendant') as RoleCode;
    if (!hasPermission(role, Permissions.ORDERS_VIEW)) return false;

    if (!['owner', 'admin'].includes(role)) {
      const { data: storeMembership } = await db
        .from('store_memberships')
        .select('id')
        .eq('store_id', sub.store_id)
        .eq('user_id', sub.user_id)
        .eq('status', 'active')
        .maybeSingle();
      if (!storeMembership) return false;
    }

    const { data: prefsRow } = await db
      .from('user_operational_alert_preferences')
      .select('preferences')
      .eq('tenant_id', sub.tenant_id)
      .eq('store_id', sub.store_id)
      .eq('user_id', sub.user_id)
      .maybeSingle();
    const prefs = prefsRow?.preferences as Partial<typeof DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES> | undefined;
    if (prefs && prefs.browserNotificationsEnabled === false) return false;
    return true;
  }

  async processPendingBatch(customTransport?: PushTransportFn, env: NodeJS.ProcessEnv = process.env): Promise<{ processed: number }> {
    if (!this.isEnabled(env) || this.processing) return { processed: 0 };
    const pubKey = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim();
    const privKey = env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim();
    const subject = env.WEB_PUSH_VAPID_SUBJECT?.trim() || 'mailto:suporte@pedehub.com.br';
    if (!pubKey || !privKey) return { processed: 0 };

    this.processing = true;
    try {
      const db = this.supabase.getAdminClient();
      const { data: claimed, error } = await db.rpc('claim_web_push_deliveries', { p_limit: 25, p_lease_seconds: 30 });
      if (error || !claimed?.length) return { processed: 0 };

      const sendFn = customTransport ?? this.transport;
      let processed = 0;

      for (let i = 0; i < claimed.length; i += CONCURRENCY_LIMIT) {
        const chunk = claimed.slice(i, i + CONCURRENCY_LIMIT);
        await Promise.all(
          chunk.map(async (job: any) => {
            processed += 1;
            await this.deliverOne(job, { pubKey, privKey, subject, sendFn });
          }),
        );
      }
      return { processed };
    } finally {
      this.processing = false;
    }
  }

  private async deliverOne(
    job: {
      id: string;
      notification_id: string;
      subscription_id: string;
      tenant_id: string;
      store_id: string;
      event_type: OperationalNotificationEventType;
      attempts: number;
      lease_token: string;
    },
    ctx: { pubKey: string; privKey: string; subject: string; sendFn: PushTransportFn },
  ): Promise<void> {
    const db = this.supabase.getAdminClient();
    const nowIso = new Date().toISOString();
    const { data: sub } = await db
      .from('web_push_subscriptions')
      .select('id, user_id, tenant_id, store_id, endpoint, p256dh, auth, status, categories, failure_count')
      .eq('id', job.subscription_id)
      .maybeSingle();

    if (!sub || sub.status !== 'active') {
      await db
        .from('web_push_deliveries')
        .update({ status: 'skipped', last_error_code: 'subscription_inactive', updated_at: nowIso })
        .eq('id', job.id)
        .eq('lease_token', job.lease_token);
      webPushDeliveriesTotal.inc({ outcome: 'skipped' });
      return;
    }

    const authorized = await this.isRecipientStillAuthorized({
      user_id: sub.user_id,
      tenant_id: sub.tenant_id,
      store_id: sub.store_id,
      event_type: job.event_type,
    });
    if (!authorized) {
      await db
        .from('web_push_subscriptions')
        .update({ status: 'revoked', revoked_reason: 'authorization_revoked', revoked_at: nowIso, updated_at: nowIso })
        .eq('id', sub.id);
      await db
        .from('web_push_deliveries')
        .update({ status: 'revoked', last_error_code: 'authorization_revoked', updated_at: nowIso })
        .eq('id', job.id)
        .eq('lease_token', job.lease_token);
      webPushSubscriptionsTotal.inc({ action: 'revoked' });
      webPushDeliveriesTotal.inc({ outcome: 'discarded_auth' });
      return;
    }

    const { data: notif } = await db
      .from('operational_notifications')
      .select('target_path, operational_state')
      .eq('id', job.notification_id)
      .maybeSingle();
    if (!notif || notif.operational_state === 'resolved') {
      await db
        .from('web_push_deliveries')
        .update({ status: 'skipped', last_error_code: 'already_resolved', updated_at: nowIso })
        .eq('id', job.id)
        .eq('lease_token', job.lease_token);
      webPushDeliveriesTotal.inc({ outcome: 'skipped' });
      return;
    }

    try {
      const safeUrl = await assertSafePushEndpoint(sub.endpoint);
      const payload = buildGenericPushPayload(job.event_type, notif.target_path);
      const encrypted = encryptWebPushPayload({
        payload: JSON.stringify(payload),
        userPublicKeyBase64Url: sub.p256dh,
        userAuthSecretBase64Url: sub.auth,
      });
      const vapid = buildVapidAuthorizationHeader({
        audience: safeUrl.origin,
        subject: ctx.subject,
        publicKeyBase64Url: ctx.pubKey,
        privateKeyBase64Url: ctx.privKey,
      });
      const result = await ctx.sendFn({
        endpoint: safeUrl.toString(),
        body: encrypted,
        timeoutMs: 5000,
        headers: {
          Authorization: vapid.authorization,
          'Crypto-Key': vapid.cryptoKey,
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: '120',
          Urgency: 'high',
        },
      });

      if (result.status >= 200 && result.status < 300) {
        await db
          .from('web_push_deliveries')
          .update({ status: 'sent', http_status: result.status, sent_at: nowIso, updated_at: nowIso })
          .eq('id', job.id)
          .eq('lease_token', job.lease_token);
        await db
          .from('web_push_subscriptions')
          .update({ last_delivered_at: nowIso, failure_count: 0, updated_at: nowIso })
          .eq('id', sub.id);
        webPushDeliveriesTotal.inc({ outcome: 'sent' });
        return;
      }

      if (result.status === 404 || result.status === 410) {
        await db
          .from('web_push_subscriptions')
          .update({ status: 'expired', revoked_reason: `http_${result.status}`, revoked_at: nowIso, updated_at: nowIso })
          .eq('id', sub.id);
        await db
          .from('web_push_deliveries')
          .update({ status: 'revoked', http_status: result.status, last_error_code: `http_${result.status}`, updated_at: nowIso })
          .eq('id', job.id)
          .eq('lease_token', job.lease_token);
        webPushSubscriptionsTotal.inc({ action: 'expired' });
        webPushDeliveriesTotal.inc({ outcome: 'revoked_410' });
        return;
      }

      const retryable = result.status === 429 || result.status >= 500;
      const exhausted = !retryable || job.attempts >= MAX_ATTEMPTS;
      const backoffSec = result.retryAfterSeconds ?? Math.min(300, 10 * 2 ** Math.max(0, job.attempts - 1));
      await db
        .from('web_push_deliveries')
        .update({
          status: exhausted ? 'failed' : 'pending',
          http_status: result.status,
          last_error_code: `http_${result.status}`,
          next_attempt_at: exhausted ? nowIso : new Date(Date.now() + backoffSec * 1000).toISOString(),
          updated_at: nowIso,
        })
        .eq('id', job.id)
        .eq('lease_token', job.lease_token);
      await db
        .from('web_push_subscriptions')
        .update({ failure_count: (sub.failure_count ?? 0) + 1, updated_at: nowIso })
        .eq('id', sub.id);
      webPushDeliveriesTotal.inc({ outcome: exhausted ? 'failed' : 'retry' });
    } catch (err) {
      const exhausted = job.attempts >= MAX_ATTEMPTS;
      const backoffSec = Math.min(300, 10 * 2 ** Math.max(0, job.attempts - 1));
      await db
        .from('web_push_deliveries')
        .update({
          status: exhausted ? 'failed' : 'pending',
          last_error_code: err instanceof Error ? err.name : 'transport_error',
          next_attempt_at: exhausted ? nowIso : new Date(Date.now() + backoffSec * 1000).toISOString(),
          updated_at: nowIso,
        })
        .eq('id', job.id)
        .eq('lease_token', job.lease_token);
      webPushDeliveriesTotal.inc({ outcome: exhausted ? 'failed' : 'retry' });
    }
  }
}

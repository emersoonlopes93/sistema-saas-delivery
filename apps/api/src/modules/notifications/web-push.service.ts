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
  updateWebPushSubscriptionCategoriesSchema,
  type GenericWebPushPayload,
  type ModuleKey,
  type OperationalNotificationEventType,
  type OperationalNotificationRecord,
  type RoleCode,
  type WebPushPublicConfig,
  type WebPushSubscriptionSummary,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { EntitlementsService } from '../../core/guards/entitlements.service.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  webPushDeliveriesTotal,
  webPushSubscriptionsTotal,
} from '../../core/observability/metrics.js';
import {
  ALLOWED_PUSH_EVENTS,
  getAllowedEventTypesForRole,
  isRowVisibleForActor,
  resolveSafeOperationalTargetPath,
} from './notification-policy.js';
import {
  assertSafePushEndpoint,
  buildVapidAuthorizationHeader,
  encryptWebPushPayload,
  sendSafeWebPushRequest,
  sha256Hex,
  validateSubscriptionKeyMaterial,
  validateVapidKeyPair,
} from './web-push.crypto.js';

export type PushTransportResult = { status: number; retryAfterSeconds?: number };
export type PushTransportFn = (params: {
  endpoint: string;
  body: Buffer;
  headers: Record<string, string>;
  timeoutMs: number;
}) => Promise<PushTransportResult>;

export interface EnqueueNotificationResult {
  status: 'completed' | 'partial' | 'failed';
  eligibleCount: number;
  enqueuedCount: number;
  errorCode?: string;
}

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
const CLAIM_LIMIT = CONCURRENCY_LIMIT;
const LEASE_SECONDS = 30;
const SUBSCRIPTION_PAGE_SIZE = 200;
const RECOVERY_WINDOW_MS = 5 * 60 * 1000;
const NOTIFICATION_PUSH_TTL_MS = 15 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sanitizeTargetPath(
  rawPath: string | null | undefined,
  eventType?: OperationalNotificationEventType,
): string {
  return resolveSafeOperationalTargetPath(rawPath, eventType);
}

/** Builds a generic, PII-free lock-screen payload. Never includes customer data, tokens or money. */
export function buildGenericPushPayload(
  eventType: OperationalNotificationEventType,
  targetPath: string,
): GenericWebPushPayload {
  const copy = GENERIC_LOCK_SCREEN_MESSAGES[eventType] ?? {
    title: 'PedeHub',
    body: 'Você tem uma atualização operacional.',
  };
  return {
    title: copy.title,
    body: copy.body,
    eventType,
    targetPath: sanitizeTargetPath(targetPath, eventType),
    tag: `pedehub-${eventType}`,
  };
}

function formatEndpointHint(endpoint: string, endpointSha256?: string): { hint: string; fingerprint: string } {
  const fp = (endpointSha256 || sha256Hex(endpoint)).slice(0, 12);
  try {
    const u = new URL(endpoint);
    return { hint: `${u.origin} (#${fp.slice(0, 8)})`, fingerprint: fp };
  } catch {
    return { hint: `https:// (#${fp.slice(0, 8)})`, fingerprint: fp };
  }
}

export function isAssistedUser(user: any, headers?: Record<string, unknown>): boolean {
  return Boolean(
    user?.isAssisted ||
      user?.assistedSessionId ||
      user?.userMetadata?.assisted_session_id ||
      user?.app_metadata?.assisted_session_id ||
      headers?.['x-assistance-gateway-secret'],
  );
}

type RecipientAuthOutcome = 'authorized' | 'revoked' | 'skip_notification' | 'transient_error';

@Injectable()
export class WebPushService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebPushService.name);
  private readonly entitlements: EntitlementsService;
  private workerTimer: NodeJS.Timeout | null = null;
  private processing = false;
  private shuttingDown = false;
  private activeBatchPromise: Promise<{ processed: number }> | null = null;
  private readonly transport: PushTransportFn;

  constructor(private readonly supabase: SupabaseService) {
    this.entitlements = new EntitlementsService(supabase);
    this.transport = async ({ endpoint, body, headers, timeoutMs }) => {
      return sendSafeWebPushRequest({ endpoint, body, headers, timeoutMs });
    };
  }

  onModuleInit(): void {
    this.shuttingDown = false;
    if (this.isWorkerEnabled()) {
      this.workerTimer = setInterval(() => {
        if (this.shuttingDown) return;
        void this.processPendingBatch().catch((err) => {
          this.logger.warn(`Ciclo de Web Push falhou: ${err instanceof Error ? err.message : 'erro'}`);
        });
      }, WORKER_INTERVAL_MS);
      this.workerTimer.unref();
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.workerTimer) {
      clearInterval(this.workerTimer);
      this.workerTimer = null;
    }
    if (this.activeBatchPromise) {
      await Promise.race([
        this.activeBatchPromise.catch(() => undefined),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
    }
  }

  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return env.WEB_PUSH_ENABLED === 'true';
  }

  isWorkerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return this.isEnabled(env) && env.WEB_PUSH_WORKER_ENABLED === 'true';
  }

  private hasValidVapidConfig(env: NodeJS.ProcessEnv = process.env): boolean {
    const pub = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim();
    const priv = env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim();
    if (!pub || !priv) return false;
    try {
      validateVapidKeyPair(pub, priv);
      return true;
    } catch {
      return false;
    }
  }

  getPublicConfig(env: NodeJS.ProcessEnv = process.env): WebPushPublicConfig {
    const enabled = this.isEnabled(env);
    const vapidPublicKey = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim() || null;
    const valid = enabled && this.hasValidVapidConfig(env);
    return {
      enabled: valid,
      workerEnabled: valid && env.WEB_PUSH_WORKER_ENABLED === 'true',
      vapidPublicKey: valid ? vapidPublicKey : null,
    };
  }

  async listSubscriptions(tenantId: string, storeId: string, userId: string): Promise<WebPushSubscriptionSummary[]> {
    const db = this.supabase.getAdminClient();
    const { data, error } = await db
      .from('web_push_subscriptions')
      .select('id, endpoint, endpoint_sha256, user_agent_label, categories, status, last_seen_at, last_delivered_at, created_at')
      .eq('user_id', userId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(20);
    if (error) throw new Error('Falha ao listar assinaturas Web Push');
    return (data ?? []).map((row: any) => {
      const { hint, fingerprint } = formatEndpointHint(row.endpoint, row.endpoint_sha256);
      return {
        id: row.id,
        endpointHint: hint,
        endpointFingerprint: fingerprint,
        userAgentLabel: row.user_agent_label ?? null,
        categories: Array.isArray(row.categories) ? row.categories : [...WEB_PUSH_DEFAULT_CATEGORIES],
        status: row.status,
        lastSeenAt: row.last_seen_at,
        lastDeliveredAt: row.last_delivered_at ?? null,
        createdAt: row.created_at,
      };
    });
  }

  async registerSubscription(params: {
    tenantId: string;
    storeId: string;
    user: any;
    headers?: Record<string, unknown>;
    body: unknown;
  }): Promise<WebPushSubscriptionSummary> {
    if (isAssistedUser(params.user, params.headers)) {
      throw new ForbiddenException('Sessões assistidas não podem registrar notificações push.');
    }
    if (!this.isEnabled() || !this.hasValidVapidConfig()) {
      throw new ServiceUnavailableException('Web Push está desativado ou sem configuração VAPID válida.');
    }
    // Session ID MUST come exclusively from the server-validated JWT in AuthGuard, never from client body/headers.
    const authSessionId = typeof params.user?.sessionId === 'string' && UUID_RE.test(params.user.sessionId)
      ? params.user.sessionId
      : null;
    if (!authSessionId) {
      throw new ForbiddenException('Sessão autenticada inválida para vincular Web Push.');
    }

    const parsed = registerWebPushSubscriptionSchema.safeParse(params.body);
    if (!parsed.success) throw new BadRequestException('Dados inválidos para assinatura Web Push.');

    try {
      validateSubscriptionKeyMaterial(parsed.data.keys.p256dh, parsed.data.keys.auth);
      await assertSafePushEndpoint(parsed.data.endpoint);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Dados de Web Push inválidos.');
    }

    const db = this.supabase.getAdminClient();
    const { data: platformUser } = await db
      .from('platform_users')
      .select('id')
      .eq('user_id', params.user.id)
      .eq('status', 'active')
      .maybeSingle();
    if (platformUser) {
      throw new ForbiddenException('Usuários da plataforma não podem registrar Web Push de tenant.');
    }

    const { data: sessionActive, error: sessErr } = await db.rpc('is_web_push_session_active', {
      p_user_id: params.user.id,
      p_auth_session_id: authSessionId,
    });
    if (sessErr) {
      throw new ServiceUnavailableException('Não foi possível validar a sessão autenticada.');
    }
    if (sessionActive !== true) {
      throw new ForbiddenException('Sessão revogada ou expirada para registro de Web Push.');
    }

    const endpointHash = sha256Hex(parsed.data.endpoint);
    const categories = parsed.data.categories?.length ? parsed.data.categories : [...WEB_PUSH_DEFAULT_CATEGORIES];

    const { data: rpcRow, error: rpcErr } = await db.rpc('register_web_push_subscription_atomic', {
      p_user_id: params.user.id,
      p_tenant_id: params.tenantId,
      p_store_id: params.storeId,
      p_endpoint: parsed.data.endpoint,
      p_endpoint_sha256: endpointHash,
      p_p256dh: parsed.data.keys.p256dh,
      p_auth: parsed.data.keys.auth,
      p_user_agent_label: parsed.data.userAgentLabel ?? null,
      p_categories: categories,
      p_auth_session_id: authSessionId,
    });

    const row = Array.isArray(rpcRow) ? rpcRow[0] : rpcRow;
    if (rpcErr || !row) throw new Error('Falha ao registrar assinatura Web Push');

    const { hint, fingerprint } = formatEndpointHint(parsed.data.endpoint, row.endpoint_sha256 || endpointHash);
    webPushSubscriptionsTotal.inc({ action: 'registered' });
    return {
      id: row.id,
      endpointHint: hint,
      endpointFingerprint: fingerprint,
      userAgentLabel: row.user_agent_label ?? null,
      categories: row.categories,
      status: row.status,
      lastSeenAt: row.last_seen_at,
      lastDeliveredAt: row.last_delivered_at ?? null,
      createdAt: row.created_at,
    };
  }

  async updateSubscriptionCategories(
    tenantId: string,
    storeId: string,
    userId: string,
    id: string,
    body: unknown,
  ): Promise<WebPushSubscriptionSummary> {
    const parsed = updateWebPushSubscriptionCategoriesSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Categorias inválidas para assinatura Web Push.');
    const db = this.supabase.getAdminClient();
    const nowIso = new Date().toISOString();
    const { data, error } = await db
      .from('web_push_subscriptions')
      .update({ categories: parsed.data.categories, updated_at: nowIso })
      .eq('id', id)
      .eq('user_id', userId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('status', 'active')
      .select('id, endpoint, endpoint_sha256, user_agent_label, categories, status, last_seen_at, last_delivered_at, created_at')
      .maybeSingle();
    if (error) throw new Error('Falha ao atualizar categorias Web Push');
    if (!data) throw new NotFoundException('Assinatura Web Push não encontrada.');
    const { hint, fingerprint } = formatEndpointHint(data.endpoint, data.endpoint_sha256);
    return {
      id: data.id,
      endpointHint: hint,
      endpointFingerprint: fingerprint,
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

  private async persistEnqueueState(
    notification: OperationalNotificationRecord,
    result: EnqueueNotificationResult,
  ): Promise<void> {
    try {
      const db = this.supabase.getAdminClient();
      await db.from('web_push_enqueue_state').upsert(
        {
          notification_id: notification.id,
          tenant_id: notification.tenantId,
          store_id: notification.storeId,
          status: result.status,
          eligible_count: result.eligibleCount,
          enqueued_count: result.enqueuedCount,
          last_error_code: result.errorCode ?? null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'notification_id' },
      );
    } catch {
      // Never throw to caller; unrecorded notifications remain eligible for recovery.
    }
  }

  /**
   * Durably enqueues push deliveries across all pages of active subscriptions using deterministic keyset order.
   * Explicitly distinguishes completed, partial, and failed states in web_push_enqueue_state.
   */
  async enqueueForNotification(
    notification: OperationalNotificationRecord,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<EnqueueNotificationResult> {
    if (!this.isEnabled(env) || !ALLOWED_PUSH_EVENTS.has(notification.eventType)) {
      return { status: 'completed', eligibleCount: 0, enqueuedCount: 0 };
    }
    if (notification.operationalState === 'resolved') {
      await this.persistEnqueueState(notification, { status: 'completed', eligibleCount: 0, enqueuedCount: 0 });
      return { status: 'completed', eligibleCount: 0, enqueuedCount: 0 };
    }
    if (notification.expiresAt && Date.parse(notification.expiresAt) <= Date.now()) {
      await this.persistEnqueueState(notification, { status: 'completed', eligibleCount: 0, enqueuedCount: 0 });
      return { status: 'completed', eligibleCount: 0, enqueuedCount: 0 };
    }

    const db = this.supabase.getAdminClient();
    let eligibleCount = 0;
    let enqueuedCount = 0;
    let lastCreatedAt: string | null = null;
    let lastId: string | null = null;
    let hadAnySuccess = false;

    try {
      while (true) {
        let query: any = db
          .from('web_push_subscriptions')
          .select('id, user_id, categories, generation, created_at')
          .eq('tenant_id', notification.tenantId)
          .eq('store_id', notification.storeId)
          .eq('status', 'active')
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .limit(SUBSCRIPTION_PAGE_SIZE);

        if (lastCreatedAt && lastId && typeof query.or === 'function') {
          query = query.or(
            `created_at.gt.${lastCreatedAt},and(created_at.eq.${lastCreatedAt},id.gt.${lastId})`,
          );
        }

        const { data: subs, error } = await query;
        if (error) {
          const status = hadAnySuccess ? 'partial' : 'failed';
          const res: EnqueueNotificationResult = {
            status,
            eligibleCount,
            enqueuedCount,
            errorCode: 'subscription_page_query_failed',
          };
          this.logger.warn(`Enqueue ${status} (${notification.id}): ${error.message}`);
          await this.persistEnqueueState(notification, res);
          return res;
        }

        if (!subs?.length) break;
        const tail = subs[subs.length - 1];
        const nextCreatedAt = String(tail.created_at ?? '');
        const nextId = String(tail.id ?? '');
        if (nextCreatedAt === lastCreatedAt && nextId === lastId) break;
        lastCreatedAt = nextCreatedAt;
        lastId = nextId;

        const eligible = subs.filter(
          (s: any) => Array.isArray(s.categories) && s.categories.includes(notification.eventType),
        );
        eligibleCount += eligible.length;

        if (eligible.length > 0) {
          const rows = eligible.map((s: any) => ({
            notification_id: notification.id,
            subscription_id: s.id,
            subscription_generation: s.generation ?? 1,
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
            const status = hadAnySuccess ? 'partial' : 'failed';
            const res: EnqueueNotificationResult = {
              status,
              eligibleCount,
              enqueuedCount,
              errorCode: 'delivery_upsert_failed',
            };
            this.logger.warn(`Enqueue ${status} no upsert (${notification.id}): ${insertErr.message}`);
            await this.persistEnqueueState(notification, res);
            return res;
          }
          enqueuedCount += inserted?.length ?? 0;
        }

        hadAnySuccess = true;
        if (subs.length < SUBSCRIPTION_PAGE_SIZE) break;
        if (typeof query.or !== 'function') break;
      }

      const finalRes: EnqueueNotificationResult = {
        status: 'completed',
        eligibleCount,
        enqueuedCount,
      };
      await this.persistEnqueueState(notification, finalRes);
      return finalRes;
    } catch (err) {
      const status = hadAnySuccess ? 'partial' : 'failed';
      const res: EnqueueNotificationResult = {
        status,
        eligibleCount,
        enqueuedCount,
        errorCode: err instanceof Error ? err.name : 'enqueue_exception',
      };
      this.logger.warn(`Erro (${status}) ao enfileirar Web Push (${notification.id}): ${err instanceof Error ? err.message : 'erro'}`);
      await this.persistEnqueueState(notification, res);
      return res;
    }
  }

  private mapNotificationRow(row: Record<string, any>): OperationalNotificationRecord {
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      storeId: String(row.store_id),
      eventType: row.event_type,
      origin: row.origin,
      priority: row.priority,
      orderId: row.order_id ?? null,
      orderNumber: row.order_number ?? null,
      connectionId: row.connection_id ?? null,
      provider: row.provider ?? null,
      title: String(row.title ?? ''),
      message: String(row.message ?? ''),
      targetPath: String(row.target_path ?? '/orders'),
      idempotencyKey: String(row.idempotency_key ?? ''),
      dedupeScopeKey: row.dedupe_scope_key ?? null,
      operationalState: row.operational_state ?? 'active',
      requiresAcknowledgment: Boolean(row.requires_acknowledgment),
      acknowledgedAt: row.acknowledged_at ?? null,
      acknowledgedByUserId: row.acknowledged_by_user_id ?? null,
      resolvedAt: row.resolved_at ?? null,
      resolvedReason: row.resolved_reason ?? null,
      isRead: false,
      readAt: null,
      metadataSanitized: row.metadata_sanitized ?? null,
      occurredAt: String(row.occurred_at ?? row.created_at),
      expiresAt: row.expires_at ?? null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at ?? row.created_at),
    };
  }

  /**
   * Idempotent deterministic keyset recovery of notifications missing a 'completed' enqueue state.
   * Uses RPC `list_unrecovered_push_notifications` with composite (created_at, id) keyset pagination.
   */
  async recoverMissedNotifications(
    nowMs = Date.now(),
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<{ recovered: number; incomplete: number }> {
    if (!this.isEnabled(env)) return { recovered: 0, incomplete: 0 };
    const db = this.supabase.getAdminClient();
    const minWindowIso = new Date(nowMs - RECOVERY_WINDOW_MS).toISOString();
    const PAGE_SIZE = 50;
    const MAX_PAGES = 5; // bounded work per cycle (up to 250 notifications)

    let afterCreatedAt: string | null = null;
    let afterId: string | null = null;
    let recovered = 0;
    let incomplete = 0;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const rpcRes = (await db.rpc('list_unrecovered_push_notifications', {
        p_since: minWindowIso,
        p_after_created_at: afterCreatedAt,
        p_after_id: afterId,
        p_limit: PAGE_SIZE,
      })) as { data: Array<Record<string, any>> | null; error: any };
      const rows = rpcRes.data;

      if (rpcRes.error || !Array.isArray(rows) || rows.length === 0) break;

      for (const row of rows) {
        afterCreatedAt = String(row.created_at);
        afterId = String(row.id);

        if (row.expires_at && Date.parse(String(row.expires_at)) <= nowMs) {
          await this.persistEnqueueState(this.mapNotificationRow(row), {
            status: 'completed',
            eligibleCount: 0,
            enqueuedCount: 0,
          });
          continue;
        }

        const mapped = this.mapNotificationRow(row);
        const res = await this.enqueueForNotification(mapped, env);
        recovered += res.enqueuedCount;
        if (res.status !== 'completed') {
          incomplete += 1;
          webPushDeliveriesTotal.inc({ outcome: 'enqueue_incomplete' });
        }
      }

      if (rows.length < PAGE_SIZE) break;
    }

    return { recovered, incomplete };
  }

  /**
   * Full recipient authorization immediately before dispatch.
   * Uses canonical EntitlementsService (including subscription_addons) and server-side session verification.
   */
  private async checkRecipientAuthorization(params: {
    userId: string;
    authSessionId: string | null | undefined;
    tenantId: string;
    storeId: string;
    subCategories: unknown;
    notifRow: Record<string, any>;
  }): Promise<RecipientAuthOutcome> {
    const db = this.supabase.getAdminClient();
    const eventType = params.notifRow.event_type as OperationalNotificationEventType;

    // 1. Verify subscription category still enabled
    if (!Array.isArray(params.subCategories) || !params.subCategories.includes(eventType)) {
      return 'skip_notification';
    }

    // 2. Verify active user & non-revoked Supabase Auth session (fail-closed)
    if (!params.authSessionId || !UUID_RE.test(params.authSessionId)) {
      return 'revoked';
    }
    const { data: sessionOk, error: sessErr } = await db.rpc('is_web_push_session_active', {
      p_user_id: params.userId,
      p_auth_session_id: params.authSessionId,
    });
    if (sessErr) return 'transient_error';
    if (sessionOk !== true) return 'revoked';

    // 3. Verify tenant membership & active tenant
    const { data: membership, error: mErr } = await db
      .from('tenant_memberships')
      .select('status, roles!inner(code), tenants!inner(status)')
      .eq('tenant_id', params.tenantId)
      .eq('user_id', params.userId)
      .eq('status', 'active')
      .maybeSingle();
    if (mErr) return 'transient_error';
    if (!membership || (membership as any).tenants?.status !== 'active') return 'revoked';

    const role = ((membership as any).roles?.code ?? 'attendant') as RoleCode;
    if (!hasPermission(role, Permissions.ORDERS_VIEW)) return 'revoked';

    // 4. Verify active store belonging to tenant
    const { data: storeRow, error: sErr } = await db
      .from('stores')
      .select('id, status')
      .eq('id', params.storeId)
      .eq('tenant_id', params.tenantId)
      .maybeSingle();
    if (sErr) return 'transient_error';
    if (!storeRow || storeRow.status !== 'active') return 'skip_notification';

    // 5. Verify store membership for non-owner/admin
    if (!['owner', 'admin'].includes(role)) {
      const { data: storeMembership, error: smErr } = await db
        .from('store_memberships')
        .select('id')
        .eq('store_id', params.storeId)
        .eq('user_id', params.userId)
        .eq('status', 'active')
        .maybeSingle();
      if (smErr) return 'transient_error';
      if (!storeMembership) return 'revoked';
    }

    // 6. Verify role visibility & driver assignment via shared NotificationsService policy
    const allowedSet = new Set(getAllowedEventTypesForRole(role));
    if (!isRowVisibleForActor(params.notifRow, params.userId, role, allowedSet)) {
      return 'skip_notification';
    }

    // 7. Verify canonical tenant entitlements (including subscription_addons & module dependencies)
    const requiredModules: ModuleKey[] =
      eventType === 'integration.degraded' || eventType === 'integration.recovered'
        ? ['catalog', 'integrations']
        : ['catalog', 'orders'];
    const entRes = await this.entitlements.checkTenantModules(params.tenantId, requiredModules, {
      strictAddonsErrors: true,
    });
    if (!entRes.ok) {
      if (entRes.reason === 'transient_error') return 'transient_error';
      return 'skip_notification';
    }

    // 8. Verify user's explicit browser/push alert preferences
    const { data: prefsRow, error: pErr } = await db
      .from('user_operational_alert_preferences')
      .select('preferences')
      .eq('tenant_id', params.tenantId)
      .eq('store_id', params.storeId)
      .eq('user_id', params.userId)
      .maybeSingle();
    if (pErr) return 'transient_error';
    const prefs = prefsRow?.preferences as Partial<typeof DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES> | undefined;
    if (prefs?.browserNotificationsEnabled !== true) {
      return 'skip_notification';
    }

    return 'authorized';
  }

  async processPendingBatch(
    customTransport?: PushTransportFn,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<{ processed: number }> {
    // Enforce BOTH WEB_PUSH_ENABLED and WEB_PUSH_WORKER_ENABLED even on direct calls.
    if (this.shuttingDown || !this.isWorkerEnabled(env) || this.processing) {
      return { processed: 0 };
    }
    const pubKey = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim();
    const privKey = env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim();
    const subject = env.WEB_PUSH_VAPID_SUBJECT?.trim() || 'mailto:suporte@pedehub.com.br';
    if (!pubKey || !privKey || !this.hasValidVapidConfig(env)) return { processed: 0 };

    this.processing = true;
    const run = async (): Promise<{ processed: number }> => {
      await this.recoverMissedNotifications(Date.now(), env).catch(() => ({ recovered: 0, incomplete: 0 }));

      const db = this.supabase.getAdminClient();
      const { data: claimed, error } = await db.rpc('claim_web_push_deliveries', {
        p_limit: CLAIM_LIMIT,
        p_lease_seconds: LEASE_SECONDS,
        p_max_attempts: MAX_ATTEMPTS,
      });
      if (error || !claimed?.length) return { processed: 0 };

      const sendFn = customTransport ?? this.transport;
      let processed = 0;

      for (let i = 0; i < claimed.length; i += CONCURRENCY_LIMIT) {
        if (this.shuttingDown) break;
        const chunk = claimed.slice(i, i + CONCURRENCY_LIMIT);
        await Promise.all(
          chunk.map(async (job: any) => {
            processed += 1;
            await this.deliverOne(job, { pubKey, privKey, subject, sendFn, env });
          }),
        );
      }
      return { processed };
    };

    this.activeBatchPromise = run();
    try {
      return await this.activeBatchPromise;
    } finally {
      this.processing = false;
      this.activeBatchPromise = null;
    }
  }

  private async finalizeDeliveryFenced(
    job: { id: string; lease_token: string },
    patch: Record<string, unknown>,
  ): Promise<boolean> {
    const db = this.supabase.getAdminClient();
    const nowIso = new Date().toISOString();
    const { data, error } = await db
      .from('web_push_deliveries')
      .update({
        ...patch,
        lease_token: null,
        lease_until: null,
        updated_at: nowIso,
      })
      .eq('id', job.id)
      .eq('status', 'processing')
      .eq('lease_token', job.lease_token)
      .gt('lease_until', nowIso)
      .select('id');
    return !error && Array.isArray(data) && data.length === 1;
  }

  private async deliverOne(
    job: {
      id: string;
      notification_id: string;
      subscription_id: string;
      subscription_generation: number;
      tenant_id: string;
      store_id: string;
      event_type: OperationalNotificationEventType;
      attempts: number;
      lease_token: string;
      lease_until: string;
    },
    ctx: { pubKey: string; privKey: string; subject: string; sendFn: PushTransportFn; env: NodeJS.ProcessEnv },
  ): Promise<void> {
    const db = this.supabase.getAdminClient();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (Date.parse(job.lease_until) <= nowMs) {
      webPushDeliveriesTotal.inc({ outcome: 'lease_expired' });
      return;
    }

    const { data: sub, error: subErr } = await db
      .from('web_push_subscriptions')
      .select('id, user_id, auth_session_id, tenant_id, store_id, endpoint, p256dh, auth, status, generation, categories, failure_count')
      .eq('id', job.subscription_id)
      .maybeSingle();

    if (subErr) {
      const exhausted = job.attempts >= MAX_ATTEMPTS;
      await this.finalizeDeliveryFenced(job, {
        status: exhausted ? 'failed' : 'pending',
        last_error_code: 'db_transient_error',
        next_attempt_at: exhausted ? nowIso : new Date(nowMs + 15_000).toISOString(),
      });
      webPushDeliveriesTotal.inc({ outcome: exhausted ? 'failed' : 'retry' });
      return;
    }

    if (
      !sub ||
      sub.status !== 'active' ||
      Number(sub.generation) !== Number(job.subscription_generation) ||
      sub.tenant_id !== job.tenant_id ||
      sub.store_id !== job.store_id
    ) {
      await this.finalizeDeliveryFenced(job, {
        status: 'skipped',
        last_error_code: 'subscription_inactive_or_superseded',
      });
      webPushDeliveriesTotal.inc({ outcome: 'skipped' });
      return;
    }

    const { data: notif, error: notifErr } = await db
      .from('operational_notifications')
      .select('id, tenant_id, store_id, event_type, target_path, operational_state, metadata_sanitized, occurred_at, expires_at')
      .eq('id', job.notification_id)
      .maybeSingle();

    if (notifErr) {
      const exhausted = job.attempts >= MAX_ATTEMPTS;
      await this.finalizeDeliveryFenced(job, {
        status: exhausted ? 'failed' : 'pending',
        last_error_code: 'db_transient_error',
        next_attempt_at: exhausted ? nowIso : new Date(nowMs + 15_000).toISOString(),
      });
      webPushDeliveriesTotal.inc({ outcome: exhausted ? 'failed' : 'retry' });
      return;
    }

    if (
      !notif ||
      notif.tenant_id !== job.tenant_id ||
      notif.store_id !== job.store_id ||
      notif.operational_state === 'resolved' ||
      (notif.expires_at && Date.parse(String(notif.expires_at)) <= nowMs) ||
      (notif.occurred_at && nowMs - Date.parse(String(notif.occurred_at)) > NOTIFICATION_PUSH_TTL_MS)
    ) {
      await this.finalizeDeliveryFenced(job, {
        status: 'skipped',
        last_error_code: 'already_resolved_or_expired',
      });
      webPushDeliveriesTotal.inc({ outcome: 'skipped' });
      return;
    }

    const authOutcome = await this.checkRecipientAuthorization({
      userId: sub.user_id,
      authSessionId: sub.auth_session_id,
      tenantId: sub.tenant_id,
      storeId: sub.store_id,
      subCategories: sub.categories,
      notifRow: notif,
    });

    if (authOutcome === 'transient_error') {
      const exhausted = job.attempts >= MAX_ATTEMPTS;
      await this.finalizeDeliveryFenced(job, {
        status: exhausted ? 'failed' : 'pending',
        last_error_code: 'auth_check_transient_error',
        next_attempt_at: exhausted ? nowIso : new Date(nowMs + 15_000).toISOString(),
      });
      webPushDeliveriesTotal.inc({ outcome: exhausted ? 'failed' : 'retry' });
      return;
    }

    if (authOutcome === 'revoked') {
      const fenced = await this.finalizeDeliveryFenced(job, {
        status: 'revoked',
        last_error_code: 'authorization_revoked',
      });
      if (fenced) {
        await db
          .from('web_push_subscriptions')
          .update({ status: 'revoked', revoked_reason: 'authorization_revoked', revoked_at: nowIso, updated_at: nowIso })
          .eq('id', sub.id)
          .eq('generation', job.subscription_generation)
          .eq('status', 'active');
        webPushSubscriptionsTotal.inc({ action: 'revoked' });
      }
      webPushDeliveriesTotal.inc({ outcome: 'discarded_auth' });
      return;
    }

    if (authOutcome === 'skip_notification') {
      await this.finalizeDeliveryFenced(job, {
        status: 'skipped',
        last_error_code: 'recipient_not_eligible',
      });
      webPushDeliveriesTotal.inc({ outcome: 'skipped' });
      return;
    }

    // Re-check lease & subscription state right before external dispatch
    if (Date.parse(job.lease_until) <= Date.now()) {
      webPushDeliveriesTotal.inc({ outcome: 'lease_expired' });
      return;
    }

    try {
      const { url: safeUrl } = await assertSafePushEndpoint(sub.endpoint, undefined, ctx.env);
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

      const doneIso = new Date().toISOString();
      if (result.status >= 200 && result.status < 300) {
        const fenced = await this.finalizeDeliveryFenced(job, {
          status: 'sent',
          http_status: result.status,
          sent_at: doneIso,
        });
        if (fenced) {
          await db
            .from('web_push_subscriptions')
            .update({ last_delivered_at: doneIso, failure_count: 0, updated_at: doneIso })
            .eq('id', sub.id)
            .eq('generation', job.subscription_generation)
            .eq('status', 'active');
        }
        webPushDeliveriesTotal.inc({ outcome: 'sent' });
        return;
      }

      if (result.status === 404 || result.status === 410) {
        const fenced = await this.finalizeDeliveryFenced(job, {
          status: 'revoked',
          http_status: result.status,
          last_error_code: `http_${result.status}`,
        });
        if (fenced) {
          await db
            .from('web_push_subscriptions')
            .update({
              status: 'expired',
              revoked_reason: `http_${result.status}`,
              revoked_at: doneIso,
              updated_at: doneIso,
            })
            .eq('id', sub.id)
            .eq('generation', job.subscription_generation)
            .eq('status', 'active');
          webPushSubscriptionsTotal.inc({ action: 'expired' });
        }
        webPushDeliveriesTotal.inc({ outcome: 'revoked_410' });
        return;
      }

      const retryable = result.status === 429 || result.status >= 500;
      const exhausted = !retryable || job.attempts >= MAX_ATTEMPTS;
      const backoffSec = result.retryAfterSeconds ?? Math.min(300, 10 * 2 ** Math.max(0, job.attempts - 1));
      const fenced = await this.finalizeDeliveryFenced(job, {
        status: exhausted ? 'failed' : 'pending',
        http_status: result.status,
        last_error_code: `http_${result.status}`,
        next_attempt_at: exhausted ? doneIso : new Date(Date.now() + backoffSec * 1000).toISOString(),
      });
      if (fenced) {
        await db
          .from('web_push_subscriptions')
          .update({ failure_count: (sub.failure_count ?? 0) + 1, updated_at: doneIso })
          .eq('id', sub.id)
          .eq('generation', job.subscription_generation)
          .eq('status', 'active');
      }
      webPushDeliveriesTotal.inc({ outcome: exhausted ? 'failed' : 'retry' });
    } catch (err) {
      const doneIso = new Date().toISOString();
      const exhausted = job.attempts >= MAX_ATTEMPTS;
      const backoffSec = Math.min(300, 10 * 2 ** Math.max(0, job.attempts - 1));
      await this.finalizeDeliveryFenced(job, {
        status: exhausted ? 'failed' : 'pending',
        last_error_code: err instanceof Error ? err.name : 'transport_error',
        next_attempt_at: exhausted ? doneIso : new Date(Date.now() + backoffSec * 1000).toISOString(),
      });
      webPushDeliveriesTotal.inc({ outcome: exhausted ? 'failed' : 'retry' });
    }
  }
}

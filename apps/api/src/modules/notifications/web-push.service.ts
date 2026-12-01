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
  resolveSubscriptionAccess,
  revokeCurrentWebPushSubscriptionSchema,
  updateWebPushSubscriptionCategoriesSchema,
  type GenericWebPushPayload,
  type OperationalNotificationEventType,
  type OperationalNotificationRecord,
  type RoleCode,
  type SubscriptionLifecycleStatus,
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
  private workerTimer: NodeJS.Timeout | null = null;
  private processing = false;
  private shuttingDown = false;
  private activeBatchPromise: Promise<{ processed: number }> | null = null;
  private recoveryCursorIso: string | null = null;
  private readonly recoveredNotifIds = new Map<string, number>();
  private readonly transport: PushTransportFn;

  constructor(private readonly supabase: SupabaseService) {
    this.transport = async ({ endpoint, body, headers, timeoutMs }) => {
      return sendSafeWebPushRequest({ endpoint, body, headers, timeoutMs });
    };
  }

  onModuleInit(): void {
    this.shuttingDown = false;
    if (this.isEnabled() && process.env.WEB_PUSH_WORKER_ENABLED === 'true') {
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
    const parsed = registerWebPushSubscriptionSchema.safeParse(params.body);
    if (!parsed.success) throw new BadRequestException('Dados inválidos para assinatura Web Push.');

    try {
      validateSubscriptionKeyMaterial(parsed.data.keys.p256dh, parsed.data.keys.auth);
      await assertSafePushEndpoint(parsed.data.endpoint);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Dados de Web Push inválidos.');
    }

    const db = this.supabase.getAdminClient();
    // Ensure platform_users cannot register tenant push subscriptions
    const { data: platformUser } = await db
      .from('platform_users')
      .select('id')
      .eq('user_id', params.user.id)
      .eq('status', 'active')
      .maybeSingle();
    if (platformUser) {
      throw new ForbiddenException('Usuários da plataforma não podem registrar Web Push de tenant.');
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

  /** Enqueues push deliveries across all pages of active subscriptions for a notification. */
  async enqueueForNotification(
    notification: OperationalNotificationRecord,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<number> {
    if (!this.isEnabled(env) || !ALLOWED_PUSH_EVENTS.has(notification.eventType)) return 0;
    if (notification.operationalState === 'resolved') return 0;
    if (notification.expiresAt && Date.parse(notification.expiresAt) <= Date.now()) return 0;

    try {
      const db = this.supabase.getAdminClient();
      let offset = 0;
      let totalInserted = 0;

      while (true) {
        const { data: subs, error } = await db
          .from('web_push_subscriptions')
          .select('id, user_id, categories, generation')
          .eq('tenant_id', notification.tenantId)
          .eq('store_id', notification.storeId)
          .eq('status', 'active')
          .order('created_at', { ascending: true })
          .range(offset, offset + SUBSCRIPTION_PAGE_SIZE - 1);

        if (error) {
          this.logger.warn(`Falha ao consultar assinaturas para enqueue (${notification.id}): ${error.message}`);
          return totalInserted;
        }
        if (!subs?.length) break;

        const eligible = subs.filter(
          (s: any) => Array.isArray(s.categories) && s.categories.includes(notification.eventType),
        );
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
            this.logger.warn(`Falha ao enfileirar Web Push (${notification.eventType}): ${insertErr.message}`);
          } else {
            totalInserted += inserted?.length ?? 0;
          }
        }

        if (subs.length < SUBSCRIPTION_PAGE_SIZE) break;
        offset += SUBSCRIPTION_PAGE_SIZE;
      }

      return totalInserted;
    } catch (err) {
      this.logger.warn(`Erro ao enfileirar Web Push: ${err instanceof Error ? err.message : 'erro'}`);
      return 0;
    }
  }

  /**
   * Idempotent paginated recovery of recent active notifications whose enqueue was interrupted.
   * Advances a bounded cursor within RECOVERY_WINDOW_MS so bursts > 50 never starve later notifications.
   */
  async recoverMissedNotifications(
    nowMs = Date.now(),
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<number> {
    if (!this.isEnabled(env)) return 0;
    const db = this.supabase.getAdminClient();
    const minWindowIso = new Date(nowMs - RECOVERY_WINDOW_MS).toISOString();
    const sinceIso =
      this.recoveryCursorIso && this.recoveryCursorIso > minWindowIso
        ? this.recoveryCursorIso
        : minWindowIso;

    // Prune expired entries from in-memory dedupe map
    for (const [id, exp] of this.recoveredNotifIds.entries()) {
      if (exp <= nowMs) this.recoveredNotifIds.delete(id);
    }

    const PAGE_SIZE = 50;
    const MAX_PAGES = 5; // up to 250 notifications per cycle
    let recovered = 0;
    let latestCreatedAt = sinceIso;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      const { data: recentNotifs, error } = await db
        .from('operational_notifications')
        .select('*')
        .eq('operational_state', 'active')
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: true })
        .range(from, to);

      if (error || !recentNotifs?.length) break;

      for (const row of recentNotifs) {
        const createdAt = String(row.created_at ?? '');
        if (createdAt > latestCreatedAt) latestCreatedAt = createdAt;
        const notifId = String(row.id);
        if (this.recoveredNotifIds.has(notifId)) continue;
        if (row.expires_at && Date.parse(String(row.expires_at)) <= nowMs) continue;

        const mapped: OperationalNotificationRecord = {
          id: notifId,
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
          createdAt,
          updatedAt: String(row.updated_at ?? row.created_at),
        };
        recovered += await this.enqueueForNotification(mapped, env);
        this.recoveredNotifIds.set(notifId, nowMs + RECOVERY_WINDOW_MS);
      }

      if (recentNotifs.length < PAGE_SIZE) break;
    }

    this.recoveryCursorIso = latestCreatedAt;
    return recovered;
  }

  /**
   * Full recipient authorization immediately before dispatch.
   * Distinguishes transient DB errors from definitive revocation or per-notification skip.
   */
  private async checkRecipientAuthorization(params: {
    userId: string;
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

    // 2. Verify active auth user if admin auth lookup is available
    if (typeof (db as any)?.auth?.admin?.getUserById === 'function') {
      try {
        const { data: authData, error: authErr } = await (db as any).auth.admin.getUserById(params.userId);
        if (authErr) return 'transient_error';
        const authUser = authData?.user;
        if (!authUser) return 'revoked';
        if (authUser.banned_until && Date.parse(String(authUser.banned_until)) > Date.now()) {
          return 'revoked';
        }
      } catch {
        return 'transient_error';
      }
    }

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

    // 7. Verify tenant subscription & module entitlements ('catalog' + 'orders'/'integrations')
    const { data: subRow, error: entErr } = await db
      .from('subscriptions')
      .select(
        `id, status, trial_ends_at, grace_ends_at,
         plans:plans!subscriptions_plan_id_fkey!inner(plan_entitlements!inner(modules!inner(key))),
         plan_versions:plan_versions!subscriptions_plan_version_id_fkey(module_keys)`,
      )
      .eq('tenant_id', params.tenantId)
      .neq('status', 'canceled')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (entErr) return 'transient_error';
    if (!subRow) return 'skip_notification';

    const access = resolveSubscriptionAccess({
      status: ((subRow as any).status || 'active') as SubscriptionLifecycleStatus,
      now: new Date(),
      trialEndsAt: (subRow as any).trial_ends_at ? new Date((subRow as any).trial_ends_at) : null,
      graceEndsAt: (subRow as any).grace_ends_at ? new Date((subRow as any).grace_ends_at) : null,
    });
    if (access === 'restricted' || access === 'blocked') return 'skip_notification';

    const planVersionKeys = (subRow as any).plan_versions?.module_keys;
    const planKeys = Array.isArray(planVersionKeys) && planVersionKeys.length > 0
      ? planVersionKeys
      : ((subRow as any).plans?.plan_entitlements?.map((pe: any) => pe.modules?.key) ?? []);
    const activeModules = new Set<string>(planKeys);
    if (!activeModules.has('catalog') || !activeModules.has('orders')) {
      return 'skip_notification';
    }

    // 8. Verify user's explicit browser/push alert preferences (default is false -> must be explicitly true)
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
    if (this.shuttingDown || !this.isEnabled(env) || this.processing) return { processed: 0 };
    const pubKey = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim();
    const privKey = env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim();
    const subject = env.WEB_PUSH_VAPID_SUBJECT?.trim() || 'mailto:suporte@pedehub.com.br';
    if (!pubKey || !privKey || !this.hasValidVapidConfig(env)) return { processed: 0 };

    this.processing = true;
    const run = async (): Promise<{ processed: number }> => {
      await this.recoverMissedNotifications(Date.now(), env).catch(() => 0);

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
      .select('id, user_id, tenant_id, store_id, endpoint, p256dh, auth, status, generation, categories, failure_count')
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

    // Re-check lease validity right before external dispatch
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

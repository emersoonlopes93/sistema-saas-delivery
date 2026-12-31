import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  deriveNotificationPaymentCondition,
  normalizeNotificationPaymentCondition,
  listNotificationsQuerySchema,
  updateStoreOperationalAlertSettingsSchema,
  updateUserOperationalAlertPreferencesSchema,
  userOperationalAlertPreferencesSchema,
  type OperationalNotificationEventType,
  type OperationalNotificationModule,
  type OperationalNotificationOrigin,
  type OperationalNotificationPriority,
  type OperationalNotificationRecord,
  type OperationalNotificationState,
  type OperationalNotificationsFeedResponse,
  type RoleCode,
  type StoreOperationalAlertSettings,
  type UserOperationalAlertPreferences,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { EntitlementsService } from '../../core/guards/entitlements.service.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  ALL_NOTIFICATION_EVENTS,
  getAllowedEventTypesForRole,
  isRowVisibleForActor,
} from './notification-policy.js';
import { WebPushService } from './web-push.service.js';

const DEGRADATION_FAILURE_THRESHOLD = 3;
const STALE_ARRIVAL_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const STALE_ARRIVAL_BEFORE_ORDER_MS = 5 * 60 * 1000;
const ACTIVE_COURIER_WAITING_STATUSES = new Set(['pending', 'accepted', 'preparing', 'ready']);

export interface EmitNotificationInput {
  tenantId: string;
  storeId: string;
  eventType: OperationalNotificationEventType;
  origin: OperationalNotificationOrigin;
  priority: OperationalNotificationPriority;
  orderId?: string | null;
  orderNumber?: number | null;
  connectionId?: string | null;
  provider?: string | null;
  ingredientId?: string | null;
  printJobId?: string | null;
  moduleKey?: OperationalNotificationModule | null;
  isBellPending?: boolean;
  title: string;
  message: string;
  targetPath: string;
  idempotencyKey: string;
  dedupeScopeKey?: string | null;
  requiresAcknowledgment?: boolean;
  operationalState?: OperationalNotificationState;
  metadataSanitized?: Record<string, unknown> | null;
  occurredAt?: string;
  expiresAt?: string | null;
  throwOnError?: boolean;
}

export type MarketplaceCourierArrivalOutcome =
  | 'persisted'
  | 'already_emitted'
  | 'ignored'
  | 'deferred_correlation'
  | 'retryable_error';

export interface MarketplaceCourierArrivalResult {
  ok: boolean;
  emitted: boolean;
  outcome: MarketplaceCourierArrivalOutcome;
  idempotentHit?: boolean;
  reason?: string;
  notificationId?: string | null;
  retryable?: boolean;
  errorMessage?: string;
}

export interface ReconcileMarketplaceArrivalsResult {
  scannedEvents: number;
  scannedOrders: number;
  emittedCount: number;
  finalizedEvents: number;
  deferredEvents: number;
  failedEvents: number;
  hasMore: boolean;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly entitlementsService: EntitlementsService;
  private readonly arrivalReconcileCursors = new Map<
    string,
    { eventOffset: number; extOrderOffset: number }
  >();

  constructor(
    private readonly supabaseService: SupabaseService,
    @Optional() private readonly webPush?: WebPushService,
  ) {
    this.entitlementsService = new EntitlementsService(supabaseService);
  }

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  private deriveModuleKey(eventType: OperationalNotificationEventType): OperationalNotificationModule {
    if (eventType.startsWith('inventory.')) return 'inventory';
    if (eventType.startsWith('pricing.')) return 'pricing';
    if (eventType.startsWith('integration.')) return 'integrations';
    if (eventType.startsWith('printing.')) return 'printing';
    return 'orders';
  }

  private deriveDefaultBellPending(eventType: OperationalNotificationEventType): boolean {
    return (
      eventType !== 'order.created' &&
      eventType !== 'order.ready' &&
      eventType !== 'integration.recovered'
    );
  }

  private deriveHistoryEligible(eventType: OperationalNotificationEventType): boolean {
    return eventType !== 'order.created' && eventType !== 'order.ready';
  }

  getAllowedEventTypesForRole(role: RoleCode | null | undefined): OperationalNotificationEventType[] {
    return getAllowedEventTypesForRole(role);
  }

  async getAllowedEventTypesForActor(
    tenantId: string,
    role: RoleCode | null | undefined,
  ): Promise<OperationalNotificationEventType[]> {
    const base = getAllowedEventTypesForRole(role);
    if (base.length === 0) return [];

    const needsInv = base.some((ev) => ev.startsWith('inventory.'));
    const needsInt = base.some((ev) => ev.startsWith('integration.'));
    if (!needsInv && !needsInt) return base;

    const activeModules = new Set<string>(['catalog', 'orders']);
    if (needsInv) {
      const invRes = await this.entitlementsService.checkTenantModules(tenantId, ['inventory']);
      if (invRes.ok) activeModules.add('inventory');
    }
    if (needsInt) {
      const intRes = await this.entitlementsService.checkTenantModules(tenantId, ['integrations']);
      if (intRes.ok) activeModules.add('integrations');
    }
    return getAllowedEventTypesForRole(role, activeModules);
  }

  private canAcknowledgeEvent(
    role: RoleCode | null | undefined,
    eventType: OperationalNotificationEventType,
  ): boolean {
    if (!role) return false;
    if (eventType === 'integration.degraded' || eventType === 'integration.recovered') {
      return (
        hasPermission(role, Permissions.INTEGRATIONS_VIEW) ||
        hasPermission(role, Permissions.INTEGRATIONS_MANAGE)
      );
    }
    if (eventType.startsWith('inventory.')) {
      return (
        hasPermission(role, Permissions.INVENTORY_VIEW) ||
        hasPermission(role, Permissions.INVENTORY_MANAGE) ||
        hasPermission(role, Permissions.INVENTORY_ADJUST)
      );
    }
    if (eventType === 'printing.job_failed') {
      return (
        hasPermission(role, Permissions.PRINTING_VIEW) ||
        hasPermission(role, Permissions.ORDERS_UPDATE_STATUS)
      );
    }
    if (eventType === 'courier.arrived_at_store') {
      return role !== 'kitchen' && role !== 'driver' && hasPermission(role, Permissions.ORDERS_UPDATE_STATUS);
    }
    return role !== 'driver' && hasPermission(role, Permissions.ORDERS_UPDATE_STATUS);
  }

  private isRowVisibleForActor(
    row: Record<string, any>,
    userId: string,
    role: RoleCode,
    allowedEvents: Set<OperationalNotificationEventType>,
  ): boolean {
    return isRowVisibleForActor(row, userId, role, allowedEvents);
  }

  private mapRow(
    row: Record<string, any>,
    readAt?: string | null,
  ): OperationalNotificationRecord {
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      storeId: String(row.store_id),
      eventType: row.event_type as OperationalNotificationEventType,
      origin: row.origin as OperationalNotificationOrigin,
      priority: row.priority as OperationalNotificationPriority,
      orderId: row.order_id ? String(row.order_id) : null,
      orderNumber:
        row.order_number !== null && row.order_number !== undefined
          ? Number(row.order_number)
          : null,
      connectionId: row.connection_id ? String(row.connection_id) : null,
      provider: row.provider ? String(row.provider) : null,
      ingredientId: row.ingredient_id ? String(row.ingredient_id) : null,
      printJobId: row.print_job_id ? String(row.print_job_id) : null,
      moduleKey: (row.module_key ?? this.deriveModuleKey(row.event_type as OperationalNotificationEventType)) as OperationalNotificationModule,
      isBellPending:
        row.is_bell_pending !== undefined
          ? Boolean(row.is_bell_pending)
          : this.deriveDefaultBellPending(row.event_type as OperationalNotificationEventType),
      title: String(row.title || ''),
      message: String(row.message || ''),
      targetPath: String(row.target_path || '/orders'),
      idempotencyKey: String(row.idempotency_key),
      dedupeScopeKey: row.dedupe_scope_key ? String(row.dedupe_scope_key) : null,
      operationalState: (row.operational_state ?? 'active') as OperationalNotificationState,
      requiresAcknowledgment: Boolean(row.requires_acknowledgment),
      acknowledgedAt: row.acknowledged_at ? String(row.acknowledged_at) : null,
      acknowledgedByUserId: row.acknowledged_by_user_id ? String(row.acknowledged_by_user_id) : null,
      resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
      resolvedReason: row.resolved_reason ? String(row.resolved_reason) : null,
      paymentCondition: normalizeNotificationPaymentCondition(row.metadata_sanitized?.paymentCondition),
      isRead: Boolean(readAt),
      readAt: readAt ?? null,
      metadataSanitized:
        row.metadata_sanitized &&
          typeof row.metadata_sanitized === 'object' &&
          !Array.isArray(row.metadata_sanitized)
          ? (row.metadata_sanitized as Record<string, unknown>)
          : null,
      occurredAt: String(row.occurred_at ?? row.created_at),
      expiresAt: row.expires_at ? String(row.expires_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at ?? row.created_at),
    };
  }

  private normalizePreferences(raw: unknown): UserOperationalAlertPreferences {
    const parsed = userOperationalAlertPreferencesSchema.safeParse({
      ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
      ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}),
    });
    if (parsed.success) return parsed.data;
    return { ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES };
  }

  async getPreferences(
    tenantId: string,
    storeId: string,
    userId: string,
  ): Promise<UserOperationalAlertPreferences> {
    try {
      const { data, error } = await this.db
        .from('user_operational_alert_preferences')
        .select('preferences')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('user_id', userId)
        .maybeSingle();

      if (error) {
        this.logger.warn(`Falha ao consultar preferências de alerta (${storeId}): ${error.message}`);
        return { ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES };
      }
      return this.normalizePreferences(data?.preferences);
    } catch {
      return { ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES };
    }
  }

  async updatePreferences(
    tenantId: string,
    storeId: string,
    userId: string,
    rawInput: unknown,
  ): Promise<UserOperationalAlertPreferences> {
    const parsed = updateUserOperationalAlertPreferencesSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Preferências de alerta inválidas.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const current = await this.getPreferences(tenantId, storeId, userId);
    const mergedEventModes = parsed.data.eventModes
      ? {
          ...(current.eventModes ?? {}),
          ...parsed.data.eventModes,
        }
      : current.eventModes;
    const merged = this.normalizePreferences({
      ...current,
      ...parsed.data,
      ...(mergedEventModes ? { eventModes: mergedEventModes } : {}),
    });

    const { data: existing } = await this.db
      .from('user_operational_alert_preferences')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('user_id', userId)
      .maybeSingle();

    if (existing?.id) {
      const { error } = await this.db
        .from('user_operational_alert_preferences')
        .update({
          preferences: merged,
          updated_at: new Date().toISOString(),
        })
        .eq('id', existing.id)
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId);
      if (error) {
        throw new InternalServerErrorException('Não foi possível salvar preferências de alerta.');
      }
    } else {
      const { error } = await this.db
        .from('user_operational_alert_preferences')
        .insert({
          tenant_id: tenantId,
          store_id: storeId,
          user_id: userId,
          preferences: merged,
        });
      if (error) {
        if (error.code === '23505') {
          await this.db
            .from('user_operational_alert_preferences')
            .update({
              preferences: merged,
              updated_at: new Date().toISOString(),
            })
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .eq('user_id', userId);
        } else {
          throw new InternalServerErrorException('Não foi possível salvar preferências de alerta.');
        }
      }
    }

    return merged;
  }

  async emitNotification(input: EmitNotificationInput): Promise<{
    notification: OperationalNotificationRecord | null;
    idempotentHit: boolean;
  }> {
    const nowIso = new Date().toISOString();
    const occurredAt = input.occurredAt ?? nowIso;
    const expiresAt =
      input.expiresAt !== undefined
        ? input.expiresAt
        : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const { data: existing, error: existingErr } = await this.db
      .from('operational_notifications')
      .select('*')
      .eq('tenant_id', input.tenantId)
      .eq('store_id', input.storeId)
      .eq('idempotency_key', input.idempotencyKey)
      .maybeSingle();

    if (existingErr) {
      if (input.throwOnError) {
        throw new Error(`operational_notifications lookup failed: ${existingErr.message}`);
      }
      this.logger.warn(
        `Falha ao consultar notificação (${input.eventType}, store=${input.storeId}): ${existingErr.message}`,
      );
      return { notification: null, idempotentHit: false };
    }

    if (existing) {
      return {
        notification: this.mapRow(existing, null),
        idempotentHit: true,
      };
    }

    const operationalState = input.operationalState ?? 'active';
    const rowPayload = {
      tenant_id: input.tenantId,
      store_id: input.storeId,
      event_type: input.eventType,
      origin: input.origin,
      priority: input.priority,
      order_id: input.orderId ?? null,
      order_number: input.orderNumber ?? null,
      connection_id: input.connectionId ?? null,
      provider: input.provider ?? null,
      ingredient_id: input.ingredientId ?? null,
      print_job_id: input.printJobId ?? null,
      module_key: input.moduleKey ?? this.deriveModuleKey(input.eventType),
      is_bell_pending:
        input.isBellPending !== undefined
          ? input.isBellPending
          : this.deriveDefaultBellPending(input.eventType),
      title: input.title,
      message: input.message,
      target_path: input.targetPath,
      idempotency_key: input.idempotencyKey,
      dedupe_scope_key: input.dedupeScopeKey ?? null,
      operational_state: operationalState,
      requires_acknowledgment: Boolean(input.requiresAcknowledgment),
      resolved_at: operationalState === 'resolved' ? nowIso : null,
      metadata_sanitized: input.metadataSanitized ?? null,
      occurred_at: occurredAt,
      expires_at: expiresAt,
    };

    const { data: inserted, error } = await this.db
      .from('operational_notifications')
      .insert(rowPayload)
      .select('*')
      .single();

    if (error || !inserted) {
      if (error?.code === '23505') {
        const { data: raced, error: racedErr } = await this.db
          .from('operational_notifications')
          .select('*')
          .eq('tenant_id', input.tenantId)
          .eq('store_id', input.storeId)
          .eq('idempotency_key', input.idempotencyKey)
          .maybeSingle();
        if (racedErr && input.throwOnError) {
          throw new Error(`operational_notifications idempotent lookup failed: ${racedErr.message}`);
        }
        return {
          notification: raced ? this.mapRow(raced, null) : null,
          idempotentHit: true,
        };
      }
      const errMsg = error?.message ?? 'erro_desconhecido';
      this.logger.warn(
        `Falha ao persistir notificação (${input.eventType}, store=${input.storeId}): ${errMsg}`,
      );
      if (input.throwOnError) {
        throw new Error(`operational_notifications insert failed: ${errMsg}`);
      }
      return { notification: null, idempotentHit: false };
    }

    const mapped = this.mapRow(inserted, null);
    if (this.webPush) {
      await this.webPush.enqueueForNotification(mapped);
    }
    return {
      notification: mapped,
      idempotentHit: false,
    };
  }

  async resolveOrderNotificationsSafe(
    tenantId: string,
    storeId: string,
    orderId: string,
    eventTypes: OperationalNotificationEventType[],
    reason: string,
  ): Promise<void> {
    try {
      const nowIso = new Date().toISOString();
      await this.db
        .from('operational_notifications')
        .update({
          operational_state: 'resolved',
          resolved_at: nowIso,
          resolved_reason: reason,
          updated_at: nowIso,
        })
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('order_id', orderId)
        .in('event_type', eventTypes)
        .neq('operational_state', 'resolved');
    } catch (err) {
      this.logger.warn(
        `Falha não-bloqueante ao resolver notificações do pedido ${orderId}: ${err instanceof Error ? err.message : 'erro_desconhecido'
        }`,
      );
    }
  }

  async syncOrderCreatedSafe(params: {
    tenantId: string;
    storeId: string;
    orderId: string;
    orderNumber: number;
    origin: OperationalNotificationOrigin;
    fulfillmentType: 'delivery' | 'pickup';
    operationalStatus: string;
    provider?: string | null;
    externalDisplayId?: string | null;
    deliveryOwnership?: string | null;
    hasUnmappedItems?: boolean;
    occurredAt?: string;
  }): Promise<void> {
    try {
      const isPending = params.operationalStatus === 'pending';
      const originLabel =
        params.origin === '99food'
          ? '99Food'
          : params.origin === 'ifood'
            ? 'iFood'
            : params.origin === 'pos'
              ? 'PDV'
              : params.origin === 'storefront'
                ? 'Loja online'
                : 'Sistema';
      const fulfillmentLabel =
        params.fulfillmentType === 'pickup' ? 'Retirada no balcão' : 'Entrega';

      await this.emitNotification({
        tenantId: params.tenantId,
        storeId: params.storeId,
        eventType: 'order.created',
        origin: params.origin,
        priority: 'high',
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        provider: params.provider ?? null,
        title: `Novo pedido #${params.orderNumber}`,
        message: `${originLabel} · ${fulfillmentLabel}`,
        targetPath: `/orders?orderId=${params.orderId}`,
        idempotencyKey: `order.created:${params.orderId}`,
        dedupeScopeKey: `order:${params.orderId}:order.created`,
        operationalState: isPending ? 'active' : 'resolved',
        requiresAcknowledgment: isPending,
        occurredAt: params.occurredAt,
        metadataSanitized: {
          fulfillmentType: params.fulfillmentType,
          operationalStatus: params.operationalStatus,
          externalDisplayId: params.externalDisplayId ?? null,
          deliveryOwnership: params.deliveryOwnership ?? null,
          hasUnmappedItems: Boolean(params.hasUnmappedItems),
        },
      });
    } catch (err) {
      this.logger.warn(
        `Falha não-bloqueante em syncOrderCreatedSafe (${params.orderId}): ${err instanceof Error ? err.message : 'erro_desconhecido'
        }`,
      );
    }
  }

  async syncOrderStatusTransitionSafe(params: {
    tenantId: string;
    storeId: string;
    orderId: string;
    orderNumber: number;
    origin: OperationalNotificationOrigin;
    fulfillmentType?: 'delivery' | 'pickup';
    previousStatus?: string | null;
    nextStatus: string;
    provider?: string | null;
    deliveryOwnership?: string | null;
    assignedDriverId?: string | null;
  }): Promise<void> {
    try {
      if (params.nextStatus !== 'pending') {
        await this.resolveOrderNotificationsSafe(
          params.tenantId,
          params.storeId,
          params.orderId,
          ['order.created'],
          `status_${params.nextStatus}`,
        );
      }

      const originLabel =
        params.origin === '99food'
          ? '99Food'
          : params.origin === 'ifood'
            ? 'iFood'
            : params.origin === 'pos'
              ? 'PDV'
              : params.origin === 'storefront'
                ? 'Loja online'
                : 'Sistema';

      if (params.nextStatus === 'ready') {
        await this.emitNotification({
          tenantId: params.tenantId,
          storeId: params.storeId,
          eventType: 'order.ready',
          origin: params.origin,
          priority: 'medium',
          orderId: params.orderId,
          orderNumber: params.orderNumber,
          provider: params.provider ?? null,
          title: `Pedido #${params.orderNumber} pronto`,
          message: `${originLabel} · ${params.fulfillmentType === 'pickup' ? 'Pronto para retirada' : 'Pronto para despacho'
            }`,
          targetPath: `/orders?orderId=${params.orderId}`,
          idempotencyKey: `order.ready:${params.orderId}`,
          dedupeScopeKey: `order:${params.orderId}:order.ready`,
          operationalState: 'active',
          requiresAcknowledgment: false,
          metadataSanitized: {
            fulfillmentType: params.fulfillmentType ?? 'delivery',
            deliveryOwnership: params.deliveryOwnership ?? null,
            assignedDriverId: params.assignedDriverId ?? null,
          },
        });
      }

      if (['dispatched', 'delivered', 'canceled'].includes(params.nextStatus)) {
        await this.resolveOrderNotificationsSafe(
          params.tenantId,
          params.storeId,
          params.orderId,
          ['order.created', 'order.ready', 'courier.arrived_at_store'],
          `order_${params.nextStatus}`,
        );
      }

      if (params.nextStatus === 'canceled') {
        await this.emitNotification({
          tenantId: params.tenantId,
          storeId: params.storeId,
          eventType: 'order.canceled',
          origin: params.origin,
          priority: 'high',
          orderId: params.orderId,
          orderNumber: params.orderNumber,
          provider: params.provider ?? null,
          title: `Pedido #${params.orderNumber} cancelado`,
          message: `${originLabel} · Confira detalhes do cancelamento`,
          targetPath: `/orders?orderId=${params.orderId}`,
          idempotencyKey: `order.canceled:${params.orderId}`,
          dedupeScopeKey: `order:${params.orderId}:order.canceled`,
          operationalState: 'active',
          requiresAcknowledgment: true,
          metadataSanitized: {
            fulfillmentType: params.fulfillmentType ?? 'delivery',
            previousStatus: params.previousStatus ?? null,
          },
        });
        if (params.assignedDriverId) {
          await this.emitDriverDeliveryNotificationSafe({
            tenantId: params.tenantId,
            storeId: params.storeId,
            orderId: params.orderId,
            orderNumber: params.orderNumber,
            driverId: params.assignedDriverId,
            assignmentVersion: 0,
            kind: 'unassigned',
          });
        }
      }
    } catch (err) {
      this.logger.warn(
        `Falha não-bloqueante em syncOrderStatusTransitionSafe (${params.orderId}): ${err instanceof Error ? err.message : 'erro_desconhecido'
        }`,
      );
    }
  }

  /**
   * Emite notificação genérica (sem PII) para o app do entregador em atribuição,
   * reatribuição ou cancelamento. Deduplicada por pedido + versão + destinatário.
   */
  async emitDriverDeliveryNotificationSafe(params: {
    tenantId: string;
    storeId: string;
    orderId: string;
    orderNumber: number;
    driverId: string;
    assignmentVersion: number;
    kind: 'assigned' | 'unassigned';
  }): Promise<void> {
    try {
      const eventType = params.kind === 'assigned' ? 'delivery.assigned' : 'delivery.unassigned';
      await this.emitNotification({
        tenantId: params.tenantId,
        storeId: params.storeId,
        eventType,
        origin: 'system',
        priority: params.kind === 'assigned' ? 'high' : 'medium',
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        provider: null,
        title: params.kind === 'assigned' ? 'Nova corrida atribuída' : 'Corrida atualizada',
        message:
          params.kind === 'assigned'
            ? 'Você recebeu uma entrega. Abra o app para ver os detalhes.'
            : 'Uma corrida foi removida da sua lista. Abra o app para atualizar.',
        targetPath: '/deliveries',
        idempotencyKey: `${eventType}:${params.orderId}:v${params.assignmentVersion}:${params.driverId}`,
        dedupeScopeKey: `order:${params.orderId}:v${params.assignmentVersion}:${params.driverId}:${eventType}`,
        operationalState: 'active',
        requiresAcknowledgment: false,
        metadataSanitized: {
          assignedDriverId: params.driverId,
          assignmentVersion: params.assignmentVersion,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Falha não-bloqueante em emitDriverDeliveryNotificationSafe (${params.orderId}): ${err instanceof Error ? err.message : 'erro_desconhecido'}`,
      );
    }
  }

  /**
   * Valida estritamente as 8 regras operacionais antes de emitir `courier.arrived_at_store`
   * para um pedido de marketplace.
   *
   * Diferencia rejeição determinística de domínio (`ok: true, emitted: false`) de falha
   * técnica de persistência (`ok: false, retryable: true`), permitindo recuperação durável
   * sem perder alertas de chegada.
   */
  async handleMarketplaceCourierArrivalSafe(params: {
    tenantId: string;
    storeId: string;
    provider: '99food' | 'ifood';
    connectionId: string | null;
    externalOrderId: string;
    deliveryStatusCode?: string | null;
    courierArrivedAtStore?: boolean;
    occurredAt?: string | null;
    signatureVerified: boolean;
  }): Promise<MarketplaceCourierArrivalResult> {
    try {
      if (process.env.NINE9FOOD_COURIER_ARRIVAL_ENABLED === 'false') {
        return { ok: true, emitted: false, outcome: 'ignored', reason: 'feature_disabled' };
      }
      if (params.signatureVerified !== true) {
        return { ok: true, emitted: false, outcome: 'ignored', reason: 'unverified_event' };
      }
      if (!params.courierArrivedAtStore && params.deliveryStatusCode !== '130') {
        return { ok: true, emitted: false, outcome: 'ignored', reason: 'not_arrival_event' };
      }

      const { data: extOrder, error: extErr } = await this.db
        .from('integration_external_orders')
        .select('id,order_id,external_display_id')
        .eq('tenant_id', params.tenantId)
        .eq('store_id', params.storeId)
        .eq('provider', params.provider)
        .eq('external_order_id', params.externalOrderId)
        .maybeSingle();

      if (extErr) {
        throw new Error(`integration_external_orders lookup failed: ${extErr.message}`);
      }

      if (!extOrder?.order_id) {
        return {
          ok: false,
          emitted: false,
          outcome: 'deferred_correlation',
          retryable: true,
          reason: 'order_not_correlated',
          errorMessage: 'Aguardando importação/correlação do pedido.',
        };
      }

      const { data: order, error: orderErr } = await this.db
        .from('orders')
        .select('id,tenant_id,store_id,order_number,source,external_provider,fulfillment_type,delivery_ownership,operational_status,payment_status,payment_method,external_payment_type,external_payment_status,collection_responsibility,amount_to_collect_cents,created_at')
        .eq('tenant_id', params.tenantId)
        .eq('store_id', params.storeId)
        .eq('id', extOrder.order_id)
        .maybeSingle();

      if (orderErr) {
        throw new Error(`orders lookup failed: ${orderErr.message}`);
      }

      if (!order) {
        return {
          ok: false,
          emitted: false,
          outcome: 'deferred_correlation',
          retryable: true,
          reason: 'order_not_found',
          errorMessage: 'Aguardando importação/correlação do pedido.',
        };
      }

      if (order.fulfillment_type !== 'delivery') {
        return { ok: true, emitted: false, outcome: 'ignored', reason: 'pickup_order_ignored' };
      }

      // Homologação estrita: somente entregas explicitamente vinculadas à logística do marketplace (`marketplace`).
      // Nunca generalizar para entrega própria (`merchant`) ou Flex não confirmado (`unknown`).
      if (order.delivery_ownership !== 'marketplace') {
        return {
          ok: true,
          emitted: false,
          outcome: 'ignored',
          reason: 'delivery_ownership_not_marketplace',
        };
      }

      if (!ACTIVE_COURIER_WAITING_STATUSES.has(String(order.operational_status))) {
        return {
          ok: true,
          emitted: false,
          outcome: 'ignored',
          reason: 'order_status_not_waiting_pickup',
        };
      }

      const nowMs = Date.now();
      const occurredMs = params.occurredAt ? Date.parse(params.occurredAt) : nowMs;
      if (Number.isFinite(occurredMs)) {
        if (nowMs - occurredMs > STALE_ARRIVAL_MAX_AGE_MS) {
          return { ok: true, emitted: false, outcome: 'ignored', reason: 'stale_arrival_event' };
        }
        const orderCreatedMs = order.created_at ? Date.parse(String(order.created_at)) : 0;
        if (orderCreatedMs > 0 && occurredMs < orderCreatedMs - STALE_ARRIVAL_BEFORE_ORDER_MS) {
          return {
            ok: true,
            emitted: false,
            outcome: 'ignored',
            reason: 'predates_order_creation',
          };
        }
      }

      const providerLabel = params.provider === '99food' ? '99Food' : 'iFood';
      const emitted = await this.emitNotification({
        tenantId: params.tenantId,
        storeId: params.storeId,
        eventType: 'courier.arrived_at_store',
        origin: params.provider,
        priority: 'critical',
        orderId: String(order.id),
        orderNumber: Number(order.order_number),
        connectionId: params.connectionId,
        provider: params.provider,
        title: `Entregador ${providerLabel} chegou`,
        message: `Entregador chegou para retirar o pedido #${Number(order.order_number)}.`,
        targetPath: `/orders?orderId=${String(order.id)}`,
        idempotencyKey: `courier.arrived_at_store:${String(order.id)}:${params.provider}`,
        dedupeScopeKey: `order:${String(order.id)}:courier.arrived_at_store`,
        operationalState: 'active',
        requiresAcknowledgment: true,
        occurredAt: params.occurredAt ?? new Date(nowMs).toISOString(),
        throwOnError: true,
        metadataSanitized: {
          provider: params.provider,
          externalOrderId: params.externalOrderId,
          externalDisplayId: extOrder.external_display_id ?? null,
          deliveryStatusCode: params.deliveryStatusCode ?? '130',
          deliveryOwnership: 'marketplace',
          paymentCondition: deriveNotificationPaymentCondition({
            paymentStatus: order.payment_status as string | null | undefined,
            paymentMethod: order.payment_method as string | null | undefined,
            externalPaymentType: order.external_payment_type as string | null | undefined,
            externalPaymentStatus: order.external_payment_status as string | null | undefined,
            collectionResponsibility: order.collection_responsibility as string | null | undefined,
            amountToCollectCents: typeof order.amount_to_collect_cents === 'number' ? order.amount_to_collect_cents : null,
          }),
        },
      });

      if (!emitted.notification) {
        return {
          ok: false,
          emitted: false,
          outcome: 'retryable_error',
          retryable: true,
          reason: 'persistence_error',
          errorMessage: 'Falha ao persistir notificação courier.arrived_at_store.',
        };
      }

      return {
        ok: true,
        emitted: !emitted.idempotentHit,
        outcome: emitted.idempotentHit ? 'already_emitted' : 'persisted',
        idempotentHit: emitted.idempotentHit,
        reason: emitted.idempotentHit ? 'already_emitted' : undefined,
        notificationId: emitted.notification.id,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'erro_desconhecido';
      this.logger.warn(
        `Falha recuperável de persistência em handleMarketplaceCourierArrivalSafe (${params.externalOrderId}): ${errorMessage}`,
      );
      return {
        ok: false,
        emitted: false,
        outcome: 'retryable_error',
        retryable: true,
        reason: 'persistence_error',
        errorMessage,
      };
    }
  }

  private applyQueryPagination(query: any, offset: number, limit: number) {
    if (typeof query?.range === 'function') {
      return query.range(offset, offset + limit - 1);
    }
    return query.limit(limit);
  }

  private isTrustedSourceChannel(channel: unknown): boolean {
    const normalized = String(channel ?? '').trim().toLowerCase();
    return normalized === 'webhook' || normalized === 'polling';
  }

  private hasVerifiedEventProvenance(ev: any): boolean {
    if (!this.isTrustedSourceChannel(ev?.source_channel)) {
      return false;
    }
    const payload =
      ev?.payload_sanitized &&
      typeof ev.payload_sanitized === 'object' &&
      !Array.isArray(ev.payload_sanitized)
        ? (ev.payload_sanitized as Record<string, unknown>)
        : null;
    return payload?.signatureVerified !== false;
  }

  private hasVerifiedLogisticsSnapshotProvenance(logistics: Record<string, unknown>): boolean {
    if (logistics.signatureVerified !== true) {
      return false;
    }
    return this.isTrustedSourceChannel(logistics.sourceChannel);
  }

  private async hasCorroboratingOfficialArrivalEvent(params: {
    tenantId: string;
    storeId: string;
    provider: '99food' | 'ifood';
    externalOrderId: string;
  }): Promise<boolean> {
    const { data: rows, error } = await this.db
      .from('integration_events')
      .select('id,source_channel,payload_sanitized')
      .eq('tenant_id', params.tenantId)
      .eq('store_id', params.storeId)
      .eq('provider', params.provider)
      .eq('external_order_id', params.externalOrderId)
      .in('source_channel', ['webhook', 'polling'])
      .limit(10);
    if (error || !Array.isArray(rows) || rows.length === 0) {
      return false;
    }
    return rows.some((row) => {
      if (!this.hasVerifiedEventProvenance(row)) return false;
      const { isArrival } = this.isArrivalEventRow(row);
      return isArrival;
    });
  }

  private isArrivalEventRow(ev: any): {
    isArrival: boolean;
    deliveryStatusCode: string | null;
  } {
    const payload =
      ev?.payload_sanitized &&
        typeof ev.payload_sanitized === 'object' &&
        !Array.isArray(ev.payload_sanitized)
        ? (ev.payload_sanitized as Record<string, unknown>)
        : null;
    const statusCode =
      payload?.deliveryStatusCode !== undefined && payload?.deliveryStatusCode !== null
        ? String(payload.deliveryStatusCode)
        : null;
    const isArrival = statusCode === '130' || payload?.courierArrivedAtStore === true;
    return { isArrival, deliveryStatusCode: statusCode };
  }

  /**
   * Recuperação durável e paginada (sem teto de 25 registros nem starvation):
   * - Em modo direcionado (`externalOrderId`), reconcilia imediatamente eventos `130` pendentes após importação do pedido.
   * - Em modo batch/worker, percorre `integration_events` (`failed`/`received`) e `integration_external_orders`
   *   em ordem determinística ascendente com cursor contínuo entre execuções.
   * Nunca marca `deferred_correlation` como `processed`, nunca cria pedidos duplicados e não altera estado financeiro.
   */
  async reconcilePendingMarketplaceCourierArrivalsSafe(
    tenantId?: string,
    storeId?: string,
    options?: {
      batchSize?: number;
      maxPages?: number;
      externalOrderId?: string;
    },
  ): Promise<ReconcileMarketplaceArrivalsResult> {
    const summary: ReconcileMarketplaceArrivalsResult = {
      scannedEvents: 0,
      scannedOrders: 0,
      emittedCount: 0,
      finalizedEvents: 0,
      deferredEvents: 0,
      failedEvents: 0,
      hasMore: false,
    };

    try {
      if (process.env.NINE9FOOD_COURIER_ARRIVAL_ENABLED === 'false') {
        return summary;
      }

      const batchSize = Math.max(1, Math.min(100, options?.batchSize ?? 25));
      const maxPages = Math.max(1, Math.min(20, options?.maxPages ?? 4));
      const scopeKey = tenantId && storeId ? `${tenantId}:${storeId}` : 'global';

      const applyEventOutcome = async (
        ev: any,
        res: MarketplaceCourierArrivalResult,
      ): Promise<boolean> => {
        const nowIso = new Date().toISOString();
        const evTenantId = String(ev.tenant_id ?? tenantId ?? '');
        const evStoreId = String(ev.store_id ?? storeId ?? '');
        if (
          res.outcome === 'persisted' ||
          res.outcome === 'already_emitted' ||
          res.outcome === 'ignored'
        ) {
          await this.db
            .from('integration_events')
            .update({
              status: 'processed',
              error_message: null,
              processed_at: nowIso,
            })
            .eq('id', ev.id)
            .eq('tenant_id', evTenantId)
            .eq('store_id', evStoreId)
            .in('status', ['failed', 'received']);
          summary.finalizedEvents += 1;
          if (res.outcome === 'persisted') {
            summary.emittedCount += 1;
          }
          return true;
        }

        if (res.outcome === 'deferred_correlation') {
          await this.db
            .from('integration_events')
            .update({
              status: 'received',
              error_message: res.errorMessage ?? 'Aguardando importação/correlação do pedido.',
            })
            .eq('id', ev.id)
            .eq('tenant_id', evTenantId)
            .eq('store_id', evStoreId)
            .in('status', ['failed', 'received']);
          summary.deferredEvents += 1;
          return false;
        }

        await this.db
          .from('integration_events')
          .update({
            status: 'failed',
            error_message: (res.errorMessage ?? 'Falha ao persistir alerta operacional de chegada.').slice(0, 500),
          })
          .eq('id', ev.id)
          .eq('tenant_id', evTenantId)
          .eq('store_id', evStoreId)
          .in('status', ['failed', 'received']);
        summary.failedEvents += 1;
        return false;
      };

      // Modo direcionado pós-importação/correlação de um pedido específico
      if (options?.externalOrderId && tenantId && storeId) {
        const { data: targetedEvents, error: targetErr } = await this.db
          .from('integration_events')
          .select(
            'id,tenant_id,store_id,provider,connection_id,external_order_id,order_id,event_type,source_channel,status,occurred_at,payload_sanitized',
          )
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('external_order_id', options.externalOrderId)
          .in('status', ['failed', 'received'])
          .order('created_at', { ascending: true })
          .limit(batchSize);

        if (!targetErr && Array.isArray(targetedEvents)) {
          for (const ev of targetedEvents) {
            const { isArrival, deliveryStatusCode } = this.isArrivalEventRow(ev);
            if (!isArrival || !ev.external_order_id) continue;
            summary.scannedEvents += 1;
            const provider: '99food' | 'ifood' =
              String(ev.provider ?? '').toLowerCase() === 'ifood' ? 'ifood' : '99food';
            const res = await this.handleMarketplaceCourierArrivalSafe({
              tenantId,
              storeId,
              provider,
              connectionId: ev.connection_id ? String(ev.connection_id) : null,
              externalOrderId: String(ev.external_order_id),
              deliveryStatusCode: deliveryStatusCode ?? '130',
              courierArrivedAtStore: true,
              occurredAt: ev.occurred_at ? String(ev.occurred_at) : null,
              signatureVerified: this.hasVerifiedEventProvenance(ev),
            });
            await applyEventOutcome(ev, res);
          }
        }
        return summary;
      }

      const cursor = this.arrivalReconcileCursors.get(scopeKey) ?? {
        eventOffset: 0,
        extOrderOffset: 0,
      };
      let eventOffset = cursor.eventOffset;
      let extOrderOffset = cursor.extOrderOffset;
      let eventsHaveMore = false;
      let ordersHaveMore = false;
      const orderOutcomeCache = new Map<string, MarketplaceCourierArrivalResult>();

      // Pass A: eventos pendentes em integration_events (`failed` / `received`) com paginação por cursor
      for (let page = 0; page < maxPages; page += 1) {
        let evQuery = this.db
          .from('integration_events')
          .select(
            'id,tenant_id,store_id,provider,connection_id,external_order_id,order_id,event_type,source_channel,status,occurred_at,payload_sanitized,created_at',
          );
        if (tenantId && storeId) {
          evQuery = evQuery.eq('tenant_id', tenantId).eq('store_id', storeId);
        }
        evQuery = evQuery
          .in('status', ['failed', 'received'])
          .order('created_at', { ascending: true });
        evQuery = this.applyQueryPagination(evQuery, eventOffset, batchSize);

        const { data: pendingEvents, error: evErr } = await evQuery;
        if (evErr || !Array.isArray(pendingEvents) || pendingEvents.length === 0) {
          eventOffset = 0;
          eventsHaveMore = false;
          break;
        }

        let finalizedInPage = 0;
        for (const ev of pendingEvents) {
          const { isArrival, deliveryStatusCode } = this.isArrivalEventRow(ev);
          if (!isArrival || !ev.external_order_id) {
            continue;
          }
          summary.scannedEvents += 1;
          const evTenantId = String(ev.tenant_id ?? tenantId ?? '');
          const evStoreId = String(ev.store_id ?? storeId ?? '');
          const provider: '99food' | 'ifood' =
            String(ev.provider ?? '').toLowerCase() === 'ifood' ? 'ifood' : '99food';
          const extOrderId = String(ev.external_order_id);
          const verified = this.hasVerifiedEventProvenance(ev);
          const cacheKey = `${evTenantId}:${evStoreId}:${provider}:${extOrderId}:${verified ? 'verified' : 'unverified'}`;

          let res = orderOutcomeCache.get(cacheKey);
          if (!res) {
            res = await this.handleMarketplaceCourierArrivalSafe({
              tenantId: evTenantId,
              storeId: evStoreId,
              provider,
              connectionId: ev.connection_id ? String(ev.connection_id) : null,
              externalOrderId: extOrderId,
              deliveryStatusCode: deliveryStatusCode ?? '130',
              courierArrivedAtStore: true,
              occurredAt: ev.occurred_at ? String(ev.occurred_at) : null,
              signatureVerified: verified,
            });
            orderOutcomeCache.set(cacheKey, res);
          }

          const wasFinalized = await applyEventOutcome(ev, res);
          if (wasFinalized) {
            finalizedInPage += 1;
          }
        }

        eventOffset += Math.max(0, pendingEvents.length - finalizedInPage);
        if (pendingEvents.length < batchSize) {
          eventOffset = 0;
          eventsHaveMore = false;
          break;
        }
        if (page === maxPages - 1) {
          eventsHaveMore = true;
        }
      }

      // Pass B: pedidos já correlacionados em integration_external_orders com status 130 na logística
      for (let page = 0; page < maxPages; page += 1) {
        let extQuery = this.db
          .from('integration_external_orders')
          .select(
            'id,tenant_id,store_id,provider,connection_id,external_order_id,order_id,raw_payload_sanitized,updated_at',
          );
        if (tenantId && storeId) {
          extQuery = extQuery.eq('tenant_id', tenantId).eq('store_id', storeId);
        }
        extQuery = extQuery.order('updated_at', { ascending: true });
        extQuery = this.applyQueryPagination(extQuery, extOrderOffset, batchSize);

        const { data: extOrders, error: extErr } = await extQuery;
        if (extErr || !Array.isArray(extOrders) || extOrders.length === 0) {
          extOrderOffset = 0;
          ordersHaveMore = false;
          break;
        }

        const pageCandidates: Array<{
          tenantId: string;
          storeId: string;
          provider: '99food' | 'ifood';
          connectionId: string | null;
          externalOrderId: string;
          orderId: string;
          occurredAt: string | null;
          deliveryStatusCode: string;
          idempotencyKey: string;
        }> = [];

        for (const ext of extOrders) {
          if (!ext?.order_id || !ext?.external_order_id) continue;
          const raw =
            ext.raw_payload_sanitized &&
              typeof ext.raw_payload_sanitized === 'object' &&
              !Array.isArray(ext.raw_payload_sanitized)
              ? (ext.raw_payload_sanitized as Record<string, unknown>)
              : null;
          const logistics =
            raw?.logistics && typeof raw.logistics === 'object' && !Array.isArray(raw.logistics)
              ? (raw.logistics as Record<string, unknown>)
              : null;
          if (!logistics) continue;
          const statusCode =
            logistics.deliveryStatus !== undefined && logistics.deliveryStatus !== null
              ? String(logistics.deliveryStatus)
              : null;
          if (statusCode !== '130' && logistics.courierArrivedAtStore !== true) {
            continue;
          }
          // Nunca promover snapshot de simulação ou explicitamente não verificado
          if (
            String(logistics.sourceChannel ?? '').toLowerCase() === 'simulation' ||
            logistics.signatureVerified === false
          ) {
            continue;
          }
          const provider: '99food' | 'ifood' =
            String(ext.provider ?? '').toLowerCase() === 'ifood' ? 'ifood' : '99food';
          const extTenantId = String(ext.tenant_id ?? tenantId ?? '');
          const extStoreId = String(ext.store_id ?? storeId ?? '');
          const hasTrustedSnapshot = this.hasVerifiedLogisticsSnapshotProvenance(logistics);
          const hasOfficialEvent = hasTrustedSnapshot
            ? true
            : await this.hasCorroboratingOfficialArrivalEvent({
                tenantId: extTenantId,
                storeId: extStoreId,
                provider,
                externalOrderId: String(ext.external_order_id),
              });
          if (!hasOfficialEvent) {
            continue;
          }
          pageCandidates.push({
            tenantId: extTenantId,
            storeId: extStoreId,
            provider,
            connectionId: ext.connection_id ? String(ext.connection_id) : null,
            externalOrderId: String(ext.external_order_id),
            orderId: String(ext.order_id),
            occurredAt: typeof logistics.updatedAt === 'string' ? logistics.updatedAt : null,
            deliveryStatusCode: statusCode ?? '130',
            idempotencyKey: `courier.arrived_at_store:${String(ext.order_id)}:${provider}`,
          });
        }

        summary.scannedOrders += extOrders.length;

        if (pageCandidates.length > 0) {
          const keysToCheck = pageCandidates.map((c) => c.idempotencyKey);
          const alreadyPersistedKeys = new Set<string>();
          let notifQuery = this.db
            .from('operational_notifications')
            .select('idempotency_key');
          if (tenantId && storeId) {
            notifQuery = notifQuery.eq('tenant_id', tenantId).eq('store_id', storeId);
          }
          const { data: existingNotifs } = await notifQuery.in('idempotency_key', keysToCheck);
          for (const row of existingNotifs ?? []) {
            if (row?.idempotency_key) {
              alreadyPersistedKeys.add(String(row.idempotency_key));
            }
          }

          for (const candidate of pageCandidates) {
            if (alreadyPersistedKeys.has(candidate.idempotencyKey)) {
              continue;
            }
            const res = await this.handleMarketplaceCourierArrivalSafe({
              tenantId: candidate.tenantId,
              storeId: candidate.storeId,
              provider: candidate.provider,
              connectionId: candidate.connectionId,
              externalOrderId: candidate.externalOrderId,
              deliveryStatusCode: candidate.deliveryStatusCode,
              courierArrivedAtStore: true,
              occurredAt: candidate.occurredAt,
              signatureVerified: true,
            });
            if (res.outcome === 'persisted') {
              summary.emittedCount += 1;
            }
          }
        }

        extOrderOffset += extOrders.length;
        if (extOrders.length < batchSize) {
          extOrderOffset = 0;
          ordersHaveMore = false;
          break;
        }
        if (page === maxPages - 1) {
          ordersHaveMore = true;
        }
      }

      this.arrivalReconcileCursors.set(scopeKey, { eventOffset, extOrderOffset });
      summary.hasMore = eventsHaveMore || ordersHaveMore;
      return summary;
    } catch (err) {
      this.logger.warn(
        `Falha não-bloqueante em reconcilePendingMarketplaceCourierArrivalsSafe (${storeId ?? 'global'}): ${err instanceof Error ? err.message : 'erro_desconhecido'
        }`,
      );
      return summary;
    }
  }

  /**
   * Emite `courier.arrived_at_store` para entrega própria da loja quando validado pela operação própria.
   */
  async emitOwnCourierArrivalSafe(params: {
    tenantId: string;
    storeId: string;
    orderId: string;
    orderNumber: number;
    origin: OperationalNotificationOrigin;
    deliveryOwnership: string | null;
    operationalStatus: string;
    driverId?: string | null;
    paymentCondition?: 'online_paid' | 'cod' | 'unknown';
  }): Promise<{ emitted: boolean; reason?: string; notificationId?: string | null }> {
    try {
      if (params.deliveryOwnership !== 'merchant') {
        return { emitted: false, reason: 'delivery_ownership_not_merchant' };
      }
      if (!ACTIVE_COURIER_WAITING_STATUSES.has(params.operationalStatus)) {
        return { emitted: false, reason: 'order_status_not_waiting_pickup' };
      }
      let ownPaymentCondition = params.paymentCondition ?? null;
      if (!ownPaymentCondition) {
        const { data: orderPay } = await this.db
          .from('orders')
          .select('payment_status,payment_method,external_payment_type,external_payment_status,collection_responsibility,amount_to_collect_cents')
          .eq('tenant_id', params.tenantId)
          .eq('store_id', params.storeId)
          .eq('id', params.orderId)
          .maybeSingle();
        ownPaymentCondition = orderPay
          ? deriveNotificationPaymentCondition({
              paymentStatus: orderPay.payment_status as string | null | undefined,
              paymentMethod: orderPay.payment_method as string | null | undefined,
              externalPaymentType: orderPay.external_payment_type as string | null | undefined,
              externalPaymentStatus: orderPay.external_payment_status as string | null | undefined,
              collectionResponsibility: orderPay.collection_responsibility as string | null | undefined,
              amountToCollectCents: typeof orderPay.amount_to_collect_cents === 'number' ? orderPay.amount_to_collect_cents : null,
            })
          : 'unknown';
      }
      const emitted = await this.emitNotification({
        tenantId: params.tenantId,
        storeId: params.storeId,
        eventType: 'courier.arrived_at_store',
        origin: params.origin,
        priority: 'critical',
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        title: `Entregador chegou`,
        message: `Entregador chegou para retirar o pedido #${params.orderNumber}.`,
        targetPath: `/orders?orderId=${params.orderId}`,
        idempotencyKey: `courier.arrived_at_store:${params.orderId}:merchant`,
        dedupeScopeKey: `order:${params.orderId}:courier.arrived_at_store`,
        operationalState: 'active',
        requiresAcknowledgment: true,
        metadataSanitized: {
          deliveryOwnership: 'merchant',
          assignedDriverId: params.driverId ?? null,
          paymentCondition: normalizeNotificationPaymentCondition(ownPaymentCondition),
        },
      });
      return {
        emitted: !emitted.idempotentHit && Boolean(emitted.notification),
        reason: emitted.idempotentHit ? 'already_emitted' : undefined,
        notificationId: emitted.notification?.id ?? null,
      };
    } catch (err) {
      this.logger.warn(
        `Falha não-bloqueante em emitOwnCourierArrivalSafe (${params.orderId}): ${err instanceof Error ? err.message : 'erro_desconhecido'
        }`,
      );
      return { emitted: false, reason: 'internal_error' };
    }
  }

  async recordIntegrationFailureSafe(params: {
    connection: Record<string, any>;
    reason: string;
    immediateDegrade?: boolean;
  }): Promise<void> {
    try {
      const conn = params.connection;
      if (!conn?.id || !conn?.tenant_id || !conn?.store_id) return;
      const tenantId = String(conn.tenant_id);
      const storeId = String(conn.store_id);
      const connId = String(conn.id);
      const provider = String(conn.provider || '99food');
      const nowIso = new Date().toISOString();

      const nextFailures = Number(conn.consecutive_failures ?? 0) + 1;
      const shouldDegrade =
        Boolean(params.immediateDegrade) ||
        conn.status === 'error' ||
        nextFailures >= DEGRADATION_FAILURE_THRESHOLD;

      const degradedSince = conn.degraded_since
        ? String(conn.degraded_since)
        : shouldDegrade
          ? nowIso
          : null;

      await this.db
        .from('integration_connections')
        .update({
          consecutive_failures: nextFailures,
          ...(degradedSince ? { degraded_since: degradedSince } : {}),
        })
        .eq('id', connId)
        .eq('tenant_id', tenantId);

      if (!shouldDegrade) return;

      const { data: activeDegraded } = await this.db
        .from('operational_notifications')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('connection_id', connId)
        .eq('event_type', 'integration.degraded')
        .neq('operational_state', 'resolved')
        .limit(1);

      if (Array.isArray(activeDegraded) && activeDegraded.length > 0) {
        return;
      }

      const episodeKey = degradedSince ?? nowIso;
      const providerLabel = provider === '99food' ? '99Food' : provider === 'ifood' ? 'iFood' : provider;
      await this.emitNotification({
        tenantId,
        storeId,
        eventType: 'integration.degraded',
        origin: provider === '99food' || provider === 'ifood' ? provider : 'system',
        priority: 'high',
        connectionId: connId,
        provider,
        title: `Integração ${providerLabel} precisa de atenção`,
        message: 'Falha persistente detectada na comunicação com o canal externo.',
        targetPath: provider === '99food' ? '/integrations/99food' : '/integrations',
        idempotencyKey: `integration.degraded:${connId}:${episodeKey}`,
        dedupeScopeKey: `connection:${connId}:integration.degraded`,
        operationalState: 'active',
        requiresAcknowledgment: true,
        metadataSanitized: {
          provider,
          consecutiveFailures: nextFailures,
          reasonSummary: params.reason.slice(0, 180),
        },
      });
    } catch (err) {
      this.logger.warn(
        `Falha não-bloqueante em recordIntegrationFailureSafe: ${err instanceof Error ? err.message : 'erro_desconhecido'
        }`,
      );
    }
  }

  async recordIntegrationRecoverySafe(params: {
    connection: Record<string, any>;
  }): Promise<void> {
    try {
      const conn = params.connection;
      if (!conn?.id || !conn?.tenant_id || !conn?.store_id) return;
      const tenantId = String(conn.tenant_id);
      const storeId = String(conn.store_id);
      const connId = String(conn.id);
      const provider = String(conn.provider || '99food');
      const nowIso = new Date().toISOString();

      const { data: activeDegraded } = await this.db
        .from('operational_notifications')
        .select('id,occurred_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('connection_id', connId)
        .eq('event_type', 'integration.degraded')
        .neq('operational_state', 'resolved');

      const hadActiveAlerts = Array.isArray(activeDegraded) && activeDegraded.length > 0;
      const hadFailures = Number(conn.consecutive_failures ?? 0) > 0 || Boolean(conn.degraded_since);

      if (hadFailures) {
        await this.db
          .from('integration_connections')
          .update({
            consecutive_failures: 0,
            degraded_since: null,
            last_recovered_at: nowIso,
          })
          .eq('id', connId)
          .eq('tenant_id', tenantId);
      }

      if (!hadActiveAlerts && !conn.degraded_since) {
        return;
      }

      if (hadActiveAlerts) {
        await this.db
          .from('operational_notifications')
          .update({
            operational_state: 'resolved',
            resolved_at: nowIso,
            resolved_reason: 'connection_recovered',
            updated_at: nowIso,
          })
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('connection_id', connId)
          .eq('event_type', 'integration.degraded')
          .neq('operational_state', 'resolved');
      }

      const episodeAnchor =
        conn.degraded_since
          ? String(conn.degraded_since)
          : activeDegraded?.[0]?.occurred_at
            ? String(activeDegraded[0].occurred_at)
            : nowIso;
      const providerLabel = provider === '99food' ? '99Food' : provider === 'ifood' ? 'iFood' : provider;

      await this.emitNotification({
        tenantId,
        storeId,
        eventType: 'integration.recovered',
        origin: provider === '99food' || provider === 'ifood' ? provider : 'system',
        priority: 'medium',
        connectionId: connId,
        provider,
        title: `Integração ${providerLabel} recuperada`,
        message: 'A comunicação com o marketplace voltou ao normal.',
        targetPath: provider === '99food' ? '/integrations/99food' : '/integrations',
        idempotencyKey: `integration.recovered:${connId}:${episodeAnchor}`,
        dedupeScopeKey: `connection:${connId}:integration.recovered`,
        operationalState: 'resolved',
        requiresAcknowledgment: false,
        metadataSanitized: {
          provider,
          recoveredAt: nowIso,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Falha não-bloqueante em recordIntegrationRecoverySafe: ${err instanceof Error ? err.message : 'erro_desconhecido'
        }`,
      );
    }
  }

  async getStoreAlertSettings(
    tenantId: string,
    storeId: string,
  ): Promise<StoreOperationalAlertSettings> {
    const { data, error } = await this.db
      .from('store_operational_alert_settings')
      .select(
        'acceptance_delay_minutes, courier_pickup_delay_minutes, preparation_delay_tolerance_minutes, default_preparation_minutes, inventory_alerts_enabled, delay_alerts_enabled, printing_alerts_enabled, margin_alerts_enabled, margin_alert_tolerance_bps, delays_monitoring_started_at, updated_at',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar configurações de alertas da loja.');
    }

    return {
      acceptanceDelayMinutes: Number(data?.acceptance_delay_minutes ?? 2),
      courierPickupDelayMinutes: Number(data?.courier_pickup_delay_minutes ?? 5),
      preparationDelayToleranceMinutes: Number(data?.preparation_delay_tolerance_minutes ?? 5),
      defaultPreparationMinutes: Number(data?.default_preparation_minutes ?? 25),
      inventoryAlertsEnabled: data?.inventory_alerts_enabled !== false,
      delayAlertsEnabled: data?.delay_alerts_enabled !== false,
      printingAlertsEnabled: data?.printing_alerts_enabled !== false,
      marginAlertsEnabled: data?.margin_alerts_enabled === true,
      marginAlertToleranceBps: Number(data?.margin_alert_tolerance_bps ?? 200),
      delaysMonitoringStartedAt: String(data?.delays_monitoring_started_at ?? new Date().toISOString()),
      updatedAt: data?.updated_at ? String(data.updated_at) : null,
    };
  }

  async updateStoreAlertSettings(
    tenantId: string,
    storeId: string,
    userId: string,
    rawBody: unknown,
  ): Promise<StoreOperationalAlertSettings> {
    const parsed = updateStoreOperationalAlertSettingsSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Configurações operacionais de alertas inválidas.',
      );
    }

    const current = await this.getStoreAlertSettings(tenantId, storeId);
    const merged = {
      tenant_id: tenantId,
      store_id: storeId,
      acceptance_delay_minutes:
        parsed.data.acceptanceDelayMinutes ?? current.acceptanceDelayMinutes,
      courier_pickup_delay_minutes:
        parsed.data.courierPickupDelayMinutes ?? current.courierPickupDelayMinutes,
      preparation_delay_tolerance_minutes:
        parsed.data.preparationDelayToleranceMinutes ?? current.preparationDelayToleranceMinutes,
      default_preparation_minutes:
        parsed.data.defaultPreparationMinutes ?? current.defaultPreparationMinutes,
      inventory_alerts_enabled:
        parsed.data.inventoryAlertsEnabled ?? current.inventoryAlertsEnabled,
      delay_alerts_enabled: parsed.data.delayAlertsEnabled ?? current.delayAlertsEnabled,
      printing_alerts_enabled:
        parsed.data.printingAlertsEnabled ?? current.printingAlertsEnabled,
      margin_alerts_enabled:
        parsed.data.marginAlertsEnabled ?? (current.marginAlertsEnabled ?? false),
      margin_alert_tolerance_bps:
        parsed.data.marginAlertToleranceBps ?? (current.marginAlertToleranceBps ?? 200),
      updated_by: userId,
    };

    const { error } = await this.db
      .from('store_operational_alert_settings')
      .upsert(merged, { onConflict: 'tenant_id,store_id' });

    if (error) {
      throw new InternalServerErrorException('Não foi possível salvar configurações de alertas da loja.');
    }

    // Reconcilia imediatamente os alertas da loja após ajuste dos parâmetros
    try {
      await this.db.rpc('evaluate_store_operational_alerts', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_now: new Date().toISOString(),
        p_limit: 200,
      });
    } catch {
      // Falha não-bloqueante: o worker periódico reconciliará no ciclo seguinte
    }

    return this.getStoreAlertSettings(tenantId, storeId);
  }

  async listForUser(
    tenantId: string,
    storeId: string,
    userId: string,
    role: RoleCode,
    rawQuery: unknown,
  ): Promise<OperationalNotificationsFeedResponse> {
    const parsed = listNotificationsQuerySchema.safeParse(rawQuery ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Parâmetros inválidos para listagem de notificações.');
    }
    const query = parsed.data;
    const allowedList = await this.getAllowedEventTypesForActor(tenantId, role);
    const allowedSet = new Set(allowedList);
    const preferences = await this.getPreferences(tenantId, storeId, userId);

    if (allowedList.length === 0) {
      return {
        items: [],
        realtimeEvents: [],
        unreadCount: 0,
        activeActionableCount: 0,
        inboxPendingCount: 0,
        inboxHistoryCount: 0,
        totalMatchingCount: 0,
        preferences,
        serverTime: new Date().toISOString(),
      };
    }

    const view = query.view;
    const filteredEventsByModule =
      query.module && query.module !== 'all'
        ? allowedList.filter((ev) => this.deriveModuleKey(ev) === query.module)
        : allowedList;

    const bellPendingEventTypes = allowedList.filter((ev) => this.deriveDefaultBellPending(ev));
    const historyEventTypes = allowedList.filter((ev) => this.deriveHistoryEligible(ev));

    let scopedEvents = filteredEventsByModule;
    if (view === 'pending') {
      scopedEvents = filteredEventsByModule.filter((ev) => this.deriveDefaultBellPending(ev));
    } else if (view === 'history') {
      scopedEvents = filteredEventsByModule.filter((ev) => this.deriveHistoryEligible(ev));
    }

    const fetchRaw = async (
      eventsFilter: OperationalNotificationEventType[],
      opts: { stateMode: 'all' | 'pending' | 'resolved'; origin?: string; offset: number; limit: number },
    ) => {
      if (eventsFilter.length === 0) {
        return { rows: [] as Record<string, any>[], exactCount: 0 };
      }
      let qBuilder: any = this.db
        .from('operational_notifications')
        .select('*', { count: 'exact' })
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('event_type', eventsFilter);
      if (opts.stateMode === 'pending') {
        qBuilder = qBuilder.neq('operational_state', 'resolved');
      } else if (opts.stateMode === 'resolved') {
        qBuilder = qBuilder.eq('operational_state', 'resolved');
      }
      if (opts.origin && opts.origin !== 'all') {
        qBuilder = qBuilder.eq('origin', opts.origin);
      }
      qBuilder = qBuilder
        .order('occurred_at', { ascending: false })
        .range(opts.offset, opts.offset + opts.limit - 1);

      const res = await qBuilder;
      if (res.error) {
        throw new InternalServerErrorException('Não foi possível consultar notificações operacionais.');
      }
      const rows = (res.data ?? []) as Record<string, any>[];
      const exactCount = typeof res.count === 'number' ? res.count : rows.length;
      return { rows, exactCount };
    };

    const [mainRes, pendingCountRes, historyCountRes, realtimeRes] = await Promise.all([
      fetchRaw(scopedEvents, {
        stateMode: view === 'pending' ? 'pending' : view === 'history' ? 'resolved' : 'all',
        origin: query.origin,
        offset: view ? query.offset : 0,
        limit: view ? query.limit : Math.min(200, Math.max(query.limit * 2, 100)),
      }),
      bellPendingEventTypes.length > 0
        ? this.db
            .from('operational_notifications')
            .select(role === 'driver' ? 'id,event_type,metadata_sanitized' : 'id', {
              count: 'exact',
              head: role !== 'driver',
            })
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('event_type', bellPendingEventTypes)
            .neq('operational_state', 'resolved')
        : Promise.resolve({ data: [], count: 0, error: null } as any),
      historyEventTypes.length > 0
        ? this.db
            .from('operational_notifications')
            .select(role === 'driver' ? 'id,event_type,metadata_sanitized' : 'id', {
              count: 'exact',
              head: role !== 'driver',
            })
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('event_type', historyEventTypes)
            .eq('operational_state', 'resolved')
        : Promise.resolve({ data: [], count: 0, error: null } as any),
      view
        ? fetchRaw(allowedList, { stateMode: 'pending', offset: 0, limit: 35 })
        : Promise.resolve(null),
    ]);

    const nowMs = Date.now();
    const filterVisible = (rawRows: Record<string, any>[], excludeNonBellPending: boolean) =>
      rawRows.filter((row: Record<string, any>) => {
        if (!this.isRowVisibleForActor(row, userId, role, allowedSet)) return false;
        if (
          row.expires_at &&
          row.operational_state === 'resolved' &&
          Date.parse(String(row.expires_at)) <= nowMs
        ) {
          return false;
        }
        if (excludeNonBellPending && row.is_bell_pending === false) return false;
        return true;
      });

    const visibleRows = filterVisible(mainRes.rows, view === 'pending');
    const realtimeRows = realtimeRes ? filterVisible(realtimeRes.rows, false) : visibleRows.filter((r) => r.operational_state !== 'resolved').slice(0, 35);

    const allReadTargetIds = Array.from(
      new Set([...visibleRows, ...realtimeRows].map((r: any) => String(r.id))),
    );
    const readMap = new Map<string, string>();
    if (allReadTargetIds.length > 0) {
      const { data: reads } = await this.db
        .from('operational_notification_reads')
        .select('notification_id,read_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('user_id', userId)
        .in('notification_id', allReadTargetIds);
      for (const read of reads ?? []) {
        readMap.set(String(read.notification_id), String(read.read_at));
      }
    }

    const mappedAll = visibleRows.map((row: Record<string, any>) =>
      this.mapRow(row, readMap.get(String(row.id)) ?? null),
    );
    const realtimeEvents = realtimeRows.map((row: Record<string, any>) =>
      this.mapRow(row, readMap.get(String(row.id)) ?? null),
    );

    let inboxPendingCount = 0;
    if (role === 'driver') {
      inboxPendingCount = ((pendingCountRes.data ?? []) as Record<string, any>[]).filter((r) =>
        this.isRowVisibleForActor(r, userId, role, allowedSet),
      ).length;
    } else {
      inboxPendingCount =
        typeof (pendingCountRes as any).count === 'number'
          ? (pendingCountRes as any).count
          : ((pendingCountRes.data ?? []) as any[]).length;
    }

    let inboxHistoryCount = 0;
    if (role === 'driver') {
      inboxHistoryCount = ((historyCountRes.data ?? []) as Record<string, any>[]).filter((r) =>
        this.isRowVisibleForActor(r, userId, role, allowedSet),
      ).length;
    } else {
      inboxHistoryCount =
        typeof (historyCountRes as any).count === 'number'
          ? (historyCountRes as any).count
          : ((historyCountRes.data ?? []) as any[]).length;
    }

    const unreadCount = mappedAll.filter((n) => !n.isRead).length;
    const activeActionableCount = mappedAll.filter(
      (n) => n.operationalState === 'active' && (n.requiresAcknowledgment || n.priority === 'critical'),
    ).length;

    const sinceMs = query.since ? Date.parse(query.since) : null;
    const filtered = mappedAll.filter((n) => {
      if (query.unreadOnly && n.isRead) return false;
      if (query.activeOnly && n.operationalState !== 'active') return false;
      if (sinceMs && Number.isFinite(sinceMs) && Date.parse(n.occurredAt) < sinceMs) return false;
      return true;
    });

    const items = view ? filtered : filtered.slice(query.offset, query.offset + query.limit);

    return {
      items,
      realtimeEvents,
      unreadCount,
      activeActionableCount,
      inboxPendingCount,
      inboxHistoryCount,
      totalMatchingCount: role === 'driver' ? filtered.length : mainRes.exactCount,
      preferences,
      serverTime: new Date().toISOString(),
    };
  }

  async markAsRead(
    tenantId: string,
    storeId: string,
    userId: string,
    role: RoleCode,
    notificationId: string,
  ): Promise<{ id: string; isRead: true; readAt: string }> {
    const { data: row, error } = await this.db
      .from('operational_notifications')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', notificationId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar a notificação.');
    }
    if (!row) {
      throw new NotFoundException('Notificação não encontrada nesta loja.');
    }

    const allowedSet = new Set(await this.getAllowedEventTypesForActor(tenantId, role));
    if (!this.isRowVisibleForActor(row, userId, role, allowedSet)) {
      throw new ForbiddenException('Seu perfil não tem acesso a esta notificação.');
    }

    const nowIso = new Date().toISOString();
    const { data: existingRead } = await this.db
      .from('operational_notification_reads')
      .select('read_at')
      .eq('notification_id', notificationId)
      .eq('user_id', userId)
      .maybeSingle();

    if (existingRead?.read_at) {
      return { id: notificationId, isRead: true, readAt: String(existingRead.read_at) };
    }

    const { error: insertErr } = await this.db
      .from('operational_notification_reads')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        notification_id: notificationId,
        user_id: userId,
        read_at: nowIso,
      });

    if (insertErr && insertErr.code !== '23505') {
      throw new InternalServerErrorException('Não foi possível marcar a notificação como lida.');
    }

    return { id: notificationId, isRead: true, readAt: nowIso };
  }

  async markAllAsRead(
    tenantId: string,
    storeId: string,
    userId: string,
    role: RoleCode,
  ): Promise<{ markedCount: number }> {
    const feed = await this.listForUser(tenantId, storeId, userId, role, {
      limit: 100,
      unreadOnly: 'true',
    });
    if (feed.items.length === 0) {
      return { markedCount: 0 };
    }

    const nowIso = new Date().toISOString();
    let markedCount = 0;
    for (const item of feed.items) {
      const { error } = await this.db
        .from('operational_notification_reads')
        .insert({
          tenant_id: tenantId,
          store_id: storeId,
          notification_id: item.id,
          user_id: userId,
          read_at: nowIso,
        });
      if (!error || error.code === '23505') {
        markedCount += 1;
      }
    }

    return { markedCount };
  }

  async acknowledge(
    tenantId: string,
    storeId: string,
    userId: string,
    role: RoleCode,
    notificationId: string,
  ): Promise<OperationalNotificationRecord> {
    const { data: row, error } = await this.db
      .from('operational_notifications')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', notificationId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar a notificação.');
    }
    if (!row) {
      throw new NotFoundException('Notificação não encontrada nesta loja.');
    }

    const allowedSet = new Set(await this.getAllowedEventTypesForActor(tenantId, role));
    if (
      !this.isRowVisibleForActor(row, userId, role, allowedSet) ||
      !this.canAcknowledgeEvent(role, row.event_type as OperationalNotificationEventType)
    ) {
      throw new ForbiddenException('Seu perfil não tem permissão para reconhecer este alerta.');
    }

    const readResult = await this.markAsRead(tenantId, storeId, userId, role, notificationId);

    if (row.operational_state === 'resolved' || row.operational_state === 'acknowledged') {
      return this.mapRow(row, readResult.readAt);
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await this.db
      .from('operational_notifications')
      .update({
        operational_state: 'acknowledged',
        acknowledged_at: nowIso,
        acknowledged_by_user_id: userId,
        updated_at: nowIso,
      })
      .eq('id', notificationId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('operational_state', 'active')
      .select('*')
      .maybeSingle();

    if (updErr) {
      throw new InternalServerErrorException('Não foi possível reconhecer a notificação.');
    }

    return this.mapRow(updated ?? row, readResult.readAt);
  }
}

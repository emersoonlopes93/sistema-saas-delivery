import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  assignOrderDriverSchema,
  deliveryStatusTransitionSchema,
  resolveOrderDeliveryOwnership,
  type DeliveriesOverviewResponse,
  type DeliveryAssignmentHistoryItem,
  type DeliveryDriverRef,
  type DeliveryDriverSummary,
  type DeliveryOrderItem,
  type DriverMyOrdersResponse,
  type OrderFulfillmentType,
  type OrderOperationalStatus,
  type RoleCode,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { IntegrationsService } from '../integrations/integrations.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';

const ACTIVE_DELIVERY_STATUSES = ['accepted', 'preparing', 'ready', 'dispatched'] as const;
const AWAITING_ASSIGNMENT_STATUSES = ['accepted', 'preparing', 'ready'] as const;

const STATUS_PRIORITY: Record<string, number> = {
  ready: 0,
  preparing: 1,
  accepted: 2,
  dispatched: 3,
};

@Injectable()
export class DeliveriesService {
  private readonly logger = new Logger(DeliveriesService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    @Optional() private readonly integrations?: IntegrationsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  private parseOrThrow<T>(schema: z.ZodType<T>, raw: unknown, message: string): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const flattened = parsed.error.flatten();
      throw new BadRequestException({
        message,
        errors: flattened.fieldErrors,
        formErrors: flattened.formErrors,
      });
    }
    return parsed.data;
  }

  private async recordAudit(
    tenantId: string,
    userId: string,
    action: string,
    entityId: string,
    oldValues: Record<string, unknown> | null,
    newValues: Record<string, unknown> | null,
  ): Promise<void> {
    const { error } = await this.db.from('audit_logs').insert({
      tenant_id: tenantId,
      user_id: userId,
      action,
      entity_type: 'orders',
      entity_id: entityId,
      old_values: oldValues,
      new_values: newValues,
    });
    if (error) {
      this.logger.error(`Falha ao registrar auditoria ${action} (${tenantId}): ${error.code}`);
    }
  }

  private neighborhoodOnly(address: Record<string, unknown> | null): Record<string, unknown> | null {
    if (!address || typeof address !== 'object') return null;
    const out: Record<string, unknown> = {};
    for (const k of ['neighborhood', 'city']) {
      if (typeof address[k] === 'string') out[k] = address[k];
    }
    return Object.keys(out).length ? out : null;
  }

  private minimizeDriverOrderPii(item: DeliveryOrderItem, runState: string | null): DeliveryOrderItem {
    if (runState === 'offered') {
      return {
        ...item,
        customerName: '',
        customerPhone: '',
        notes: null,
        itemsSummary: [],
        deliveryAddress: this.neighborhoodOnly(item.deliveryAddress),
      };
    }
    if (item.operationalStatus === 'delivered') {
      return {
        ...item,
        customerPhone: '',
        notes: null,
        deliveryAddress: this.neighborhoodOnly(item.deliveryAddress),
      };
    }
    return item;
  }

  private async loadDriverRunStates(
    tenantId: string,
    storeId: string,
    orderIds: string[],
  ): Promise<Map<string, { driverId: string; state: string; assignmentVersion: number }>> {
    const map = new Map<string, { driverId: string; state: string; assignmentVersion: number }>();
    if (!orderIds.length) return map;
    let res: { data: any[] | null; error?: { code?: string; message?: string } | null };
    try {
      res = await this.db
        .from('order_delivery_runs')
        .select('order_id,driver_id,state,assignment_version')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('order_id', orderIds);
    } catch (err: any) {
      const code = String(err?.code ?? '');
      if (code === '42P01' || code === 'PGRST205') {
        return map;
      }
      this.logger.error(`Erro ao consultar order_delivery_runs (${tenantId}): ${code || 'unknown'}`);
      throw new InternalServerErrorException('Não foi possível validar o estado das corridas.');
    }
    if (res.error) {
      const code = String(res.error.code ?? '');
      if (code === '42P01' || code === 'PGRST205') {
        return map;
      }
      this.logger.error(`Erro ao consultar order_delivery_runs (${tenantId}): ${code || 'unknown'}`);
      throw new InternalServerErrorException('Não foi possível validar o estado das corridas.');
    }
    for (const r of res.data || []) {
      map.set(String(r.order_id), {
        driverId: String(r.driver_id),
        state: String(r.state),
        assignmentVersion: Number(r.assignment_version ?? 0),
      });
    }
    return map;
  }

  private mapOrderRow(
    row: Record<string, any>,
    driverMap: Map<string, DeliveryDriverRef>,
  ): DeliveryOrderItem {
    const assignedDriverId = (row.assigned_driver_id as string | null) ?? null;
    const items = Array.isArray(row.order_items) ? row.order_items : [];
    const deliveryOwnership = resolveOrderDeliveryOwnership({
      fulfillment_type: row.fulfillment_type,
      source: row.source,
      external_provider: row.external_provider,
      delivery_ownership: row.delivery_ownership,
      delivery_zone_name: row.delivery_zone_name,
    });
    return {
      id: String(row.id),
      orderNumber: Number(row.order_number),
      customerName: String(row.customer_name || ''),
      customerPhone: String(row.customer_phone || ''),
      fulfillmentType: row.fulfillment_type as OrderFulfillmentType,
      source: (row.source as string | null) ?? null,
      externalProvider: (row.external_provider as string | null) ?? null,
      deliveryOwnership,
      deliveryOwnershipSource: (row.delivery_ownership_source as any) ?? null,
      deliveryZoneName: (row.delivery_zone_name as string | null) ?? null,
      deliveryAddress: (row.delivery_address as Record<string, unknown> | null) ?? null,
      deliveryFeeCents: Number(row.delivery_fee_cents ?? 0),
      totalCents: Number(row.total_cents ?? 0),
      amountToCollectCents:
        row.amount_to_collect_cents !== undefined && row.amount_to_collect_cents !== null
          ? Number(row.amount_to_collect_cents)
          : null,
      collectionResponsibility: (row.collection_responsibility as any) ?? null,
      externalPaymentStatus: (row.external_payment_status as any) ?? null,
      paymentMethod: String(row.payment_method || ''),
      paymentStatus: String(row.payment_status || 'pending'),
      operationalStatus: row.operational_status as OrderOperationalStatus,
      notes: (row.notes as string | null) ?? null,
      assignedDriverId,
      assignedAt: (row.assigned_at as string | null) ?? null,
      assignmentVersion: Number(row.assignment_version ?? 0),
      assignedDriver: assignedDriverId ? (driverMap.get(assignedDriverId) ?? null) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at ?? row.created_at),
      itemsSummary: items.map((item: any) => ({
        quantity: Number(item.quantity ?? 1),
        productName: String(item.product_name || ''),
        variantName: String(item.variant_name || ''),
      })),
    };
  }

  async listAuthorizedDrivers(tenantId: string, storeId: string): Promise<DeliveryDriverSummary[]> {
    const [{ data: tenantMembers, error: tmErr }, { data: storeMembers, error: smErr }, { data: orders, error: ordErr }] =
      await Promise.all([
        this.db
          .from('tenant_memberships')
          .select('user_id, status, profiles!inner(id, full_name, email), roles!inner(code)')
          .eq('tenant_id', tenantId)
          .eq('status', 'active'),
        this.db
          .from('store_memberships')
          .select('user_id, store_id, status')
          .eq('store_id', storeId)
          .eq('status', 'active'),
        this.db
          .from('orders')
          .select('id, operational_status, fulfillment_type, assigned_driver_id')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('fulfillment_type', 'delivery'),
      ]);

    if (tmErr || smErr || ordErr) {
      throw new InternalServerErrorException('Não foi possível consultar entregadores da loja.');
    }

    const storeDriverSet = new Set((storeMembers || []).map((sm: any) => String(sm.user_id)));
    const { data: opProfiles } = await this.db
      .from('driver_operational_profiles')
      .select('user_id,display_name,operational_active')
      .eq('tenant_id', tenantId);
    const opMap = new Map<string, { displayName: string | null; active: boolean }>(
      (opProfiles || []).map((p: any) => [
        String(p.user_id),
        { displayName: (p.display_name as string | null) ?? null, active: p.operational_active !== false },
      ]),
    );
    const authorizedDrivers = (tenantMembers || []).filter((tm: any) => {
      const uid = String(tm.user_id);
      const op = opMap.get(uid);
      return tm.roles?.code === 'driver' && storeDriverSet.has(uid) && (op ? op.active : true);
    });

    const deliveryOrders = orders || [];

    return authorizedDrivers
      .map((tm: any): DeliveryDriverSummary => {
        const userId = String(tm.user_id);
        const op = opMap.get(userId);
        const fullName = op?.displayName || String(tm.profiles?.full_name || '');
        const email = String(tm.profiles?.email || '');
        const assignedOrders = deliveryOrders.filter(
          (o: any) => String(o.assigned_driver_id || '') === userId,
        );
        const readyCount = assignedOrders.filter((o: any) => o.operational_status === 'ready').length;
        const dispatchedCount = assignedOrders.filter(
          (o: any) => o.operational_status === 'dispatched',
        ).length;
        const activeAssignedCount = assignedOrders.filter((o: any) =>
          (ACTIVE_DELIVERY_STATUSES as readonly string[]).includes(String(o.operational_status)),
        ).length;
        const completedCount = assignedOrders.filter(
          (o: any) => o.operational_status === 'delivered',
        ).length;

        return {
          userId,
          fullName,
          email,
          availability: dispatchedCount > 0 ? 'on_delivery' : 'available',
          activeAssignedCount,
          readyCount,
          dispatchedCount,
          completedCount,
        };
      })
      .sort((a, b) => (a.fullName || a.email).localeCompare(b.fullName || b.email));
  }

  async getOverview(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    actorRole: RoleCode,
  ): Promise<DeliveriesOverviewResponse> {
    const isDispatcher = hasPermission(actorRole, Permissions.DELIVERIES_DISPATCH);

    const [allDrivers, { data: rawOrders, error: ordErr }, { data: rawHistory, error: histErr }] =
      await Promise.all([
        this.listAuthorizedDrivers(tenantId, storeId),
        this.db
          .from('orders')
          .select(
            'id,order_number,source,external_provider,delivery_ownership,delivery_ownership_source,amount_to_collect_cents,collection_responsibility,external_payment_status,customer_name,customer_phone,fulfillment_type,delivery_zone_name,delivery_address,delivery_fee_cents,total_cents,payment_method,payment_status,operational_status,notes,assigned_driver_id,assigned_at,assignment_version,created_at,updated_at,order_items(quantity,product_name,variant_name)',
          )
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('fulfillment_type', 'delivery')
          .order('created_at', { ascending: false }),
        this.db
          .from('order_driver_assignments')
          .select(
            'id,order_id,previous_driver_id,driver_id,assigned_by_user_id,order_status,assignment_version,reason,created_at',
          )
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .order('created_at', { ascending: false }),
      ]);

    if (ordErr || histErr) {
      throw new InternalServerErrorException('Não foi possível carregar o painel de entregas.');
    }

    const ordersList = rawOrders || [];
    const historyList = rawHistory || [];

    const profileIds = new Set<string>();
    for (const d of allDrivers) profileIds.add(d.userId);
    for (const o of ordersList) {
      if (o.assigned_driver_id) profileIds.add(String(o.assigned_driver_id));
    }
    for (const h of historyList) {
      if (h.driver_id) profileIds.add(String(h.driver_id));
      if (h.previous_driver_id) profileIds.add(String(h.previous_driver_id));
      if (h.assigned_by_user_id) profileIds.add(String(h.assigned_by_user_id));
    }

    const profileMap = new Map<string, DeliveryDriverRef>();
    for (const d of allDrivers) {
      profileMap.set(d.userId, { userId: d.userId, fullName: d.fullName, email: d.email });
    }

    if (profileIds.size > 0) {
      const { data: profiles } = await this.db
        .from('profiles')
        .select('id,full_name,email')
        .in('id', Array.from(profileIds));
      for (const p of profiles || []) {
        profileMap.set(String(p.id), {
          userId: String(p.id),
          fullName: String(p.full_name || ''),
          email: String(p.email || ''),
        });
      }
    }

    const orderNumberById = new Map<string, number>();
    for (const o of ordersList) {
      orderNumberById.set(String(o.id), Number(o.order_number));
    }

    const mappedOrders = ordersList.map((row: any) => this.mapOrderRow(row, profileMap));
    // Escopo do entregador: apenas as próprias corridas de logística própria (sem fila de terceiros).

    const awaitingAssignment = isDispatcher
      ? mappedOrders
          .filter(
            (o) =>
              !o.assignedDriverId &&
              o.deliveryOwnership === 'merchant' &&
              (AWAITING_ASSIGNMENT_STATUSES as readonly string[]).includes(o.operationalStatus),
          )
          .sort((a, b) => {
            const pA = STATUS_PRIORITY[a.operationalStatus] ?? 99;
            const pB = STATUS_PRIORITY[b.operationalStatus] ?? 99;
            if (pA !== pB) return pA - pB;
            return a.createdAt.localeCompare(b.createdAt);
          })
      : [];

    const unknownOwnershipDeliveries = isDispatcher
      ? mappedOrders.filter(
          (o) =>
            !o.assignedDriverId &&
            o.deliveryOwnership === 'unknown' &&
            o.operationalStatus !== 'delivered' &&
            o.operationalStatus !== 'canceled',
        )
      : [];

    const rawActiveDeliveries = mappedOrders.filter(
      (o) =>
        o.assignedDriverId !== null &&
        (isDispatcher || (o.assignedDriverId === actorUserId && o.deliveryOwnership === 'merchant')) &&
        (ACTIVE_DELIVERY_STATUSES as readonly string[]).includes(o.operationalStatus),
    );

    const rawCompletedDeliveries = mappedOrders
      .filter(
        (o) =>
          o.assignedDriverId !== null &&
          (isDispatcher || (o.assignedDriverId === actorUserId && o.deliveryOwnership === 'merchant')) &&
          o.operationalStatus === 'delivered',
      )
      .slice(0, 20);

    let activeDeliveries = rawActiveDeliveries;
    let completedDeliveries = rawCompletedDeliveries;
    if (!isDispatcher) {
      const runMap = await this.loadDriverRunStates(
        tenantId,
        storeId,
        rawActiveDeliveries.map((o) => o.id),
      );
      activeDeliveries = rawActiveDeliveries
        .filter((o) => {
          const r = runMap.get(o.id);
          if (!r) return true; // Pedido legado sem order_delivery_runs
          if (r.driverId !== actorUserId || r.assignmentVersion !== o.assignmentVersion) return false;
          return r.state !== 'rejected' && r.state !== 'invalidated';
        })
        .map((o) => {
          const r = runMap.get(o.id);
          const state =
            !r
              ? null
              : r.driverId === actorUserId && r.assignmentVersion === o.assignmentVersion
                ? r.state
                : 'offered';
          return this.minimizeDriverOrderPii(o, state);
        });
      completedDeliveries = rawCompletedDeliveries.map((o) => this.minimizeDriverOrderPii(o, 'delivered'));
    }

    const visibleHistory = (
      isDispatcher
        ? historyList
        : historyList.filter((h: any) => String(h.driver_id) === actorUserId)
    )
      .slice(0, 30)
      .map((h: any): DeliveryAssignmentHistoryItem => {
        const driverRef = profileMap.get(String(h.driver_id));
        const prevRef = h.previous_driver_id
          ? profileMap.get(String(h.previous_driver_id))
          : null;
        const actorRef = profileMap.get(String(h.assigned_by_user_id));
        return {
          id: String(h.id),
          orderId: String(h.order_id),
          orderNumber: orderNumberById.get(String(h.order_id)) ?? null,
          driverId: String(h.driver_id),
          driverName: driverRef?.fullName || driverRef?.email || '',
          driverEmail: isDispatcher ? driverRef?.email || '' : '',
          previousDriverId: (h.previous_driver_id as string | null) ?? null,
          previousDriverName: isDispatcher && prevRef ? prevRef.fullName || prevRef.email : null,
          assignedByUserId: String(h.assigned_by_user_id),
          assignedByName: isDispatcher ? actorRef?.fullName || actorRef?.email || '' : '',
          orderStatus: String(h.order_status),
          assignmentVersion: Number(h.assignment_version ?? 1),
          reason: (h.reason as string | null) ?? null,
          createdAt: String(h.created_at),
        };
      });

    return {
      scope: isDispatcher ? 'dispatcher' : 'driver',
      drivers: isDispatcher
        ? allDrivers
        : allDrivers.filter((d) => d.userId === actorUserId),
      awaitingAssignment,
      unknownOwnershipDeliveries,
      activeDeliveries,
      completedDeliveries,
      assignmentHistory: visibleHistory,
    };
  }

  async getMyOrders(
    tenantId: string,
    storeId: string,
    driverUserId: string,
  ): Promise<DriverMyOrdersResponse> {
    const { data: rawOrders, error } = await this.db
      .from('orders')
      .select(
        'id,order_number,source,external_provider,delivery_ownership,delivery_ownership_source,amount_to_collect_cents,collection_responsibility,external_payment_status,customer_name,customer_phone,fulfillment_type,delivery_zone_name,delivery_address,delivery_fee_cents,total_cents,payment_method,payment_status,operational_status,notes,assigned_driver_id,assigned_at,assignment_version,created_at,updated_at,order_items(quantity,product_name,variant_name)',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('fulfillment_type', 'delivery')
      .eq('assigned_driver_id', driverUserId)
      .order('created_at', { ascending: false });

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar suas entregas.');
    }

    const { data: profile } = await this.db
      .from('profiles')
      .select('id,full_name,email')
      .eq('id', driverUserId)
      .maybeSingle();

    const driverMap = new Map<string, DeliveryDriverRef>();
    if (profile) {
      driverMap.set(driverUserId, {
        userId: String(profile.id),
        fullName: String(profile.full_name || ''),
        email: String(profile.email || ''),
      });
    }

    // Somente logística própria confirmada entra na lista do entregador (marketplace/unknown nunca).
    const mapped = (rawOrders || [])
      .map((row: any) => this.mapOrderRow(row, driverMap))
      .filter((o) => o.deliveryOwnership === 'merchant');

    const runMap = await this.loadDriverRunStates(
      tenantId,
      storeId,
      mapped
        .filter((o) => (ACTIVE_DELIVERY_STATUSES as readonly string[]).includes(o.operationalStatus))
        .map((o) => o.id),
    );

    return {
      driverId: driverUserId,
      active: mapped
        .filter((o) => (ACTIVE_DELIVERY_STATUSES as readonly string[]).includes(o.operationalStatus))
        .filter((o) => {
          const r = runMap.get(o.id);
          if (!r) return true; // Pedido legado sem order_delivery_runs
          if (r.driverId !== driverUserId || r.assignmentVersion !== o.assignmentVersion) return false;
          return r.state !== 'rejected' && r.state !== 'invalidated';
        })
        .map((o) => {
          const r = runMap.get(o.id);
          const state =
            !r
              ? null
              : r.driverId === driverUserId && r.assignmentVersion === o.assignmentVersion
                ? r.state
                : 'offered';
          return this.minimizeDriverOrderPii(o, state);
        }),
      completed: mapped
        .filter((o) => o.operationalStatus === 'delivered')
        .slice(0, 20)
        .map((o) => this.minimizeDriverOrderPii(o, 'delivered')),
    };
  }

  async getDeliveryOrderDetail(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorUserId: string,
    actorRole: RoleCode,
  ) {
    const isDispatcher = hasPermission(actorRole, Permissions.DELIVERIES_DISPATCH);
    const { data: rawOrder, error } = await this.db
      .from('orders')
      .select(
        'id,order_number,source,external_provider,delivery_ownership,delivery_ownership_source,amount_to_collect_cents,collection_responsibility,external_payment_status,customer_name,customer_phone,fulfillment_type,delivery_zone_name,delivery_address,delivery_fee_cents,total_cents,payment_method,payment_status,operational_status,notes,assigned_driver_id,assigned_at,assignment_version,created_at,updated_at,order_items(quantity,product_name,variant_name)',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', orderId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar a entrega.');
    }
    if (!rawOrder) {
      throw new NotFoundException('Pedido não encontrado nesta loja.');
    }
    if (!isDispatcher && String(rawOrder.assigned_driver_id || '') !== actorUserId) {
      throw new ForbiddenException('Você só pode acessar pedidos atribuídos ao seu perfil.');
    }
    if (
      !isDispatcher &&
      resolveOrderDeliveryOwnership({
        fulfillment_type: rawOrder.fulfillment_type,
        source: rawOrder.source,
        external_provider: rawOrder.external_provider,
        delivery_ownership: rawOrder.delivery_ownership,
        delivery_zone_name: rawOrder.delivery_zone_name,
      }) !== 'merchant'
    ) {
      throw new ForbiddenException('Você só pode acessar pedidos atribuídos ao seu perfil.');
    }

    const { data: rawHistory } = await this.db
      .from('order_driver_assignments')
      .select(
        'id,order_id,previous_driver_id,driver_id,assigned_by_user_id,order_status,assignment_version,reason,created_at',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('order_id', orderId)
      .order('assignment_version', { ascending: false });

    const historyRows = (rawHistory || []).filter(
      (h: any) => isDispatcher || String(h.driver_id) === actorUserId,
    );
    const profileIds = new Set<string>();
    if (rawOrder.assigned_driver_id) profileIds.add(String(rawOrder.assigned_driver_id));
    for (const h of historyRows) {
      if (h.driver_id) profileIds.add(String(h.driver_id));
      if (h.previous_driver_id) profileIds.add(String(h.previous_driver_id));
      if (h.assigned_by_user_id) profileIds.add(String(h.assigned_by_user_id));
    }

    const profileMap = new Map<string, DeliveryDriverRef>();
    if (profileIds.size > 0) {
      const { data: profiles } = await this.db
        .from('profiles')
        .select('id,full_name,email')
        .in('id', Array.from(profileIds));
      for (const p of profiles || []) {
        profileMap.set(String(p.id), {
          userId: String(p.id),
          fullName: String(p.full_name || ''),
          email: String(p.email || ''),
        });
      }
    }

    let mappedOrder = this.mapOrderRow(rawOrder, profileMap);
    if (!isDispatcher) {
      const runMap = await this.loadDriverRunStates(tenantId, storeId, [mappedOrder.id]);
      const r = runMap.get(mappedOrder.id);
      const state =
        !r
          ? null
          : r.driverId === actorUserId && r.assignmentVersion === mappedOrder.assignmentVersion
            ? r.state
            : 'offered';
      mappedOrder = this.minimizeDriverOrderPii(mappedOrder, state);
    }

    return {
      order: mappedOrder,
      assignments: historyRows.map((h: any): DeliveryAssignmentHistoryItem => {
        const driverRef = profileMap.get(String(h.driver_id));
        const prevRef = h.previous_driver_id
          ? profileMap.get(String(h.previous_driver_id))
          : null;
        const actorRef = profileMap.get(String(h.assigned_by_user_id));
        return {
          id: String(h.id),
          orderId: String(h.order_id),
          orderNumber: Number(rawOrder.order_number),
          driverId: String(h.driver_id),
          driverName: driverRef?.fullName || driverRef?.email || '',
          driverEmail: isDispatcher ? driverRef?.email || '' : '',
          previousDriverId: (h.previous_driver_id as string | null) ?? null,
          previousDriverName: isDispatcher && prevRef ? prevRef.fullName || prevRef.email : null,
          assignedByUserId: String(h.assigned_by_user_id),
          assignedByName: isDispatcher ? actorRef?.fullName || actorRef?.email || '' : '',
          orderStatus: String(h.order_status),
          assignmentVersion: Number(h.assignment_version ?? 1),
          reason: (h.reason as string | null) ?? null,
          createdAt: String(h.created_at),
        };
      }),
    };
  }

  async assignDriver(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorUserId: string,
    rawInput: unknown,
  ) {
    const input = this.parseOrThrow(
      assignOrderDriverSchema,
      rawInput,
      'Dados de atribuição de entregador inválidos.',
    );

    const { data: orderMeta } = await this.db
      .from('orders')
      .select('id,fulfillment_type,source,external_provider,delivery_ownership,delivery_zone_name')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', orderId)
      .maybeSingle();

    if (orderMeta) {
      const ownership = resolveOrderDeliveryOwnership({
        fulfillment_type: orderMeta.fulfillment_type,
        source: orderMeta.source,
        external_provider: orderMeta.external_provider,
        delivery_ownership: orderMeta.delivery_ownership,
        delivery_zone_name: orderMeta.delivery_zone_name,
      });
      if (ownership === 'marketplace') {
        throw new BadRequestException(
          'Pedidos com entrega gerida pelo marketplace não utilizam entregador próprio da loja.',
        );
      }
      if (ownership === 'unknown') {
        throw new BadRequestException(
          'Responsabilidade logística não identificada neste pedido. Confirme se a entrega é própria da loja antes de atribuir um entregador.',
        );
      }
    }

    const { data, error } = await this.db.rpc('assign_order_driver', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_driver_id: input.driverId,
      p_actor_id: actorUserId,
      p_expected_version: input.expectedAssignmentVersion,
      p_reason: input.reason ?? null,
    });

    if (error || !data) {
      this.logger.error(`Erro ao atribuir entregador ao pedido ${orderId}: ${error?.code ?? 'empty'}`);
      throw new InternalServerErrorException('Não foi possível atribuir o entregador ao pedido.');
    }

    const result = data as Record<string, any>;
    if (!result.assigned) {
      switch (result.reason) {
        case 'order_not_found':
          throw new NotFoundException('Pedido não encontrado nesta loja.');
        case 'pickup_not_allowed':
          throw new BadRequestException('Pedidos de retirada não permitem atribuição de entregador.');
        case 'invalid_order_status':
          throw new ConflictException(
            'Apenas pedidos de entrega ativos (confirmados, em preparo, prontos ou em rota) permitem atribuir entregador.',
          );
        case 'driver_not_authorized':
          throw new ForbiddenException(
            'O entregador selecionado não pertence ou não está ativo nesta loja.',
          );
        case 'version_conflict':
          throw new ConflictException(
            'A atribuição deste pedido foi alterada por outro operador. Atualize a tela e tente novamente.',
          );
        case 'not_own_delivery':
          throw new BadRequestException(
            'Somente pedidos com entrega própria da loja (responsabilidade confirmada) permitem atribuir entregador.',
          );
        case 'same_driver':
          throw new ConflictException('Este pedido já está atribuído a este entregador.');
        default:
          throw new BadRequestException('Não foi possível atribuir o entregador.');
      }
    }

    await this.recordAudit(
      tenantId,
      actorUserId,
      result.isReassignment ? 'ORDER_DRIVER_REASSIGNED' : 'ORDER_DRIVER_ASSIGNED',
      orderId,
      result.previousDriverId ? { driverId: result.previousDriverId } : null,
      {
        driverId: result.driverId,
        assignmentVersion: result.assignmentVersion,
        orderStatus: result.operationalStatus,
        ...(input.reason ? { reason: input.reason } : {}),
      },
    );

    if (this.notifications) {
      await this.notifications.emitDriverDeliveryNotificationSafe({
        tenantId,
        storeId,
        orderId: String(result.orderId),
        orderNumber: Number(result.orderNumber),
        driverId: String(result.driverId),
        assignmentVersion: Number(result.assignmentVersion),
        kind: 'assigned',
      });
      if (result.isReassignment && result.previousDriverId) {
        await this.notifications.emitDriverDeliveryNotificationSafe({
          tenantId,
          storeId,
          orderId: String(result.orderId),
          orderNumber: Number(result.orderNumber),
          driverId: String(result.previousDriverId),
          assignmentVersion: Number(result.assignmentVersion),
          kind: 'unassigned',
        });
      }
    }

    return {
      assignmentId: result.assignmentId,
      orderId: result.orderId,
      orderNumber: result.orderNumber,
      previousDriverId: result.previousDriverId ?? null,
      driverId: result.driverId,
      driverName: result.driverName || '',
      driverEmail: result.driverEmail || '',
      assignmentVersion: result.assignmentVersion,
      assignedAt: result.assignedAt,
      isReassignment: Boolean(result.isReassignment),
      operationalStatus: result.operationalStatus,
    };
  }

  async transitionDeliveryStatus(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorUserId: string,
    actorRole: RoleCode,
    rawInput: unknown,
  ) {
    const canDispatch = hasPermission(actorRole, Permissions.DELIVERIES_DISPATCH);
    const canComplete = hasPermission(actorRole, Permissions.DELIVERIES_COMPLETE);
    if (!canDispatch && !canComplete) {
      throw new ForbiddenException('Sem permissão para atualizar o andamento da entrega.');
    }

    const input = this.parseOrThrow(
      deliveryStatusTransitionSchema,
      rawInput,
      'Transição de entrega inválida.',
    );

    if (!canDispatch) {
      const runMap = await this.loadDriverRunStates(tenantId, storeId, [orderId]);
      const run = runMap.get(orderId);
      if (run) {
        const { data: orderVerRow, error: orderVerError } = await this.db
          .from('orders')
          .select('assignment_version')
          .eq('id', orderId)
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .maybeSingle();
        if (orderVerError) {
          throw new InternalServerErrorException('Não foi possível validar a versão da atribuição.');
        }
        const versionMismatch =
          orderVerRow && Number(orderVerRow.assignment_version ?? 0) !== run.assignmentVersion;
        if (
          run.driverId !== actorUserId ||
          versionMismatch ||
          ['offered', 'rejected', 'invalidated'].includes(run.state)
        ) {
          throw new ConflictException(
            'Aceite a corrida no aplicativo do entregador antes de atualizar a entrega.',
          );
        }
      }
    }

    const { data, error } = await this.db.rpc('transition_delivery_order_status', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_expected_status: input.expectedStatus,
      p_next_status: input.nextStatus,
      p_actor_id: actorUserId,
      p_require_assigned_driver: !canDispatch,
      p_reason: input.reason ?? null,
    });

    if (error || !data) {
      this.logger.error(
        `Erro ao avançar entrega do pedido ${orderId}: ${error?.code ?? 'empty'}`,
      );
      throw new InternalServerErrorException('Não foi possível atualizar o status da entrega.');
    }

    const result = data as Record<string, any>;
    if (!result.transitioned) {
      switch (result.reason) {
        case 'order_not_found':
          throw new NotFoundException('Pedido não encontrado nesta loja.');
        case 'pickup_not_allowed':
          throw new BadRequestException('Pedidos de retirada não utilizam o fluxo de entregadores.');
        case 'driver_not_assigned':
          throw new BadRequestException(
            'Atribua um entregador ao pedido antes de iniciar ou concluir a entrega.',
          );
        case 'not_assigned_driver':
          throw new ForbiddenException(
            'Apenas o entregador atribuído ao pedido pode atualizar esta entrega.',
          );
        case 'driver_revoked':
          throw new ForbiddenException(
            'O entregador atribuído não possui mais acesso ativo a esta loja.',
          );
        case 'stale_order_status':
          throw new ConflictException(
            'O status da entrega foi atualizado por outro operador. Atualize a tela.',
          );
        case 'not_own_delivery':
          throw new BadRequestException('Esta entrega não é de logística própria da loja.');
        case 'invalid_delivery_transition':
        default:
          throw new BadRequestException('Transição de entrega não permitida.');
      }
    }

    await this.emitTransitionEffects({
      tenantId,
      storeId,
      orderId,
      actorUserId,
      nextStatus: input.nextStatus,
      reason: input.reason,
      result,
    });

    return {
      id: result.id,
      orderNumber: result.orderNumber,
      previousStatus: result.previousStatus,
      operationalStatus: result.operationalStatus,
      assignedDriverId: result.assignedDriverId,
      updatedAt: result.updatedAt,
    };
  }

  /** Efeitos colaterais canônicos de dispatched/delivered (auditoria, sync externa, notificações). Reutilizado pelo app do entregador. */
  async emitTransitionEffects(params: {
    tenantId: string;
    storeId: string;
    orderId: string;
    actorUserId: string;
    nextStatus: 'dispatched' | 'delivered';
    reason?: string | undefined;
    result: Record<string, any>;
  }): Promise<void> {
    const { tenantId, storeId, orderId, actorUserId } = params;
    const input = { nextStatus: params.nextStatus, reason: params.reason };
    const result = params.result;
    await this.recordAudit(
      tenantId,
      actorUserId,
      input.nextStatus === 'dispatched' ? 'DELIVERY_DISPATCHED' : 'DELIVERY_COMPLETED',
      orderId,
      { operationalStatus: result.previousStatus },
      {
        operationalStatus: result.operationalStatus,
        assignedDriverId: result.assignedDriverId,
      },
    );

    if (this.integrations) {
      await this.integrations
        .enqueueOutboundOrderStatusSync(
          tenantId,
          storeId,
          orderId,
          input.nextStatus,
          input.reason,
        )
        .catch(() => undefined);
    }

    if (this.notifications) {
      try {
        const { data: orderMeta } = await this.db
          .from('orders')
          .select('source,external_provider,fulfillment_type,delivery_ownership')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('id', orderId)
          .maybeSingle();
        const origin =
          orderMeta?.source === '99food' || orderMeta?.external_provider === '99food'
            ? '99food'
            : orderMeta?.source === 'ifood' || orderMeta?.external_provider === 'ifood'
              ? 'ifood'
              : orderMeta?.source === 'pos'
                ? 'pos'
                : 'storefront';
        await this.notifications.syncOrderStatusTransitionSafe({
          tenantId,
          storeId,
          orderId: String(result.id),
          orderNumber: Number(result.orderNumber),
          origin,
          fulfillmentType: orderMeta?.fulfillment_type === 'pickup' ? 'pickup' : 'delivery',
          previousStatus: result.previousStatus,
          nextStatus: result.operationalStatus,
          provider: orderMeta?.external_provider ?? null,
          deliveryOwnership: orderMeta?.delivery_ownership ?? null,
          assignedDriverId: result.assignedDriverId ?? null,
        });
      } catch {
        // Notificação não bloqueia a operação de entrega
      }
    }
  }

  async reportOwnCourierArrival(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorUserId: string,
    actorRole: RoleCode,
  ) {
    const canDispatch = hasPermission(actorRole, Permissions.DELIVERIES_DISPATCH);
    const canComplete = hasPermission(actorRole, Permissions.DELIVERIES_COMPLETE);
    if (!canDispatch && !canComplete) {
      throw new ForbiddenException('Sem permissão para sinalizar chegada do entregador na loja.');
    }

    const { data: order, error } = await this.db
      .from('orders')
      .select(
        'id,order_number,source,external_provider,fulfillment_type,delivery_ownership,delivery_zone_name,operational_status,assigned_driver_id',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', orderId)
      .maybeSingle();

    if (error || !order) {
      throw new NotFoundException('Pedido não encontrado nesta loja.');
    }
    if (order.fulfillment_type !== 'delivery') {
      throw new BadRequestException('Apenas pedidos de entrega permitem sinalizar chegada de entregador.');
    }
    if (!canDispatch && String(order.assigned_driver_id ?? '') !== actorUserId) {
      throw new ForbiddenException(
        'Apenas o entregador atribuído ao pedido ou um operador autorizado pode sinalizar chegada à loja.',
      );
    }

    const ownership = resolveOrderDeliveryOwnership({
      fulfillment_type: order.fulfillment_type,
      source: order.source,
      external_provider: order.external_provider,
      delivery_ownership: order.delivery_ownership,
      delivery_zone_name: order.delivery_zone_name,
    });
    if (ownership !== 'merchant') {
      throw new BadRequestException(
        'A sinalização manual de chegada é permitida apenas para pedidos com entrega própria da loja.',
      );
    }

    const origin =
      order.source === '99food' || order.external_provider === '99food'
        ? '99food'
        : order.source === 'ifood' || order.external_provider === 'ifood'
          ? 'ifood'
          : order.source === 'pos'
            ? 'pos'
            : 'storefront';

    const result = await this.notifications?.emitOwnCourierArrivalSafe({
      tenantId,
      storeId,
      orderId: String(order.id),
      orderNumber: Number(order.order_number),
      origin,
      deliveryOwnership: ownership,
      operationalStatus: String(order.operational_status),
      driverId: order.assigned_driver_id ?? null,
    });

    await this.recordAudit(
      tenantId,
      actorUserId,
      'OWN_COURIER_ARRIVAL_SIGNALED',
      orderId,
      null,
      {
        emitted: Boolean(result?.emitted),
        reason: result?.reason ?? null,
      },
    );

    return {
      orderId: String(order.id),
      orderNumber: Number(order.order_number),
      emitted: Boolean(result?.emitted),
      notificationId: result?.notificationId ?? null,
      reason: result?.reason ?? null,
    };
  }
}


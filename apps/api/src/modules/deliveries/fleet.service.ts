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
  DELIVERY_BATCH_MAX_ORDERS,
  DRIVER_LOCATION_TTL_SECONDS,
  DRIVER_PRESENCE_TTL_SECONDS,
  batchAssignOrdersSchema,
  resequenceStopsSchema,
  resolveDeliveryExceptionSchema,
  type DeliveryExceptionKind,
  type DeliveryRunState,
  type DriverPresenceStatus,
  type FleetDriverItem,
  type FleetOverviewResponse,
  type FleetRunItem,
  type DeliveryRouteSnapshot,
  type FleetStoreOrigin,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { DeliveryAreasService } from '../delivery-areas/delivery-areas.service.js';
import { DeliveriesService } from './deliveries.service.js';
import { DeliveryRoutingProvider, extractLatLngFromObject, parseEwktPoint } from './routing.provider.js';

const ACTIVE_RUN_STATES = ['offered', 'accepted', 'picked_up', 'en_route', 'at_destination', 'exception'];
const LOCATION_STALE_AFTER_SECONDS = 60;

const BATCH_REASON_LABELS: Record<string, string> = {
  order_not_found: 'Pedido não encontrado nesta loja.',
  pickup_not_allowed: 'Pedido de retirada não usa entregador.',
  not_own_delivery: 'Entrega não é de logística própria confirmada.',
  invalid_order_status: 'Pedido não está em um status que permita atribuição.',
  driver_not_authorized: 'Entregador sem vínculo ativo nesta loja.',
  version_conflict: 'Atribuição alterada por outro operador. Atualize a tela.',
  same_driver: 'Pedido já atribuído a este entregador.',
};

@Injectable()
export class FleetService {
  private readonly logger = new Logger(FleetService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly deliveries: DeliveriesService,
    private readonly deliveryAreas: DeliveryAreasService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly routing?: DeliveryRoutingProvider,
  ) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  private parse<T>(schema: z.ZodType<T>, raw: unknown, message: string): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const flat = parsed.error.flatten();
      throw new BadRequestException({ message, errors: flat.fieldErrors, formErrors: flat.formErrors });
    }
    return parsed.data;
  }

  private async audit(
    tenantId: string,
    userId: string,
    action: string,
    entityId: string,
    newValues: Record<string, unknown>,
  ) {
    const { error } = await this.db.from('audit_logs').insert({
      tenant_id: tenantId,
      user_id: userId,
      action,
      entity_type: 'orders',
      entity_id: entityId,
      old_values: null,
      new_values: newValues,
    });
    if (error) this.logger.error(`auditoria ${action} falhou: ${error.code}`);
  }

  private async storeOrigin(tenantId: string, storeId: string): Promise<FleetStoreOrigin | null> {
    // Resolve the configured store address through the same scoped, cached
    // service used by delivery-area settings. Never use customer/device GPS
    // as the store origin or modify the store's saved address.
    try {
      const origin = await this.deliveryAreas.getStoreOrigin({ tenantId, storeId });
      if (origin.status === 'resolved' && origin.coordinates && origin.storeName) {
        const point = extractLatLngFromObject(origin.coordinates);
        if (point) return {
          ...point,
          storeName: origin.storeName,
          source: origin.source === 'geocoding' ? 'geocoding' : 'store_address',
        };
      }
      if (!origin.storeName) return null;
      const areas = await this.db.from('delivery_areas').select('center::text')
        .eq('tenant_id', tenantId).eq('store_id', storeId).eq('active', true).limit(10);
      const point = (areas.data ?? [])
        .map((a: any) => parseEwktPoint(a.center))
        .find(p => p && (p.latitude !== 0 || p.longitude !== 0));
      return !areas.error && point
        ? { ...point, storeName: origin.storeName, source: 'delivery_area' }
        : null;
    } catch {
      // The map origin is ancillary; a failed lookup must not take down
      // the fleet, GPS feed, or the operational list.
      return null;
    }
  }

  async route(tenantId: string, storeId: string, driverId: string): Promise<DeliveryRouteSnapshot> {
    const unavailable: DeliveryRouteSnapshot = { available: false, quality: 'unavailable', provider: null, distanceMeters: null, durationSeconds: null, geometry: [] };
    const fleet = await this.overview(tenantId, storeId);
    const driver = fleet.drivers.find(d => d.userId === driverId);
    if (!driver) throw new NotFoundException('Entregador não encontrado nesta loja.');
    const run = fleet.runs.find(r => r.driverId === driverId && r.isCurrentStop);
    if (!run || !driver.location || driver.location.stale || driver.location.orderId !== run.orderId || !this.routing) return unavailable;
    const { data, error } = await this.db.from('orders').select('delivery_address,assigned_driver_id,assignment_version,operational_status').eq('tenant_id', tenantId).eq('store_id', storeId).eq('id', run.orderId).maybeSingle();
    if (error || !data || data.assigned_driver_id !== driverId || data.assignment_version !== run.assignmentVersion || data.operational_status !== 'dispatched') return unavailable;
    return this.routing.getRoadRoute(storeId, driver.location, extractLatLngFromObject(data.delivery_address));
  }

  async overview(tenantId: string, storeId: string): Promise<FleetOverviewResponse> {
    const now = Date.now();
    const [drivers, sessionsRes, runsRes, locRes, rejRes, storeOrigin] = await Promise.all([
      this.deliveries.listAuthorizedDrivers(tenantId, storeId),
      this.db
        .from('driver_operational_sessions')
        .select('driver_id,status,last_heartbeat_at,gps_consent_at,returned_to_store_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .neq('status', 'ended'),
      this.db
        .from('order_delivery_runs')
        .select(
          'order_id,driver_id,assignment_version,state,stop_sequence,offered_at,exception_kind,exception_reason,exception_at,closed_reason',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('state', ACTIVE_RUN_STATES)
        .order('stop_sequence', { ascending: true })
        .limit(500),
      this.db
        .from('driver_last_locations')
        .select('driver_id,order_id,latitude,longitude,accuracy_m,captured_at,expires_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gt('expires_at', new Date(now).toISOString()),
      this.db
        .from('delivery_run_events')
        .select('order_id,driver_id,reason,created_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('event_type', 'rejected')
        .gte('created_at', new Date(now - 24 * 3600 * 1000).toISOString())
        .order('created_at', { ascending: false })
        .limit(20),
      this.storeOrigin(tenantId, storeId),
    ]);
    if (sessionsRes.error || runsRes.error || locRes.error || rejRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar a frota.');
    }

    const sessionByDriver = new Map<string, any>((sessionsRes.data || []).map((s: any) => [String(s.driver_id), s]));
    const runs = (runsRes.data || []) as any[];
    const locByDriver = new Map<string, any>((locRes.data || []).map((l: any) => [String(l.driver_id), l]));

    // parada corrente por entregador: primeira em en_route/at_destination
    const currentByDriver = new Map<string, string>();
    for (const r of runs) {
      if ((r.state === 'en_route' || r.state === 'at_destination') && !currentByDriver.has(String(r.driver_id))) {
        currentByDriver.set(String(r.driver_id), String(r.order_id));
      }
    }

    const items: FleetDriverItem[] = drivers.map((d) => {
      const session = sessionByDriver.get(d.userId);
      const own = runs.filter((r) => String(r.driver_id) === d.userId);
      const inRoute = own.filter((r) => r.state === 'en_route' || r.state === 'at_destination').length;
      const fresh = session
        ? now - new Date(String(session.last_heartbeat_at)).getTime() <= DRIVER_PRESENCE_TTL_SECONDS * 1000
        : false;
      let presence: DriverPresenceStatus = 'offline';
      if (session?.status === 'paused') presence = 'paused';
      else if (session?.status === 'online') presence = !fresh ? 'no_signal' : inRoute > 0 ? 'on_route' : 'available';
      const loc = fresh && session?.status === 'online' && session?.gps_consent_at ? locByDriver.get(d.userId) : undefined;
      const hasActive = own.length > 0;
      return {
        userId: d.userId,
        fullName: d.fullName || 'Entregador',
        presence,
        lastContactAt: session ? String(session.last_heartbeat_at) : null,
        returnedToStoreAt: (session?.returned_to_store_at as string | null) ?? null,
        gpsConsent: Boolean(session?.gps_consent_at),
        location: loc
          ? {
              latitude: Number(loc.latitude),
              longitude: Number(loc.longitude),
              accuracyM: Number(loc.accuracy_m),
              capturedAt: String(loc.captured_at),
              expiresAt: String(loc.expires_at),
              stale: now - new Date(String(loc.captured_at)).getTime() > LOCATION_STALE_AFTER_SECONDS * 1000,
              orderId: loc.order_id ? String(loc.order_id) : null,
              trackingMode: loc.order_id ? 'en_route' : 'idle',
            }
          : null,
        activeRuns: own.length,
        pendingOffers: own.filter((r) => r.state === 'offered').length,
        inRouteRuns: inRoute,
        exceptionRuns: own.filter((r) => r.state === 'exception').length,
        offlineWithActiveRuns: hasActive && (presence === 'offline' || presence === 'no_signal' || presence === 'paused'),
      };
    });

    const runItems: FleetRunItem[] = runs.map((r) => ({
      orderId: String(r.order_id),
      orderNumber: 0,
      driverId: String(r.driver_id),
      assignmentVersion: Number(r.assignment_version),
      runState: r.state as DeliveryRunState,
      stopSequence: Number(r.stop_sequence),
      isCurrentStop: currentByDriver.get(String(r.driver_id)) === String(r.order_id),
      offeredAt: String(r.offered_at),
      rejectionReason: null,
      exception: r.exception_kind
        ? {
            kind: r.exception_kind as DeliveryExceptionKind,
            reason: (r.exception_reason as string | null) ?? null,
            at: String(r.exception_at),
          }
        : null,
    }));

    const rejections = (rejRes.data || []) as any[];
    const orderIds = Array.from(
      new Set([...runItems.map((r) => r.orderId), ...rejections.map((r) => String(r.order_id))].filter(Boolean)),
    );
    const numbers = new Map<string, number>();
    if (orderIds.length) {
      const { data } = await this.db
        .from('orders')
        .select('id,order_number')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('id', orderIds);
      for (const o of data || []) numbers.set(String(o.id), Number(o.order_number));
    }
    for (const r of runItems) r.orderNumber = numbers.get(r.orderId) ?? 0;

    return {
      storeOrigin,
      drivers: items,
      runs: runItems,
      rejections: rejections.map((r) => ({
        orderId: String(r.order_id),
        orderNumber: numbers.get(String(r.order_id)) ?? null,
        driverId: String(r.driver_id),
        reason: (r.reason as string | null) ?? null,
        at: String(r.created_at),
      })),
      etaAvailable: false,
      serverTime: new Date(now).toISOString(),
    };
  }

  async batchAssign(tenantId: string, storeId: string, actorUserId: string, raw: unknown) {
    const input = this.parse(batchAssignOrdersSchema, raw, 'Dados de atribuição em lote inválidos.');
    if (input.items.length > DELIVERY_BATCH_MAX_ORDERS) {
      throw new BadRequestException(`Limite de ${DELIVERY_BATCH_MAX_ORDERS} pedidos por lote.`);
    }
    const { data, error } = await this.db.rpc('assign_order_drivers_batch', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor_id: actorUserId,
      p_driver_id: input.driverId,
      p_items: input.items.map((i) => ({ orderId: i.orderId, expectedVersion: i.expectedAssignmentVersion })),
      p_allow_offline: Boolean(input.allowOffline),
      p_reason: input.reason ?? null,
    });
    if (error || !data) {
      this.logger.error(`lote falhou: ${error?.code ?? 'empty'}`);
      throw new InternalServerErrorException('Não foi possível atribuir os pedidos em lote.');
    }
    const r = data as Record<string, any>;
    if (!r.assigned) {
      switch (r.reason) {
        case 'driver_offline':
          throw new ConflictException({
            message: 'O entregador está offline. Confirme a atribuição manual com justificativa para continuar.',
            reason: 'driver_offline',
          });
        case 'override_reason_required':
          throw new BadRequestException({
            message: 'Informe a justificativa para atribuir a um entregador offline.',
            reason: 'override_reason_required',
          });
        case 'invalid_batch_size':
          throw new BadRequestException(`Selecione de 1 a ${DELIVERY_BATCH_MAX_ORDERS} pedidos.`);
        case 'duplicate_orders':
          throw new BadRequestException('Há pedidos repetidos no lote.');
        case 'batch_rejected':
          throw new ConflictException({
            message: 'Nenhum pedido foi atribuído: corrija os itens com erro e tente novamente.',
            reason: 'batch_rejected',
            failures: (r.failures as Array<{ orderId: string; reason: string }>).map((f) => ({
              orderId: f.orderId,
              reason: f.reason,
              message: BATCH_REASON_LABELS[f.reason] ?? 'Não foi possível atribuir.',
            })),
          });
        default:
          throw new BadRequestException('Não foi possível atribuir os pedidos.');
      }
    }
    const results = (r.results as Array<Record<string, any>>) || [];
    for (const item of results) {
      await this.audit(
        tenantId,
        actorUserId,
        item.isReassignment ? 'ORDER_DRIVER_REASSIGNED' : 'ORDER_DRIVER_ASSIGNED',
        String(item.orderId),
        {
          driverId: item.driverId,
          assignmentVersion: item.assignmentVersion,
          batch: true,
          driverOnline: Boolean(r.driverOnline),
        },
      );
      if (this.notifications) {
        await this.notifications.emitDriverDeliveryNotificationSafe({
          tenantId,
          storeId,
          orderId: String(item.orderId),
          orderNumber: Number(item.orderNumber),
          driverId: String(item.driverId),
          assignmentVersion: Number(item.assignmentVersion),
          kind: 'assigned',
        });
        if (item.isReassignment && item.previousDriverId) {
          await this.notifications.emitDriverDeliveryNotificationSafe({
            tenantId,
            storeId,
            orderId: String(item.orderId),
            orderNumber: Number(item.orderNumber),
            driverId: String(item.previousDriverId),
            assignmentVersion: Number(item.assignmentVersion),
            kind: 'unassigned',
          });
        }
      }
    }
    return {
      driverId: input.driverId,
      driverOnline: Boolean(r.driverOnline),
      assigned: results.map((i) => ({
        orderId: String(i.orderId),
        orderNumber: Number(i.orderNumber),
        assignmentVersion: Number(i.assignmentVersion),
        isReassignment: Boolean(i.isReassignment),
      })),
    };
  }

  async resequence(tenantId: string, storeId: string, actorUserId: string, raw: unknown) {
    const input = this.parse(resequenceStopsSchema, raw, 'Sequência de paradas inválida.');
    const { data, error } = await this.db.rpc('delivery_runs_resequence', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor_id: actorUserId,
      p_driver_id: input.driverId,
      p_order_ids: input.orderIds,
    });
    if (error || !data) throw new InternalServerErrorException('Não foi possível salvar a sequência.');
    const r = data as Record<string, any>;
    if (!r.resequenced) {
      if (r.reason === 'current_stop_locked') {
        throw new ConflictException('A parada em andamento deve permanecer em primeiro lugar.');
      }
      throw new ConflictException('A lista de paradas mudou. Atualize a tela e reordene novamente.');
    }
    return { orderIds: r.orderIds as string[] };
  }

  async resolveException(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorUserId: string,
    raw: unknown,
  ) {
    const input = this.parse(resolveDeliveryExceptionSchema, raw, 'Resolução inválida.');
    const { data, error } = await this.db.rpc('delivery_run_resolve_exception', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_actor_id: actorUserId,
      p_expected_version: input.expectedAssignmentVersion,
      p_resolution: input.resolution,
      p_reason: input.reason ?? null,
    });
    if (error || !data) throw new InternalServerErrorException('Não foi possível resolver a ocorrência.');
    const r = data as Record<string, any>;
    if (!r.ok) {
      switch (r.reason) {
        case 'order_not_found':
          throw new NotFoundException('Pedido não encontrado nesta loja.');
        case 'version_conflict':
          throw new ConflictException('A atribuição mudou. Atualize a tela.');
        case 'no_open_exception':
          throw new ConflictException('Não há ocorrência aberta nesta entrega.');
        case 'order_closed':
          throw new ConflictException('O pedido já foi concluído ou cancelado.');
        default:
          throw new ForbiddenException('Resolução não permitida.');
      }
    }
    await this.audit(tenantId, actorUserId, 'DELIVERY_EXCEPTION_RESOLVED', orderId, {
      resolution: input.resolution,
    });
    return { ok: true, resolution: input.resolution as string };
  }

  /** Constantes expostas para a UI/documentação. */
  get ttl() {
    return { presenceSeconds: DRIVER_PRESENCE_TTL_SECONDS, locationSeconds: DRIVER_LOCATION_TTL_SECONDS };
  }
}

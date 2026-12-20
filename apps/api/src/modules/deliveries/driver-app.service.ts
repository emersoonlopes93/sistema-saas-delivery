import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  DELIVERY_RUN_ACTIVE_STATES,
  DRIVER_PRESENCE_TTL_SECONDS,
  driverGpsConsentSchema,
  driverLocationReportSchema,
  driverRunCommandSchema,
  driverSessionRefSchema,
  driverSessionStartSchema,
  driverSessionStateSchema,
  resolveOrderDeliveryOwnership,
  type DeliveryExceptionKind,
  type DeliveryRouteSnapshot,
  type DeliveryRunState,
  type DriverAppRun,
  type DriverAppStateResponse,
  type DriverEarningItemDto,
  type DriverEarningsOverviewResponse,
  type DriverPayMode,
  type DriverPayRuleDto,
  type DriverPayShiftDto,
  type DriverRunCommand,
  type OrderOperationalStatus,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { DeliveriesService } from './deliveries.service.js';
import {
  DeliveryRoutingProvider,
  extractLatLngFromObject,
  parseEwktPoint,
  type GeoPoint,
} from './routing.provider.js';

const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

const COMMAND_REASON_MESSAGES: Record<string, { status: number; message: string }> = {
  session_invalid: {
    status: HttpStatus.CONFLICT,
    message: 'Sua jornada não está mais ativa neste aparelho. Entre novamente para continuar.',
  },
  membership_revoked: {
    status: HttpStatus.FORBIDDEN,
    message: 'Seu vínculo com esta loja não está mais ativo.',
  },
  version_conflict: {
    status: HttpStatus.CONFLICT,
    message: 'Esta corrida foi alterada pela loja. Atualize a lista para ver a situação atual.',
  },
  order_closed: {
    status: HttpStatus.CONFLICT,
    message: 'Este pedido foi cancelado ou já foi concluído.',
  },
  run_closed: { status: HttpStatus.CONFLICT, message: 'Esta corrida já foi encerrada.' },
  invalid_state: {
    status: HttpStatus.CONFLICT,
    message: 'Esta ação não está disponível na situação atual da corrida.',
  },
  order_not_ready: {
    status: HttpStatus.CONFLICT,
    message: 'O pedido ainda não está pronto para retirada. Confirme com a loja.',
  },
  not_own_delivery: {
    status: HttpStatus.FORBIDDEN,
    message: 'Esta entrega não é de logística própria da loja.',
  },
  order_not_found: { status: HttpStatus.NOT_FOUND, message: 'Corrida não encontrada.' },
  reason_required: { status: HttpStatus.BAD_REQUEST, message: 'Informe o motivo.' },
  invalid_exception_kind: { status: HttpStatus.BAD_REQUEST, message: 'Tipo de ocorrência inválido.' },
  idempotency_conflict: {
    status: HttpStatus.CONFLICT,
    message: 'Chave de idempotência já usada em outra operação.',
  },
  driver_revoked: { status: HttpStatus.FORBIDDEN, message: 'Seu acesso a esta loja foi revogado.' },
  stale_order_status: {
    status: HttpStatus.CONFLICT,
    message: 'O status do pedido mudou. Atualize a lista.',
  },
};

function toHttp(reason: string | undefined, fallback: string): HttpException {
  const m = reason ? COMMAND_REASON_MESSAGES[reason] : undefined;
  if (m) return new HttpException({ message: m.message, reason }, m.status);
  return new BadRequestException(fallback);
}

@Injectable()
export class DriverAppService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DriverAppService.name);
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly supabaseService: SupabaseService,
    @Optional() private readonly deliveries?: DeliveriesService,
    @Optional() private readonly routing?: DeliveryRoutingProvider,
  ) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredLocations();
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  /** Remove coordenadas expiradas/órfãs e encerra jornadas sem heartbeat (nunca conclui/cancela pedidos). */
  async cleanupExpiredLocations(): Promise<number> {
    try {
      const { data, error } = await this.db.rpc('cleanup_driver_last_locations');
      if (error) {
        this.logger.warn(`cleanup de localização falhou: ${error.code ?? 'erro'}`);
        return 0;
      }
      return typeof data === 'number' ? data : 0;
    } catch {
      return 0;
    }
  }

  private parse<T>(schema: z.ZodType<T>, raw: unknown, message: string): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const flat = parsed.error.flatten();
      throw new BadRequestException({ message, errors: flat.fieldErrors, formErrors: flat.formErrors });
    }
    return parsed.data;
  }

  private async rpc(name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
    const { data, error } = await this.db.rpc(name, args);
    if (error || !data) {
      this.logger.error(`RPC ${name} falhou: ${error?.code ?? 'empty'}`);
      throw new InternalServerErrorException('Não foi possível concluir a operação. Tente novamente.');
    }
    return data as Record<string, any>;
  }

  // ---------------------------------------------------------------------------
  // Jornada
  // ---------------------------------------------------------------------------
  async startSession(
    tenantId: string,
    storeId: string,
    driverId: string,
    authSessionId: string | null,
    raw: unknown,
  ) {
    if (!authSessionId) throw new ForbiddenException('Sessão autenticada obrigatória.');
    const input = this.parse(driverSessionStartSchema, raw, 'Dados da jornada inválidos.');
    const r = await this.rpc('driver_session_start', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_driver_id: driverId,
      p_installation_id: input.installationId,
      p_auth_session_id: authSessionId,
    });
    if (!r.started) {
      throw toHttp(
        r.reason,
        'Não foi possível iniciar a jornada.',
      );
    }
    return {
      sessionId: String(r.sessionId),
      generation: Number(r.generation),
      presenceTtlSeconds: Number(r.presenceTtlSeconds ?? DRIVER_PRESENCE_TTL_SECONDS),
    };
  }

  async heartbeat(
    tenantId: string,
    storeId: string,
    driverId: string,
    authSessionId: string | null,
    raw: unknown,
  ) {
    if (!authSessionId) throw new ForbiddenException('Sessão autenticada obrigatória.');
    const input = this.parse(driverSessionRefSchema, raw, 'Sessão inválida.');
    const r = await this.rpc('driver_session_heartbeat', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_driver_id: driverId,
      p_session_id: input.sessionId,
      p_generation: input.generation,
      p_auth_session_id: authSessionId,
    });
    if (!r.ok) throw toHttp(r.reason, 'Sessão inválida.');
    return { ok: true, status: r.status as string, presenceTtlSeconds: Number(r.presenceTtlSeconds) };
  }

  async setSessionState(
    tenantId: string,
    storeId: string,
    driverId: string,
    authSessionId: string | null,
    raw: unknown,
  ) {
    if (!authSessionId) throw new ForbiddenException('Sessão autenticada obrigatória.');
    const input = this.parse(driverSessionStateSchema, raw, 'Estado da jornada inválido.');
    const r = await this.rpc('driver_session_set_state', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_driver_id: driverId,
      p_session_id: input.sessionId,
      p_generation: input.generation,
      p_next: input.next,
      p_reason: input.reason ?? null,
      p_auth_session_id: authSessionId,
    });
    if (!r.ok) throw toHttp(r.reason, 'Não foi possível alterar a jornada.');
    return { ok: true, status: String(r.status), activeRunCount: Number(r.activeRunCount ?? 0) };
  }

  async setGpsConsent(
    tenantId: string,
    storeId: string,
    driverId: string,
    authSessionId: string | null,
    raw: unknown,
  ) {
    if (!authSessionId) throw new ForbiddenException('Sessão autenticada obrigatória.');
    const input = this.parse(driverGpsConsentSchema, raw, 'Consentimento inválido.');
    const r = await this.rpc('driver_session_set_gps_consent', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_driver_id: driverId,
      p_session_id: input.sessionId,
      p_generation: input.generation,
      p_granted: input.granted,
      p_auth_session_id: authSessionId,
    });
    if (!r.ok) {
      throw r.reason === 'session_not_online'
        ? new ConflictException('Fique online para autorizar o compartilhamento de localização.')
        : toHttp(r.reason, 'Não foi possível registrar o consentimento.');
    }
    return { ok: true, granted: Boolean(r.granted) };
  }

  // ---------------------------------------------------------------------------
  // Corridas
  // ---------------------------------------------------------------------------
  private allowedCommands(
    runState: DeliveryRunState,
    orderStatus: OrderOperationalStatus,
  ): DriverRunCommand[] {
    switch (runState) {
      case 'offered':
        return ['accept', 'reject'];
      case 'accepted':
        return orderStatus === 'ready'
          ? ['pickup', 'depart', 'reject', 'exception']
          : orderStatus === 'dispatched'
            ? ['depart', 'exception']
            : ['reject', 'exception'];
      case 'picked_up':
        return ['depart', 'exception'];
      case 'en_route':
        return ['arrive_destination', 'exception', 'complete'];
      case 'at_destination':
        return ['complete', 'exception'];
      case 'exception':
        return ['resume'];
      default:
        return [];
    }
  }

  private collectInfo(row: Record<string, any>): DriverAppRun['collect'] {
    const payment = String(row.payment_method || '');
    const paymentStatus = String(row.payment_status || 'pending');
    const responsibility = row.collection_responsibility as string | null | undefined;
    if (responsibility === 'marketplace' || row.external_payment_status === 'paid_online') {
      return { mode: 'none', amountCents: null, paymentMethod: payment, label: 'Não receber do cliente' };
    }
    if (paymentStatus === 'paid') {
      return { mode: 'none', amountCents: null, paymentMethod: payment, label: 'Pedido já pago — não receber' };
    }
    if (row.amount_to_collect_cents !== null && row.amount_to_collect_cents !== undefined) {
      const amount = Number(row.amount_to_collect_cents);
      return amount > 0
        ? { mode: 'collect', amountCents: amount, paymentMethod: payment, label: 'Receber do cliente' }
        : { mode: 'none', amountCents: null, paymentMethod: payment, label: 'Não receber do cliente' };
    }
    if ((payment === 'cash' || payment === 'card') && paymentStatus === 'pending') {
      return {
        mode: 'collect',
        amountCents: Number(row.total_cents ?? 0),
        paymentMethod: payment,
        label: payment === 'cash' ? 'Receber em dinheiro' : 'Receber no cartão (maquininha)',
      };
    }
    return { mode: 'unknown', amountCents: null, paymentMethod: payment, label: 'Conferir pagamento com a loja' };
  }

  async getEarnings(tenantId: string, storeId: string, driverId: string): Promise<DriverEarningsOverviewResponse> {
    const sinceIso = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    const [ovRes, stRes, shiftsRes, earningsRes, activeRunsRes] = await Promise.all([
      this.db
        .from('driver_store_pay_overrides')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('driver_id', driverId)
        .maybeSingle(),
      this.db
        .from('delivery_store_pay_settings')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .maybeSingle(),
      this.db
        .from('driver_pay_shifts')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('driver_id', driverId)
        .order('opened_at', { ascending: false })
        .limit(30),
      this.db
        .from('driver_delivery_earnings')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('driver_id', driverId)
        .order('completed_at', { ascending: false })
        .limit(60),
      this.db
        .from('order_delivery_runs')
        .select('estimated_earning_cents,estimated_earning_status')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('driver_id', driverId)
        .in('state', [...DELIVERY_RUN_ACTIVE_STATES]),
    ]);

    const rawOv = !ovRes.error && ovRes.data?.override_enabled ? ovRes.data : null;
    const rawSt = !stRes.error && stRes.data?.enabled ? stRes.data : null;
    const effective = rawOv ?? rawSt;
    const rule: DriverPayRuleDto = effective
      ? {
          enabled: true,
          source: rawOv ? 'driver_override' : 'store_default',
          payMode: (effective.pay_mode as DriverPayMode) || 'none',
          dailyRateCents: Number(effective.daily_rate_cents ?? 0),
          fixedAmountCents: Number(effective.fixed_amount_cents ?? 0),
          percentageBps: Number(effective.percentage_bps ?? 0),
          rateTable: Array.isArray(effective.rate_table) ? effective.rate_table : [],
        }
      : {
          enabled: false,
          source: 'unconfigured',
          payMode: 'none',
          dailyRateCents: 0,
          fixedAmountCents: 0,
          percentageBps: 0,
          rateTable: [],
        };

    const earningRows = ((!earningsRes.error ? earningsRes.data || [] : []) as any[]).filter(
      (e) => !e.completed_at || String(e.completed_at) >= sinceIso,
    );
    const orderIds = Array.from(new Set(earningRows.map((e) => String(e.order_id))));
    const numbers = new Map<string, number>();
    if (orderIds.length) {
      const { data: ordNums } = await this.db
        .from('orders')
        .select('id,order_number')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('id', orderIds);
      for (const n of ordNums || []) numbers.set(String(n.id), Number(n.order_number));
    }

    const shifts: DriverPayShiftDto[] = ((!shiftsRes.error ? shiftsRes.data || [] : []) as any[]).map((s) => ({
      id: String(s.id),
      driverId: String(s.driver_id),
      status: s.status,
      competenceDate: String(s.competence_date),
      dailyRateCents: Number(s.daily_rate_cents ?? 0),
      dailyConsolidatedCents: Number(s.daily_consolidated_cents ?? 0),
      openedAt: String(s.opened_at),
      closedAt: (s.closed_at as string | null) ?? null,
      notes: (s.notes as string | null) ?? null,
    }));

    const earnings: DriverEarningItemDto[] = earningRows.map((e) => ({
      id: String(e.id),
      orderId: String(e.order_id),
      orderNumber: numbers.get(String(e.order_id)) ?? null,
      driverId: String(e.driver_id),
      assignmentVersion: Number(e.assignment_version),
      shiftId: (e.shift_id as string | null) ?? null,
      status: e.status,
      pendingReason: (e.pending_reason as DriverEarningItemDto['pendingReason']) ?? null,
      payMode: e.pay_mode,
      normalDeliveryFeeCents: e.normal_delivery_fee_cents !== null ? Number(e.normal_delivery_fee_cents) : null,
      roadDistanceMeters: e.road_distance_meters !== null ? Number(e.road_distance_meters) : null,
      amountCents: Number(e.amount_cents ?? 0),
      completedAt: String(e.completed_at),
      resolutionNote: (e.resolution_note as string | null) ?? null,
    }));

    const estimatedActiveCents = ((!activeRunsRes.error ? activeRunsRes.data || [] : []) as any[]).reduce(
      (acc, r) => acc + (r.estimated_earning_status === 'estimated' ? Number(r.estimated_earning_cents ?? 0) : 0),
      0,
    );
    const confirmedDeliveriesCents = earnings.reduce((acc, e) => acc + e.amountCents, 0);
    const dailyConsolidatedCents = shifts
      .filter((s) => s.status === 'closed')
      .reduce((acc, s) => acc + s.dailyConsolidatedCents, 0);

    return {
      configured: rule.enabled,
      rule,
      openShift: shifts.find((s) => s.status === 'open') ?? null,
      totals: {
        estimatedActiveCents,
        confirmedDeliveriesCents,
        dailyConsolidatedCents,
        totalAccruedCents: confirmedDeliveriesCents + dailyConsolidatedCents,
        pendingCount: earnings.filter((e) => e.status === 'pending_resolution').length,
        deliveredCount: earnings.length,
      },
      disclaimer: 'Valores apurados/estimados operacionalmente — não representam pagamento efetuado.',
      earnings,
      shifts,
    };
  }

  async getState(
    tenantId: string,
    storeId: string,
    driverId: string,
    authSessionId: string | null = null,
  ): Promise<DriverAppStateResponse> {
    const sessionQuery = this.db
      .from('driver_operational_sessions')
      .select('id,generation,status,gps_consent_at,last_heartbeat_at,auth_session_id')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('driver_id', driverId)
      .neq('status', 'ended');
    const [{ data: session }, { data: orders, error: ordErr }, { data: storeRow }, { data: areaRows }] = await Promise.all([
      authSessionId
        ? sessionQuery.eq('auth_session_id', authSessionId).maybeSingle()
        : Promise.resolve({ data: null }),
      this.db
        .from('orders')
        .select(
          'id,order_number,source,external_provider,delivery_ownership,delivery_zone_name,fulfillment_type,delivery_quote_id,customer_name,customer_phone,delivery_address,notes,total_cents,payment_method,payment_status,amount_to_collect_cents,collection_responsibility,external_payment_status,operational_status,assignment_version,assigned_driver_id,order_items(quantity,product_name,variant_name)',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('assigned_driver_id', driverId)
        .eq('fulfillment_type', 'delivery')
        .in('operational_status', ['accepted', 'preparing', 'ready', 'dispatched']),
      this.db.from('stores').select('name,address').eq('id', storeId).eq('tenant_id', tenantId).maybeSingle(),
      this.db
        .from('delivery_areas')
        .select('center::text')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('active', true)
        .limit(10),
    ]);
    if (ordErr) throw new InternalServerErrorException('Não foi possível consultar suas corridas.');

    const storeAddrPt = extractLatLngFromObject(storeRow?.address);
    const areaCenterPt = (areaRows || [])
      .map((a: any) => parseEwktPoint(a?.center))
      .find((pt): pt is GeoPoint => pt !== null) ?? null;
    const storeOriginPoint: GeoPoint | null = storeAddrPt ?? areaCenterPt;
    const storeOrigin = storeOriginPoint
      ? {
          storeName: String(storeRow?.name || 'Loja'),
          latitude: storeOriginPoint.latitude,
          longitude: storeOriginPoint.longitude,
          source: (storeAddrPt ? 'store_address' : 'delivery_area') as 'store_address' | 'delivery_area',
        }
      : null;

    const orderRows = (orders || []).filter(
      (o: any) =>
        resolveOrderDeliveryOwnership({
          fulfillment_type: o.fulfillment_type,
          source: o.source,
          external_provider: o.external_provider,
          delivery_ownership: o.delivery_ownership,
          delivery_zone_name: o.delivery_zone_name,
        }) === 'merchant',
    );
    const ids = orderRows.map((o: any) => String(o.id));
    const quoteIds = Array.from(new Set(orderRows.map((o: any) => o.delivery_quote_id).filter(Boolean).map(String)));

    const [{ data: runs }, { data: done }, { data: quoteRows }, { data: lastLocRow }] = await Promise.all([
      ids.length
        ? this.db
            .from('order_delivery_runs')
            .select(
              'order_id,assignment_version,driver_id,state,stop_sequence,offered_at,exception_kind,exception_reason,exception_at,estimated_earning_cents,estimated_earning_status,route_distance_meters,route_duration_seconds,route_provider',
            )
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .eq('driver_id', driverId)
            .in('order_id', ids)
        : Promise.resolve({ data: [] as any[] }),
      this.db
        .from('order_delivery_runs')
        .select('order_id,completed_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('driver_id', driverId)
        .eq('state', 'delivered')
        .order('completed_at', { ascending: false })
        .limit(10),
      quoteIds.length
        ? this.db
            .from('delivery_quotes')
            .select('id,geocoded_latitude,geocoded_longitude')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('id', quoteIds)
        : Promise.resolve({ data: [] as any[] }),
      this.db
        .from('driver_last_locations')
        .select('latitude,longitude,expires_at')
        .eq('tenant_id', tenantId)
        .eq('driver_id', driverId)
        .maybeSingle(),
    ]);
    const runByOrder = new Map<string, any>((runs || []).map((r: any) => [String(r.order_id), r]));
    const quoteCoordsById = new Map<string, GeoPoint>();
    for (const q of quoteRows || []) {
      const pt = extractLatLngFromObject({ latitude: q.geocoded_latitude, longitude: q.geocoded_longitude });
      if (pt) quoteCoordsById.set(String(q.id), pt);
    }

    const doneIds = (done || []).map((d: any) => String(d.order_id));
    const numbers = new Map<string, number>();
    if (doneIds.length) {
      const { data: nums } = await this.db
        .from('orders')
        .select('id,order_number')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('id', doneIds);
      for (const n of nums || []) numbers.set(String(n.id), Number(n.order_number));
    }

    const active: DriverAppRun[] = orderRows
      .map((o: any): DriverAppRun | null => {
        const run = runByOrder.get(String(o.id));
        // Run ausente = atribuição legada (pré-migration): reflete a situação real do pedido.
        const version = Number(o.assignment_version ?? 0);
        if (run && Number(run.assignment_version) !== version) return null;
        const runState: DeliveryRunState = (run?.state as DeliveryRunState) ??
          (o.operational_status === 'dispatched' ? 'en_route' : 'accepted');
        if (!DELIVERY_RUN_ACTIVE_STATES.includes(runState)) return null;
        const status = o.operational_status as OrderOperationalStatus;
        const destPt =
          runState === 'offered'
            ? null
            : extractLatLngFromObject(o.delivery_address) ??
              (o.delivery_quote_id ? quoteCoordsById.get(String(o.delivery_quote_id)) ?? null : null);
        return {
          orderId: String(o.id),
          orderNumber: Number(o.order_number),
          assignmentVersion: version,
          runState,
          orderStatus: status,
          stopSequence: Number(run?.stop_sequence ?? 1),
          isCurrentStop: false,
          offeredAt: String(run?.offered_at ?? new Date(0).toISOString()),
          // PII estritamente necessária à corrida ativa; oferta ainda não aceita mostra apenas bairro/valor e oculta coordenadas exatas.
          customerName: runState === 'offered' ? null : ((o.customer_name as string | null) ?? null),
          customerPhone: runState === 'offered' ? null : ((o.customer_phone as string | null) ?? null),
          deliveryAddress:
            runState === 'offered'
              ? this.neighborhoodOnly(o.delivery_address)
              : ((o.delivery_address as Record<string, unknown> | null) ?? null),
          notes: runState === 'offered' ? null : ((o.notes as string | null) ?? null),
          items:
            runState === 'offered'
              ? []
              : (Array.isArray(o.order_items) ? o.order_items : []).map((i: any) => ({
                  quantity: Number(i.quantity ?? 1),
                  productName: String(i.product_name || ''),
                  variantName: String(i.variant_name || ''),
                })),
          collect: this.collectInfo(o),
          exception: run?.exception_kind
            ? {
                kind: run.exception_kind as DeliveryExceptionKind,
                reason: (run.exception_reason as string | null) ?? null,
                at: String(run.exception_at),
              }
            : null,
          allowedCommands: this.allowedCommands(runState, status),
          destinationCoordinates: destPt,
          ...(run?.estimated_earning_status
            ? {
                estimatedEarning: {
                  status: run.estimated_earning_status,
                  amountCents:
                    run.estimated_earning_cents !== null && run.estimated_earning_cents !== undefined
                      ? Number(run.estimated_earning_cents)
                      : null,
                },
              }
            : {}),
          routeDistanceMeters:
            run?.route_distance_meters !== null && run?.route_distance_meters !== undefined
              ? Number(run.route_distance_meters)
              : null,
          routeDurationSeconds:
            run?.route_duration_seconds !== null && run?.route_duration_seconds !== undefined
              ? Number(run.route_duration_seconds)
              : null,
        };
      })
      .filter((r): r is DriverAppRun => r !== null)
      .sort((a, b) => a.stopSequence - b.stopSequence || a.offeredAt.localeCompare(b.offeredAt));

    const current = active.find((r) => r.runState === 'en_route' || r.runState === 'at_destination') ?? active[0];
    if (current && (current.runState === 'en_route' || current.runState === 'at_destination')) {
      current.isCurrentStop = true;
    }

    const validLastLoc =
      lastLocRow && (!lastLocRow.expires_at || new Date(String(lastLocRow.expires_at)).getTime() > Date.now())
        ? lastLocRow
        : null;

    let currentRoute: DeliveryRouteSnapshot | null = null;
    if (current && current.runState !== 'offered' && this.routing) {
      const driverPt =
        current.runState === 'en_route' ? extractLatLngFromObject(validLastLoc) : null;
      const routeOrigin = driverPt ?? storeOriginPoint;
      // currentRoute alimenta apenas navegação e ETA dinâmico do entregador (nunca remuneração).
      currentRoute = await this.routing.getRoadRoute(storeId, routeOrigin, current.destinationCoordinates ?? null);

      const canPersistCanonicalStoreRoute =
        current.routeDistanceMeters === null &&
        current.runState !== 'delivered' &&
        Boolean(storeOriginPoint) &&
        Boolean(current.destinationCoordinates);

      if (canPersistCanonicalStoreRoute && storeOriginPoint && current.destinationCoordinates) {
        // Distância remunerada da entrega é EXCLUSIVAMENTE loja -> cliente (sem fallback para posição/GPS do entregador).
        const storeToDest = driverPt
          ? await this.routing.getRoadRoute(storeId, storeOriginPoint, current.destinationCoordinates)
          : currentRoute;

        if (storeToDest.available && storeToDest.distanceMeters !== null) {
          const { data: updatedRun, error: routePersistError } = await this.db
            .from('order_delivery_runs')
            .update({
              route_distance_meters: storeToDest.distanceMeters,
              route_duration_seconds: storeToDest.durationSeconds,
              route_provider: storeToDest.provider,
            })
            .eq('tenant_id', tenantId)
            .eq('order_id', current.orderId)
            .eq('driver_id', driverId)
            .eq('assignment_version', current.assignmentVersion)
            .is('route_distance_meters', null)
            .neq('state', 'delivered')
            .select(
              'route_distance_meters,route_duration_seconds,estimated_earning_cents,estimated_earning_status',
            )
            .maybeSingle();

          if (routePersistError) {
            this.logger.warn(
              `Falha ao persistir distância viária loja->cliente (${current.orderId}): ${routePersistError.code ?? 'erro'}`,
            );
          } else if (updatedRun) {
            current.routeDistanceMeters =
              updatedRun.route_distance_meters !== null && updatedRun.route_distance_meters !== undefined
                ? Number(updatedRun.route_distance_meters)
                : null;
            current.routeDurationSeconds =
              updatedRun.route_duration_seconds !== null && updatedRun.route_duration_seconds !== undefined
                ? Number(updatedRun.route_duration_seconds)
                : null;
            if (updatedRun.estimated_earning_status) {
              current.estimatedEarning = {
                status: updatedRun.estimated_earning_status,
                amountCents:
                  updatedRun.estimated_earning_cents !== null && updatedRun.estimated_earning_cents !== undefined
                    ? Number(updatedRun.estimated_earning_cents)
                    : null,
              };
            }
          }
        }
      }
    }

    let returnRoute: DeliveryRouteSnapshot | null = null;
    if (active.length === 0 && session && storeOriginPoint && this.routing) {
      const driverPt = extractLatLngFromObject(validLastLoc);
      returnRoute = await this.routing.getRoadRoute(storeId, driverPt, storeOriginPoint);
    }

    const heartbeatExpired = Boolean(
      session?.last_heartbeat_at &&
      Date.now() - new Date(String(session.last_heartbeat_at)).getTime() > DRIVER_PRESENCE_TTL_SECONDS * 1000,
    );

    const earningsSummary = await this.getEarnings(tenantId, storeId, driverId).catch(() => undefined);

    return {
      driverId,
      presence: {
        sessionId: session ? String(session.id) : null,
        generation: session ? Number(session.generation) : null,
        status: session ? (session.status as 'online' | 'paused') : 'none',
        ...(heartbeatExpired ? { heartbeatExpired: true } : {}),
        gpsConsent: Boolean(session?.gps_consent_at),
        storeId,
        presenceTtlSeconds: DRIVER_PRESENCE_TTL_SECONDS,
      },
      active,
      completed: (done || []).map((d: any) => ({
        orderId: String(d.order_id),
        orderNumber: numbers.get(String(d.order_id)) ?? 0,
        completedAt: (d.completed_at as string | null) ?? null,
      })),
      storeOrigin,
      currentRoute,
      returnRoute,
      ...(earningsSummary ? { earningsSummary } : {}),
      serverTime: new Date().toISOString(),
    };
  }

  private neighborhoodOnly(address: unknown): Record<string, unknown> | null {
    if (!address || typeof address !== 'object') return null;
    const a = address as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of ['neighborhood', 'city']) if (typeof a[k] === 'string') out[k] = a[k];
    return Object.keys(out).length ? out : null;
  }

  async runCommand(
    tenantId: string,
    storeId: string,
    driverId: string,
    authSessionId: string | null,
    orderId: string,
    raw: unknown,
  ) {
    if (!authSessionId) throw new ForbiddenException('Sessão autenticada obrigatória.');
    const input = this.parse(driverRunCommandSchema, raw, 'Comando de corrida inválido.');
    const r = await this.rpc('driver_run_command', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_driver_id: driverId,
      p_session_id: input.sessionId,
      p_generation: input.generation,
      p_order_id: orderId,
      p_expected_version: input.expectedAssignmentVersion,
      p_command: input.command,
      p_reason: input.reason ?? null,
      p_exception_kind: input.exceptionKind ?? null,
      p_idempotency_key: input.idempotencyKey,
      p_auth_session_id: authSessionId,
    });
    if (!r.ok) throw toHttp(r.reason, 'Não foi possível executar a ação.');

    if (!r.replayed && (input.command === 'depart' || input.command === 'complete') && this.deliveries) {
      await this.runCanonicalEffects(tenantId, storeId, orderId, driverId, input.command, r);
    }
    return {
      ok: true,
      replayed: Boolean(r.replayed),
      runState: String(r.runState ?? ''),
      orderStatus: (r.orderStatus as string | undefined) ?? null,
    };
  }

  private async runCanonicalEffects(
    tenantId: string,
    storeId: string,
    orderId: string,
    driverId: string,
    command: 'depart' | 'complete',
    r: Record<string, any>,
  ): Promise<void> {
    try {
      // Só quando o próprio comando fez a transição canônica (depart de pedido pronto / complete).
      if (!r.transitioned) return;
      const { data: order } = await this.db
        .from('orders')
        .select('id,order_number,updated_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', orderId)
        .maybeSingle();
      if (!order) return;
      const next = command === 'depart' ? 'dispatched' : 'delivered';
      await this.deliveries!.emitTransitionEffects({
        tenantId,
        storeId,
        orderId,
        actorUserId: driverId,
        nextStatus: next,
        result: {
          id: order.id,
          orderNumber: order.order_number,
          previousStatus: next === 'dispatched' ? 'ready' : 'dispatched',
          operationalStatus: next,
          assignedDriverId: driverId,
          updatedAt: order.updated_at,
        },
      });
    } catch (e) {
      // Falha de sync externa/notificação nunca desfaz a operação local confirmada.
      this.logger.warn(`efeitos pós-transição falharam (${orderId}): ${(e as Error).message}`);
    }
  }

  // ---------------------------------------------------------------------------
  // GPS operacional (nunca loga coordenadas)
  // ---------------------------------------------------------------------------
  async reportLocation(
    tenantId: string,
    storeId: string,
    driverId: string,
    authSessionId: string | null,
    raw: unknown,
  ) {
    if (!authSessionId) throw new ForbiddenException('Sessão autenticada obrigatória.');
    const input = this.parse(driverLocationReportSchema, raw, 'Localização inválida.');
    const r = await this.rpc('driver_location_report', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_driver_id: driverId,
      p_session_id: input.sessionId,
      p_generation: input.generation,
      p_order_id: input.orderId ?? null,
      p_assignment_version: input.assignmentVersion ?? null,
      p_latitude: input.latitude,
      p_longitude: input.longitude,
      p_accuracy_m: input.accuracyM,
      p_captured_at: input.capturedAt,
      p_auth_session_id: authSessionId,
    });
    if (!r.ok) {
      const reason = String(r.reason);
      if (reason === 'rate_limited') {
        throw new HttpException(
          { message: 'Envio de localização muito frequente.', reason },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      if (reason === 'consent_required') {
        throw new ForbiddenException({
          message: 'Autorize o compartilhamento de localização para esta entrega.',
          reason,
        });
      }
      if (reason === 'session_invalid') throw toHttp(reason, 'Sessão inválida.');
      if (
        ['assignment_stale', 'not_dispatched', 'run_not_en_route', 'not_current_stop'].includes(reason)
      ) {
        throw new ConflictException({
          message: 'A coleta de localização não está mais autorizada para esta corrida.',
          reason,
          stopCollection: true,
        });
      }
      throw new BadRequestException({ message: 'Localização rejeitada.', reason });
    }
    return {
      ok: true,
      leaseExpiresAt: String(r.leaseExpiresAt),
      nextIntervalSeconds: Number(r.nextIntervalSeconds ?? 20),
    };
  }

  async stopLocation(
    tenantId: string,
    driverId: string,
    authSessionId: string | null,
    raw: unknown,
  ): Promise<{ removed: number }> {
    if (!authSessionId) throw new ForbiddenException('Sessão autenticada obrigatória.');
    const input = this.parse(driverSessionRefSchema, raw, 'Sessão inválida.');
    const { data, error } = await this.db.rpc('driver_location_stop', {
      p_tenant_id: tenantId,
      p_driver_id: driverId,
      p_session_id: input.sessionId,
      p_auth_session_id: authSessionId,
      p_revoke_consent: Boolean(input.revokeConsent),
    });
    if (error) throw new NotFoundException('Sessão não encontrada.');
    return { removed: typeof data === 'number' ? data : 0 };
  }
}

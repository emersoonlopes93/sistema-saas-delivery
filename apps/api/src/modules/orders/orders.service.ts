import { issueDeviceCheckoutTicket, exchangeDeviceTicket, readDeviceProfile } from './device-profile.js';
import { whatsappCheckoutAvailable } from '../transactional-whatsapp/activation.js';
import { normalizeBrazilianWhatsappPhone } from '../transactional-whatsapp/policy.js';
import { classifyOrderSearchTerm, normalizeBrazilianMobileDigits, pizzaHistoricalDescription } from '@saas/contracts';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  activeOnlinePixAccountQuery,
  resolveOnlinePixCheckoutEnvironment,
} from '../payments/online-pix-checkout.policy.js';
import {
  ACTIVE_ORDER_STATUSES,
  AuthenticatedCheckoutInput,
  CheckoutInput,
  CommercialDashboardResponse,
  confirmedCoordinatesSchema,
  DashboardDailyMetric,
  DashboardPeriod,
  DeliveryAddressAutocompleteQuery,
  DeliveryAddressAutocompleteResponse,
  deliveryAddressAutocompleteResponseSchema,
  DeliveryQuoteInput,
  DeliveryQuoteResponse,
  deliveryQuoteResponseSchema,
  normalizeDeliveryAddressForHash,
  ORDER_OPERATIONAL_STATUSES,
  OrderOperationalStatus,
  OrderStatusTransition,
  parseComboCompositionSnapshot,
  PublicOrderStatusHistoryItem,
  PublicOrderTrackingResponse,
  sanitizeDriverPublicDisplayName,
  structuredDeliveryAddressSchema,
  ValidateCouponInput,
} from '@saas/contracts';
import { createHash, createHmac } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { loadProductOptionOverrides } from '../catalog/modifier-rules-resolver.js';
import { CombosService } from '../catalog/combos.service.js';
import { PizzasService } from '../catalog/pizzas.service.js';
import { PublicCatalogService } from '../catalog/public-catalog.service.js';
import { ConversionService } from '../conversion/conversion.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { IntegrationsService } from '../integrations/integrations.service.js';
import { getRequestContext } from '../../core/observability/request-context.js';
import { hashCustomerPhone } from '../marketing/coupon-engine.js';
import { MarketingService } from '../marketing/marketing.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrintingService } from '../printing/printing.service.js';
import { buildOrderSourceExpression, type OrderSourceFilter } from './order-source-filter.js';
import {
  createDefaultGeocodingProvider,
  GEOCODING_PROVIDER,
  GeocodingProvider,
  haversineMeters,
} from './geocoding.provider.js';

import { normalizeAddressText } from './address-relevance.js';
import { resolveDeliveryCheckoutMode, deliveryUnavailableReason } from './delivery-checkout-mode.js';

const MANAGERIAL_ORDER_FINANCE_FIELDS = [
  'platform_fee_cents',
  'platform_net_cents',
  'service_fee_cents',
  'platform_commission_cents',
  'platform_logistics_cost_cents',
  'payment_processing_fee_cents',
  'platform_adjustments_cents',
  'merchant_item_discount_cents',
  'platform_item_discount_cents',
  'merchant_delivery_subsidy_cents',
  'platform_delivery_subsidy_cents',
  'store_charged_delivery_price_cents',
  'expected_payout_cents',
  'demonstrated_payout_cents',
  'confirmed_payout_cents',
  'merchant_funded_discount_cents',
  'platform_funded_discount_cents',
  'financial_reconciliation_status',
  'financial_provenance',
  'settlement_batch_ref',
  'settled_at',
  'external_financial_snapshot',
] as const;

function stripManagerialFinanceFromOrder<T extends Record<string, any>>(row: T): T {
  const clone: Record<string, any> = { ...row };
  for (const field of MANAGERIAL_ORDER_FINANCE_FIELDS) {
    delete clone[field];
  }
  return clone as T;
}

function sanitizeOperationalHistoryForNonAudit(
  history: unknown,
): Array<{ id: unknown; previous_status: unknown; new_status: unknown; created_at: unknown }> {
  if (!Array.isArray(history)) return [];
  return history.map((entry: any) => ({
    id: entry?.id,
    previous_status: entry?.previous_status ?? null,
    new_status: entry?.new_status,
    created_at: entry?.created_at,
  }));
}

function sanitizeDriverAssignmentsForNonAudit(
  assignments: unknown,
): Array<{ id: unknown; driver_id: unknown; order_status: unknown; assignment_version: unknown; created_at: unknown }> {
  if (!Array.isArray(assignments)) return [];
  return assignments.map((entry: any) => ({
    id: entry?.id,
    driver_id: entry?.driver_id ?? null,
    order_status: entry?.order_status ?? null,
    assignment_version: entry?.assignment_version ?? null,
    created_at: entry?.created_at ?? null,
  }));
}

function sanitizePaymentRecordProjection(record: any) {
  return {
    id: record?.id,
    method: record?.method ?? null,
    status: record?.status ?? null,
    amount_cents: record?.amount_cents ?? null,
  };
}

function sanitizePaymentRecordsForOperator(records: unknown) {
  if (Array.isArray(records)) {
    return records.map(sanitizePaymentRecordProjection);
  }
  if (records && typeof records === 'object') {
    return sanitizePaymentRecordProjection(records);
  }
  return records ?? [];
}

const DEFAULT_STORE_TIMEZONE = 'America/Sao_Paulo';

function resolveStoreTimezone(raw: unknown): { timezone: string; timezoneSource: 'store_settings' | 'default' } {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const candidate = raw.trim();
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: candidate });
      return { timezone: candidate, timezoneSource: 'store_settings' };
    } catch {
      // Invalid IANA timezone falls back to default
    }
  }
  return { timezone: DEFAULT_STORE_TIMEZONE, timezoneSource: 'default' };
}

function formatDateInTimezone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y = 1970, m = 1, d = 1] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function timezoneOffsetMs(utcInstant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(utcInstant);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const hour = get('hour') === 24 ? 0 : get('hour');
  const tzAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), hour, get('minute'), get('second'));
  return tzAsUtc - utcInstant.getTime();
}

function localMidnightToUtc(dateStr: string, timeZone: string): Date {
  const [y = 1970, m = 1, d = 1] = dateStr.split('-').map(Number);
  const utcGuess = Date.UTC(y, m - 1, d, 0, 0, 0);
  const firstOffset = timezoneOffsetMs(new Date(utcGuess), timeZone);
  const firstPass = new Date(utcGuess - firstOffset);
  const secondOffset = timezoneOffsetMs(firstPass, timeZone);
  return new Date(utcGuess - secondOffset);
}

function fingerprint(value: unknown) {
  const normalize = (input: any): any => Array.isArray(input) ? input.map(normalize) : input && typeof input === 'object' ? Object.keys(input).sort().reduce((out: Record<string, unknown>, key) => ({ ...out, [key]: normalize(input[key]) }), {}) : input;
  return createHash('sha256').update(JSON.stringify(normalize(value))).digest('hex');
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly catalog: CatalogService,
    private readonly publicCatalog: PublicCatalogService,
    @Optional() @Inject(GEOCODING_PROVIDER) private readonly geocoding: GeocodingProvider = createDefaultGeocodingProvider(),
    @Optional() @Inject(EntitlementsService) private readonly entitlements?: EntitlementsService,
    @Optional() @Inject(MarketingService) private readonly marketing?: MarketingService,
    @Optional() @Inject(IntegrationsService) private readonly integrations?: IntegrationsService,
    @Optional() @Inject(NotificationsService) private readonly notifications?: NotificationsService,
    @Optional() @Inject(PrintingService) private readonly printing?: PrintingService,
    @Optional() @Inject(CombosService) private readonly combos?: CombosService,
    @Optional() @Inject(ConversionService) private readonly conversion?: ConversionService,
    @Optional() @Inject(PizzasService) private readonly pizzas?: PizzasService,
  ) {}
  private get db() { return this.supabase.getAdminClient(); }
  private readonly cepCache = new Map<string, { expiresAt: number; value: { status: 'found'; zipCode: string; street: string; neighborhood: string; city: string; state: string } | { status: 'not_found' } }>();

  async lookupPublicCep(
    tenantSlug: string,
    storeSlug: string,
    rawCep: string,
    fetchImpl: typeof fetch = globalThis.fetch,
  ): Promise<
    | { status: 'found'; zipCode: string; street: string; neighborhood: string; city: string; state: string }
    | { status: 'not_found' | 'unavailable' }
  > {
    const cleanCep = String(rawCep || '').replace(/\D/g, '');
    if (!/^\d{8}$/.test(cleanCep)) {
      throw new BadRequestException('CEP inválido. Informe 8 dígitos.');
    }
    await this.publicCatalog.resolve(tenantSlug, storeSlug);

    const cached = this.cepCache.get(cleanCep);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.value;
    }

    const formattedCep = `${cleanCep.slice(0, 5)}-${cleanCep.slice(5)}`;
    const fetchJson = async (url: string) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      try {
        const res = await fetchImpl(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        return {
          ok: res.ok,
          status: res.status,
          body: (await res.json().catch(() => null)) as Record<string, any> | null,
        };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    const setCached = (
      value: { status: 'found'; zipCode: string; street: string; neighborhood: string; city: string; state: string } | { status: 'not_found' },
      ttlMs: number,
    ) => {
      if (this.cepCache.size >= 1000) {
        const oldest = this.cepCache.keys().next().value;
        if (oldest) this.cepCache.delete(oldest);
      }
      this.cepCache.set(cleanCep, { expiresAt: Date.now() + ttlMs, value });
    };

    // 1) ViaCEP
    const via = await fetchJson(`https://viacep.com.br/ws/${cleanCep}/json/`);
    if (via?.ok && via.body) {
      if (via.body.erro === true || via.body.erro === 'true') {
        setCached({ status: 'not_found' }, 300_000);
        return { status: 'not_found' };
      }
      if (typeof via.body.localidade === 'string' && typeof via.body.uf === 'string') {
        const found = {
          status: 'found' as const,
          zipCode: formattedCep,
          street: typeof via.body.logradouro === 'string' ? via.body.logradouro.trim() : '',
          neighborhood: typeof via.body.bairro === 'string' ? via.body.bairro.trim() : '',
          city: via.body.localidade.trim(),
          state: via.body.uf.trim().toUpperCase(),
        };
        setCached(found, 86_400_000);
        return found;
      }
    }

    // 2) BrasilAPI fallback
    const brasil = await fetchJson(`https://brasilapi.com.br/api/cep/v1/${cleanCep}`);
    if (brasil) {
      if (brasil.status === 404) {
        setCached({ status: 'not_found' }, 300_000);
        return { status: 'not_found' };
      }
      if (brasil.ok && brasil.body && typeof brasil.body.city === 'string' && typeof brasil.body.state === 'string') {
        const found = {
          status: 'found' as const,
          zipCode: formattedCep,
          street: typeof brasil.body.street === 'string' ? brasil.body.street.trim() : '',
          neighborhood: typeof brasil.body.neighborhood === 'string' ? brasil.body.neighborhood.trim() : '',
          city: brasil.body.city.trim(),
          state: brasil.body.state.trim().toUpperCase(),
        };
        setCached(found, 86_400_000);
        return found;
      }
    }

    return { status: 'unavailable' };
  }

  async checkoutConfig(tenantSlug: string, storeSlug: string) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const configuredPixEnv = resolveOnlinePixCheckoutEnvironment();
    const [settings, zones, operating, mpAccount, deliveryMode, activeAreas] = await Promise.all([
      this.db.from('store_order_settings').select('delivery_enabled,pickup_enabled,cash_enabled,card_enabled,pix_enabled').eq('tenant_id', tenant.id).eq('store_id', store.id).maybeSingle(),
      this.db.from('delivery_zones').select('id,name,fee_cents').eq('tenant_id', tenant.id).eq('store_id', store.id).eq('active', true).order('position').order('name'),
      this.db.rpc('evaluate_store_operating_state', { p_tenant_id: tenant.id, p_store_id: store.id }),
      configuredPixEnv
        ? activeOnlinePixAccountQuery(this.db, tenant.id, store.id, configuredPixEnv, 'id').maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      this.db.from('delivery_area_modes').select('mode').eq('tenant_id', tenant.id).eq('store_id', store.id).maybeSingle(),
      this.db.from('delivery_areas').select('id').eq('tenant_id', tenant.id).eq('store_id', store.id).eq('active', true).eq('effect', 'allow').limit(1),
    ]);
    if (settings.error || zones.error || operating.error || deliveryMode.error || activeAreas.error || !settings.data || !operating.data) throw new InternalServerErrorException('Checkout indisponível');
    const hasActiveArea = Boolean(activeAreas.data?.length);
    const checkoutMode = resolveDeliveryCheckoutMode(deliveryMode.data?.mode, (zones.data ?? []).length, hasActiveArea);
    const operational = store as { minOrderAmount?: number; defaultPrepTimeMinutes?: number };
    const { localDateTime: _volatileLocalDateTime, ...publicOperating } = operating.data as Record<string, unknown>;
    return {
      whatsappUpdatesAvailable: await whatsappCheckoutAvailable(this.supabase, tenant.id, store.id),
      deliveryEnabled: settings.data.delivery_enabled,
      pickupEnabled: settings.data.pickup_enabled,
      payments: { cash: settings.data.cash_enabled, card: settings.data.card_enabled, pix: settings.data.pix_enabled },
      onlinePixEnabled: settings.data.pix_enabled === true && !mpAccount.error && Boolean(mpAccount.data?.id),
      minOrderCents: Math.round(Number(operational?.minOrderAmount ?? 0) * 100),
      defaultPrepTimeMinutes: Number(operational?.defaultPrepTimeMinutes ?? 30),
      zones: zones.data ?? [],
      deliveryCheckoutMode: checkoutMode,
      ...(checkoutMode === 'unavailable' ? { deliveryUnavailableReason: deliveryUnavailableReason(deliveryMode.data?.mode, hasActiveArea) } : {}),
      operating: publicOperating,
    };
  }

  async autocompletePublicDeliveryAddress(
    tenantSlug: string,
    storeSlug: string,
    query: DeliveryAddressAutocompleteQuery,
  ): Promise<DeliveryAddressAutocompleteResponse> {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const settings = await this.db
      .from('store_order_settings')
      .select('delivery_enabled')
      .eq('tenant_id', tenant.id)
      .eq('store_id', store.id)
      .maybeSingle();
    if (settings.error || !settings.data) {
      throw new InternalServerErrorException('Checkout indisponível');
    }
    if (!settings.data.delivery_enabled) {
      throw new BadRequestException('Entrega não está disponível para esta loja');
    }
    if (!this.geocoding.isAvailable() || !this.geocoding.autocompleteAddress) {
      throw new ServiceUnavailableException(
        'Busca de endereços indisponível: provedor de geocodificação não configurado.',
      );
    }

    const storeAddress = store.address && typeof store.address === 'object' && !Array.isArray(store.address)
      ? store.address as Record<string, unknown> : {};
    const result = await this.geocoding.autocompleteAddress(query, {
      tenantId: tenant.id,
      storeId: store.id,
      cityHint: typeof storeAddress.city === 'string' ? storeAddress.city : undefined,
      stateHint: typeof storeAddress.state === 'string' ? storeAddress.state : undefined,
    });
    if (result.status === 'unavailable') {
      if (result.reason === 'rate_limited' || result.reason === 'quota_exceeded') {
        throw new ServiceUnavailableException(
          'Muitas buscas de endereço em sequência. Aguarde alguns segundos ou preencha os campos manualmente.',
        );
      }
      if (result.reason === 'timeout') {
        throw new ServiceUnavailableException(
          'A busca de sugestões demorou além do esperado. Tente novamente ou preencha os campos manualmente.',
        );
      }
      throw new ServiceUnavailableException(
        'Serviço de busca de endereços temporariamente indisponível.',
      );
    }

    const parsed = deliveryAddressAutocompleteResponseSchema.safeParse({
      suggestions: result.suggestions,
      attribution: result.attribution,
    });
    if (!parsed.success) {
      throw new ServiceUnavailableException('Resposta de sugestões de endereço inválida.');
    }
    return parsed.data;
  }

  async quotePublicDelivery(
    tenantSlug: string,
    storeSlug: string,
    input: DeliveryQuoteInput,
  ): Promise<DeliveryQuoteResponse> {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const settings = await this.db
      .from('store_order_settings')
      .select('delivery_enabled')
      .eq('tenant_id', tenant.id)
      .eq('store_id', store.id)
      .maybeSingle();
    if (settings.error || !settings.data) {
      throw new InternalServerErrorException('Checkout indisponível');
    }
    if (!settings.data.delivery_enabled) {
      throw new BadRequestException('Entrega não está disponível para esta loja');
    }
    if (!this.geocoding.isAvailable()) {
      throw new ServiceUnavailableException(
        'Cotação geográfica indisponível: provedor de geocodificação não configurado.',
      );
    }

    const scope = { tenantId: tenant.id, storeId: store.id };
    let resolution;
    if (input.confirmedLocation) {
      const postal = await this.lookupPublicCep(tenantSlug, storeSlug, input.address.zipCode);
      const eq = (a: string | undefined, b: string | undefined) => Boolean(normalizeAddressText(a) && normalizeAddressText(a) === normalizeAddressText(b));
      if (postal.status !== 'found' || !postal.street || !eq(postal.street, input.address.street)
        || !eq(postal.city, input.address.city) || !eq(postal.state, input.address.state)
        || !eq(postal.neighborhood, input.address.neighborhood)) {
        throw new UnprocessableEntityException({ code:'postal_address_mismatch', message:'Confirme o CEP e os dados do logradouro antes de selecionar a localização.' });
      }
      if (!this.geocoding.validateConfirmedLocation) throw new ServiceUnavailableException('Confirmação de localização indisponível.');
      // Never accept a raw client point, nor reuse its suggested fee. Reverse
      // geocode the selected destination and confirm locality and nearby street.
      const exact = await this.geocoding.resolveAddress(input.address, scope);
      if (exact.status === 'resolved') {
        // Exact building resolution remains authoritative; a pin cannot override its fee.
        if (haversineMeters(exact.coordinates.longitude, exact.coordinates.latitude, input.confirmedLocation.longitude, input.confirmedLocation.latitude) > 50) {
          throw new UnprocessableEntityException({ code:'location_mismatch', message:'O ponto diverge da localização do imóvel. Revise o endereço ou recalcule sem o mapa.' });
        }
        resolution = exact;
      } else if (exact.status === 'unavailable') {
        resolution = exact;
      } else {
        resolution = await this.geocoding.validateConfirmedLocation(input.address, input.confirmedLocation, scope);
        if (resolution.status === 'resolved' && (resolution.provider !== 'geoapify_user_confirmed' || resolution.precision !== 'user_confirmed' ||
          resolution.coordinates.longitude !== input.confirmedLocation.longitude || resolution.coordinates.latitude !== input.confirmedLocation.latitude)) {
          throw new ServiceUnavailableException('Confirmação de localização indisponível.');
        }
      }
      if (resolution.status !== 'resolved' && resolution.status !== 'unavailable') {
        throw new UnprocessableEntityException({ code:'location_mismatch', message:'O ponto não corresponde à rua e ao bairro informados. Ajuste a localização ou revise o CEP.' });
      }
    } else {
      resolution = await this.geocoding.resolveAddress(input.address, scope);
    }
    if (resolution.status === 'unavailable') {
      if (resolution.reason === 'timeout') {
        throw new ServiceUnavailableException(
          'A confirmação do endereço excedeu o tempo limite. Tente novamente em instantes.',
        );
      }
      if (resolution.reason === 'rate_limited' || resolution.reason === 'quota_exceeded') {
        throw new ServiceUnavailableException(
          'Limite temporário de consultas de endereço atingido. Aguarde alguns segundos e tente novamente.',
        );
      }
      throw new ServiceUnavailableException(
        'Serviço de geocodificação temporariamente indisponível.',
      );
    }
    if (resolution.status !== 'resolved') {
      // A map starting point is only a visual aid, not a quote or a confirmed address.
      const approx = await this.geocoding.resolveApproximateLocation?.(input.address, scope);
      const anchor = approx?.status === 'resolved' &&
        normalizeAddressText(approx.normalizedAddress?.city) === normalizeAddressText(input.address.city) &&
        normalizeAddressText(approx.normalizedAddress?.state) === normalizeAddressText(input.address.state)
        ? confirmedCoordinatesSchema.safeParse(approx.coordinates) : null;
      throw new UnprocessableEntityException({
        code:'location_confirmation_required',
        message: resolution.status === 'not_found' ? 'Endereço não encontrado. Confira os dados ou confirme o local da entrega.' :
          resolution.reason === 'ambiguous_results' ? 'Encontramos mais de uma localização compatível. Confira os dados ou confirme o ponto no mapa.' :
          'Não foi possível confirmar as coordenadas exatas do imóvel. Confirme o local da entrega.',
        ...(anchor?.success ? {anchor:anchor.data} : {}),
      });
    }

    const validCoords = confirmedCoordinatesSchema.safeParse(resolution.coordinates);
    if (!validCoords.success) {
      throw new ServiceUnavailableException('Coordenadas confirmadas inválidas.');
    }

    const normalizedAddress = normalizeDeliveryAddressForHash(input.address);
    const addressHash = fingerprint(normalizedAddress);

    const { data, error } = await this.db.rpc('create_delivery_quote', {
      p_tenant_id: tenant.id,
      p_store_id: store.id,
      p_address_hash: addressHash,
      p_normalized_address: normalizedAddress,
      p_longitude: validCoords.data.longitude,
      p_latitude: validCoords.data.latitude,
      p_provider: resolution.provider,
      p_precision: resolution.precision,
    });
    if (error) {
      throw new ServiceUnavailableException('Não foi possível calcular a cobertura de entrega.');
    }

    const parsed = deliveryQuoteResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new ServiceUnavailableException('Resposta de cotação geográfica inválida.');
    }
    return parsed.data;
  }

  async createPublicOrder(
    tenantSlug: string,
    storeSlug: string,
    input: CheckoutInput | AuthenticatedCheckoutInput,
    authenticatedConsumer?: { consumerAccountId: string },
    requestId?: string,
  ) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const withDeviceTicket = (result: any) => {
      if (authenticatedConsumer || !result) return result;
      try {
        const ticket = issueDeviceCheckoutTicket({ tenantId: tenant.id, storeId: store.id }, input, result);
        return ticket ? { ...result, deviceProfileTicket: ticket } : result;
      } catch {
        // The optional browser profile must never invalidate an already committed order.
        return result;
      }
    };
    // Retrocompatível com visitantes da main anterior (fingerprint(input)), mantendo
    // vínculo explícito de identidade para consumidores autenticados e isolando o contexto de telemetria.
    const { conversion: conversionContext, ...fingerprintInput } = input as (CheckoutInput | AuthenticatedCheckoutInput) & {
      conversion?: { sessionHash?: string; attributionToken?: string; acceptedItems?: unknown[] };
    };
    const requestHash = authenticatedConsumer
      ? fingerprint({
          authMode: 'consumer',
          consumerAccountId: authenticatedConsumer.consumerAccountId,
          input: fingerprintInput,
        })
      : fingerprint(fingerprintInput);

    const tryFindAuthorizedReplay = async () => {
      const replayRes = await this.db.rpc('find_public_order_replay', {
        p_tenant_id: tenant.id,
        p_store_id: store.id,
        p_idempotency_key: input.idempotencyKey,
        p_request_hash: requestHash,
        p_consumer_account_id: authenticatedConsumer?.consumerAccountId ?? null,
      });
      if (replayRes.error) {
        if (replayRes.error.message?.includes('idempotency_key_reused')) {
          throw new ConflictException('Esta confirmação já foi usada com outro carrinho');
        }
        if (replayRes.error.message?.includes('consumer_not_active')) {
          throw new BadRequestException('Faça login como consumidor para utilizar cashback ou pontos.');
        }
        throw new InternalServerErrorException('Não foi possível verificar a confirmação do pedido.');
      }
      return replayRes.data ?? null;
    };

    const existingReplay = await tryFindAuthorizedReplay();
    if (existingReplay) {
      return withDeviceTicket(existingReplay);
    }

    const isGeographicConfirmation =
      input.fulfillmentType === 'delivery' &&
      Boolean(input.deliveryQuoteId) &&
      !input.deliveryZoneId;

    let snapshots = [] as any[];
    let deliveryAddressHash: string | undefined;
    let couponId: string | undefined;
    let discountCents: number | undefined;
    let customerPhoneHash: string | undefined;
    const authInput = input as AuthenticatedCheckoutInput;
    const cashbackRedeemedCents = authenticatedConsumer ? authInput.cashbackRedeemedCents : undefined;
    const pointsRewardId = authenticatedConsumer ? authInput.pointsRewardId : undefined;

    try {
      if (isGeographicConfirmation) {
        const validStructured = structuredDeliveryAddressSchema.safeParse(input.deliveryAddress);
        if (!validStructured.success) {
          throw new BadRequestException('Endereço estruturado inválido para confirmação geográfica.');
        }
        if (!this.geocoding.isAvailable()) {
          throw new ServiceUnavailableException(
            'Confirmação geográfica bloqueada: provedor de geocodificação indisponível.',
          );
        }
      }

      snapshots = [] as any[];
      for (const item of input.items) {
        if ('itemKind' in item && item.itemKind === 'pizza') {
          if (!this.pizzas) throw new ServiceUnavailableException('Pizzas indisponíveis no momento.');
          const resolved = await this.pizzas.quote(tenant.id, store.id, item.productId, item.pizza);
          if (item.variantId !== resolved.variantId) throw new BadRequestException('Tamanho de pizza inválido.');
          snapshots.push({ itemKind: 'pizza', productId: item.productId, productName: resolved.pizzaName,
            variantId: resolved.variantId, variantName: resolved.sizeName, quantity: item.quantity,
            unitPriceCents: resolved.baseCents, extrasCents: resolved.extrasCents,
            totalCents: resolved.unitTotalCents * item.quantity, notes: item.notes, modifiers: [], pizza: item.pizza });
          continue;
        }
        if ('itemKind' in item && item.itemKind === 'combo') {
          if (!this.combos) {
            throw new ServiceUnavailableException('Combos indisponíveis no momento.');
          }
          const resolved = await this.combos.quote(tenant.id, store.id, {
            comboProductId: item.productId,
            comboVersion: item.combo.comboVersion,
            picks: item.combo.picks,
          });
          if (item.variantId !== resolved.comboVariantId) {
            throw new BadRequestException('Variação de combo inválida.');
          }
          snapshots.push({
            itemKind: 'combo',
            productId: resolved.comboProductId,
            productName: resolved.comboName,
            variantId: resolved.comboVariantId,
            variantName: resolved.comboVariantName,
            quantity: item.quantity,
            unitPriceCents: Number(resolved.baseCents),
            extrasCents: Number(resolved.extrasCents),
            totalCents: Number(resolved.unitTotalCents) * item.quantity,
            modifiers: [],
            combo: { comboVersion: item.combo.comboVersion, picks: item.combo.picks },
          });
          continue;
        }
        const product = await this.catalog.get('catalog_products', tenant.id, item.productId);
        if (product.product_kind === 'combo') {
          throw new BadRequestException('Combos devem ser configurados antes da compra.');
        }
        const variants = await this.catalog.variantsForStore(tenant.id, store.id, item.productId, 100, 0);
        const variant = variants.items.find((row: any) => row.id === item.variantId && row.active && row.availability?.available);
        if (!variant) throw new BadRequestException('Uma variação do carrinho não está disponível');
        const quote = await this.catalog.price(tenant.id, store.id, item.productId, item.variantId, item.selections);
        const links = await this.db.from('catalog_product_groups').select('group_id').eq('tenant_id', tenant.id).eq('product_id', item.productId);
        if (links.error) throw new InternalServerErrorException('Não foi possível validar complementos');
        const groupIds = (links.data ?? []).map(row => row.group_id);
        const groups = groupIds.length ? await this.db.from('catalog_modifier_groups').select('id,name').eq('tenant_id', tenant.id).in('id', groupIds) : { data: [], error: null };
        const options = groupIds.length ? await this.db.from('catalog_modifier_options').select('id,group_id,name,price_cents').eq('tenant_id', tenant.id).in('group_id', groupIds) : { data: [], error: null };
        const optionOverrides = groupIds.length ? await loadProductOptionOverrides(this.db, tenant.id, [item.productId]) : new Map();
        if (groups.error || options.error) throw new InternalServerErrorException('Não foi possível validar complementos');
        const groupNames = new Map((groups.data ?? []).map(group => [group.id, group.name]));
        const optionRows = new Map((options.data ?? []).map(option => [option.id, option]));
        snapshots.push({ productId: product.id, productName: product.name, variantId: variant.id, variantName: variant.name, quantity: item.quantity, unitPriceCents: quote.baseCents, extrasCents: quote.extrasCents, totalCents: quote.totalCents * item.quantity, modifiers: item.selections.map(selection => { const option = optionRows.get(selection.optionId); if (!option) throw new BadRequestException('Complemento inválido'); const ov = optionOverrides.get(`${item.productId}::${option.group_id}`)?.get(option.id); const effPriceCents = typeof ov?.price_cents === 'number' ? ov.price_cents : option.price_cents; return { groupId: option.group_id, groupName: groupNames.get(option.group_id) ?? '', optionId: option.id, optionName: option.name, quantity: selection.quantity, unitPriceCents: effPriceCents, totalCents: effPriceCents * selection.quantity }; }) });
      }
      const calculatedSubtotal = snapshots.reduce((total, item) => total + item.totalCents, 0);
      if (calculatedSubtotal !== input.expectedSubtotalCents) {
        throw new ConflictException('Os preços mudaram. Atualize o carrinho e confirme o novo total.');
      }

      deliveryAddressHash = input.deliveryAddress
        ? fingerprint(normalizeDeliveryAddressForHash(input.deliveryAddress))
        : undefined;

      if (input.couponCode || cashbackRedeemedCents || pointsRewardId) {
        if (!this.marketing) {
          throw new BadRequestException('Módulo promocional indisponível.');
        }
        if (this.entitlements) {
          const ent = await this.entitlements.getEntitlements(tenant.id);
          if (!ent.activeModules.includes('crm_loyalty') || !ent.activeModules.includes('orders')) {
            throw new BadRequestException('Cupons e fidelidade não estão habilitados para esta loja.');
          }
        }
      }

      if (input.couponCode) {
        const couponItems = snapshots.map((s) => ({
          productId: s.productId,
          lineTotalCents: s.totalCents,
        }));
        const couponCheck = await this.marketing!.validateCouponForStore(
          tenant.id,
          store.id,
          {
            code: input.couponCode,
            fulfillmentType: input.fulfillmentType,
            customerPhone: input.customer.phone,
            items: couponItems,
          },
          { consumerAccountId: authenticatedConsumer?.consumerAccountId ?? null },
        );
        if (!couponCheck.valid || !couponCheck.couponId) {
          throw new BadRequestException(couponCheck.reason || 'Cupom inválido ou não aplicável.');
        }
        couponId = couponCheck.couponId;
        discountCents = couponCheck.discountCents;
        customerPhoneHash = hashCustomerPhone(input.customer.phone) ?? undefined;
      }
    } catch (err) {
      // Se um retry concorrente ocorreu logo após commit de um pedido válido (ex.: cupom único ou alteração posterior de preço), retorna replay autorizado.
      const racedReplay = await tryFindAuthorizedReplay();
      if (racedReplay) {
        return withDeviceTicket(racedReplay);
      }
      throw err;
    }

    const payload = {
      ...(input.whatsappConsent==='order-updates-v1' && normalizeBrazilianWhatsappPhone(input.customer.phone) &&
        await whatsappCheckoutAvailable(this.supabase, tenant.id, store.id) ? {whatsappConsent:input.whatsappConsent} : {}),
      consumerAccountId: authenticatedConsumer?.consumerAccountId,
      customerName: input.customer.name,
      customerPhone: input.customer.phone.replace(/\D/g, ''),
      fulfillmentType: input.fulfillmentType,
      deliveryZoneId: input.deliveryZoneId,
      deliveryQuoteId: input.deliveryQuoteId,
      expectedDeliveryFeeCents: input.expectedDeliveryFeeCents,
      deliveryAddressHash,
      allowGeographicQuoteConfirmation: isGeographicConfirmation && this.geocoding.isAvailable(),
      deliveryAddress: input.deliveryAddress,
      paymentMethod: input.paymentMethod,
      changeForCents: input.changeForCents,
      couponId,
      discountCents,
      customerPhoneHash,
      cashbackRedeemedCents,
      pointsRewardId,
      notes: input.notes,
      items: snapshots,
    };

    const { data, error } = await this.db.rpc('create_public_order', {
      p_tenant_id: tenant.id,
      p_store_id: store.id,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_payload: payload,
    });
    if (error?.message?.includes('idempotency_key_reused')) {
      throw new ConflictException('Esta confirmação já foi usada com outro carrinho');
    }
    if (
      error?.message?.includes('delivery_quote_stale') ||
      error?.message?.includes('delivery_fee_mismatch') ||
      error?.message?.includes('delivery_quote_expired')
    ) {
      throw new ConflictException(
        'A cobertura ou a taxa de entrega mudou. Atualize a cotação do endereço e confirme o novo total.',
      );
    }
    if (error?.message?.includes('delivery_address_not_covered')) {
      throw new UnprocessableEntityException(
        'Este endereço está fora da área de cobertura ou em uma região bloqueada.',
      );
    }
    if (error?.message?.includes('store_minimum_order_not_met')) {
      throw new BadRequestException('O valor mínimo de produtos para esta loja não foi atingido.');
    }
    if (error?.message?.includes('geographic_checkout_not_enabled')) {
      throw new ServiceUnavailableException(
        'O checkout geográfico não está habilitado para esta loja.',
      );
    }
    if (
      error?.message?.includes('delivery_quote_not_found') ||
      error?.message?.includes('delivery_quote_address_mismatch')
    ) {
      throw new BadRequestException(
        'A cotação informada é inválida ou não corresponde ao endereço preenchido.',
      );
    }
    if (
      error?.message?.includes('coupon_policy_changed') ||
      error?.message?.includes('coupon_fulfillment_mismatch') ||
      error?.message?.includes('coupon_min_order_not_met') ||
      error?.message?.includes('coupon_first_order_only') ||
      error?.message?.includes('coupon_no_eligible_items')
    ) {
      throw new ConflictException(
        'As regras do cupom mudaram ou não se aplicam a este pedido. Revalide o cupom antes de confirmar.',
      );
    }
    if (error?.message?.includes('coupon_')) {
      throw new ConflictException('O cupom informado não está mais disponível ou atingiu o limite de utilizações.');
    }
    if (
      error?.message?.includes('insufficient_cashback_balance') ||
      error?.message?.includes('insufficient_points_balance') ||
      error?.message?.includes('cashback_program_disabled') ||
      error?.message?.includes('loyalty_program_disabled') ||
      error?.message?.includes('loyalty_reward_unavailable')
    ) {
      throw new ConflictException('O benefício selecionado não está disponível ou o saldo é insuficiente.');
    }
    if (error?.message?.includes('consumer_required_for_loyalty') || error?.message?.includes('consumer_not_active')) {
      throw new BadRequestException('Faça login como consumidor para utilizar cashback ou pontos.');
    }
    if (error?.message?.includes('store_not_accepting_orders')) {
      throw new ConflictException('A loja não está aceitando pedidos neste momento. Atualize o checkout para consultar o estado atual.');
    }
    if (error?.message?.includes('invalid_change_amount')) {
      throw new BadRequestException('O valor informado para troco deve ser maior ou igual ao total do pedido.');
    }
    if (error?.message?.includes('payment_method_not_available')) {
      throw new BadRequestException('A forma de pagamento selecionada não está disponível nesta loja.');
    }
    if (error?.message?.includes('pickup_not_available')) {
      throw new BadRequestException('Retirada na loja não está disponível no momento.');
    }
    if (error?.message?.includes('delivery_not_available')) {
      throw new BadRequestException('Entrega não está disponível ou o endereço está incompleto.');
    }
    if (error?.message?.includes('delivery_zone_not_available')) {
      throw new BadRequestException('Selecione uma região de entrega válida e ativa.');
    }
    if (error?.message?.includes('checkout_not_configured')) {
      throw new ServiceUnavailableException('O checkout desta loja ainda não foi configurado.');
    }
    if (
      /^pizza_.*(changed|unavailable)/.test(error?.message??'') ||
      error?.message?.includes('combo_price_changed') ||
      error?.message?.includes('combo_version_changed') ||
      error?.message?.includes('combo_unavailable') ||
      error?.message?.includes('combo_unavailable_in_store') ||
      error?.message?.includes('combo_outside_schedule') ||
      error?.message?.includes('combo_component_unavailable')
    ) {
      throw new ConflictException('A disponibilidade ou o preço do combo mudou. Revise o combo no carrinho antes de confirmar.');
    }
    if (
      error?.message?.includes('combo_requires_composition') ||
      error?.message?.includes('combo_invalid_variant') ||
      error?.message?.includes('combo_invalid_pick') ||
      error?.message?.includes('combo_group_cardinality') ||
      error?.message?.includes('combo_item_limit') ||
      error?.message?.includes('combo_invalid_selection')
    ) {
      throw new BadRequestException('A seleção do combo é inválida ou está desatualizada. Reconfigure o item e tente novamente.');
    }
    if (error?.message?.includes('invalid_item_snapshot') || error?.message?.includes('invalid_order_payload')) {
      throw new BadRequestException('Os itens do carrinho são inválidos ou estão desatualizados. Revise o carrinho e tente novamente.');
    }
    if (error) {
      const ctx = getRequestContext();
      const reqId = requestId || ctx?.requestId || 'no-req-id';
      const corrId = ctx?.correlationId || reqId;
      const safeCode = String(error.code || 'unknown').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32) || 'unknown';
      new Logger(OrdersService.name).error(
        `create_public_order RPC failed [requestId=${reqId} correlationId=${corrId}] store=${tenantSlug}/${storeSlug} code=${safeCode}`,
      );
      throw new BadRequestException(
        'Não foi possível confirmar o pedido. Revise os dados informados e tente novamente.',
      );
    }
    if (this.notifications && data && !(data as any).replayed && (data as any).id) {
      await this.notifications.syncOrderCreatedSafe({
        tenantId: tenant.id,
        storeId: store.id,
        orderId: String((data as any).id),
        orderNumber: Number((data as any).orderNumber ?? 0),
        origin: 'storefront',
        fulfillmentType: input.fulfillmentType,
        operationalStatus: String((data as any).operationalStatus ?? 'pending'),
        deliveryOwnership: input.fulfillmentType === 'delivery' ? 'merchant' : null,
      });
    }
    if (this.printing && data && !(data as any).replayed && (data as any).id) {
      await this.printing.enqueueAutoPrintForOrderSafe({
        tenantId: tenant.id,
        storeId: store.id,
        orderId: String((data as any).id),
        trigger: 'auto_order_created',
      });
    }
    if (this.conversion && conversionContext && data && !(data as any).replayed && (data as any).id) {
      try {
        await this.conversion.recordOrderAttributionSafe(
          tenant.id,
          store.id,
          String((data as any).id),
          conversionContext.sessionHash,
          conversionContext.attributionToken,
          conversionContext.acceptedItems,
        );
      } catch {
        new Logger(OrdersService.name).warn(`conversion attribution skipped order=${String((data as any).id)}`);
      }
    }
    const orderId = (data as any)?.id ? String((data as any).id) : null;
    const publicToken = (data as any)?.publicToken
      ? String((data as any).publicToken)
      : (data as any)?.public_token
        ? String((data as any).public_token)
        : null;
    let claimProof: string | undefined;
    if (!authenticatedConsumer && orderId && publicToken && input.customer?.phone) {
      const mobileDigits = normalizeBrazilianMobileDigits(String(input.customer.phone));
      const rawKey =
        process.env.CONSUMER_CLAIM_PROOF_SECRET?.trim() ||
        process.env.SUPABASE_SECRET_KEY?.trim() ||
        process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
        '';
      if (mobileDigits && rawKey) {
        const key = createHash('sha256').update(`pedehub-guest-claim-v1:${rawKey}`, 'utf8').digest();
        const exp = Math.floor(Date.now() / 1000) + 7200;
        const payload = Buffer.from(
          JSON.stringify({ v: 1, o: orderId, t: publicToken, tn: tenant.id, s: store.id, p: mobileDigits, exp }),
          'utf8',
        ).toString('base64url');
        const sig = createHmac('sha256', key).update(payload, 'utf8').digest('base64url');
        claimProof = `${payload}.${sig}`;
      }
    }
    return withDeviceTicket(claimProof ? { ...(data as Record<string, unknown>), claimProof } : data);
  }

  async publicDeviceProfile(tenantSlug: string, storeSlug: string, token: unknown, ticket?: unknown) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const scope = { tenantId: tenant.id, storeId: store.id };
    return ticket !== undefined
      ? exchangeDeviceTicket(scope, ticket, token) ?? { profile: null }
      : { profile: readDeviceProfile(scope, token) };
  }

  async validatePublicCoupon(
    tenantSlug: string,
    storeSlug: string,
    input: ValidateCouponInput,
    authenticatedConsumer?: { consumerAccountId: string },
  ) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    if (!this.marketing) {
      throw new BadRequestException('Cupons promocionais não estão disponíveis.');
    }
    if (this.entitlements) {
      const ent = await this.entitlements.getEntitlements(tenant.id);
      if (!ent.activeModules.includes('crm_loyalty') || !ent.activeModules.includes('orders')) {
        throw new BadRequestException('Cupons promocionais não estão habilitados para esta loja.');
      }
    }
    return this.marketing.validateCouponForStore(tenant.id, store.id, input, {
      consumerAccountId: authenticatedConsumer?.consumerAccountId ?? null,
    });
  }

  async publicTracking(token: string): Promise<PublicOrderTrackingResponse> {
    const { data, error } = await this.db
      .from('orders')
      .select(
        'id,public_token,order_number,fulfillment_type,delivery_zone_name,subtotal_cents,delivery_fee_cents,total_cents,payment_method,payment_status,operational_status,assigned_driver_id,assigned_at,created_at,updated_at,delivery_address,stores!inner(name,address,phone),order_items(product_name,variant_name,quantity,total_cents,item_kind,combo_version,composition_snapshot,order_item_modifiers(option_name,quantity)),order_status_history(previous_status,new_status,created_at,reason)',
      )
      .eq('public_token', token)
      .maybeSingle();
    if (error) throw new InternalServerErrorException('Não foi possível consultar o pedido');
    if (!data) throw new NotFoundException('Pedido não encontrado');

    let driverDisplayName: string | null = null;
    if (data.fulfillment_type === 'delivery' && data.assigned_driver_id) {
      const { data: driverProfile } = await this.db
        .from('profiles')
        .select('full_name')
        .eq('id', data.assigned_driver_id)
        .maybeSingle();
      driverDisplayName = sanitizeDriverPublicDisplayName(driverProfile?.full_name);
    }

    const rawHistory = Array.isArray((data as any).order_status_history)
      ? [...(data as any).order_status_history]
      : [];
    rawHistory.sort((a: any, b: any) =>
      String(a.created_at || '').localeCompare(String(b.created_at || '')),
    );

    const statusHistory: PublicOrderStatusHistoryItem[] = [
      {
        status: 'pending',
        previousStatus: null,
        timestamp: String(data.created_at),
        reason: null,
      },
      ...rawHistory.map((entry: any) => ({
        status: entry.new_status as OrderOperationalStatus,
        previousStatus: (entry.previous_status ?? null) as OrderOperationalStatus | null,
        timestamp: String(entry.created_at),
        reason: entry.new_status === 'canceled' && entry.reason ? String(entry.reason) : null,
      })),
    ];

    const rawItems = Array.isArray(data.order_items) ? data.order_items : [];
    const items = rawItems.map((item: any) => {
      const parsedCombo =
        item.item_kind === 'combo' ? parseComboCompositionSnapshot(item.composition_snapshot) : null;
      return {
        product_name: String(item.product_name),
        variant_name: item.item_kind==='pizza'?pizzaHistoricalDescription(item.composition_snapshot):String(item.variant_name),
        ...(item.item_kind==='pizza'?{item_kind:'pizza' as const}:{}),
        quantity: Number(item.quantity),
        total_cents: Number(item.total_cents),
        ...(parsedCombo
          ? {
              item_kind: 'combo' as const,
              combo_version: item.combo_version != null ? Number(item.combo_version) : parsedCombo.comboVersion,
              combo_components: parsedCombo.components.map((c) => ({
                group_name: c.groupName,
                product_name: c.productName,
                variant_name: c.pizza?.flavors?.length
                  ? `${c.variantName} (${c.pizza.flavors.map((f) => `${f.numerator}/${f.denominator} ${f.name}`).join(' + ')})`
                  : c.variantName,
                modifiers: c.modifiers.map((m) => ({
                  option_name: m.optionName,
                  quantity: m.quantity,
                })),
              })),
            }
          : {}),
        ...(Array.isArray(item.order_item_modifiers) && item.order_item_modifiers.length > 0
          ? {
              modifiers: item.order_item_modifiers.map((mod: any) => ({
                option_name: String(mod.option_name),
                quantity: Number(mod.quantity),
              })),
            }
          : {}),
      };
    });

    let deliveryLocation: PublicOrderTrackingResponse['deliveryLocation'] = null;
    if (
      data.id &&
      data.fulfillment_type === 'delivery' &&
      data.operational_status === 'dispatched' &&
      data.assigned_driver_id
    ) {
      try {
        const { data: pos } = await this.db.rpc('delivery_public_position', {
          p_order_id: data.id,
        });
        if (pos && (pos as any).available === true) {
          deliveryLocation = {
            latitude: Number((pos as any).latitude),
            longitude: Number((pos as any).longitude),
            capturedAt: String((pos as any).capturedAt),
            ageSeconds: Number((pos as any).ageSeconds ?? 0),
            approximate: true,
          };
        }
      } catch {
        deliveryLocation = null;
      }
    }

    const approximatePoint = (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return null;
      const a = raw as Record<string, unknown>;
      const lat = a.latitude ?? a.lat, lng = a.longitude ?? a.lng ?? a.lon;
      if (lat == null || lng == null || lat === '' || lng === '') return null;
      const latitude = Number(lat), longitude = Number(lng);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude)>90 || Math.abs(longitude)>180 || (!latitude&&!longitude)) return null;
      return { latitude: Number(latitude.toFixed(3)), longitude: Number(longitude.toFixed(3)) };
    };
    const deliveryMap = deliveryLocation ? {
      store: approximatePoint((data.stores as any).address),
      destination: approximatePoint((data as any).delivery_address),
    } : null;
    return {
      publicToken: String(data.public_token),
      orderNumber: Number(data.order_number),
      fulfillmentType: data.fulfillment_type as 'delivery' | 'pickup',
      subtotalCents: Number((data as any).subtotal_cents ?? data.total_cents),
      deliveryFeeCents: Number((data as any).delivery_fee_cents ?? 0),
      totalCents: Number(data.total_cents),
      paymentMethod: data.payment_method as 'cash' | 'card' | 'pix',
      paymentStatus: data.payment_status as 'pending' | 'paid' | 'canceled' | 'refunded',
      operationalStatus: data.operational_status as OrderOperationalStatus,
      createdAt: String(data.created_at),
      updatedAt: String((data as any).updated_at ?? data.created_at),
      storeName: String((data.stores as any).name),
      storePhone: (data.stores as any).phone ?? null,
      items,
      delivery:
        data.fulfillment_type === 'delivery'
          ? {
              driverAssigned: Boolean((data as any).assigned_driver_id),
              driverDisplayName,
              assignedAt: (data as any).assigned_driver_id
                ? ((data as any).assigned_at ?? null)
                : null,
              zoneName: (data as any).delivery_zone_name ?? null,
            }
          : null,
      statusHistory,
      deliveryLocation,
      deliveryMap,
      etaAvailable: false,
    };
  }

  async listAdmin(tenantId: string, storeId: string, input: { limit: number; offset: number; status?: string; fulfillment?: string; search?: string; activeOnly?: boolean; source?: OrderSourceFilter; beforeCreatedAt?: string; beforeId?: string; canViewFinance?: boolean }) {
    const canViewFinance = input.canViewFinance === true;
    const baseColumns =
      'id,order_number,commercial_version,source,external_provider,external_order_id,external_display_id,external_payment_type,external_payment_status,collection_responsibility,customer_paid_cents,amount_to_collect_cents,has_unmapped_items,customer_name,customer_phone,fulfillment_type,delivery_zone_name,delivery_ownership,delivery_ownership_source,delivery_ownership_evidence,total_cents,payment_method,payment_status,operational_status,assigned_driver_id,assigned_at,assignment_version,created_at,updated_at,order_items(id,quantity,product_name,variant_name,product_id,variant_id,external_item_id,is_unmapped,item_kind,combo_version,composition_snapshot)';
    const financeColumns =
      ',financial_reconciliation_status,platform_fee_cents,platform_net_cents,service_fee_cents,platform_commission_cents,platform_logistics_cost_cents,payment_processing_fee_cents,platform_adjustments_cents,merchant_item_discount_cents,platform_item_discount_cents,merchant_delivery_subsidy_cents,platform_delivery_subsidy_cents,store_charged_delivery_price_cents,expected_payout_cents,demonstrated_payout_cents,confirmed_payout_cents,merchant_funded_discount_cents,platform_funded_discount_cents,financial_provenance,settlement_batch_ref,settled_at';
    let query = this.db
      .from('orders')
      .select(
        canViewFinance ? `${baseColumns.replace(',order_items(', `${financeColumns},order_items(`)}` : baseColumns,
        input.beforeId ? undefined : { count: 'exact' }
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId);
    if (input.activeOnly) query = query.in('operational_status', ['pending', 'accepted', 'preparing', 'ready', 'dispatched']);
    if (input.status) query = query.eq('operational_status', input.status);
    if (input.fulfillment) query = query.eq('fulfillment_type', input.fulfillment);
    const orGroups: string[] = [];
    const cursor = input.beforeCreatedAt && input.beforeId
      ? `created_at.lt.${input.beforeCreatedAt},and(created_at.eq.${input.beforeCreatedAt},id.lt.${input.beforeId})`
      : undefined;
    if (input.source) {
      const expr = buildOrderSourceExpression(input.source);
      if ('or' in expr) orGroups.push(expr.or);
      else query = query.eq(expr.column, expr.value);
    }
    if (cursor) orGroups.push(cursor);
    const classified = input.search ? classifyOrderSearchTerm(input.search) : null;
    if (classified?.kind === 'number') {
      const parts: string[] = [];
      if (classified.digits) {
        const asInt = Number(classified.digits);
        if (Number.isSafeInteger(asInt) && asInt > 0 && asInt <= 2_147_483_647) {
          parts.push(`order_number.eq.${asInt}`);
        }
      }
      if (classified.external) {
        parts.push(`external_display_id.eq.${classified.external}`);
        parts.push(`external_display_id.ilike.%${classified.external}%`);
      }
      if (parts.length > 0) orGroups.push(parts.join(','));
    } else if (classified?.kind === 'text') {
      const safe = classified.text.replace(/[%_,()]/g, '').trim();
      if (safe) {
        orGroups.push(`customer_name.ilike.%${safe}%,external_display_id.ilike.%${safe}%`);
      }
    }
    if (orGroups.length === 1) query = query.or(orGroups[0]!);
    else if (orGroups.length > 1) query = query.or(`and(${orGroups.map((g) => `or(${g})`).join(',')})`);
    const { data, error, count } = await query.order('created_at', { ascending: false }).order('id', { ascending: false }).range(input.offset, input.offset + input.limit - 1);
    if (error) throw new InternalServerErrorException('Não foi possível listar pedidos');
    const rows = data ?? [];
    const driverIds = Array.from(new Set(rows.map((r: any) => r.assigned_driver_id).filter(Boolean))) as string[];
    const driverMap = new Map<string, { id: string; full_name: string; email: string }>();
    if (driverIds.length > 0) {
      const { data: profiles } = await this.db.from('profiles').select('id,full_name,email').in('id', driverIds);
      for (const p of profiles ?? []) {
        driverMap.set(String(p.id), { id: String(p.id), full_name: String(p.full_name || ''), email: String(p.email || '') });
      }
    }
    const items = rows.map((r: any) => {
      const withDriver = r.assigned_driver_id
        ? { ...r, assigned_driver: driverMap.get(String(r.assigned_driver_id)) ?? null }
        : r;
      return canViewFinance ? withDriver : stripManagerialFinanceFromOrder(withDriver);
    });
    return { items, total: count ?? 0 };
  }
  async updateSettings(tenantId: string, storeId: string, input: Record<string, unknown>) {
    const allowed = ['deliveryEnabled', 'pickupEnabled', 'cashEnabled', 'cardEnabled', 'pixEnabled'];
    if (!allowed.some(key => typeof input[key] === 'boolean')) throw new BadRequestException('Informe ao menos uma configuração');
    const current = await this.checkoutConfigByIds(tenantId, storeId);
    const next = {
      delivery_enabled: typeof input.deliveryEnabled === 'boolean' ? input.deliveryEnabled : current.delivery_enabled,
      pickup_enabled: typeof input.pickupEnabled === 'boolean' ? input.pickupEnabled : current.pickup_enabled,
      cash_enabled: typeof input.cashEnabled === 'boolean' ? input.cashEnabled : current.cash_enabled,
      card_enabled: typeof input.cardEnabled === 'boolean' ? input.cardEnabled : current.card_enabled,
      pix_enabled: typeof input.pixEnabled === 'boolean' ? input.pixEnabled : current.pix_enabled,
      updated_at: new Date().toISOString(),
    };
    if (!next.delivery_enabled && !next.pickup_enabled) throw new BadRequestException('Habilite entrega ou retirada');
    if (!next.cash_enabled && !next.card_enabled && !next.pix_enabled) throw new BadRequestException('Habilite uma forma de pagamento');
    const { error } = await this.db.from('store_order_settings').update(next).eq('tenant_id', tenantId).eq('store_id', storeId);
    if (error) throw new InternalServerErrorException('Não foi possível salvar as configurações');
    return this.checkoutConfigByIds(tenantId, storeId);
  }
  private async requireZoneTransitionConfirmation(tenantId: string, storeId: string, wasActive: boolean, willBeActive: boolean, confirmed: unknown) {
    if (wasActive === willBeActive || confirmed === true) return;
    const [mode,zones] = await Promise.all([
      this.db.from('delivery_area_modes').select('mode').eq('tenant_id',tenantId).eq('store_id',storeId).maybeSingle(),
      this.db.from('delivery_zones').select('id').eq('tenant_id',tenantId).eq('store_id',storeId).eq('active',true).limit(2),
    ]);
    if (mode.error || zones.error) throw new InternalServerErrorException('Não foi possível verificar a forma de entrega.');
    if (mode.data?.mode === 'SHADOW' && (willBeActive ? !zones.data?.length : zones.data?.length === 1)) {
      throw new ConflictException('Esta alteração pode mudar a forma de cobrança da entrega. Confirme explicitamente antes de salvar.');
    }
  }
  async addZone(tenantId: string, storeId: string, input: Record<string, unknown>) {
    const name = typeof input.name === 'string' ? input.name.trim() : ''; const fee = input.feeCents;
    if (name.length < 2 || name.length > 100 || !Number.isInteger(fee) || (fee as number) < 0 || (fee as number) > 100000000) throw new BadRequestException('Zona de entrega inválida');
    const active = input.active !== false;
    await this.requireZoneTransitionConfirmation(tenantId, storeId, false, active, input.confirmDeliveryMethodChange);
    const { data, error } = await this.db.from('delivery_zones').insert({ tenant_id: tenantId, store_id: storeId, name, fee_cents: fee, active, position: Number.isInteger(input.position) ? input.position : 0 }).select('id,name,fee_cents,active,position').single();
    if (error?.code === '23505') throw new ConflictException('Já existe uma zona com este nome');
    if (error) throw new InternalServerErrorException('Não foi possível criar a zona'); return data;
  }
  async zones(tenantId: string, storeId: string) {
    const { data, error } = await this.db.from('delivery_zones').select('id,name,fee_cents,active,position').eq('tenant_id', tenantId).eq('store_id', storeId).order('position').order('name');
    if (error) throw new InternalServerErrorException('Não foi possível listar as zonas'); return { items: data ?? [] };
  }
  async updateZone(tenantId: string, storeId: string, id: string, input: Record<string, unknown>) {
    const existing = await this.db.from('delivery_zones').select('id,name,fee_cents,active,position').eq('tenant_id', tenantId).eq('store_id', storeId).eq('id', id).maybeSingle();
    if (existing.error) throw new InternalServerErrorException('Não foi possível consultar a zona'); if (!existing.data) throw new NotFoundException('Zona não encontrada');
    const name = typeof input.name === 'string' ? input.name.trim() : existing.data.name; const fee = input.feeCents === undefined ? existing.data.fee_cents : input.feeCents; const active = input.active === undefined ? existing.data.active : input.active; const position = input.position === undefined ? existing.data.position : input.position;
    if (name.length < 2 || name.length > 100 || !Number.isInteger(fee) || (fee as number) < 0 || (fee as number) > 100000000 || typeof active !== 'boolean' || !Number.isInteger(position) || (position as number) < 0) throw new BadRequestException('Zona de entrega inválida');
    await this.requireZoneTransitionConfirmation(tenantId, storeId, existing.data.active, active, input.confirmDeliveryMethodChange);
    const { data, error } = await this.db.from('delivery_zones').update({ name, fee_cents: fee, active, position, updated_at: new Date().toISOString() }).eq('tenant_id', tenantId).eq('store_id', storeId).eq('id', id).select('id,name,fee_cents,active,position').single();
    if (error?.code === '23505') throw new ConflictException('Já existe uma zona com este nome'); if (error) throw new InternalServerErrorException('Não foi possível atualizar a zona'); return data;
  }
  async checkoutConfigByAdmin(tenantId: string, storeId: string) { return this.checkoutConfigByIds(tenantId, storeId); }
  private async checkoutConfigByIds(tenantId: string, storeId: string) {
    const { data, error } = await this.db.from('store_order_settings').select('delivery_enabled,pickup_enabled,cash_enabled,card_enabled,pix_enabled').eq('tenant_id', tenantId).eq('store_id', storeId).single();
    if (error || !data) throw new InternalServerErrorException('Checkout indisponível'); return data;
  }
  async adminDetail(
    tenantId: string,
    storeId: string,
    id: string,
    options?: { canViewFinance?: boolean; canViewAudit?: boolean },
  ) {
    const canViewFinance = options?.canViewFinance === true;
    const canViewAudit = options?.canViewAudit === true;
    const paymentSelect = canViewFinance ? 'payment_records(*)' : 'payment_records(id,method,status,amount_cents)';
    const { data, error } = await this.db
      .from('orders')
      .select(`*,order_items(*,order_item_modifiers(*,modifier_name:option_name)),${paymentSelect},order_status_history(*)`)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new InternalServerErrorException('Não foi possível consultar pedido'); if (!data) throw new NotFoundException('Pedido não encontrado');

    const sanitizeResult = (row: Record<string, any>) => {
      const finFiltered = canViewFinance
        ? row
        : {
            ...stripManagerialFinanceFromOrder(row),
            payment_records: sanitizePaymentRecordsForOperator(row.payment_records),
          };
      if (canViewAudit) return finFiltered;
      return {
        ...finFiltered,
        order_status_history: sanitizeOperationalHistoryForNonAudit(finFiltered.order_status_history),
        ...(finFiltered.order_driver_assignments !== undefined
          ? { order_driver_assignments: sanitizeDriverAssignmentsForNonAudit(finFiltered.order_driver_assignments) }
          : {}),
      };
    };

    if (!data.assigned_driver_id) return sanitizeResult(data);
    const assignmentColumns = canViewAudit
      ? 'id,previous_driver_id,driver_id,assigned_by_user_id,order_status,assignment_version,reason,created_at'
      : 'id,driver_id,order_status,assignment_version,created_at';
    const [{ data: assignments }, { data: driverProfile }] = await Promise.all([
      this.db
        .from('order_driver_assignments')
        .select(assignmentColumns)
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('order_id', id)
        .order('assignment_version', { ascending: false }),
      this.db.from('profiles').select('id,full_name,email').eq('id', data.assigned_driver_id).maybeSingle(),
    ]);
    return sanitizeResult({
      ...data,
      assigned_driver: driverProfile
        ? { id: String(driverProfile.id), full_name: String(driverProfile.full_name || ''), email: String(driverProfile.email || '') }
        : null,
      order_driver_assignments: assignments ?? [],
    });
  }
  async transition(tenantId: string, storeId: string, id: string, actorId: string, input: OrderStatusTransition) {
    if (input.nextStatus === 'canceled') throw new BadRequestException('Use a operação de cancelamento');
    return this.applyTransition(tenantId, storeId, id, actorId, input);
  }
  async cancel(tenantId: string, storeId: string, id: string, actorId: string, input: OrderStatusTransition) {
    if (input.nextStatus !== 'canceled') throw new BadRequestException('Cancelamento inválido');
    const res = await this.applyTransition(tenantId, storeId, id, actorId, input);
    if (this.marketing) {
      await this.marketing.reverseOrderLoyalty(tenantId, storeId, id, actorId, input.reason).catch(() => null);
    }
    return res;
  }
  async dashboardMetrics(
    tenantId: string,
    storeId: string,
    period: DashboardPeriod,
    now = new Date(),
  ): Promise<CommercialDashboardResponse> {
    const { data: storeRow, error: storeError } = await this.db
      .from('stores')
      .select('settings')
      .eq('tenant_id', tenantId)
      .eq('id', storeId)
      .maybeSingle();
    if (storeError) throw new InternalServerErrorException('Não foi possível consultar a configuração da loja');

    const rawSettings = (storeRow?.settings && typeof storeRow.settings === 'object' ? storeRow.settings : null) as Record<string, unknown> | null;
    const { timezone, timezoneSource } = resolveStoreTimezone(rawSettings?.timezone);

    const todayStr = formatDateInTimezone(now, timezone);
    const daysCount = period === 'today' ? 1 : period === '7d' ? 7 : 30;
    const startDateStr = shiftDateStr(todayStr, -(daysCount - 1));
    const rangeStart = localMidnightToUtc(startDateStr, timezone);

    const dailyMap = new Map<string, DashboardDailyMetric>();
    for (let i = 0; i < daysCount; i += 1) {
      const date = shiftDateStr(startDateStr, i);
      const [, month = '01', day = '01'] = date.split('-');
      dailyMap.set(date, {
        date,
        label: `${day}/${month}`,
        ordersCount: 0,
        eligibleOrdersCount: 0,
        eligibleTotalCents: 0,
        canceledOrdersCount: 0,
      });
    }

    const byStatus = ORDER_OPERATIONAL_STATUSES.reduce(
      (acc, status) => ({ ...acc, [status]: 0 }),
      {} as Record<OrderOperationalStatus, number>,
    );

    let totalOrders = 0;
    let activeOrders = 0;
    let completedOrders = 0;
    let canceledOrders = 0;
    let eligibleTotalCents = 0;
    let canceledTotalCents = 0;
    let deliveryOrders = 0;
    let pickupOrders = 0;
    let paidTotalCents = 0;
    let paidOrdersCount = 0;
    let pendingPaymentTotalCents = 0;
    let pendingPaymentOrdersCount = 0;
    let refundedTotalCents = 0;
    let canceledPaymentTotalCents = 0;

    const PAGE_SIZE = 1000;
    let offset = 0;
    while (true) {
      const { data, error } = await this.db
        .from('orders')
        .select('created_at,total_cents,operational_status,payment_status,fulfillment_type,external_payment_status,collection_responsibility,amount_to_collect_cents')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('created_at', rangeStart.toISOString())
        .lte('created_at', now.toISOString())
        .order('created_at', { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) throw new InternalServerErrorException('Não foi possível consolidar os indicadores do painel');
      const rows = data ?? [];
      for (const row of rows) {
        const totalCents = Number(row.total_cents) || 0;
        const opStatus = String(row.operational_status || 'pending') as OrderOperationalStatus;
        const payStatus = String(row.payment_status || 'pending');
        const fulfillment = String(row.fulfillment_type || '');

        totalOrders += 1;
        if (opStatus in byStatus) byStatus[opStatus] += 1;
        if ((ACTIVE_ORDER_STATUSES as readonly string[]).includes(opStatus)) activeOrders += 1;
        if (opStatus === 'delivered') completedOrders += 1;

        if (opStatus === 'canceled') {
          canceledOrders += 1;
          canceledTotalCents += totalCents;
        } else {
          eligibleTotalCents += totalCents;
        }

        if (fulfillment === 'delivery') deliveryOrders += 1;
        else if (fulfillment === 'pickup') pickupOrders += 1;

        if (payStatus === 'refunded') {
          refundedTotalCents += totalCents;
        } else if (opStatus === 'canceled' || payStatus === 'canceled') {
          canceledPaymentTotalCents += totalCents;
        } else if (row.external_payment_status === 'unknown') {
          // Pagamento não informado pela plataforma não entra como pago nem distorce projeção pendente
        } else if (payStatus === 'paid') {
          paidTotalCents += totalCents;
          paidOrdersCount += 1;
        } else {
          const pendingCollect =
            row.collection_responsibility === 'merchant' &&
            row.amount_to_collect_cents !== null &&
            row.amount_to_collect_cents !== undefined
              ? Number(row.amount_to_collect_cents)
              : totalCents;
          pendingPaymentTotalCents += pendingCollect;
          pendingPaymentOrdersCount += 1;
        }

        const dayKey = formatDateInTimezone(new Date(row.created_at), timezone);
        const bucket = dailyMap.get(dayKey);
        if (bucket) {
          bucket.ordersCount += 1;
          if (opStatus === 'canceled') {
            bucket.canceledOrdersCount += 1;
          } else {
            bucket.eligibleOrdersCount += 1;
            bucket.eligibleTotalCents += totalCents;
          }
        }
      }
      if (rows.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }

    const eligibleOrders = totalOrders - canceledOrders;
    const averageTicketCents = eligibleOrders > 0 ? Math.round(eligibleTotalCents / eligibleOrders) : 0;

    return {
      period,
      timezone,
      timezoneSource,
      rangeStart: rangeStart.toISOString(),
      rangeEnd: now.toISOString(),
      generatedAt: now.toISOString(),
      summary: {
        totalOrders,
        activeOrders,
        completedOrders,
        canceledOrders,
        eligibleOrders,
        eligibleTotalCents,
        averageTicketCents,
        canceledTotalCents,
      },
      fulfillment: {
        deliveryOrders,
        pickupOrders,
      },
      financial: {
        hasOnlinePaymentConfirmation: paidOrdersCount > 0,
        paidTotalCents,
        paidOrdersCount,
        pendingPaymentTotalCents,
        pendingPaymentOrdersCount,
        refundedTotalCents,
        canceledPaymentTotalCents,
      },
      byStatus,
      dailySeries: Array.from(dailyMap.values()),
    };
  }

  private async applyTransition(tenantId: string, storeId: string, id: string, actorId: string, input: OrderStatusTransition) {
    const { data, error } = await this.db.rpc('transition_order_status', { p_tenant_id: tenantId, p_store_id: storeId, p_order_id: id, p_expected_status: input.expectedStatus, p_next_status: input.nextStatus, p_actor_id: actorId, p_reason: input.reason ?? null });
    if (error?.code === 'PT409' || error?.message?.includes('stale_order_status')) throw new ConflictException('O pedido foi atualizado por outro operador. Atualize a central.');
    if (error?.message?.includes('insufficient_inventory')) {
      const detail = error.message.split('insufficient_inventory:')[1]?.trim();
      throw new ConflictException(
        detail
          ? `Estoque insuficiente para o ingrediente "${detail}".`
          : 'Estoque insuficiente para confirmar o pedido.',
      );
    }
    if (error?.message?.includes('order_not_found')) throw new NotFoundException('Pedido não encontrado');
    if (error) throw new BadRequestException('Transição de status não permitida');
    if (this.integrations) {
      await this.integrations
        .enqueueOutboundOrderStatusSync(tenantId, storeId, id, input.nextStatus, input.reason)
        .catch(() => undefined);
    }
    if (this.notifications) {
      try {
        const { data: orderMeta } = await this.db
          .from('orders')
          .select('order_number,source,external_provider,fulfillment_type,delivery_ownership,assigned_driver_id')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('id', id)
          .maybeSingle();
        if (orderMeta) {
          const origin =
            orderMeta.source === '99food' || orderMeta.external_provider === '99food'
              ? '99food'
              : orderMeta.source === 'ifood' || orderMeta.external_provider === 'ifood'
                ? 'ifood'
                : orderMeta.source === 'pos'
                  ? 'pos'
                  : 'storefront';
          await this.notifications.syncOrderStatusTransitionSafe({
            tenantId,
            storeId,
            orderId: id,
            orderNumber: Number(orderMeta.order_number ?? (data as any)?.orderNumber ?? 0),
            origin,
            fulfillmentType: orderMeta.fulfillment_type === 'pickup' ? 'pickup' : 'delivery',
            previousStatus: input.expectedStatus,
            nextStatus: input.nextStatus,
            provider: orderMeta.external_provider ?? null,
            deliveryOwnership: orderMeta.delivery_ownership ?? null,
            assignedDriverId: orderMeta.assigned_driver_id ?? null,
          });
        }
      } catch {
        // Notificação nunca bloqueia ou reverte transição operacional do pedido
      }
    }
    if (this.printing && (input.nextStatus === 'accepted' || input.nextStatus === 'ready')) {
      await this.printing.enqueueAutoPrintForOrderSafe({
        tenantId,
        storeId,
        orderId: id,
        trigger: input.nextStatus === 'accepted' ? 'auto_order_accepted' : 'auto_order_ready',
        actorUserId: actorId,
      });
    }
    return data;
  }

  async updateDeliveryOwnership(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorId: string,
    input: { deliveryOwnership: 'merchant' | 'marketplace'; reason?: string },
  ) {
    const { data: order, error } = await this.db
      .from('orders')
      .select('id,source,external_provider,fulfillment_type,operational_status,delivery_ownership,delivery_ownership_source,delivery_ownership_evidence,delivery_zone_name')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', orderId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar o pedido.');
    }
    if (!order) {
      throw new NotFoundException('Pedido não encontrado nesta loja.');
    }
    if (order.fulfillment_type !== 'delivery') {
      throw new BadRequestException('Apenas pedidos de entrega permitem definir responsabilidade logística.');
    }
    if (order.operational_status === 'delivered' || order.operational_status === 'canceled') {
      throw new ConflictException('Não é possível alterar responsabilidade logística de pedido concluído ou cancelado.');
    }

    const providerLabel =
      order.external_provider === 'ifood' || order.source === 'ifood'
        ? 'ifood'
        : order.external_provider === '99food' || order.source === '99food'
          ? '99food'
          : order.source || 'loja';

    const prevEvidence =
      order.delivery_ownership_evidence &&
      typeof order.delivery_ownership_evidence === 'object' &&
      !Array.isArray(order.delivery_ownership_evidence)
        ? (order.delivery_ownership_evidence as Record<string, unknown>)
        : {};

    const nextZoneName =
      input.deliveryOwnership === 'merchant'
        ? `Entrega própria (${providerLabel})`
        : `Entrega parceira (${providerLabel})`;

    const nowIso = new Date().toISOString();
    const { data: updated, error: updateErr } = await this.db
      .from('orders')
      .update({
        delivery_ownership: input.deliveryOwnership,
        delivery_ownership_source: 'operator_manual',
        delivery_ownership_evidence: {
          ...prevEvidence,
          operatorDecision: input.deliveryOwnership,
          operatorNote: input.reason ?? null,
          updatedAt: nowIso,
        },
        delivery_ownership_updated_at: nowIso,
        delivery_ownership_updated_by: actorId,
        delivery_zone_name: nextZoneName,
        updated_at: nowIso,
      })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', orderId)
      .select('id,delivery_ownership,delivery_ownership_source,delivery_zone_name')
      .single();

    if (updateErr || !updated) {
      throw new InternalServerErrorException('Não foi possível salvar a identificação logística do pedido.');
    }

    await this.db.from('audit_logs').insert({
      tenant_id: tenantId,
      user_id: actorId,
      action: 'ORDER_DELIVERY_OWNERSHIP_UPDATED',
      entity_type: 'orders',
      entity_id: orderId,
      old_values: {
        delivery_ownership: order.delivery_ownership ?? null,
        delivery_ownership_source: order.delivery_ownership_source ?? null,
      },
      new_values: {
        delivery_ownership: input.deliveryOwnership,
        delivery_ownership_source: 'operator_manual',
        reason: input.reason ?? null,
      },
    });

    return updated;
  }

  async listStoreAfterSales(tenantId: string, storeId: string, status?: string) {
    let query = this.db
      .from('consumer_after_sales_requests')
      .select('id,order_id,request_type,subject,message,status,merchant_response,resolved_at,created_at,updated_at,orders(order_number,operational_status,payment_status,total_cents)')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (status && ['open', 'in_review', 'resolved', 'rejected'].includes(status)) {
      query = query.eq('status', status);
    }
    const { data, error } = await query;
    if (error) throw new InternalServerErrorException('Não foi possível consultar solicitações de pós-venda.');
    return { items: data ?? [] };
  }

  async updateStoreAfterSales(
    tenantId: string,
    storeId: string,
    requestId: string,
    actorUserId: string,
    input: { status: 'in_review' | 'resolved' | 'rejected'; merchantResponse: string },
  ) {
    const { data: existing, error: fetchErr } = await this.db
      .from('consumer_after_sales_requests')
      .select('id,status,order_id,request_type')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', requestId)
      .maybeSingle();
    if (fetchErr) throw new InternalServerErrorException('Não foi possível consultar solicitação.');
    if (!existing) throw new NotFoundException('Solicitação não encontrada nesta loja.');

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await this.db
      .from('consumer_after_sales_requests')
      .update({
        status: input.status,
        merchant_response: input.merchantResponse,
        resolved_by_user_id: actorUserId,
        resolved_at: input.status === 'resolved' || input.status === 'rejected' ? nowIso : null,
      })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', requestId)
      .select('*')
      .single();

    if (updErr || !updated) {
      throw new InternalServerErrorException('Não foi possível atualizar a solicitação.');
    }

    await this.db.from('audit_logs').insert({
      tenant_id: tenantId,
      user_id: actorUserId,
      action: 'CONSUMER_AFTER_SALES_UPDATED',
      entity_type: 'consumer_after_sales_requests',
      entity_id: requestId,
      new_values: { status: input.status, requestType: existing.request_type, orderId: existing.order_id },
    });

    return updated;
  }

  async listStoreReviews(tenantId: string, storeId: string) {
    const { data, error } = await this.db
      .from('consumer_order_reviews')
      .select('id,order_id,rating,comment,created_at,orders(order_number)')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw new InternalServerErrorException('Não foi possível listar avaliações da loja.');
    return { items: data ?? [] };
  }
}

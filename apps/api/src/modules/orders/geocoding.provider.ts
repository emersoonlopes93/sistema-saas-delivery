import { Injectable, Logger } from '@nestjs/common';
import {
  GEOAPIFY_ATTRIBUTION_TEXT,
  type DeliveryAddressAutocompleteQuery,
  type DeliveryAddressSuggestion,
  type StructuredDeliveryAddress,
} from '@saas/contracts';
import { createHash } from 'node:crypto';
import { matchesBuildingAddress, rankAddressSuggestions, postalStreetMatches, samePostalLocality, normalizeAddressText } from './address-relevance.js';

export const GEOCODING_PROVIDER = 'GEOCODING_PROVIDER';

export type GeocodePrecision = 'rooftop' | 'range_interpolated' | 'geometric_center' | 'user_confirmed';

export type GeocodingUnavailableReason =
  | 'unconfigured'
  | 'timeout'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'upstream_error';

export type GeocodingInsufficientPrecisionReason =
  | 'approximate_location'
  | 'low_confidence'
  | 'ambiguous_results';

export type GeocodingResolution =
  | {
      status: 'resolved';
      coordinates: { longitude: number; latitude: number };
      provider: string;
      precision: GeocodePrecision;
      confidence?: number;
      normalizedAddress?: {
        zipCode?: string;
        street?: string;
        number?: string;
        neighborhood?: string;
        city?: string;
        state?: string;
      };
    }
  | {
      status: 'not_found' | 'insufficient_precision';
      reason?: GeocodingInsufficientPrecisionReason;
    }
  | {
      status: 'unavailable';
      reason?: GeocodingUnavailableReason;
    };

export type GeocodingAutocompleteResult =
  | {
      status: 'ok';
      suggestions: DeliveryAddressSuggestion[];
      attribution: string;
    }
  | {
      status: 'unavailable';
      reason?: GeocodingUnavailableReason;
    };

export interface StoreAddressLookupInput {
  street?: string | null;
  number?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
}

export interface GeocodingProvider {
  isAvailable(): boolean;
  resolveAddress(
    address: StructuredDeliveryAddress,
    scope: { tenantId: string; storeId: string },
  ): Promise<GeocodingResolution>;
  validateConfirmedLocation?(address: StructuredDeliveryAddress, point: { longitude:number; latitude:number }, scope: {tenantId:string;storeId:string}): Promise<GeocodingResolution>;
  resolveApproximateLocation?(
    address: StoreAddressLookupInput,
    scope: { tenantId: string; storeId: string },
  ): Promise<GeocodingResolution>;
  autocompleteAddress?(
    query: DeliveryAddressAutocompleteQuery,
    scope: { tenantId: string; storeId: string; cityHint?: string; stateHint?: string },
  ): Promise<GeocodingAutocompleteResult>;
}

const BRAZIL_STATE_CODES: Record<string, string> = {
  acre: 'AC',
  alagoas: 'AL',
  amapa: 'AP',
  amapá: 'AP',
  amazonas: 'AM',
  bahia: 'BA',
  ceara: 'CE',
  ceará: 'CE',
  'distrito federal': 'DF',
  'espirito santo': 'ES',
  'espírito santo': 'ES',
  goias: 'GO',
  goiás: 'GO',
  maranhao: 'MA',
  maranhão: 'MA',
  'mato grosso': 'MT',
  'mato grosso do sul': 'MS',
  'minas gerais': 'MG',
  para: 'PA',
  pará: 'PA',
  paraiba: 'PB',
  paraíba: 'PB',
  parana: 'PR',
  paraná: 'PR',
  pernambuco: 'PE',
  piaui: 'PI',
  piauí: 'PI',
  'rio de janeiro': 'RJ',
  'rio grande do norte': 'RN',
  'rio grande do sul': 'RS',
  rondonia: 'RO',
  rondônia: 'RO',
  roraima: 'RR',
  'santa catarina': 'SC',
  'sao paulo': 'SP',
  'são paulo': 'SP',
  sergipe: 'SE',
  tocantins: 'TO',
};

function normalizeBrazilState(stateCode?: unknown, stateName?: unknown): string | null {
  if (typeof stateCode === 'string') {
    const cleaned = stateCode.trim().replace(/^BR-/i, '').toUpperCase();
    if (/^[A-Z]{2}$/.test(cleaned)) return cleaned;
  }
  if (typeof stateName === 'string') {
    const cleaned = stateName.trim();
    if (/^[A-Za-z]{2}$/.test(cleaned)) return cleaned.toUpperCase();
    const mapped = BRAZIL_STATE_CODES[cleaned.toLowerCase()];
    if (mapped) return mapped;
  }
  return null;
}

function normalizeBrazilCep(raw?: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\D/g, '');
  return digits.length === 8 ? digits : null;
}

export function haversineMeters(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function hashCacheKey(prefix: string, payload: unknown): string {
  return createHash('sha256')
    .update(`${prefix}:${JSON.stringify(payload)}`)
    .digest('hex');
}

interface ParsedGeoapifyCandidate {
  id: string;
  label: string;
  longitude: number;
  latitude: number;
  zipCode: string | null;
  street: string | null;
  number: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  countryCode: string | null;
  resultType: DeliveryAddressSuggestion['resultType'];
  matchType: string | null;
  confidence: number;
  buildingConfidence: number;
  precision: DeliveryAddressSuggestion['precision'];
  isConfirmableBuildingLevel: boolean;
}

function parseGeoapifyCandidates(body: any): ParsedGeoapifyCandidate[] {
  const rawItems: any[] = Array.isArray(body?.results)
    ? body.results
    : Array.isArray(body?.features)
      ? body.features.map((f: any) => ({
          ...(f?.properties ?? {}),
          lon: f?.properties?.lon ?? f?.geometry?.coordinates?.[0],
          lat: f?.properties?.lat ?? f?.geometry?.coordinates?.[1],
        }))
      : [];

  const parsed: ParsedGeoapifyCandidate[] = [];
  for (let idx = 0; idx < rawItems.length; idx += 1) {
    const item = rawItems[idx];
    if (!item || typeof item !== 'object') continue;
    const longitude = Number(item.lon);
    const latitude = Number(item.lat);
    if (
      !Number.isFinite(longitude) ||
      !Number.isFinite(latitude) ||
      longitude < -180 ||
      longitude > 180 ||
      latitude < -90 ||
      latitude > 90
    ) {
      continue;
    }

    const countryCode =
      typeof item.country_code === 'string'
        ? item.country_code.trim().toLowerCase()
        : null;
    if (countryCode && countryCode !== 'br') {
      continue;
    }

    const rawType =
      typeof item.result_type === 'string'
        ? item.result_type.trim().toLowerCase()
        : 'unknown';
    const resultType: DeliveryAddressSuggestion['resultType'] = (
      [
        'building',
        'amenity',
        'street',
        'postcode',
        'district',
        'suburb',
        'city',
      ] as const
    ).includes(rawType as any)
      ? (rawType as DeliveryAddressSuggestion['resultType'])
      : 'unknown';

    const matchType =
      typeof item.rank?.match_type === 'string'
        ? item.rank.match_type.trim().toLowerCase()
        : null;
    const confidence = Math.max(
      0,
      Math.min(1, Number(item.rank?.confidence ?? 0)),
    );
    const buildingConfidence = Math.max(
      0,
      Math.min(
        1,
        Number(
          item.rank?.confidence_building_level ??
            (resultType === 'building' || resultType === 'amenity'
              ? confidence
              : 0),
        ),
      ),
    );

    const street =
      typeof item.street === 'string' && item.street.trim().length >= 2
        ? item.street.trim().slice(0, 160)
        : null;
    const number =
      item.housenumber !== undefined &&
      item.housenumber !== null &&
      String(item.housenumber).trim().length >= 1
        ? String(item.housenumber).trim().slice(0, 30)
        : null;
    const neighborhoodRaw = item.suburb ?? item.district ?? item.quarter ?? item.neighbourhood;
    const neighborhood =
      typeof neighborhoodRaw === 'string' && neighborhoodRaw.trim().length >= 2
        ? neighborhoodRaw.trim().slice(0, 100)
        : null;
    const cityRaw = item.city ?? item.municipality ?? item.town ?? item.village;
    const city =
      typeof cityRaw === 'string' && cityRaw.trim().length >= 2
        ? cityRaw.trim().slice(0, 100)
        : null;
    const state = normalizeBrazilState(item.state_code, item.state);
    const zipCode = normalizeBrazilCep(item.postcode);

    const isApproximateMatchType =
      matchType === 'match_by_postcode' ||
      matchType === 'match_by_city_or_disctrict' ||
      matchType === 'match_by_street';

    const isConfirmableBuildingLevel =
      (resultType === 'building' || resultType === 'amenity') &&
      !isApproximateMatchType &&
      Boolean(street) &&
      Boolean(number) &&
      confidence >= 0.65 &&
      buildingConfidence >= 0.6;

    const precision: DeliveryAddressSuggestion['precision'] =
      isConfirmableBuildingLevel
        ? buildingConfidence >= 0.85 &&
          (matchType === 'full_match' ||
            matchType === 'match_by_building' ||
            matchType === null)
          ? 'rooftop'
          : 'range_interpolated'
        : resultType === 'street'
          ? 'geometric_center'
          : 'approximate';

    const fallbackLabel = [
      street ? (number ? `${street}, ${number}` : street) : null,
      neighborhood,
      city ? (state ? `${city} - ${state}` : city) : null,
      zipCode ? `${zipCode.slice(0, 5)}-${zipCode.slice(5)}` : null,
    ]
      .filter(Boolean)
      .join(' · ');

    const label =
      typeof item.formatted === 'string' && item.formatted.trim().length >= 3
        ? item.formatted.trim().slice(0, 300)
        : fallbackLabel || `Endereço (${idx + 1})`;

    const id =
      typeof item.place_id === 'string' && item.place_id.trim().length > 0
        ? item.place_id.trim().slice(0, 160)
        : `geoapify-${idx + 1}-${createHash('sha256').update(label).digest('hex').slice(0, 12)}`;

    parsed.push({
      id,
      label,
      longitude,
      latitude,
      zipCode,
      street,
      number,
      neighborhood,
      city,
      state,
      countryCode,
      resultType,
      matchType,
      confidence,
      buildingConfidence,
      precision,
      isConfirmableBuildingLevel,
    });
  }

  return parsed;
}

export interface GeoapifyProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
  storeRateLimitPerMinute?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Geoapify Geocoding & Autocomplete adapter (03C.5B).
 * Enforces country filter `br`, building-level precision checks, AbortController timeouts,
 * HTTP 429/5xx fail-closed handling, per-store consumption budgets, hashed TTL cache,
 * and sanitized observability (never logging API keys or full customer addresses).
 */
@Injectable()
export class GeoapifyGeocodingProvider implements GeocodingProvider {
  private readonly logger = new Logger(GeoapifyGeocodingProvider.name);
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly maxCacheEntries: number;
  private readonly storeRateLimitPerMinute: number;
  private readonly fetchImpl: typeof fetch;

  private readonly cache = new Map<
    string,
    { expiresAt: number; value: GeocodingResolution | GeocodingAutocompleteResult }
  >();
  private readonly storeBuckets = new Map<
    string,
    { windowStartMs: number; count: number }
  >();

  constructor(options: GeoapifyProviderOptions = {}) {
    this.apiKey = (options.apiKey ?? process.env.GEOAPIFY_API_KEY ?? '').trim();
    this.baseUrl = (
      options.baseUrl ??
      process.env.GEOAPIFY_BASE_URL ??
      'https://api.geoapify.com'
    )
      .trim()
      .replace(/\/+$/, '');
    this.timeoutMs = Math.max(
      200,
      Number(options.timeoutMs ?? process.env.GEOAPIFY_TIMEOUT_MS ?? 3500),
    );
    this.cacheTtlMs = Math.max(
      0,
      Number(options.cacheTtlMs ?? process.env.GEOAPIFY_CACHE_TTL_MS ?? 300_000),
    );
    this.maxCacheEntries = Math.max(10, Number(options.maxCacheEntries ?? 200));
    this.storeRateLimitPerMinute = Math.max(
      1,
      Number(
        options.storeRateLimitPerMinute ??
          process.env.GEOAPIFY_STORE_RATE_LIMIT_PER_MINUTE ??
          60,
      ),
    );
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  isAvailable(): boolean {
    return this.apiKey.length > 0;
  }

  private readCache<T>(key: string): T | null {
    if (this.cacheTtlMs <= 0) return null;
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry.value as T;
  }

  private writeCache(
    key: string,
    value: GeocodingResolution | GeocodingAutocompleteResult,
  ): void {
    if (this.cacheTtlMs <= 0) return;
    if (this.cache.size >= this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(key, {
      expiresAt: Date.now() + this.cacheTtlMs,
      value,
    });
  }

  private consumeStoreQuota(scope: { tenantId: string; storeId: string }): boolean {
    const now = Date.now();
    const bucketKey = `${scope.tenantId}:${scope.storeId}`;
    const existing = this.storeBuckets.get(bucketKey);
    if (!existing || now - existing.windowStartMs >= 60_000) {
      this.storeBuckets.set(bucketKey, { windowStartMs: now, count: 1 });
      return true;
    }
    if (existing.count >= this.storeRateLimitPerMinute) {
      return false;
    }
    existing.count += 1;
    return true;
  }

  private logSanitized(
    level: 'log' | 'warn',
    event: string,
    scope: { tenantId: string; storeId: string },
    meta: Record<string, string | number | boolean | undefined> = {},
  ): void {
    const payload = JSON.stringify({
      event,
      provider: 'geoapify',
      tenantId: scope.tenantId,
      storeId: scope.storeId,
      ...meta,
    });
    if (level === 'warn') {
      this.logger.warn(payload);
    } else {
      this.logger.log(payload);
    }
  }

  private async requestGeoapify(
    endpointPath: '/v1/geocode/search' | '/v1/geocode/autocomplete' | '/v1/geocode/reverse',
    params: Record<string, string>,
    scope: { tenantId: string; storeId: string },
  ): Promise<
    | { ok: true; candidates: ParsedGeoapifyCandidate[] }
    | { ok: false; reason: GeocodingUnavailableReason }
  > {
    if (!this.isAvailable()) {
      return { ok: false, reason: 'unconfigured' };
    }
    if (!this.consumeStoreQuota(scope)) {
      this.logSanitized('warn', 'geoapify_store_budget_exceeded', scope, {
        limitPerMinute: this.storeRateLimitPerMinute,
      });
      return { ok: false, reason: 'quota_exceeded' };
    }

    const searchParams = new URLSearchParams({
      ...params,
      filter: 'countrycode:br',
      lang: 'pt',
      format: 'json',
      apiKey: this.apiKey,
    });
    const url = `${this.baseUrl}${endpointPath}?${searchParams.toString()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = Date.now();

    try {
      const response = await this.fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });

      if (response.status === 429) {
        this.logSanitized('warn', 'geoapify_rate_limited', scope, {
          httpStatus: 429,
          durationMs: Date.now() - startedAt,
        });
        return { ok: false, reason: 'rate_limited' };
      }

      if (!response.ok) {
        this.logSanitized('warn', 'geoapify_upstream_error', scope, {
          httpStatus: response.status,
          durationMs: Date.now() - startedAt,
        });
        return { ok: false, reason: 'upstream_error' };
      }

      const body = await response.json();
      const candidates = parseGeoapifyCandidates(body);
      return { ok: true, candidates };
    } catch (error: any) {
      const isTimeout =
        error?.name === 'AbortError' || controller.signal.aborted;
      this.logSanitized(
        'warn',
        isTimeout ? 'geoapify_timeout' : 'geoapify_network_error',
        scope,
        { durationMs: Date.now() - startedAt },
      );
      return { ok: false, reason: isTimeout ? 'timeout' : 'upstream_error' };
    } finally {
      clearTimeout(timer);
    }
  }

  private async searchPostalStreet(query: DeliveryAddressAutocompleteQuery, city?: string, state?: string): Promise<DeliveryAddressSuggestion[]> {
    if (!city || !state || !/^[A-Z]{2}$/i.test(state)) return [];
    // Strip locality and house number before calling the postal street index.
    let street = normalizeAddressText(query.text).replace(/\s+brasil$/, '').trim();
    for (const suffix of [state, city]) {
      const normalized = normalizeAddressText(suffix);
      if (street.endsWith(' ' + normalized)) street = street.slice(0, -normalized.length).trim();
    }
    street = street.replace(/\s+\d{1,6}[a-z]?$/i, '').trim();
    if (street.length < 3 || street.length > 100 || /^\d/.test(street)) return [];
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),2500);
    try {
      const response=await this.fetchImpl(`https://viacep.com.br/ws/${encodeURIComponent(state.toUpperCase())}/${encodeURIComponent(city)}/${encodeURIComponent(street)}/json/`,{signal:controller.signal,headers:{Accept:'application/json'}});
      if(!response.ok)return [];
      const rows=await response.json();
      if(!Array.isArray(rows))return [];
      const candidates: DeliveryAddressSuggestion[]=rows.slice(0,50).flatMap((row:any)=>{
        const cep=normalizeBrazilCep(row.cep);
        if(!cep || typeof row.logradouro!=='string'||!row.logradouro.trim()||typeof row.bairro!=='string'||!row.bairro.trim()||normalizeAddressText(row.localidade)!==normalizeAddressText(city)||row.uf!==state.toUpperCase())return [];
        return [{suggestionId:`postal-${cep}`,label:`${row.logradouro} · ${row.bairro} · ${row.localidade}/${row.uf} · ${cep.slice(0,5)}-${cep.slice(5)}`.slice(0,300),zipCode:cep,street:row.logradouro.slice(0,160),number:null,neighborhood:row.bairro.slice(0,100),city:row.localidade.slice(0,100),state:row.uf,resultType:'street',confidence:1,precision:'approximate',isConfirmableBuildingLevel:false}];
      });
      return rankAddressSuggestions(candidates,{...query,text:street,city,state}).slice(0,5);
    } catch { return []; } finally { clearTimeout(timer); }
  }

  async validateConfirmedLocation(address: StructuredDeliveryAddress, point: {longitude:number;latitude:number}, scope:{tenantId:string;storeId:string}): Promise<GeocodingResolution> {
    // The service separately requires the submitted postal data to match ViaCEP/BrasilAPI.
    // A pin is not a building-level geocode: we validate a nearby street and locality,
    // and store the explicitly selected destination with its own precision classification.
    const upstream=await this.requestGeoapify('/v1/geocode/reverse',{lat:String(point.latitude),lon:String(point.longitude),limit:'5'},scope);
    if(!upstream.ok)return {status:'unavailable',reason:upstream.reason};
    const match=upstream.candidates.find(c=>c.countryCode==='br' && samePostalLocality(c,address) && postalStreetMatches(c.street,address.street)
      && ['street','building','amenity'].includes(c.resultType)
      && haversineMeters(point.longitude,point.latitude,c.longitude,c.latitude)<=100);
    if(!match)return {status:'insufficient_precision',reason:'approximate_location'};
    return {status:'resolved',coordinates:point,provider:'geoapify_user_confirmed',precision:'user_confirmed',normalizedAddress:{...address}};
  }

  async autocompleteAddress(
    query: DeliveryAddressAutocompleteQuery,
    scope: { tenantId: string; storeId: string; cityHint?: string; stateHint?: string },
  ): Promise<GeocodingAutocompleteResult> {
    if (!this.isAvailable()) {
      return { status: 'unavailable', reason: 'unconfigured' };
    }

    const normalizedQuery = {
      text: query.text.trim().replace(/\s+/g, ' ').toLowerCase(),
      zipCode: query.zipCode ? query.zipCode.replace(/\D/g, '') : '',
      city: (query.city ?? '').trim().toLowerCase(),
      state: (query.state ?? '').trim().toUpperCase(),
      cityHint: (scope.cityHint ?? '').trim().toLowerCase(),
      stateHint: (scope.stateHint ?? '').trim().toUpperCase(),
    };
    const cacheKey = hashCacheKey('autocomplete', normalizedQuery);
    const cached = this.readCache<GeocodingAutocompleteResult>(cacheKey);
    if (cached) {
      return cached;
    }

    const parts = [
      query.text.trim(),
      query.city?.trim(),
      query.state?.trim(),
      query.zipCode ? query.zipCode : undefined,
      'Brasil',
    ].filter(Boolean);

    let upstream = await this.requestGeoapify(
      '/v1/geocode/autocomplete',
      {
        text: parts.join(', '),
        limit: '10',
      },
      scope,
    );

    if (!upstream.ok) {
      if (upstream.reason !== 'rate_limited' && upstream.reason !== 'quota_exceeded') {
        const postal = await this.searchPostalStreet(query,query.city || scope.cityHint,query.state || scope.stateHint);
        if (postal.length) return { status: 'ok', suggestions: postal, attribution: GEOAPIFY_ATTRIBUTION_TEXT };
      }
      return { status: 'unavailable', reason: upstream.reason };
    }

    if(query.zipCode && !rankAddressSuggestions(upstream.candidates,query).length){
      const retry=await this.requestGeoapify('/v1/geocode/autocomplete',{text:[query.text,query.city,query.state,'Brasil'].filter(Boolean).join(', '),limit:'10'},scope);
      if(retry.ok)upstream=retry;
    }
    const geographic: DeliveryAddressSuggestion[] = rankAddressSuggestions(upstream.candidates, query, {
      city: scope.cityHint, state: scope.stateHint,
    })
      .slice(0, 5)
      .map((candidate) => ({
        suggestionId: candidate.id,
        label: candidate.label,
        zipCode: candidate.zipCode,
        street: candidate.street,
        number: candidate.number,
        neighborhood: candidate.neighborhood,
        city: candidate.city,
        state: candidate.state,
        resultType: candidate.resultType,
        confidence: candidate.confidence,
        precision: candidate.precision,
        isConfirmableBuildingLevel: candidate.isConfirmableBuildingLevel,
      }));

    const postal=await this.searchPostalStreet(query,query.city || scope.cityHint,query.state || scope.stateHint);
    const confirmedPostal=postal.map(p=>{
      const requestedNumber = /(?:,\s*|\s)(\d{1,6}[a-z]?)\s*$/i.exec(query.text.trim())?.[1];
      const building=geographic.find(g=>requestedNumber && g.number===requestedNumber && g.isConfirmableBuildingLevel && samePostalLocality(g,{city:p.city!,state:p.state!,neighborhood:p.neighborhood!}) && postalStreetMatches(g.street,p.street!));
      return building ? {...p,number:building.number,resultType:building.resultType,confidence:building.confidence,precision:building.precision,isConfirmableBuildingLevel:true,label:`${p.street}, ${building.number} · ${p.neighborhood} · ${p.city}/${p.state} · ${p.zipCode}`} : p;
    });
    // Postal data outranks stale provider postcodes. If a postal result is absent,
    // still permit a geographic suggestion, but do not silently assert its CEP.
    const suggestions=confirmedPostal.length ? confirmedPostal : geographic.map(g => ({
      ...g, zipCode: null,
      label: [ [g.street, g.number].filter(Boolean).join(', '), g.neighborhood, [g.city,g.state].filter(Boolean).join('/') ].filter(Boolean).join(' · ').slice(0,300) || g.label,
    }));
    const result: GeocodingAutocompleteResult = {
      status: 'ok',
      suggestions,
      attribution: GEOAPIFY_ATTRIBUTION_TEXT,
    };
    this.writeCache(cacheKey, result);
    return result;
  }

  async resolveAddress(
    address: StructuredDeliveryAddress,
    scope: { tenantId: string; storeId: string },
  ): Promise<GeocodingResolution> {
    if (!this.isAvailable()) {
      return { status: 'unavailable', reason: 'unconfigured' };
    }

    const cleanCep = address.zipCode.replace(/\D/g, '');
    const normalizedInput = {
      zipCode: cleanCep,
      street: address.street.trim().replace(/\s+/g, ' ').toLowerCase(),
      number: address.number.trim().replace(/\s+/g, ' ').toLowerCase(),
      neighborhood: address.neighborhood.trim().replace(/\s+/g, ' ').toLowerCase(),
      city: address.city.trim().replace(/\s+/g, ' ').toLowerCase(),
      state: (address.state ?? '').trim().toUpperCase(),
    };
    const cacheKey = hashCacheKey('resolve', normalizedInput);
    const cached = this.readCache<GeocodingResolution>(cacheKey);
    if (cached) {
      return cached;
    }

    const params: Record<string, string> = {
      housenumber: address.number.trim(),
      street: address.street.trim(),
      postcode: `${cleanCep.slice(0, 5)}-${cleanCep.slice(5)}`,
      city: address.city.trim(),
      limit: '5',
    };
    if (address.neighborhood?.trim()) {
      params.suburb = address.neighborhood.trim();
    }
    if (address.state?.trim()) {
      params.state = address.state.trim().toUpperCase();
    }

    let upstream = await this.requestGeoapify(
      '/v1/geocode/search',
      params,
      scope,
    );
    if (!upstream.ok) {
      return { status: 'unavailable', reason: upstream.reason };
    }

    // Some providers still index a city-wide legacy CEP. Retry once without
    // postcode only with explicit UF and a complete address; the exact
    // building/street/city/UF checks below remain mandatory.
    if (cleanCep.length === 8 && address.state?.trim() &&
        !upstream.candidates.some(candidate => matchesBuildingAddress(candidate, address))) {
      const { postcode: _postcode, ...withoutPostcode } = params;
      const fallback = await this.requestGeoapify('/v1/geocode/search', withoutPostcode, scope);
      if (fallback.ok && fallback.candidates.some(candidate => matchesBuildingAddress(candidate, address))) {
        upstream = fallback;
      }
    }

    if (upstream.candidates.length === 0) {
      const notFound: GeocodingResolution = { status: 'not_found' };
      this.writeCache(cacheKey, notFound);
      return notFound;
    }

    const requestedNumber = address.number.trim().toLowerCase();
    const isSn = requestedNumber === 's/n' || requestedNumber === 'sn';
    const normalizeText = (val?: string | null) =>
      (val ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
    const requestedState = (address.state ?? '').trim().toUpperCase();
    const requestedNeighborhood = normalizeText(address.neighborhood);

    const buildingMatches = upstream.candidates.filter(candidate => matchesBuildingAddress(candidate, address));

    if (buildingMatches.length === 0) {
      const first = upstream.candidates[0]!;
      const firstNumber = (first.number ?? '').trim().toLowerCase();
      const firstNumberMatches = !isSn && firstNumber.length > 0 && firstNumber === requestedNumber;
      const isNonBuildingMatch =
        (first.resultType !== 'building' && first.resultType !== 'amenity') ||
        !firstNumberMatches;
      const reason: GeocodingInsufficientPrecisionReason = isNonBuildingMatch
        ? 'approximate_location'
        : 'low_confidence';
      const insufficient: GeocodingResolution = {
        status: 'insufficient_precision',
        reason,
      };
      this.writeCache(cacheKey, insufficient);
      return insufficient;
    }

    // Prioriza candidatos que realmente correspondem a UF, CEP e bairro informados pelo cliente
    let narrowed = buildingMatches;
    if (requestedState) {
      const byState = narrowed.filter((c) => c.state === requestedState);
      if (byState.length > 0) narrowed = byState;
    }
    if (cleanCep.length === 8) {
      const byExactCep = narrowed.filter((c) => c.zipCode === cleanCep);
      if (byExactCep.length > 0) {
        narrowed = byExactCep;
      } else {
        const byPrefixCep = narrowed.filter((c) => c.zipCode?.slice(0, 5) === cleanCep.slice(0, 5));
        if (byPrefixCep.length > 0) narrowed = byPrefixCep;
      }
    }
    if (requestedNeighborhood) {
      const byNeighborhood = narrowed.filter((c) => {
        const cn = normalizeText(c.neighborhood);
        return (
          cn.length > 0 &&
          (cn === requestedNeighborhood ||
            cn.includes(requestedNeighborhood) ||
            requestedNeighborhood.includes(cn))
        );
      });
      if (byNeighborhood.length > 0) narrowed = byNeighborhood;
    }

    const top = narrowed[0]!;

    // Detect ambiguous candidates only among compatible filtered candidates
    const competing = narrowed
      .slice(1)
      .find(
        (candidate) =>
          Math.abs(top.confidence - candidate.confidence) <= 0.1 &&
          (haversineMeters(
            top.longitude,
            top.latitude,
            candidate.longitude,
            candidate.latitude,
          ) > 150 ||
            (candidate.zipCode &&
              top.zipCode &&
              candidate.zipCode !== top.zipCode)),
      );

    if (competing) {
      const ambiguous: GeocodingResolution = {
        status: 'insufficient_precision',
        reason: 'ambiguous_results',
      };
      this.writeCache(cacheKey, ambiguous);
      return ambiguous;
    }

    const resolvedPrecision: GeocodePrecision =
      top.precision === 'rooftop' ? 'rooftop' : 'range_interpolated';

    const resolved: GeocodingResolution = {
      status: 'resolved',
      coordinates: {
        longitude: top.longitude,
        latitude: top.latitude,
      },
      provider: 'geoapify',
      precision: resolvedPrecision,
      confidence: top.confidence,
      normalizedAddress: {
        zipCode: cleanCep,
        street: top.street ?? address.street.trim(),
        number: top.number ?? address.number.trim(),
        neighborhood: top.neighborhood ?? address.neighborhood.trim(),
        city: top.city ?? address.city.trim(),
        state: top.state ?? address.state?.trim().toUpperCase(),
      },
    };
    this.writeCache(cacheKey, resolved);
    return resolved;
  }

  /**
   * Resolucao progressiva para localizacao operacional da loja (pino/centralizacao do mapa),
   * tolerando enderecos sem numero de edificio ou sem CEP completo sem afetar a precisao do checkout.
   */
  async resolveApproximateLocation(
    address: StoreAddressLookupInput,
    scope: { tenantId: string; storeId: string },
  ): Promise<GeocodingResolution> {
    if (!this.isAvailable()) {
      return { status: 'unavailable', reason: 'unconfigured' };
    }

    const street = typeof address.street === 'string' ? address.street.trim() : '';
    const number = typeof address.number === 'string' ? address.number.trim() : '';
    const neighborhood = typeof address.neighborhood === 'string' ? address.neighborhood.trim() : '';
    const city = typeof address.city === 'string' ? address.city.trim() : '';
    const state = typeof address.state === 'string' ? address.state.trim().toUpperCase() : '';
    const cleanCep = typeof address.zipCode === 'string' ? address.zipCode.replace(/\D/g, '') : '';

    if (!city && !street && cleanCep.length !== 8) {
      return { status: 'not_found' };
    }

    const cacheKey = hashCacheKey('store_origin_approx', {
      street: street.toLowerCase(),
      number: number.toLowerCase(),
      neighborhood: neighborhood.toLowerCase(),
      city: city.toLowerCase(),
      state,
      zipCode: cleanCep,
    });
    const cached = this.readCache<GeocodingResolution>(cacheKey);
    if (cached) {
      return cached;
    }

    const queries: Array<Record<string, string>> = [];
    if (street && (city || cleanCep.length === 8)) {
      const q: Record<string, string> = { street, limit: '1' };
      if (number && !/^s\/?n$/i.test(number)) q.housenumber = number;
      if (neighborhood) q.suburb = neighborhood;
      if (cleanCep.length === 8) q.postcode = `${cleanCep.slice(0, 5)}-${cleanCep.slice(5)}`;
      if (city) q.city = city;
      if (state) q.state = state;
      queries.push(q);
    }
    if (neighborhood && city) {
      queries.push({
        text: [neighborhood, city, state, 'Brasil'].filter(Boolean).join(', '),
        limit: '1',
      });
    }
    if (city || cleanCep.length === 8) {
      const q: Record<string, string> = { limit: '1' };
      if (city) q.city = city;
      if (state) q.state = state;
      if (!city && cleanCep.length === 8) q.postcode = `${cleanCep.slice(0, 5)}-${cleanCep.slice(5)}`;
      queries.push(q);
    }

    for (const params of queries) {
      const upstream = await this.requestGeoapify('/v1/geocode/search', params, scope);
      if (!upstream.ok) {
        return { status: 'unavailable', reason: upstream.reason };
      }
      const top = upstream.candidates[0];
      if (!top) continue;

      const resolvedPrecision: GeocodePrecision =
        top.precision === 'rooftop' || top.precision === 'range_interpolated'
          ? top.precision
          : 'geometric_center';

      const resolved: GeocodingResolution = {
        status: 'resolved',
        coordinates: {
          longitude: top.longitude,
          latitude: top.latitude,
        },
        provider: 'geoapify',
        precision: resolvedPrecision,
        confidence: top.confidence,
        normalizedAddress: {
          zipCode: top.zipCode ?? (cleanCep.length === 8 ? cleanCep : undefined),
          street: top.street ?? (street || undefined),
          number: top.number ?? (number || undefined),
          neighborhood: top.neighborhood ?? (neighborhood || undefined),
          city: top.city ?? (city || undefined),
          state: top.state ?? (state || undefined),
        },
      };
      this.writeCache(cacheKey, resolved);
      return resolved;
    }

    const notFound: GeocodingResolution = { status: 'not_found' };
    this.writeCache(cacheKey, notFound);
    return notFound;
  }
}

/**
 * Default commercial provider when GEOAPIFY_API_KEY is absent.
 * Blocks geographic approval safely instead of guessing or using CEP-only coordinates.
 */
@Injectable()
export class UnconfiguredGeocodingProvider implements GeocodingProvider {
  isAvailable(): boolean {
    return false;
  }

  async resolveAddress(): Promise<GeocodingResolution> {
    return { status: 'unavailable', reason: 'unconfigured' };
  }

  async autocompleteAddress(): Promise<GeocodingAutocompleteResult> {
    return { status: 'unavailable', reason: 'unconfigured' };
  }
}

/**
 * Deterministic local test adapter used exclusively in disposable local test harnesses
 * when GEOAPIFY_API_KEY is not set. Never makes network calls and is disabled in production.
 */
@Injectable()
export class DeterministicHarnessGeocodingProvider implements GeocodingProvider {
  isAvailable(): boolean {
    return (
      process.env.NODE_ENV !== 'production' &&
      process.env.GEO_HARNESS_DETERMINISTIC_GEOCODER === '1' &&
      process.env.GEO_HARNESS_GEOCODER_OFFLINE !== '1'
    );
  }

  async autocompleteAddress(
    query: DeliveryAddressAutocompleteQuery,
  ): Promise<GeocodingAutocompleteResult> {
    if (!this.isAvailable()) {
      return { status: 'unavailable', reason: 'unconfigured' };
    }
    const text = query.text.trim().toLowerCase();
    if (text.includes('inexistente') || text.includes('nao-encontrada')) {
      return {
        status: 'ok',
        suggestions: [],
        attribution: GEOAPIFY_ATTRIBUTION_TEXT,
      };
    }
    if (text.includes('aproximad') || text.includes('sem-numero')) {
      return {
        status: 'ok',
        suggestions: [
          {
            suggestionId: 'harness-approx-1',
            label: 'Avenida Paulista - Bela Vista, São Paulo - SP, 01310-100',
            zipCode: '01310100',
            street: 'Avenida Paulista',
            number: null,
            neighborhood: 'Bela Vista',
            city: 'São Paulo',
            state: 'SP',
            resultType: 'street',
            confidence: 0.72,
            precision: 'geometric_center',
            isConfirmableBuildingLevel: false,
          },
        ],
        attribution: GEOAPIFY_ATTRIBUTION_TEXT,
      };
    }
    return {
      status: 'ok',
      suggestions: [
        {
          suggestionId: 'harness-building-1000',
          label: 'Avenida Paulista, 1000 - Bela Vista, São Paulo - SP, 01310-100',
          zipCode: '01310100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
          state: 'SP',
          resultType: 'building',
          confidence: 0.96,
          precision: 'rooftop',
          isConfirmableBuildingLevel: true,
        },
      ],
      attribution: GEOAPIFY_ATTRIBUTION_TEXT,
    };
  }

  async resolveAddress(address: StructuredDeliveryAddress): Promise<GeocodingResolution> {
    if (!this.isAvailable()) {
      return { status: 'unavailable', reason: 'unconfigured' };
    }

    const street = address.street.trim().toLowerCase();
    const neighborhood = address.neighborhood.trim().toLowerCase();
    const zip = address.zipCode.replace(/\D/g, '');

    if (street.includes('indisponivel') || street.includes('falha-geocoder')) {
      return { status: 'unavailable', reason: 'upstream_error' };
    }
    if (street.includes('inexistente') || street.includes('nao-encontrada')) {
      return { status: 'not_found' };
    }
    if (street.includes('apenas-cep') || street.includes('cep-only')) {
      return { status: 'insufficient_precision', reason: 'approximate_location' };
    }
    if (street.includes('ambiguo') || street.includes('ambigua')) {
      return { status: 'insufficient_precision', reason: 'ambiguous_results' };
    }

    // Exact boundary test point on polygon [-46.65,-23.56] -> [-46.63,-23.54]
    if (street.includes('fronteira') || street.includes('limite')) {
      return {
        status: 'resolved',
        coordinates: { longitude: -46.63, latitude: -23.55 },
        provider: 'local-deterministic-harness',
        precision: 'rooftop',
      };
    }

    // Exclusion area test point
    if (street.includes('bloqueada') || street.includes('exclusao') || neighborhood.includes('bloqueado')) {
      return {
        status: 'resolved',
        coordinates: { longitude: -46.642, latitude: -23.552 },
        provider: 'local-deterministic-harness',
        precision: 'rooftop',
      };
    }

    // Outside coverage test point
    if (street.includes('fora') || street.includes('distante') || zip === '99999000') {
      return {
        status: 'resolved',
        coordinates: { longitude: -46.85, latitude: -23.75 },
        provider: 'local-deterministic-harness',
        precision: 'rooftop',
      };
    }

    // Secondary / outer band test point
    if (street.includes('secundaria') || street.includes('faixa-2') || zip === '01311000') {
      return {
        status: 'resolved',
        coordinates: { longitude: -46.625, latitude: -23.55 },
        provider: 'local-deterministic-harness',
        precision: 'rooftop',
      };
    }

    // Default central covered point (inside [-46.65,-23.56]..[-46.63,-23.54])
    return {
      status: 'resolved',
      coordinates: { longitude: -46.64, latitude: -23.55 },
      provider: 'local-deterministic-harness',
      precision: 'rooftop',
    };
  }
}

export function createDefaultGeocodingProvider(): GeocodingProvider {
  if (process.env.GEOAPIFY_API_KEY?.trim()) {
    return new GeoapifyGeocodingProvider();
  }
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.GEO_HARNESS_DETERMINISTIC_GEOCODER === '1'
  ) {
    return new DeterministicHarnessGeocodingProvider();
  }
  return new UnconfiguredGeocodingProvider();
}

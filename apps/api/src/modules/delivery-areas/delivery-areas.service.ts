import { BadRequestException, ConflictException, Inject, Injectable, InternalServerErrorException, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { createDeliveryAreaInputSchema, deliveryAreaResponseSchema, deliveryCoverageDecisionSchema, type DeliveryAreaInput, type StructuredDeliveryAddress } from '@saas/contracts';
import { Geometry, Point } from 'wkx';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { createHash } from 'node:crypto';
import { GEOCODING_PROVIDER, type GeocodePrecision, type GeocodingProvider } from '../orders/geocoding.provider.js';

export type StoreOriginResult = {
  status: 'resolved' | 'missing_address' | 'not_found' | 'unavailable';
  storeName: string | null;
  addressLabel: string | null;
  coordinates: { longitude: number; latitude: number } | null;
  source: 'store_address' | 'geocoding' | 'unconfigured' | 'none';
  precision: GeocodePrecision | null;
};

function parseFiniteNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function extractDirectCoordinates(obj: unknown): { longitude: number; latitude: number } | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const r = obj as Record<string, unknown>;
  const lat = parseFiniteNumber(r.latitude ?? r.lat);
  const lng = parseFiniteNumber(r.longitude ?? r.lng ?? r.lon);
  if (lat === null || lng === null) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180 || (lat === 0 && lng === 0)) return null;
  return { longitude: lng, latitude: lat };
}

function formatStoreAddressLabel(address: Record<string, unknown> | null): string | null {
  if (!address) return null;
  const street = typeof address.street === 'string' ? address.street.trim() : '';
  const number = typeof address.number === 'string' ? address.number.trim() : '';
  const neighborhood = typeof address.neighborhood === 'string' ? address.neighborhood.trim() : '';
  const city = typeof address.city === 'string' ? address.city.trim() : '';
  const state = typeof address.state === 'string' ? address.state.trim().toUpperCase() : '';
  const line1 = street ? (number ? `${street}, ${number}` : street) : '';
  const cityState = city ? (state ? `${city} - ${state}` : city) : '';
  const label = [line1, neighborhood, cityState].filter(Boolean).join(' · ');
  return label || null;
}

type Scope = { tenantId: string; storeId: string; actorId: string };
type Filter = { limit: number; offset: number; effect?: string; kind?: string; active?: boolean };
// The explicit casts request full-precision HEXEWKB instead of GeoJSON rounded by PostgREST.
const areaColumns='id,tenant_id,store_id,name,description,effect,kind,geometry::text,center::text,radius_meters,min_distance_meters,max_distance_meters,priority,fee_cents,active,version,created_at,updated_at';

/** PostgREST can return GeoJSON with CRS or HEXEWKB, depending on version/configuration. */
export function decodeSpatial(value: unknown): Geometry {
  let result: Geometry;
  if (typeof value==='string' && /^(?:[0-9a-fA-F]{2})+$/.test(value) && value.length<=200000) result=Geometry.parse(Buffer.from(value,'hex'));
  else if (value && typeof value==='object' && !Array.isArray(value)) {
    const geo=value as Record<string,any>;const crs=geo.crs;
    if (crs && (crs.type!=='name'||crs.properties?.name!=='EPSG:4326')) throw new Error('Invalid spatial reference');
    if (!['Point','Polygon','MultiPolygon'].includes(geo.type)||!Array.isArray(geo.coordinates)) throw new Error('Invalid spatial representation');
    result=Geometry.parseGeoJSON({type:geo.type,coordinates:geo.coordinates});result.srid=4326;
  } else throw new Error('Invalid spatial representation');
  if (result.srid !== 4326 || result.hasZ || result.hasM) throw new Error('Invalid spatial reference');
  return result;
}
export function toDatabaseArea(area: DeliveryAreaInput, scope: Scope) {
  const shape=area.shape;
  const geometry='geometry' in shape ? Geometry.parseGeoJSON(shape.geometry) : new Point(shape.center.longitude,shape.center.latitude);
  geometry.srid=4326;
  return { tenant_id:scope.tenantId, store_id:scope.storeId, name:area.name, description:area.description ?? null, effect:area.effect, kind:shape.kind,
    geometry:'geometry' in shape ? geometry.toEwkt() : null, center:'center' in shape ? geometry.toEwkt() : null,
    radius_meters:shape.kind==='radius'?shape.radiusMeters:null, min_distance_meters:shape.kind==='distance_band'?shape.minDistanceMeters:null,
    max_distance_meters:shape.kind==='distance_band'?shape.maxDistanceMeters:null, priority:area.priority, fee_cents:area.feeCents, active:area.active, updated_by:scope.actorId };
}
export function fromDatabaseArea(row: any) {
  const kind=row.kind;
  const shape=kind==='polygon'||kind==='multipolygon' ? {kind,geometry:decodeSpatial(row.geometry).toGeoJSON()} : (()=>{
    const point=decodeSpatial(row.center); if (!(point instanceof Point)) throw new Error('Invalid center');
    const center={longitude:point.x,latitude:point.y};
    return kind==='radius' ? {kind,center,radiusMeters:row.radius_meters} : {kind,center,minDistanceMeters:row.min_distance_meters,maxDistanceMeters:row.max_distance_meters};
  })();
  return deliveryAreaResponseSchema.parse({id:row.id,tenantId:row.tenant_id,storeId:row.store_id,version:Number(row.version),createdAt:row.created_at,updatedAt:row.updated_at,
    area:{name:row.name,description:row.description,effect:row.effect,shape,feeCents:row.fee_cents,priority:row.priority,active:row.active}});
}
@Injectable()
export class DeliveryAreasService {
  private readonly storeOriginCache = new Map<string, { addressHash: string; expiresAt: number; value: StoreOriginResult }>();

  private readonly storeOriginInFlight = new Map<string, Promise<StoreOriginResult>>();

  constructor(
    private readonly supabase: SupabaseService,
    @Optional() @Inject(GEOCODING_PROVIDER) private readonly geocoding?: GeocodingProvider,
  ) {}
  private get db() { return this.supabase.getAdminClient(); }
  private convert(row: unknown) { try { return fromDatabaseArea(row); } catch { throw new ServiceUnavailableException('Não foi possível interpretar a área salva.'); } }
  private fail(error: any): never {
    if (['23514','22P02','22023','22003','23502'].includes(error?.code)) throw new BadRequestException('Área ou geometria inválida. Revise os limites e as coordenadas.');
    throw new ServiceUnavailableException('Não foi possível acessar as áreas de entrega.');
  }
  async list(scope: Scope, filter: Filter) {
    let q=this.db.from('delivery_areas').select(areaColumns,{count:'exact'}).eq('tenant_id',scope.tenantId).eq('store_id',scope.storeId);
    if(filter.effect) q=q.eq('effect',filter.effect); if(filter.kind) q=q.eq('kind',filter.kind); if(filter.active!==undefined) q=q.eq('active',filter.active);
    const {data,error,count}=await q.order('created_at',{ascending:false}).order('id',{ascending:false}).range(filter.offset,filter.offset+filter.limit-1);
    if(error)this.fail(error);return {items:(data??[]).map(row=>this.convert(row)),total:count??0,limit:filter.limit,offset:filter.offset};
  }
  async get(scope: Scope,id: string) {
    const {data,error}=await this.db.from('delivery_areas').select(areaColumns).eq('tenant_id',scope.tenantId).eq('store_id',scope.storeId).eq('id',id).maybeSingle();
    if(error)this.fail(error);if(!data)throw new NotFoundException('Área não encontrada.');return this.convert(data);
  }
  async create(scope: Scope,area: DeliveryAreaInput,requestKey:string) {
    const valid=createDeliveryAreaInputSchema.parse(area);
    const canonical=(value:any):any=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.keys(value).sort().reduce((out:Record<string,unknown>,key)=>{out[key]=canonical(value[key]);return out},{}):value;
    const hash=createHash('sha256').update(JSON.stringify(canonical(valid))).digest('hex');
    const {data,error}=await this.db.rpc('create_delivery_area_once',{p_tenant_id:scope.tenantId,p_store_id:scope.storeId,p_actor_id:scope.actorId,p_request_key:requestKey,p_payload_hash:hash,p_area:toDatabaseArea(valid,scope)});
    if(error?.code==='PT409')throw new ConflictException('Esta chave já foi usada com outros dados.');
    if(error)this.fail(error);if(!data||typeof data.id!=='string')throw new InternalServerErrorException('Não foi possível confirmar a gravação.');return this.get(scope,data.id);
  }
  async update(scope: Scope,id: string,expectedVersion: number,area: DeliveryAreaInput) {
    const {tenant_id: _tenant,store_id: _store,...changes}=toDatabaseArea(area,scope);
    const {data,error}=await this.db.from('delivery_areas').update(changes).eq('tenant_id',scope.tenantId).eq('store_id',scope.storeId).eq('id',id).eq('version',expectedVersion).select(areaColumns).maybeSingle();
    if(error)this.fail(error);if(data)return this.convert(data);
    const existing=await this.db.from('delivery_areas').select('id').eq('tenant_id',scope.tenantId).eq('store_id',scope.storeId).eq('id',id).maybeSingle();
    if(existing.error)this.fail(existing.error);if(!existing.data)throw new NotFoundException('Área não encontrada.');
    throw new ConflictException('A área foi alterada por outro operador. Recarregue a versão salva.');
  }
  async getMode(scope: Scope) {
    const [modeResult, zones, areas, settings] = await Promise.all([
      this.db.from('delivery_area_modes').select('mode').eq('tenant_id', scope.tenantId).eq('store_id', scope.storeId).maybeSingle(),
      this.db.from('delivery_zones').select('id').eq('tenant_id', scope.tenantId).eq('store_id', scope.storeId).eq('active', true).limit(1),
      this.db.from('delivery_areas').select('id').eq('tenant_id', scope.tenantId).eq('store_id', scope.storeId).eq('active', true).eq('effect', 'allow').limit(1),
      this.db.from('store_order_settings').select('delivery_enabled').eq('tenant_id', scope.tenantId).eq('store_id', scope.storeId).maybeSingle(),
    ]);
    if (modeResult.error || zones.error || areas.error || settings.error) this.fail(modeResult.error ?? zones.error ?? areas.error ?? settings.error);
    if (modeResult.data && modeResult.data.mode !== 'LEGACY' && modeResult.data.mode !== 'SHADOW') throw new ServiceUnavailableException('Modo de entrega indisponível.');
    const mode = modeResult.data?.mode ?? 'LEGACY';
    const hasActiveLegacyZones = Boolean(zones.data?.length);
    const hasActiveDeliveryAreas = Boolean(areas.data?.length);
    const method = hasActiveLegacyZones ? 'neighborhood' : mode === 'SHADOW' && hasActiveDeliveryAreas ? 'distance_map' : null;
    return { mode, hasActiveLegacyZones, hasActiveDeliveryAreas, method, deliveryEnabled: settings.data?.delivery_enabled === true };
  }
  async activateCheckoutMethod(scope: Scope, method: 'neighborhood' | 'distance_map') {
    const current = await this.getMode(scope);
    if (method === 'distance_map') {
      if (current.hasActiveLegacyZones) throw new ConflictException('Desative as regiões por bairro antes de ativar entrega por distância ou mapa. Nenhuma taxa foi alterada.');
      if (!current.hasActiveDeliveryAreas) throw new BadRequestException('Cadastre uma área ativa que permita entregas.');
    } else if (!current.hasActiveLegacyZones) {
      throw new BadRequestException('Cadastre pelo menos um bairro ou região ativa antes de escolher esta modalidade.');
    }
    await this.setMode(scope, method === 'distance_map' ? 'SHADOW' : 'LEGACY');
    return this.getMode(scope);
  }
  async previewPoint(scope: Scope, point: { longitude: number; latitude: number }) {
    const {data,error}=await this.db.rpc('evaluate_delivery_coverage_point',{p_tenant_id:scope.tenantId,p_store_id:scope.storeId,p_longitude:point.longitude,p_latitude:point.latitude});
    if(error) throw new ServiceUnavailableException('Não foi possível testar a cobertura.');
    const parsed=deliveryCoverageDecisionSchema.safeParse(data);
    if(!parsed.success) throw new ServiceUnavailableException('Resposta de cobertura inválida.');
    let distanceFromAreaCenterMeters: number | null = null;
    if (parsed.data.decision === 'allowed') {
      const area = await this.get(scope, parsed.data.areaId);
      const shape = area.area.shape;
      if (shape.kind === 'distance_band' || shape.kind === 'radius') {
        const rad = (degrees: number) => degrees * Math.PI / 180;
        const dLat = rad(point.latitude - shape.center.latitude);
        const dLon = rad(point.longitude - shape.center.longitude);
        const a = Math.sin(dLat/2)**2 + Math.cos(rad(shape.center.latitude))*Math.cos(rad(point.latitude))*Math.sin(dLon/2)**2;
        distanceFromAreaCenterMeters = Math.round(6371000 * 2 * Math.asin(Math.sqrt(Math.min(1,a))));
      }
    }
    return {coverage: parsed.data, distanceFromAreaCenterMeters};
  }
  async previewAddress(scope: Scope, address: StructuredDeliveryAddress) {
    if (!this.geocoding?.isAvailable()) throw new ServiceUnavailableException('Busca de endereço indisponível. Teste pelo mapa.');
    const result = await this.geocoding.resolveAddress(address, {tenantId: scope.tenantId, storeId: scope.storeId});
    if (result.status !== 'resolved') throw new BadRequestException('Não foi possível confirmar o endereço. Revise os dados ou teste pelo mapa.');
    return this.previewPoint(scope, result.coordinates);
  }
  async setMode(scope: Scope,mode: 'LEGACY'|'SHADOW') {
    const {data,error}=await this.db.from('delivery_area_modes').upsert({tenant_id:scope.tenantId,store_id:scope.storeId,mode},{onConflict:'store_id'}).select('mode').single();
    if(error)this.fail(error);if(!data || data.mode!==mode)throw new ServiceUnavailableException('Não foi possível confirmar o modo.');return {mode:data.mode};
  }
  async testPoint(scope: Scope,point: {longitude:number;latitude:number}) {
    const {data,error}=await this.db.rpc('test_delivery_coverage',{p_tenant_id:scope.tenantId,p_store_id:scope.storeId,p_longitude:point.longitude,p_latitude:point.latitude});
    if(error)throw new ServiceUnavailableException('Teste de cobertura indisponível.');
    const parsed=deliveryCoverageDecisionSchema.safeParse(data);if(!parsed.success)throw new ServiceUnavailableException('Resposta de cobertura inválida.');return parsed.data;
  }

  async getStoreOrigin(scope: Pick<Scope, 'tenantId' | 'storeId'>): Promise<StoreOriginResult> {
    const { data: store, error } = await this.db
      .from('stores')
      .select('name, address, settings')
      .eq('tenant_id', scope.tenantId)
      .eq('id', scope.storeId)
      .maybeSingle();

    if (error || !store) {
      return {
        status: 'unavailable',
        storeName: null,
        addressLabel: null,
        coordinates: null,
        source: 'none',
        precision: null,
      };
    }

    const storeName = typeof store.name === 'string' && store.name.trim() ? store.name.trim() : null;
    const rawAddress = store.address && typeof store.address === 'object' && !Array.isArray(store.address)
      ? (store.address as Record<string, unknown>)
      : null;
    const addressLabel = formatStoreAddressLabel(rawAddress);

    const directCoords =
      extractDirectCoordinates(rawAddress) ?? extractDirectCoordinates(store.settings);
    if (directCoords) {
      return {
        status: 'resolved',
        storeName,
        addressLabel,
        coordinates: directCoords,
        source: 'store_address',
        precision: 'rooftop',
      };
    }

    const street = typeof rawAddress?.street === 'string' ? rawAddress.street.trim() : '';
    const number = typeof rawAddress?.number === 'string' ? rawAddress.number.trim() : '';
    const neighborhood = typeof rawAddress?.neighborhood === 'string' ? rawAddress.neighborhood.trim() : '';
    const city = typeof rawAddress?.city === 'string' ? rawAddress.city.trim() : '';
    const state = typeof rawAddress?.state === 'string' ? rawAddress.state.trim().toUpperCase() : '';
    const zipCode = typeof rawAddress?.zipCode === 'string' ? rawAddress.zipCode.trim() : '';
    const cleanCep = zipCode.replace(/\D/g, '');

    if (!city && !street && cleanCep.length !== 8) {
      return {
        status: 'missing_address',
        storeName,
        addressLabel,
        coordinates: null,
        source: 'none',
        precision: null,
      };
    }

    const cacheKey = `${scope.tenantId}:${scope.storeId}`;
    const addressHash = createHash('sha256')
      .update(JSON.stringify({ street, number, neighborhood, city, state, cleanCep }))
      .digest('hex');
    const cached = this.storeOriginCache.get(cacheKey);
    if (cached && cached.addressHash === addressHash && Date.now() < cached.expiresAt) {
      return { ...cached.value, storeName, addressLabel };
    }

    if (!this.geocoding?.isAvailable()) {
      return {
        status: 'unavailable',
        storeName,
        addressLabel,
        coordinates: null,
        source: 'unconfigured',
        precision: null,
      };
    }

    // Radar polls every few seconds. Share concurrent lookups of the same
    // address, bound memory, and briefly cache misses/outages as well as hits.
    const flightKey = `${cacheKey}:${addressHash}`;
    const pending = this.storeOriginInFlight.get(flightKey);
    if (pending) return { ...await pending, storeName, addressLabel };
    const unavailable: StoreOriginResult = {
      status: 'unavailable', storeName, addressLabel, coordinates: null,
      source: 'geocoding', precision: null,
    };
    if (this.storeOriginInFlight.size >= 500) return unavailable;
    const geocoding = this.geocoding;
    const lookup = (async (): Promise<StoreOriginResult> => {
      try {
        let resolution = null;
        if (street && number && cleanCep.length === 8 && city) {
          const exact = await geocoding.resolveAddress(
            {
              street, number, neighborhood: neighborhood || 'Centro', city,
              ...(state ? { state } : {}), zipCode: cleanCep,
            },
            { tenantId: scope.tenantId, storeId: scope.storeId },
          );
          if (exact.status === 'resolved' || exact.status === 'unavailable') resolution = exact;
        }
        if (!resolution && geocoding.resolveApproximateLocation) {
          resolution = await geocoding.resolveApproximateLocation(
            { street, number, neighborhood, city, state, zipCode },
            { tenantId: scope.tenantId, storeId: scope.storeId },
          );
        }
        const coordinates = resolution?.status === 'resolved'
          ? extractDirectCoordinates(resolution.coordinates) : null;
        if (resolution?.status === 'resolved' && coordinates) {
          return {
            status: 'resolved', storeName, addressLabel, coordinates,
            source: 'geocoding', precision: resolution.precision,
          };
        }
        return {
          ...unavailable,
          status: resolution?.status === 'unavailable' ? 'unavailable' : 'not_found',
        };
      } catch {
        return unavailable;
      }
    })();
    this.storeOriginInFlight.set(flightKey, lookup);
    try {
      const result = await lookup;
      if (this.storeOriginCache.size >= 500) {
        const oldest = this.storeOriginCache.keys().next().value;
        if (oldest) this.storeOriginCache.delete(oldest);
      }
      this.storeOriginCache.set(cacheKey, {
        addressHash,
        expiresAt: Date.now() + (result.status === 'resolved' ? 900_000 : 60_000),
        value: result,
      });
      return result;
    } finally {
      this.storeOriginInFlight.delete(flightKey);
    }
  }
}

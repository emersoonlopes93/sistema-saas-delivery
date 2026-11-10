import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createDeliveryAreaInputSchema, deliveryAreaResponseSchema, deliveryCoverageDecisionSchema, type DeliveryAreaInput } from '@saas/contracts';
import { Geometry, Point } from 'wkx';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { createHash } from 'node:crypto';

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
  constructor(private readonly supabase: SupabaseService) {}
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
    const {data,error}=await this.db.from('delivery_area_modes').select('mode').eq('tenant_id',scope.tenantId).eq('store_id',scope.storeId).maybeSingle();
    if(error)this.fail(error);if(data && data.mode!=='LEGACY' && data.mode!=='SHADOW')throw new ServiceUnavailableException('Modo de entrega indisponível.');return {mode:data?.mode??'LEGACY'};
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
}

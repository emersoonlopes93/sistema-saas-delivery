import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException, Optional, Inject } from '@nestjs/common';
import type { PizzaDefinitionInput, PizzaSelection, PizzaSnapshot, PizzaStoreInput } from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CommercialScopeService, type CommercialActor } from './commercial-scope.js';
import { CatalogService } from './catalog.service.js';

@Injectable()
export class PizzasService {
  constructor(private readonly supabase: SupabaseService, private readonly scope: CommercialScopeService,
    @Optional() @Inject(CatalogService) private readonly catalog?:CatalogService) {}
  private get db() { return this.supabase.getAdminClient(); }
  private check(error: any): void {
    if (!error) return;
    const message = String(error.message ?? '');
    if(message.includes('pizza_store_changed'))throw new ConflictException('A configuração da unidade mudou. Seu formulário foi preservado. Carregue a configuração atual e revise antes de salvar.');
    if(message.includes('pizza_creation_conflict'))throw new ConflictException('Esta tentativa pertence a outro cadastro. Abra um novo formulário.');
    if (/pizza_(revision|version|flavor)_changed/.test(message)) throw new ConflictException('A configuração mudou. Atualize a pizza e confirme novamente.');
    if (/pizza_.*unavailable|pizza_not_found/.test(message)) throw new NotFoundException('Pizza, tamanho ou sabor indisponível nesta loja.');
    if (/pizza_invalid|modifier_|price_overflow/.test(message) || ['23503','23514','23505'].includes(error.code)) throw new BadRequestException('Configuração de pizza inválida. Confira tamanhos, sabores e complementos.');
    throw new InternalServerErrorException('Não foi possível acessar as pizzas.');
  }
  private async rpc(name: string, args: Record<string, unknown>): Promise<any> {
    const result = await this.db.rpc(name, args); this.check(result.error); return result.data;
  }
  async list(tenantId: string, storeId: string) {
    const defs = await this.db.from('catalog_pizza_definitions').select('*').eq('tenant_id',tenantId).order('updated_at',{ascending:false}).limit(100);
    if(defs.error&&['42P01','PGRST205'].includes(defs.error.code))return {items:[]};
    this.check(defs.error);
    const ids = (defs.data ?? []).map((d:any)=>d.product_id);
    if (!ids.length) return {items:[]};
    const [products,stores] = await Promise.all([
      this.db.from('catalog_products').select('id,name,description,category_id,image_path').eq('tenant_id',tenantId).in('id',ids),
      this.db.from('catalog_pizza_stores').select('*').eq('tenant_id',tenantId).eq('store_id',storeId).in('product_id',ids),
    ]);
    this.check(products.error); this.check(stores.error);
    const p = new Map((products.data??[]).map((row:any)=>[row.id,row]));
    const s = new Map((stores.data??[]).map((row:any)=>[row.product_id,row]));
    return {items:(defs.data??[]).map((d:any)=>({...d,product:p.get(d.product_id),store:s.get(d.product_id)??null}))};
  }
  async flavors(tenantId: string) {
    const res=await this.db.from('catalog_pizza_flavors').select('id,name,description,active,updated_at').eq('tenant_id',tenantId).order('name').limit(1000);
    this.check(res.error); return {items:res.data??[]};
  }
  async saveFlavor(actor:CommercialActor,id:string,input:{name:string;description:string|null;active:boolean;expectedUpdatedAt?:string}) {
    await this.scope.assertTenantWide(actor);
    return this.rpc('pizza_save_flavor',{p_tenant_id:actor.tenantId,p_flavor_id:id,p_input:input,p_actor_id:actor.userId});
  }
  async create(actor:CommercialActor,input:{name:string;categoryId:string;description:string|null;requestId?:string}) {
    await this.scope.assertTenantWide(actor);
    return this.rpc('pizza_create_draft',{p_tenant_id:actor.tenantId,p_category_id:input.categoryId,p_name:input.name,p_description:input.description,p_actor_id:actor.userId,p_request_id:input.requestId??null});
  }
  async save(actor:CommercialActor,productId:string,input:PizzaDefinitionInput,publish:boolean) {
    await this.scope.assertTenantWide(actor);
    const {expectedRevision,...definition}=input;
    return this.rpc('pizza_save_definition',{p_tenant_id:actor.tenantId,p_product_id:productId,p_expected_revision:expectedRevision,p_definition:definition,p_actor_id:actor.userId,p_publish:publish});
  }
  async store(actor:CommercialActor,productId:string,input:PizzaStoreInput) {
    await this.scope.assertStoreScope(actor,actor.storeId);
    return this.rpc('pizza_set_store',{p_tenant_id:actor.tenantId,p_store_id:actor.storeId,p_product_id:productId,p_config:input,p_actor_id:actor.userId});
  }
  async setStatus(actor:CommercialActor,id:string,expectedRevision:number,status:'published'|'paused'|'archived'){
    await this.scope.assertTenantWide(actor);
    return this.rpc('pizza_set_status',{p_tenant_id:actor.tenantId,p_product_id:id,p_expected_revision:expectedRevision,p_status:status,p_actor_id:actor.userId});
  }
  async quote(tenantId:string,storeId:string,productId:string,selection:PizzaSelection):Promise<PizzaSnapshot & {compositionHash:string}> {
    return this.rpc('resolve_pizza_sale',{p_tenant_id:tenantId,p_store_id:storeId,p_product_id:productId,p_selection:selection});
  }
  async publicMenu(tenantId:string,storeId:string,productId:string|null=null):Promise<import('@saas/contracts').PizzaPublicDetail[]> {
    const res=await this.db.rpc('pizza_public_menu',{p_tenant_id:tenantId,p_store_id:storeId,p_product_id:productId});
    if (res.error && ['PGRST202','42P01','42883'].includes(res.error.code)) return [];
    this.check(res.error);
    const rows:import('@saas/contracts').PizzaPublicDetail[]=res.data??[];
    if(!rows.length)return rows;
    const images=await this.db.from('catalog_products').select('id,image_path').eq('tenant_id',tenantId).in('id',rows.map((p)=>p.id));this.check(images.error);
    const paths=(images.data??[]).filter((p:any)=>p.image_path?.startsWith(`${tenantId}/${p.id}/`)).map((p:any)=>p.image_path as string);
    const urls=new Map<string,string>();
    if(paths.length){const signed=await this.db.storage.from('catalog-images').createSignedUrls(paths,600);if(!signed.error)for(const image of signed.data??[])if(image.path&&image.signedUrl&&!image.error)urls.set(image.path,image.signedUrl);}
    const byId=new Map((images.data??[]).map((p:any)=>[p.id,urls.get(p.image_path)??null]));
    return rows.map((p)=>({...p,imageUrl:byId.get(p.id)??null}));
  }
  async uploadImage(actor:CommercialActor,id:string,file?:{buffer:Buffer;originalname:string;mimetype:string}){
    await this.scope.assertTenantWide(actor);if(!this.catalog)throw new InternalServerErrorException('Serviço de imagens indisponível.');
    return this.catalog.uploadComboImage(actor.tenantId,id,file,'pizza');
  }
  async removeImage(actor:CommercialActor,id:string){
    await this.scope.assertTenantWide(actor);if(!this.catalog)throw new InternalServerErrorException('Serviço de imagens indisponível.');
    return this.catalog.removeComboImage(actor.tenantId,id,'pizza');
  }
}

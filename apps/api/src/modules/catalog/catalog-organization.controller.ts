import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpException, InternalServerErrorException, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { pizzaDefinitionSchema } from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CommercialScopeService, type CommercialActor } from './commercial-scope.js';
import { CatalogService } from './catalog.service.js';
import { CombosService } from './combos.service.js';
import { PizzasService } from './pizzas.service.js';

const sectionSchema = z.object({
  section: z.enum(['categories','products','groups','options']),
  parentId: z.string().uuid().optional(),
}).strict();
const orderSchema = sectionSchema.extend({
  expected: z.array(z.string().uuid()).min(1).max(1000),
  order: z.array(z.string().uuid()).min(1).max(1000),
});
const actionSchema = z.object({
  section: z.enum(['categories','products']),
  id: z.string().uuid(),
  expectedUpdatedAt: z.string().datetime({offset:true}),
  expectedStatus: z.enum(['active','draft','paused','archived']),
  action: z.enum(['archive','restore','pause','activate','move']),
  categoryId: z.string().uuid().optional(),
}).strict();
function parse<T extends z.ZodTypeAny>(schema:T,value:unknown):z.output<T> {
  const result=schema.safeParse(value);
  if (!result.success) throw new BadRequestException('Confira os dados da organização do cardápio.');
  return result.data;
}
function actor(req:any):CommercialActor {
  return {tenantId:req.tenant.id,storeId:req.store.id,userId:req.user.id,role:req.tenant.role};
}
function permission(value: CommercialActor, code: Parameters<typeof hasPermission>[1]) {
  if (!hasPermission(value.role as Parameters<typeof hasPermission>[0],code)) throw new ForbiddenException('Seu perfil não pode realizar esta alteração.');
}
function failure(error:{code?:string;message?:string}):never {
  if (error.code==='40001'||error.message?.includes('organization_conflict')) throw new ConflictException('O cardápio mudou. Confira a lista atual antes de tentar novamente.');
  if (error.code==='22023') throw new BadRequestException('A lista de organização não é válida.');
  throw new InternalServerErrorException('Não foi possível alterar a organização do cardápio.');
}

@Controller('catalog/organization')
@UseGuards(AuthGuard,TenantGuard,StoreGuard,PermissionsGuard,EntitlementsGuard)
@RequireModule('catalog')
export class CatalogOrganizationController {
  constructor(private readonly supabase:SupabaseService,private readonly scope:CommercialScopeService,
    private readonly catalog:CatalogService,private readonly combos:CombosService,private readonly pizzas:PizzasService) {}

  private db(){return this.supabase.getAdminClient();}
  private checkParent(input:z.infer<typeof sectionSchema>, reorder=false) {
    if ((input.section==='options'&&!input.parentId)||(reorder&&input.section==='products'&&!input.parentId)||(Boolean(input.parentId)&&!['products','options'].includes(input.section))) throw new BadRequestException('Selecione a categoria ou o grupo.');
  }
  private reorderPermission(a:CommercialActor,section:z.infer<typeof sectionSchema>['section']) {
    if(section==='groups'||section==='options') permission(a,Permissions.CATALOG_MANAGE_MODIFIERS);
    else {
      permission(a,Permissions.CATALOG_UPDATE);
      if(section==='products') permission(a,Permissions.CATALOG_COMMERCIAL_MANAGE);
    }
  }

  @Get() @RequirePermissions(Permissions.CATALOG_VIEW)
  async list(@Req() req:any,@Query() query:unknown) {
    const input=parse(sectionSchema,query); this.checkParent(input);
    const a=actor(req);
    const result=await this.db().rpc('catalog_organization_snapshot',{p_tenant_id:a.tenantId,p_section:input.section,p_parent_id:input.parentId??null});
    if(result.error) failure(result.error);
    const items=Array.isArray(result.data?.items)?result.data.items:[];
    let canReorder=false;
    const tenantWide=await this.scope.hasTenantWideScope(a);
    if(tenantWide) {
      try {this.reorderPermission(a,input.section);canReorder=input.section!=='products'||Boolean(input.parentId);} catch { /* read-only */ }
    }
    return {items:items.slice(0,1000),complete:items.length<=1000,canReorder,canManage:tenantWide&&hasPermission(a.role as Parameters<typeof hasPermission>[0],Permissions.CATALOG_UPDATE),canCommercial:tenantWide&&hasPermission(a.role as Parameters<typeof hasPermission>[0],Permissions.CATALOG_COMMERCIAL_MANAGE)};
  }

  @Post('reorder') @RequirePermissions(Permissions.CATALOG_VIEW)
  async reorder(@Req() req:any,@Body() body:unknown) {
    const input=parse(orderSchema,body);this.checkParent(input,true);
    const a=actor(req);this.reorderPermission(a,input.section);
    await this.scope.assertTenantWide(a);
    if(new Set(input.order).size!==input.order.length||new Set(input.expected).size!==input.expected.length||
      input.order.length!==input.expected.length||input.order.some(id=>!input.expected.includes(id))) throw new BadRequestException('A ordem deve conter todos os itens uma única vez.');
    const result=await this.db().rpc('catalog_organization_reorder',{p_tenant_id:a.tenantId,p_section:input.section,p_parent_id:input.parentId??null,p_expected:input.expected,p_order:input.order});
    if(result.error) failure(result.error);
    return {changed:result.data};
  }

  @Post('actions') @RequirePermissions(Permissions.CATALOG_UPDATE)
  async actions(@Req() req:any,@Body() body:unknown) {
    const input=parse(z.object({items:z.array(actionSchema).min(1).max(20)}).strict(),body);
    if(new Set(input.items.map(x=>x.section+':'+x.id)).size!==input.items.length) throw new BadRequestException('Selecione cada item uma única vez.');
    await this.scope.assertTenantWide(actor(req));
    const results:Array<{id:string;ok:boolean;message?:string}>=[];
    // Bounded parallelism reduces HTTP overhead without unbounded database fan-out.
    for(let i=0;i<input.items.length;i+=3) {
      results.push(...await Promise.all(input.items.slice(i,i+3).map(async item=>{
        try {await this.action(req,item);return {id:item.id,ok:true};}
        catch(e) {return {id:item.id,ok:false,message:e instanceof HttpException?e.message:'Não foi possível concluir a alteração.'};}
      })));
    }
    return {results};
  }

  @Post('action') @RequirePermissions(Permissions.CATALOG_UPDATE)
  async action(@Req() req:any,@Body() body:unknown) {
    const input=parse(actionSchema,body);
    const a=actor(req);await this.scope.assertTenantWide(a);
    const stale=()=>new ConflictException('Este item mudou. Confira a lista atual antes de tentar novamente.');
    if(input.section==='categories') {
      if(!['archive','restore'].includes(input.action)) throw new BadRequestException('Ação não disponível para categorias.');
      const current=await this.catalog.get('catalog_categories',a.tenantId,input.id);
      const target=input.action==='restore';
      if(current.updated_at!==input.expectedUpdatedAt||current.active===target||
        input.expectedStatus!==(current.active?'active':'archived')) throw stale();
      // Do not cascade to product states. The category disappears from sale while inactive.
      const result=await this.db().from('catalog_categories').update({active:target}).eq('tenant_id',a.tenantId).eq('id',input.id).eq('updated_at',input.expectedUpdatedAt).select('id').maybeSingle();
      if(result.error) failure(result.error);
      if(!result.data) throw stale();
      return {ok:true};
    }

    const current=await this.catalog.get('catalog_products',a.tenantId,input.id);
    if(current.updated_at!==input.expectedUpdatedAt) throw stale();
    const kind=current.product_kind??'simple';
    if(kind!=='simple') permission(a,Permissions.CATALOG_COMMERCIAL_MANAGE);
    const pizza=kind==='pizza'?await this.pizzas.getOne(a.tenantId,a.storeId,input.id):null;
    const combo=kind==='combo'?await this.combos.get(a.tenantId,a.storeId,input.id):null;
    const raw=pizza?.status??combo?.status??current.status;
    const status=raw==='published'?'active':raw==='inactive'?'paused':raw;
    if(status!==input.expectedStatus) throw stale();

    if(input.action==='restore') {
      if(status!=='archived') throw stale();
      const result=await this.db().rpc('catalog_organization_restore',{p_tenant_id:a.tenantId,p_product_id:input.id,p_expected:input.expectedUpdatedAt,p_actor_id:a.userId});
      if(result.error) failure(result.error);
      return {ok:true};
    }
    if(status==='archived') throw stale();
    if(input.action==='move') {
      if(!input.categoryId||kind==='pizza') throw new BadRequestException('Para mudar a categoria de uma pizza, use o editor de pizzas.');
      const category=await this.catalog.get('catalog_categories',a.tenantId,input.categoryId);
      if(!category.active) throw new BadRequestException('Escolha uma categoria ativa.');
      if(kind==='combo') return this.combos.updateMetadata(a,input.id,{ name:current.name,description:current.description,categoryId:input.categoryId,expectedUpdatedAt:input.expectedUpdatedAt });
      return this.catalog.updateProduct(a.tenantId,a.storeId,input.id,{ name:current.name,description:current.description,category_id:input.categoryId,expectedUpdatedAt:input.expectedUpdatedAt });
    }
    if(input.action==='pause'&&status!=='active'||input.action==='activate'&&!['draft','paused'].includes(status)) throw stale();
    if(input.action==='archive'||input.action==='pause'){
      if(pizza) return this.pizzas.setStatus(a,input.id,pizza.revision,input.action==='archive'?'archived':'paused');
      if(combo) return this.combos.setStatus(a,input.id,input.action==='archive'?'archived':'paused');
      return this.catalog.updateProduct(a.tenantId,a.storeId,input.id,{name:current.name,description:current.description,category_id:current.category_id,status:input.action==='archive'?'archived':'inactive',expectedUpdatedAt:input.expectedUpdatedAt});
    }
    if(input.action==='activate') {
      const category=await this.catalog.get('catalog_categories',a.tenantId,current.category_id);
      if(!category.active) throw new BadRequestException('Ative a categoria antes de publicar este item.');
    }
    if(pizza) {
      if(status==='draft') {
        const definition=pizzaDefinitionSchema.safeParse({...pizza.draft,expectedRevision:pizza.revision});
        if(!definition.success) throw new BadRequestException('Revise e publique esta pizza no editor de pizzas.');
        return this.pizzas.save(a,input.id,definition.data,true);
      }
      return this.pizzas.setStatus(a,input.id,pizza.revision,'published');
    }
    if(combo) {
      if(status==='draft') return this.combos.publish(a,input.id,combo.draftRevision);
      return this.combos.setStatus(a,input.id,'published');
    }
    return this.catalog.publishProduct(a.tenantId,a.storeId,input.id,{expectedUpdatedAt:input.expectedUpdatedAt});
  }
}

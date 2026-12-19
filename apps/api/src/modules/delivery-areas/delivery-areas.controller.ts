import { BadRequestException, Body, CanActivate, Controller, ExecutionContext, Get, Headers, HttpException, Injectable, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { createDeliveryAreaInputSchema, structuredDeliveryAddressSchema, testDeliveryPointInputSchema, updateDeliveryAreaInputSchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { z } from 'zod';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { DeliveryAreasService } from './delivery-areas.service.js';

function parse<T>(schema: z.ZodType<T>,value: unknown): T { const r=schema.safeParse(value); if(!r.success)throw new BadRequestException(r.error.issues[0]?.message||'Dados inválidos.');return r.data; }
const filterSchema=z.object({limit:z.coerce.number().int().min(1).max(100).default(20),offset:z.coerce.number().int().min(0).max(100000).default(0),effect:z.enum(['allow','exclude']).optional(),kind:z.enum(['polygon','multipolygon','radius','distance_band']).optional(),active:z.enum(['true','false']).optional()}).strict();
const modeSchema=z.object({mode:z.enum(['LEGACY','SHADOW']),confirmed:z.boolean().optional()}).strict().refine(v=>v.mode!=='SHADOW'||v.confirmed===true,{message:'Confirme o modo de simulação.'});
@Injectable()
export class DeliveryPointRateGuard implements CanActivate {
  private readonly buckets=new Map<string,{until:number;count:number}>();
  canActivate(ctx: ExecutionContext) { const req=ctx.switchToHttp().getRequest();const key=`${req.user.id}:${req.tenant.id}:${req.store.id}`;const now=Date.now();let bucket=this.buckets.get(key);
    if(!bucket||bucket.until<=now){if(this.buckets.size>=10000)for(const [k,v] of this.buckets)if(v.until<=now)this.buckets.delete(k);if(this.buckets.size>=10000&&!this.buckets.has(key))throw new HttpException('Muitas solicitações.',429);bucket={until:now+60000,count:0};this.buckets.set(key,bucket);}
    if(++bucket.count>30)throw new HttpException('Muitas solicitações de cobertura.',429);return true; }
}
@Controller('delivery-areas')
@UseGuards(AuthGuard,TenantGuard,StoreGuard,PermissionsGuard,EntitlementsGuard)
@RequirePermissions(Permissions.STORE_SETTINGS_MANAGE)
@RequireModule('catalog')
export class DeliveryAreasController {
  constructor(private readonly areas: DeliveryAreasService) {}
  private scope(req: any) { return {tenantId:req.tenant.id,storeId:req.store.id,actorId:req.user.id}; }
  @Get() list(@Req() req:any,@Query() query:unknown){const f=parse(filterSchema,query);return this.areas.list(this.scope(req),{...f,limit:f.limit??20,offset:f.offset??0,active:f.active===undefined?undefined:f.active==='true'});}
  @Get('mode') mode(@Req() req:any){return this.areas.getMode(this.scope(req));}
  @Get('store-origin') storeOrigin(@Req() req:any){return this.areas.getStoreOrigin(this.scope(req));}
  @Put('mode') setMode(@Req() req:any,@Body() body:unknown){const value=parse(modeSchema,body);return this.areas.setMode(this.scope(req),value.mode);}
  @Put('checkout-method') activateCheckoutMethod(@Req() req:any,@Body() body:unknown){
    const value=parse(z.object({method:z.enum(['neighborhood','distance_map']),confirmed:z.literal(true)}).strict(),body);
    return this.areas.activateCheckoutMethod(this.scope(req),value.method);
  }
  @Post('preview-point') @UseGuards(DeliveryPointRateGuard) previewPoint(@Req() req:any,@Body() body:unknown){return this.areas.previewPoint(this.scope(req),parse(testDeliveryPointInputSchema,body));}
  @Post('preview-address') @UseGuards(DeliveryPointRateGuard) previewAddress(@Req() req:any,@Body() body:unknown){return this.areas.previewAddress(this.scope(req),parse(structuredDeliveryAddressSchema,body));}
  @Post('test-point') @UseGuards(DeliveryPointRateGuard) testPoint(@Req() req:any,@Body() body:unknown){return this.areas.testPoint(this.scope(req),parse(testDeliveryPointInputSchema,body));}
  @Get(':id') get(@Req() req:any,@Param('id',ParseUUIDPipe) id:string){return this.areas.get(this.scope(req),id);}
  @Post() create(@Req() req:any,@Body() body:unknown,@Headers('idempotency-key') key:unknown){const requestKey=parse(z.string().uuid().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),key);return this.areas.create(this.scope(req),parse(createDeliveryAreaInputSchema,body),requestKey.toLowerCase());}
  @Patch(':id') update(@Req() req:any,@Param('id',ParseUUIDPipe) id:string,@Body() body:unknown){const input=parse(updateDeliveryAreaInputSchema,body);return this.areas.update(this.scope(req),id,input.expectedVersion,input.area);}
}

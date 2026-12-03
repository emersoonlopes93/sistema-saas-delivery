import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import {
  conversionOverviewQuerySchema,
  createConversionRuleInputSchema,
  setConversionRuleStatusInputSchema,
  setConversionRuleStoresInputSchema,
  setStoreRuleApplicabilityInputSchema,
  updateConversionRuleInputSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import type { CommercialActor } from '../catalog/commercial-scope.js';
import { ConversionService } from './conversion.service.js';

function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new BadRequestException(issue?.message || 'Dados de conversão inválidos');
  }
  return result.data;
}

function actorOf(req: any): CommercialActor {
  return {
    tenantId: req.tenant.id,
    storeId: req.store.id,
    userId: req.user.id,
    role: req.tenant.role,
  };
}

const uuid = new ParseUUIDPipe();

@Controller('conversion')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class ConversionController {
  constructor(private readonly conversion: ConversionService) {}

  @Get('overview')
  @RequirePermissions(Permissions.CATALOG_VIEW)
  overview(@Req() req: any, @Query() query: unknown) {
    return this.conversion.getOverview(req.tenant.id, req.store.id, parse(conversionOverviewQuerySchema, query ?? {}));
  }

  @Get('rules')
  @RequirePermissions(Permissions.CATALOG_VIEW)
  listRules(@Req() req: any) {
    return this.conversion.listRules(req.tenant.id, req.store.id);
  }

  @Post('rules')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  createRule(@Req() req: any, @Body() body: unknown) {
    return this.conversion.createRule(actorOf(req), parse(createConversionRuleInputSchema, body));
  }

  @Patch('rules/:id')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  updateRule(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.conversion.updateRule(actorOf(req), id, parse(updateConversionRuleInputSchema, body));
  }

  @Patch('rules/:id/status')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  setStatus(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.conversion.setRuleStatus(actorOf(req), id, parse(setConversionRuleStatusInputSchema, body));
  }

  @Put('rules/:id/stores')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  setStores(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const parsed = parse(setConversionRuleStoresInputSchema, body);
    return this.conversion.setRuleStores(actorOf(req), id, parsed.storeIds);
  }

  @Put('rules/:id/store-applicability')
  @RequirePermissions(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE)
  setStoreApplicability(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const parsed = parse(setStoreRuleApplicabilityInputSchema, body);
    return this.conversion.setStoreApplicability(actorOf(req), id, req.store.id, parsed.applies);
  }
}

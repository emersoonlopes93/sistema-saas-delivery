import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { labelInputSchema, productLabelsInputSchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import type { CommercialActor } from './commercial-scope.js';
import { LabelsService } from './labels.service.js';

function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new BadRequestException(issue?.message || 'Dados de etiqueta inválidos');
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

@Controller('catalog/labels')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class LabelsController {
  constructor(private readonly labels: LabelsService) {}

  @Get()
  @RequirePermissions(Permissions.CATALOG_VIEW)
  list(@Req() req: any, @Query('activeOnly') activeOnly?: string) {
    return this.labels.list(req.tenant.id, activeOnly === 'true');
  }

  @Post()
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  create(@Req() req: any, @Body() body: unknown) {
    return this.labels.create(actorOf(req), parse(labelInputSchema, body));
  }

  @Put(':id')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  update(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.labels.update(actorOf(req), id, parse(labelInputSchema, body));
  }

  @Get('products/:productId')
  @RequirePermissions(Permissions.CATALOG_VIEW)
  getProductLabels(@Req() req: any, @Param('productId', uuid) productId: string) {
    return this.labels.getProductLabels(req.tenant.id, productId);
  }

  @Put('products/:productId')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  setProductLabels(@Req() req: any, @Param('productId', uuid) productId: string, @Body() body: unknown) {
    const input = parse(productLabelsInputSchema, body);
    return this.labels.setProductLabels(actorOf(req), productId, input.labelIds);
  }
}

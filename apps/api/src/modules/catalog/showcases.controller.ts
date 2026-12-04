import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { showcaseInputSchema, showcaseStatusSchema, showcaseStoreApplicabilitySchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import type { CommercialActor } from './commercial-scope.js';
import { ShowcasesService } from './showcases.service.js';

function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new BadRequestException(issue?.message || 'Dados de vitrine inválidos');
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

@Controller('catalog/showcases')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class ShowcasesController {
  constructor(private readonly showcases: ShowcasesService) {}

  @Get()
  @RequirePermissions(Permissions.CATALOG_VIEW)
  list(@Req() req: any, @Query() query: any) {
    const filters = parse(
      z.object({
        status: z.enum(['draft', 'active', 'paused', 'archived']).optional(),
        search: z.string().trim().max(100).optional(),
      }),
      query,
    );
    return this.showcases.list(req.tenant.id, req.store.id, filters);
  }

  @Get(':id')
  @RequirePermissions(Permissions.CATALOG_VIEW)
  get(@Req() req: any, @Param('id', uuid) id: string) {
    return this.showcases.get(req.tenant.id, req.store.id, id);
  }

  @Get(':id/preview')
  @RequirePermissions(Permissions.CATALOG_VIEW)
  preview(@Req() req: any, @Param('id', uuid) id: string) {
    return this.showcases.preview(req.tenant.id, req.store.id, id);
  }

  @Post()
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  create(@Req() req: any, @Body() body: unknown) {
    return this.showcases.create(actorOf(req), parse(showcaseInputSchema, body));
  }

  @Put(':id')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  update(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.showcases.update(actorOf(req), id, parse(showcaseInputSchema, body));
  }

  @Put(':id/status')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  setStatus(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const input = parse(showcaseStatusSchema, body);
    return this.showcases.setStatus(actorOf(req), id, input.status, input.expectedRevision);
  }

  @Put(':id/store')
  @RequirePermissions(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE)
  setStoreApplicability(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const input = parse(showcaseStoreApplicabilitySchema, body);
    return this.showcases.setStoreApplicability(actorOf(req), id, input.applies);
  }
}

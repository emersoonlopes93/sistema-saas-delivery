import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import {
  comboBasePriceSchema,
  comboDefinitionInputSchema,
  comboDraftCreateSchema,
  comboDuplicateSchema,
  comboMetadataUpdateSchema,
  comboPublishSchema,
  comboQuoteRequestSchema,
  comboStatusSchema,
  comboStoreConfigSchema,
  commercialScheduleSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import type { CommercialActor } from './commercial-scope.js';
import { CombosService } from './combos.service.js';

function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new BadRequestException(issue?.message || 'Dados de combo inválidos');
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

@Controller('catalog/combos')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class CombosController {
  constructor(private readonly combos: CombosService) {}

  @Get()
  @RequirePermissions(Permissions.CATALOG_VIEW)
  list(@Req() req: any, @Query() query: any) {
    const input = parse(
      z.object({
        status: z.enum(['draft', 'published', 'paused', 'archived']).optional(),
        search: z.string().trim().max(100).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
      }),
      query,
    );
    return this.combos.list(req.tenant.id, req.store.id, input);
  }

  @Get(':id')
  @RequirePermissions(Permissions.CATALOG_VIEW)
  get(@Req() req: any, @Param('id', uuid) id: string) {
    return this.combos.get(req.tenant.id, req.store.id, id);
  }

  @Post()
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  create(@Req() req: any, @Body() body: unknown) {
    return this.combos.create(actorOf(req), parse(comboDraftCreateSchema, body));
  }

  @Put(':id')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  updateMetadata(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.combos.updateMetadata(actorOf(req), id, parse(comboMetadataUpdateSchema, body));
  }

  @Put(':id/definition')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  saveDraft(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.combos.saveDraft(actorOf(req), id, parse(comboDefinitionInputSchema, body));
  }

  @Post(':id/publish')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  publish(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const input = parse(comboPublishSchema, body);
    return this.combos.publish(actorOf(req), id, input.expectedRevision);
  }
  @Post(':id/preview')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  preview(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.combos.preview(actorOf(req), id, parse(comboPublishSchema, body).expectedRevision);
  }

  @Put(':id/status')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  setStatus(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const input = parse(comboStatusSchema, body);
    return this.combos.setStatus(actorOf(req), id, input.status);
  }

  @Post(':id/duplicate')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  duplicate(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const input = parse(comboDuplicateSchema, body);
    return this.combos.duplicate(actorOf(req), id, input.name);
  }

  @Put(':id/base-price')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  setBasePrice(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const input = parse(comboBasePriceSchema, body);
    return this.combos.setBasePrice(actorOf(req), id, input.basePriceCents);
  }

  @Put(':id/schedule')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  setSchedule(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.combos.setSchedule(actorOf(req), id, parse(commercialScheduleSchema, body));
  }

  @Put(':id/store')
  @RequirePermissions(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE)
  setStoreConfig(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.combos.setStoreConfig(actorOf(req), id, parse(comboStoreConfigSchema, body));
  }

  @Post(':id/quote')
  @RequirePermissions(Permissions.CATALOG_VIEW)
  quote(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const input = parse(comboQuoteRequestSchema, body);
    return this.combos.quote(req.tenant.id, req.store.id, {
      comboProductId: id,
      comboVersion: input.comboVersion,
      picks: input.picks,
    });
  }

  @Post(':id/image')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  uploadImage(
    @Req() req: any,
    @Param('id', uuid) id: string,
    @UploadedFile() file: { buffer: Buffer; originalname: string; mimetype: string } | undefined,
  ) {
    return this.combos.uploadImage(actorOf(req), id, file);
  }

  @Delete(':id/image')
  @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  removeImage(@Req() req: any, @Param('id', uuid) id: string) {
    return this.combos.removeImage(actorOf(req), id);
  }
}

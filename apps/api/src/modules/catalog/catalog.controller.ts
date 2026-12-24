import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { categoryInputSchema, createVariantInputSchema, duplicateProductSchema, groupInputSchema, optionInputSchema, pricingRequestSchema, productInputSchema, productModifierGroupRulesInputSchema, productSalesModeSchema, publishProductInputSchema, reorderProductModifierGroupsInputSchema, storeVariantInputSchema, unifiedCatalogQuerySchema, updateProductInputSchema, variantInputSchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { CatalogService } from './catalog.service.js';
import { CommercialScopeService } from './commercial-scope.js';

function parse(schema: z.ZodTypeAny, value: unknown): any {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new BadRequestException(issue?.message || 'Dados de catálogo inválidos');
  }
  return result.data;
}
const uuid = new ParseUUIDPipe();

@Controller('catalog')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class CatalogController {
  constructor(private readonly catalog: CatalogService, private readonly scope: CommercialScopeService) {}

  @Get('image-cleanup') @RequirePermissions(Permissions.CATALOG_STORAGE_MAINTAIN)
  cleanupStatus(@Req() req: any) { return this.catalog.cleanupStatus(req.tenant.id); }
  @Post('image-cleanup/discover') @RequirePermissions(Permissions.CATALOG_STORAGE_MAINTAIN)
  discoverOrphans(@Req() req: any, @Body() body: unknown) { const input = parse(z.object({ cursor: z.object({ folderOffset: z.number().int().min(0).max(1000000), fileOffset: z.number().int().min(0).max(1000000) }).optional() }).default({}), body ?? {}); return this.catalog.discoverOrphanImages(req.tenant.id, input.cursor); }
  @Post('image-cleanup/:id/retry') @RequirePermissions(Permissions.CATALOG_STORAGE_MAINTAIN)
  retryCleanup(@Req() req: any, @Param('id', uuid) id: string) { return this.catalog.cleanupImage(req.tenant.id, id); }

  @Get('categories/overview') @RequirePermissions(Permissions.CATALOG_VIEW)
  categoriesOverview(@Req() req: any) { return this.catalog.categoriesOverview(req.tenant.id, req.store.id); }
  @Get('categories') @RequirePermissions(Permissions.CATALOG_VIEW)
  categories(@Req() req: any, @Query() query: any) { const input = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).max(100000).default(0), search: z.string().trim().max(100).default(''), active: z.enum(['true','false']).optional() }), query); return this.catalog.list('catalog_categories', req.tenant.id, input.active === undefined ? {} : { active: input.active === 'true' }, input.limit, input.offset, input.search); }
  @Get('categories/:id') @RequirePermissions(Permissions.CATALOG_VIEW)
  category(@Req() req: any, @Param('id', uuid) id: string) { return this.catalog.get('catalog_categories', req.tenant.id, id); }
  @Post('categories') @RequirePermissions(Permissions.CATALOG_CREATE)
  createCategory(@Req() req: any, @Body() body: unknown) { return this.catalog.create('catalog_categories', req.tenant.id, parse(categoryInputSchema, body)); }
  @Put('categories/:id') @RequirePermissions(Permissions.CATALOG_UPDATE)
  updateCategory(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) { return this.catalog.update('catalog_categories', req.tenant.id, id, parse(categoryInputSchema, body)); }

  @Get('unified') @RequirePermissions(Permissions.CATALOG_VIEW)
  unified(@Req() req: any, @Query() query: any) { return this.catalog.searchUnified(req.tenant.id, req.store.id, parse(unifiedCatalogQuerySchema, query)); }
  @Get('products') @RequirePermissions(Permissions.CATALOG_VIEW)
  products(@Req() req: any, @Query('limit') limit = '50', @Query('offset') offset = '0', @Query('status') status?: string, @Query('categoryId') categoryId?: string, @Query('search') search = '', @Query('availability') availability?: string) {
    const pagination = parse(z.object({ limit: z.coerce.number().int().min(1).max(100), offset: z.coerce.number().int().min(0).max(100000), status: z.enum(['draft','active','inactive','archived']).optional(), categoryId: z.string().uuid().optional(), search: z.string().trim().max(100), availability: z.enum(['available','unavailable']).optional() }), { limit, offset, status, categoryId, search, availability });
    return this.catalog.searchProducts(req.tenant.id, req.store.id, pagination);
  }
  @Get('creation-context') @RequirePermissions(Permissions.CATALOG_VIEW)
  creationContext(@Req() req: any) { return this.catalog.creationContext(req.tenant.id, req.store.id); }
  @Put('products/:id/sales-mode') @RequirePermissions(Permissions.CATALOG_UPDATE, Permissions.CATALOG_CREATE)
  salesMode(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.catalog.setSalesMode(req.tenant.id, id, parse(productSalesModeSchema, body));
  }
  @Post('products/:id/duplicate') @RequirePermissions(Permissions.CATALOG_CREATE, Permissions.CATALOG_MANAGE_MODIFIERS, Permissions.CATALOG_COMMERCIAL_MANAGE)
  async duplicateProduct(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const input = parse(duplicateProductSchema, body);
    await this.scope.assertTenantWide({ tenantId: req.tenant.id, storeId: req.store.id, userId: req.user.id, role: req.tenant.role });
    return this.catalog.duplicateProduct(req.tenant.id, req.store.id, req.user.id, id, input.requestId);
  }
  @Get('products/:id') @RequirePermissions(Permissions.CATALOG_VIEW)
  product(@Req() req: any, @Param('id', uuid) id: string) { return this.catalog.get('catalog_products', req.tenant.id, id); }
  @Post('products') @RequirePermissions(Permissions.CATALOG_CREATE)
  createProduct(@Req() req: any, @Body() body: unknown) { return this.catalog.createProduct(req.tenant.id, parse(productInputSchema, body)); }
  @Put('products/:id') @RequirePermissions(Permissions.CATALOG_UPDATE)
  updateProduct(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) { return this.catalog.updateProduct(req.tenant.id, req.store.id, id, parse(updateProductInputSchema, body)); }
  @Get('products/:id/readiness') @RequirePermissions(Permissions.CATALOG_VIEW)
  readiness(@Req() req: any, @Param('id', uuid) id: string) { return this.catalog.evaluateReadiness(req.tenant.id, req.store.id, id); }
  @Post('products/:id/publish') @RequirePermissions(Permissions.CATALOG_UPDATE)
  publish(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) { const input = parse(publishProductInputSchema, body); return this.catalog.publishProduct(req.tenant.id, req.store.id, id, input); }
  @Get('products/:id/image') @RequirePermissions(Permissions.CATALOG_VIEW)
  image(@Req() req: any, @Param('id', uuid) id: string) { return this.catalog.image(req.tenant.id, id); }
  @Post('products/:id/image') @RequirePermissions(Permissions.CATALOG_UPDATE)
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  uploadImage(@Req() req: any, @Param('id', uuid) id: string, @UploadedFile() file: { buffer: Buffer; originalname: string; mimetype: string } | undefined) { return this.catalog.uploadImage(req.tenant.id, id, file); }
  @Delete('products/:id/image') @RequirePermissions(Permissions.CATALOG_UPDATE)
  removeImage(@Req() req: any, @Param('id', uuid) id: string) { return this.catalog.removeImage(req.tenant.id, id); }

  @Get('products/:id/variants') @RequirePermissions(Permissions.CATALOG_VIEW)
  variants(@Req() req: any, @Param('id', uuid) id: string, @Query() query: any) { const input = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).max(100000).default(0) }), query); return this.catalog.variantsForStore(req.tenant.id, req.store.id, id, input.limit, input.offset); }
  @Post('products/:id/variants') @RequirePermissions(Permissions.CATALOG_CREATE)
  createVariant(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) { return this.catalog.createVariant(req.tenant.id, id, parse(createVariantInputSchema, body)); }
  @Put('variants/:id') @RequirePermissions(Permissions.CATALOG_UPDATE)
  updateVariant(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) { return this.catalog.updateVariant(req.tenant.id, id, parse(variantInputSchema, body)); }
  @Put('products/:id/variants/:variantId/availability') @RequirePermissions(Permissions.CATALOG_UPDATE)
  availability(@Req() req: any, @Param('id', uuid) id: string, @Param('variantId', uuid) variantId: string, @Body() body: unknown) { return this.catalog.availability(req.tenant.id, req.store.id, id, variantId, parse(storeVariantInputSchema, body)); }

  @Get('modifier-groups/overview') @RequirePermissions(Permissions.CATALOG_VIEW)
  groupsOverview(@Req() req: any, @Query() query: any) {
    const input = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).max(100000).default(0), search: z.string().trim().max(100).default(''), includeOptions: z.enum(['true', 'false']).optional() }), query);
    return this.catalog.modifierGroupsOverview(req.tenant.id, { ...input, includeOptions: input.includeOptions === 'true' });
  }
  @Get('modifier-groups') @RequirePermissions(Permissions.CATALOG_VIEW)
  groups(@Req() req: any, @Query() query: any) { const input = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).max(100000).default(0), search: z.string().trim().max(100).default('') }), query); return this.catalog.list('catalog_modifier_groups', req.tenant.id, {}, input.limit, input.offset, input.search); }
  @Get('modifier-groups/:id') @RequirePermissions(Permissions.CATALOG_VIEW)
  group(@Req() req: any, @Param('id', uuid) id: string) { return this.catalog.get('catalog_modifier_groups', req.tenant.id, id); }
  @Post('modifier-groups') @RequirePermissions(Permissions.CATALOG_MANAGE_MODIFIERS)
  createGroup(@Req() req: any, @Body() body: unknown) { return this.catalog.create('catalog_modifier_groups', req.tenant.id, parse(groupInputSchema, body)); }
  @Put('modifier-groups/:id') @RequirePermissions(Permissions.CATALOG_MANAGE_MODIFIERS)
  updateGroup(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) { return this.catalog.update('catalog_modifier_groups', req.tenant.id, id, parse(groupInputSchema, body)); }
  @Get('modifier-groups/:id/options') @RequirePermissions(Permissions.CATALOG_VIEW)
  options(@Req() req: any, @Param('id', uuid) id: string, @Query() query: any) { const input = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).max(100000).default(0) }), query); return this.catalog.list('catalog_modifier_options', req.tenant.id, { group_id: id }, input.limit, input.offset); }
  @Get('modifier-groups/:id/products') @RequirePermissions(Permissions.CATALOG_VIEW)
  groupProducts(@Req() req: any, @Param('id', uuid) id: string) {
    return this.catalog.listModifierGroupProducts(req.tenant.id, id);
  }
  @Post('modifier-groups/:id/pizzas/:productId') @RequirePermissions(Permissions.CATALOG_MANAGE_MODIFIERS)
  linkGroupToPizza(@Req() req: any, @Param('id', uuid) id: string, @Param('productId', uuid) productId: string, @Body() body?: unknown) {
    const parsed = body && typeof body === 'object' && Object.keys(body as Record<string, unknown>).length > 0
      ? parse(z.object({ sizeIds: z.array(z.string().min(1).max(80)).min(1).max(50).optional() }).strict(), body)
      : undefined;
    return this.catalog.linkGroupToPizza(req.tenant.id, req.user?.id ?? null, productId, id, parsed?.sizeIds);
  }
  @Delete('modifier-groups/:id/pizzas/:productId') @RequirePermissions(Permissions.CATALOG_MANAGE_MODIFIERS)
  unlinkGroupFromPizza(@Req() req: any, @Param('id', uuid) id: string, @Param('productId', uuid) productId: string) {
    return this.catalog.unlinkGroupFromPizza(req.tenant.id, req.user?.id ?? null, productId, id);
  }
  @Post('modifier-groups/:id/options') @RequirePermissions(Permissions.CATALOG_MANAGE_MODIFIERS)
  createOption(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) { return this.catalog.create('catalog_modifier_options', req.tenant.id, { ...parse(optionInputSchema, body), group_id: id }); }
  @Put('modifier-options/:id') @RequirePermissions(Permissions.CATALOG_MANAGE_MODIFIERS)
  updateOption(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) { return this.catalog.update('catalog_modifier_options', req.tenant.id, id, parse(optionInputSchema, body)); }
  @Post('products/:id/modifier-groups/:groupId') @RequirePermissions(Permissions.CATALOG_MANAGE_MODIFIERS)
  associate(@Req() req: any, @Param('id', uuid) id: string, @Param('groupId', uuid) groupId: string, @Body() body?: unknown) {
    const initialRules = body && typeof body === 'object' && Object.keys(body as Record<string, unknown>).length > 0
      ? parse(productModifierGroupRulesInputSchema, body)
      : undefined;
    return this.catalog.associate(req.tenant.id, id, groupId, initialRules);
  }
  @Put('products/:id/modifier-groups/reorder') @RequirePermissions(Permissions.CATALOG_MANAGE_MODIFIERS)
  reorderProductGroups(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) {
    const input = parse(reorderProductModifierGroupsInputSchema, body);
    return this.catalog.reorderProductGroups(req.tenant.id, id, input.groupIds);
  }
  @Put('products/:id/modifier-groups/:groupId/rules') @RequirePermissions(Permissions.CATALOG_MANAGE_MODIFIERS)
  updateProductGroupRules(@Req() req: any, @Param('id', uuid) id: string, @Param('groupId', uuid) groupId: string, @Body() body: unknown) {
    return this.catalog.updateProductGroupRules(req.tenant.id, id, groupId, parse(productModifierGroupRulesInputSchema, body));
  }
  @Get('products/:id/complements') @RequirePermissions(Permissions.CATALOG_VIEW)
  productComplements(@Req() req: any, @Param('id', uuid) id: string) { return this.catalog.productComplements(req.tenant.id, id); }
  @Get('products/:id/modifier-groups') @RequirePermissions(Permissions.CATALOG_VIEW)
  productGroups(@Req() req: any, @Param('id', uuid) id: string) { return this.catalog.productGroups(req.tenant.id, id); }
  @Delete('products/:id/modifier-groups/:groupId') @RequirePermissions(Permissions.CATALOG_MANAGE_MODIFIERS)
  disassociate(@Req() req: any, @Param('id', uuid) id: string, @Param('groupId', uuid) groupId: string) { return this.catalog.disassociate(req.tenant.id, id, groupId); }
  @Post('products/:id/price') @RequirePermissions(Permissions.CATALOG_VIEW)
  price(@Req() req: any, @Param('id', uuid) id: string, @Body() body: unknown) { const input = parse(pricingRequestSchema, body); return this.catalog.price(req.tenant.id, req.store.id, id, input.variantId, input.selections); }
}

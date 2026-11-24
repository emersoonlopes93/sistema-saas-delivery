import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Header,
  Param, ParseUUIDPipe, Post, Query, Req, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import {
  categoryInputSchema, groupInputSchema, optionInputSchema,
  productInputSchema, updateProductInputSchema, variantInputSchema,
  type AssistedCatalogEditAction,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { OperatingHoursService } from '../operating-hours/operating-hours.service.js';
import { PlatformAssistanceService } from './platform-assistance.service.js';
import { PlatformAssistedCatalogConsentService } from './platform-assisted-catalog-consent.service.js';

const uuidRe = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const categoryIdRe = new RegExp(`^/catalog/categories/(${uuidRe})$`);
const productIdRe = new RegExp(`^/catalog/products/(${uuidRe})$`);
const productVariantsRe = new RegExp(`^/catalog/products/(${uuidRe})/variants$`);
const variantIdRe = new RegExp(`^/catalog/variants/(${uuidRe})$`);
const groupIdRe = new RegExp(`^/catalog/modifier-groups/(${uuidRe})$`);
const groupOptionsRe = new RegExp(`^/catalog/modifier-groups/(${uuidRe})/options$`);
const optionIdRe = new RegExp(`^/catalog/modifier-options/(${uuidRe})$`);

const mutateBodySchema = z.object({
  method: z.enum(['POST', 'PUT']),
  endpoint: z.string().min(1).max(300),
  payload: z.unknown().optional(),
}).strict();

function parseSchema<T>(schema: z.ZodType<T>, value: unknown): T {
  const res = schema.safeParse(value);
  if (!res.success) {
    throw new BadRequestException(res.error.issues[0]?.message || 'Dados de catálogo inválidos.');
  }
  return res.data;
}

/**
 * Narrow, consented catalog edit gateway for MVP-15B.3-C.
 * Strictly separated from MVP-15B.2 read-only tokens and gateway.
 */
@Controller('platform/assistance/edit-gateway')
export class PlatformAssistedCatalogEditController {
  constructor(
    private readonly assistance: PlatformAssistanceService,
    private readonly consent: PlatformAssistedCatalogConsentService,
    private readonly catalog: CatalogService,
    private readonly entitlements: EntitlementsService,
    private readonly operating: OperatingHoursService,
    private readonly supabase: SupabaseService,
  ) {}

  private extractBearer(req: any): string {
    const bearer = req.headers?.authorization;
    if (typeof bearer !== 'string' || !bearer.startsWith('Bearer ')) {
      throw new ForbiddenException('Credencial de edição assistida ausente.');
    }
    return bearer.slice(7);
  }

  private async assertCatalogEntitlement(tenantId: string): Promise<void> {
    const access = await this.entitlements.getEntitlements(tenantId);
    if ((access.accessLevel !== 'full' && access.accessLevel !== 'grace') ||
        !access.activeModules.includes('catalog')) {
      throw new ForbiddenException('Módulo de catálogo não habilitado na assinatura.');
    }
  }

  private resolveAction(method: 'POST' | 'PUT', endpoint: string): {
    action: AssistedCatalogEditAction;
    resourceType: 'catalog_categories' | 'catalog_products' | 'catalog_variants' | 'catalog_modifier_groups' | 'catalog_modifier_options';
    id?: string;
  } {
    if (method === 'POST' && endpoint === '/catalog/categories') {
      return { action: 'catalog.category.create', resourceType: 'catalog_categories' };
    }
    let m = categoryIdRe.exec(endpoint);
    if (method === 'PUT' && m) {
      return { action: 'catalog.category.update', resourceType: 'catalog_categories', id: m[1] };
    }
    if (method === 'POST' && endpoint === '/catalog/products') {
      return { action: 'catalog.product.create', resourceType: 'catalog_products' };
    }
    m = productIdRe.exec(endpoint);
    if (method === 'PUT' && m) {
      return { action: 'catalog.product.update', resourceType: 'catalog_products', id: m[1] };
    }
    m = productVariantsRe.exec(endpoint);
    if (method === 'POST' && m) {
      return { action: 'catalog.variant.create', resourceType: 'catalog_variants', id: m[1] };
    }
    m = variantIdRe.exec(endpoint);
    if (method === 'PUT' && m) {
      return { action: 'catalog.variant.update', resourceType: 'catalog_variants', id: m[1] };
    }
    if (method === 'POST' && endpoint === '/catalog/modifier-groups') {
      return { action: 'catalog.modifier_group.create', resourceType: 'catalog_modifier_groups' };
    }
    m = groupIdRe.exec(endpoint);
    if (method === 'PUT' && m) {
      return { action: 'catalog.modifier_group.update', resourceType: 'catalog_modifier_groups', id: m[1] };
    }
    m = groupOptionsRe.exec(endpoint);
    if (method === 'POST' && m) {
      return { action: 'catalog.modifier_option.create', resourceType: 'catalog_modifier_options', id: m[1] };
    }
    m = optionIdRe.exec(endpoint);
    if (method === 'PUT' && m) {
      return { action: 'catalog.modifier_option.update', resourceType: 'catalog_modifier_options', id: m[1] };
    }
    throw new ForbiddenException('Operação fora da allowlist de edição assistida.');
  }

  private async compensateDelete(table: string, tenantId: string, id: string): Promise<void> {
    try {
      await this.supabase.getAdminClient().from(table).delete().eq('tenant_id', tenantId).eq('id', id);
    } catch {}
  }

  private async compensateRestore(table: string, tenantId: string, id: string, before: Record<string, unknown>): Promise<void> {
    const rest = { ...before };
    delete rest.id;
    delete rest.tenant_id;
    delete rest.created_at;
    try {
      await this.supabase.getAdminClient().from(table).update(rest).eq('tenant_id', tenantId).eq('id', id);
    } catch {}
  }

  @Post('exchange')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  exchange(@Req() req: any, @Body() body: unknown) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const parsed = parseSchema(z.object({ handoffCode: z.string().min(1) }).strict(), body);
    return this.consent.exchangeEditHandoff(parsed.handoffCode, req.correlationId);
  }

  @Post('context')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  context(@Req() req: any) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    return this.consent.authorizeEditSession(this.extractBearer(req), null, req.correlationId);
  }

  @Post('exit')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  exit(@Req() req: any) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    return this.consent.exitEditSession(this.extractBearer(req), req.correlationId);
  }

  @Get('read')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async read(@Req() req: any, @Query('endpoint') rawEndpoint: unknown) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const ctx = await this.consent.authorizeEditSession(this.extractBearer(req), null, req.correlationId);
    if (typeof rawEndpoint !== 'string' || !rawEndpoint.startsWith('/') || rawEndpoint.startsWith('//') || rawEndpoint.length > 1000) {
      throw new BadRequestException('Rota de leitura assistida inválida.');
    }
    const url = new URL(rawEndpoint, 'https://assisted.invalid');
    const p = url.pathname;
    const t = ctx.tenantId;
    const s = ctx.storeId;

    if (p === '/assisted/store' && !url.search) {
      const { data, error } = await this.supabase.getAdminClient().from('stores')
        .select('id,name,slug,status').eq('tenant_id', t).eq('id', s).eq('status', 'active').single();
      if (error || !data) throw new ForbiddenException('Loja indisponível.');
      return data;
    }
    if (p === '/entitlements' && !url.search) {
      const data = await this.entitlements.getEntitlements(t);
      return { activeModules: data.activeModules, accessLevel: data.accessLevel };
    }
    if (p === '/operating-hours/status' && !url.search) {
      return this.operating.getStatus(t, s);
    }
    await this.assertCatalogEntitlement(t);

    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 50)));
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
    const search = (url.searchParams.get('search') || '').slice(0, 100);

    if (p === '/catalog/categories') {
      const active = url.searchParams.get('active');
      return this.catalog.list('catalog_categories', t, active === null ? {} : { active: active === 'true' }, limit, offset, search);
    }
    if (p === '/catalog/products') {
      const status = url.searchParams.get('status') as any;
      const categoryId = url.searchParams.get('categoryId') || undefined;
      const availability = url.searchParams.get('availability') as any;
      return this.catalog.searchProducts(t, s, { limit, offset, search, status, categoryId, availability });
    }
    if (p === '/catalog/modifier-groups') {
      return this.catalog.list('catalog_modifier_groups', t, {}, limit, offset, search);
    }
    let m = categoryIdRe.exec(p);
    if (m) return this.catalog.get('catalog_categories', t, m[1]);
    m = productIdRe.exec(p);
    if (m) return this.catalog.get('catalog_products', t, m[1]);
    m = new RegExp(`^/catalog/products/(${uuidRe})/(image|variants|readiness|modifier-groups)$`).exec(p);
    if (m) {
      if (m[2] === 'variants') return this.catalog.variantsForStore(t, s, m[1], limit, offset);
      if (m[2] === 'image') return this.catalog.image(t, m[1]);
      if (m[2] === 'readiness') return this.catalog.evaluateReadiness(t, s, m[1]);
      return this.catalog.productGroups(t, m[1]);
    }
    m = groupIdRe.exec(p);
    if (m) return this.catalog.get('catalog_modifier_groups', t, m[1]);
    m = groupOptionsRe.exec(p);
    if (m) return this.catalog.list('catalog_modifier_options', t, { group_id: m[1] }, limit, offset);
    throw new ForbiddenException('Leitura fora do escopo de catálogo em modo de edição.');
  }

  @Post('mutate')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async mutate(@Req() req: any, @Body() rawBody: unknown) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const token = this.extractBearer(req);
    const body = parseSchema(mutateBodySchema, rawBody);
    const target = this.resolveAction(body.method, body.endpoint);
    const ctx = await this.consent.authorizeEditSession(token, target.action, req.correlationId);
    await this.assertCatalogEntitlement(ctx.tenantId);

    let beforeState: Record<string, unknown> | null = null;
    let result: Record<string, any>;
    let isCreate = false;

    if (target.action === 'catalog.category.create') {
      isCreate = true;
      result = await this.catalog.create('catalog_categories', ctx.tenantId, parseSchema(categoryInputSchema, body.payload));
    } else if (target.action === 'catalog.category.update') {
      beforeState = await this.catalog.get('catalog_categories', ctx.tenantId, target.id!);
      result = await this.catalog.update('catalog_categories', ctx.tenantId, target.id!, parseSchema(categoryInputSchema, body.payload));
    } else if (target.action === 'catalog.product.create') {
      isCreate = true;
      const input = parseSchema(productInputSchema, body.payload);
      result = await this.catalog.createProduct(ctx.tenantId, { ...input, status: 'draft' });
    } else if (target.action === 'catalog.product.update') {
      const current = await this.catalog.get('catalog_products', ctx.tenantId, target.id!);
      beforeState = current;
      const input = parseSchema(updateProductInputSchema, body.payload);
      // Never allow catalog.product.update to implicitly publish/archive a product!
      if (input.status && input.status !== current.status) {
        throw new ForbiddenException('Alteração de status/publicação de produto exige autorização específica fora do escopo.');
      }
      result = await this.catalog.updateProduct(ctx.tenantId, ctx.storeId, target.id!, {
        ...input,
        status: current.status as any,
      });
    } else if (target.action === 'catalog.variant.create') {
      isCreate = true;
      const v = parseSchema(variantInputSchema, body.payload);
      result = await this.catalog.createVariant(ctx.tenantId, target.id!, { ...v, active: v.active ?? true, position: v.position ?? 0 });
    } else if (target.action === 'catalog.variant.update') {
      beforeState = await this.catalog.get('catalog_variants', ctx.tenantId, target.id!);
      const v = parseSchema(variantInputSchema, body.payload);
      result = await this.catalog.updateVariant(ctx.tenantId, target.id!, { ...v, active: v.active ?? true, position: v.position ?? 0 });
    } else if (target.action === 'catalog.modifier_group.create') {
      isCreate = true;
      result = await this.catalog.create('catalog_modifier_groups', ctx.tenantId, parseSchema(groupInputSchema, body.payload));
    } else if (target.action === 'catalog.modifier_group.update') {
      beforeState = await this.catalog.get('catalog_modifier_groups', ctx.tenantId, target.id!);
      result = await this.catalog.update('catalog_modifier_groups', ctx.tenantId, target.id!, parseSchema(groupInputSchema, body.payload));
    } else if (target.action === 'catalog.modifier_option.create') {
      isCreate = true;
      const input = parseSchema(optionInputSchema, body.payload);
      result = await this.catalog.create('catalog_modifier_options', ctx.tenantId, { ...input, group_id: target.id! });
    } else {
      beforeState = await this.catalog.get('catalog_modifier_options', ctx.tenantId, target.id!);
      result = await this.catalog.update('catalog_modifier_options', ctx.tenantId, target.id!, parseSchema(optionInputSchema, body.payload));
    }

    const resourceId = String(result.id);
    try {
      await this.consent.recordEditAudit(
        ctx.sessionId, target.action, target.resourceType, resourceId,
        beforeState, result, req.correlationId,
      );
    } catch (auditErr) {
      if (isCreate) {
        await this.compensateDelete(target.resourceType, ctx.tenantId, resourceId);
      } else if (beforeState) {
        await this.compensateRestore(target.resourceType, ctx.tenantId, resourceId, beforeState);
      }
      throw auditErr;
    }

    return result;
  }

  @Post('image/:productId')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  async uploadImage(
    @Req() req: any,
    @Param('productId', ParseUUIDPipe) productId: string,
    @UploadedFile() file: { buffer: Buffer; originalname: string; mimetype: string } | undefined,
  ) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const ctx = await this.consent.authorizeEditSession(this.extractBearer(req), 'catalog.image.upload', req.correlationId);
    await this.assertCatalogEntitlement(ctx.tenantId);

    const beforeState = await this.catalog.get('catalog_products', ctx.tenantId, productId);
    const result = await this.catalog.uploadImage(ctx.tenantId, productId, file);
    try {
      await this.consent.recordEditAudit(
        ctx.sessionId, 'catalog.image.upload', 'catalog_products', productId,
        { image_path: beforeState.image_path ?? null },
        { image_path: (result as any).imagePath ?? null },
        req.correlationId,
      );
    } catch (auditErr) {
      await this.compensateRestore('catalog_products', ctx.tenantId, productId, { image_path: beforeState.image_path ?? null });
      throw auditErr;
    }
    return result;
  }

  @Delete('image/:productId')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async removeImage(@Req() req: any, @Param('productId', ParseUUIDPipe) productId: string) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const ctx = await this.consent.authorizeEditSession(this.extractBearer(req), 'catalog.image.remove', req.correlationId);
    await this.assertCatalogEntitlement(ctx.tenantId);

    const beforeState = await this.catalog.get('catalog_products', ctx.tenantId, productId);
    const result = await this.catalog.removeImage(ctx.tenantId, productId);
    try {
      await this.consent.recordEditAudit(
        ctx.sessionId, 'catalog.image.remove', 'catalog_products', productId,
        { image_path: beforeState.image_path ?? null },
        { image_path: null },
        req.correlationId,
      );
    } catch (auditErr) {
      await this.compensateRestore('catalog_products', ctx.tenantId, productId, { image_path: beforeState.image_path ?? null });
      throw auditErr;
    }
    return result;
  }
}

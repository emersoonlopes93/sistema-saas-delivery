import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header,
  NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UnauthorizedException, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  categoryInputSchema, groupInputSchema, optionInputSchema,
  productInputSchema, unifiedCatalogQuerySchema, updateProductInputSchema, variantInputSchema,
  type AssistedCatalogEditAction,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { OperatingHoursService } from '../operating-hours/operating-hours.service.js';
import { PlatformAssistanceService } from './platform-assistance.service.js';
import { PlatformAssistedCatalogConsentService } from './platform-assisted-catalog-consent.service.js';

const uuidRe = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const idempotencyRe = /^[A-Za-z0-9._:-]{8,128}$/;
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

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

function sha256Hex(raw: string | Buffer): string {
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * Narrow, consented catalog edit gateway for MVP-15B.3-C.
 * Strictly separated from MVP-15B.2 read-only tokens and gateway.
 * All catalog mutations execute inside a single ACID PostgreSQL transaction
 * (`execute_assisted_catalog_edit_atomic`) with consent/approver/entitlement
 * revalidation, consistent lock ordering, optimistic concurrency, idempotency
 * and before/after audit before commit.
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

  private extractIdempotencyKey(req: any): string {
    const raw = req.headers?.['x-idempotency-key'];
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (!idempotencyRe.test(key)) {
      throw new BadRequestException('Header x-idempotency-key obrigatório para mutações assistidas.');
    }
    return key;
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
    isUpdate: boolean;
    id: string | null;
  } {
    if (method === 'POST' && endpoint === '/catalog/categories') {
      return { action: 'catalog.category.create', isUpdate: false, id: null };
    }
    let m = categoryIdRe.exec(endpoint);
    if (method === 'PUT' && m) {
      return { action: 'catalog.category.update', isUpdate: true, id: m[1] };
    }
    if (method === 'POST' && endpoint === '/catalog/products') {
      return { action: 'catalog.product.create', isUpdate: false, id: null };
    }
    m = productIdRe.exec(endpoint);
    if (method === 'PUT' && m) {
      return { action: 'catalog.product.update', isUpdate: true, id: m[1] };
    }
    m = productVariantsRe.exec(endpoint);
    if (method === 'POST' && m) {
      return { action: 'catalog.variant.create', isUpdate: false, id: m[1] };
    }
    m = variantIdRe.exec(endpoint);
    if (method === 'PUT' && m) {
      return { action: 'catalog.variant.update', isUpdate: true, id: m[1] };
    }
    if (method === 'POST' && endpoint === '/catalog/modifier-groups') {
      return { action: 'catalog.modifier_group.create', isUpdate: false, id: null };
    }
    m = groupIdRe.exec(endpoint);
    if (method === 'PUT' && m) {
      return { action: 'catalog.modifier_group.update', isUpdate: true, id: m[1] };
    }
    m = groupOptionsRe.exec(endpoint);
    if (method === 'POST' && m) {
      return { action: 'catalog.modifier_option.create', isUpdate: false, id: m[1] };
    }
    m = optionIdRe.exec(endpoint);
    if (method === 'PUT' && m) {
      return { action: 'catalog.modifier_option.update', isUpdate: true, id: m[1] };
    }
    throw new ForbiddenException('Operação fora da allowlist de edição assistida.');
  }

  private parseMutationPayload(action: AssistedCatalogEditAction, isUpdate: boolean, rawPayload: unknown): Record<string, unknown> {
    let parsed: Record<string, unknown>;
    switch (action) {
      case 'catalog.category.create':
      case 'catalog.category.update':
        parsed = parseSchema(categoryInputSchema, rawPayload);
        break;
      case 'catalog.product.create':
        parsed = parseSchema(productInputSchema, rawPayload);
        break;
      case 'catalog.product.update':
        parsed = parseSchema(updateProductInputSchema, rawPayload);
        break;
      case 'catalog.variant.create':
      case 'catalog.variant.update':
        parsed = parseSchema(variantInputSchema, rawPayload);
        break;
      case 'catalog.modifier_group.create':
      case 'catalog.modifier_group.update':
        parsed = parseSchema(groupInputSchema, rawPayload);
        break;
      case 'catalog.modifier_option.create':
      case 'catalog.modifier_option.update':
        parsed = parseSchema(optionInputSchema, rawPayload);
        break;
      default:
        throw new ForbiddenException('Operação fora da allowlist de edição assistida.');
    }
    if (isUpdate && (!parsed.expectedUpdatedAt || typeof parsed.expectedUpdatedAt !== 'string')) {
      throw new BadRequestException('Versão esperada (expectedUpdatedAt) obrigatória em edições assistidas.');
    }
    return parsed;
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

    if (p === '/catalog/categories/overview' && !url.search) {
      return this.catalog.categoriesOverview(t, s);
    }
    if (p === '/catalog/unified') {
      const parsedUnified = unifiedCatalogQuerySchema.safeParse(Object.fromEntries(url.searchParams));
      if (!parsedUnified.success) throw new BadRequestException(parsedUnified.error.issues[0]?.message || 'Filtro inválido.');
      return this.catalog.searchUnified(t, s, parsedUnified.data);
    }
    if (p === '/catalog/modifier-groups/overview') {
      const inc = url.searchParams.get('includeOptions') === 'true';
      return this.catalog.modifierGroupsOverview(t, { limit, offset, search, includeOptions: inc });
    }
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
    m = new RegExp(`^/catalog/products/(${uuidRe})/(image|variants|readiness|modifier-groups|complements)$`).exec(p);
    if (m) {
      if (m[2] === 'variants') return this.catalog.variantsForStore(t, s, m[1], limit, offset);
      if (m[2] === 'image') return this.catalog.image(t, m[1]);
      if (m[2] === 'readiness') return this.catalog.evaluateReadiness(t, s, m[1]);
      if (m[2] === 'complements') return this.catalog.productComplements(t, m[1]);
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
    const idempotencyKey = this.extractIdempotencyKey(req);
    const body = parseSchema(mutateBodySchema, rawBody);
    const target = this.resolveAction(body.method, body.endpoint);
    const parsedPayload = this.parseMutationPayload(target.action, target.isUpdate, body.payload);

    const requestHash = sha256Hex(canonicalJson({
      method: body.method,
      endpoint: body.endpoint,
      action: target.action,
      targetId: target.id,
      payload: parsedPayload,
    }));

    const executed = await this.consent.executeAtomicEdit({
      sessionToken: token,
      idempotencyKey,
      requestHash,
      actionCode: target.action,
      targetId: target.id,
      payload: parsedPayload,
      correlationId: req.correlationId,
    });
    return executed.responseBody;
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
    const token = this.extractBearer(req);
    const idempotencyKey = this.extractIdempotencyKey(req);
    if (!file || !file.buffer?.length) {
      throw new BadRequestException('Imagem inválida ou ausente.');
    }
    const expectedUpdatedAtRaw = req.headers?.['x-expected-updated-at'] ?? req.body?.expectedUpdatedAt;
    const expectedUpdatedAt = typeof expectedUpdatedAtRaw === 'string' && expectedUpdatedAtRaw.trim()
      ? expectedUpdatedAtRaw.trim()
      : undefined;
    if (!expectedUpdatedAt) {
      throw new BadRequestException('Header x-expected-updated-at obrigatório.');
    }

    const requestHash = sha256Hex(canonicalJson({
      action: 'catalog.image.upload',
      productId,
      expectedUpdatedAt,
      fileSha256: sha256Hex(file.buffer),
      originalname: file.originalname,
      mimetype: file.mimetype,
    }));

    const ctx = await this.consent.authorizeEditSession(token, 'catalog.image.upload', req.correlationId);
    await this.assertCatalogEntitlement(ctx.tenantId);

    const replayed = await this.consent.checkImageIdempotencyPrecondition(ctx.requestId, idempotencyKey, requestHash);
    if (replayed) {
      return { uploaded: true, cleanupPending: false, updated_at: replayed.updated_at };
    }

    const currentProduct = await this.catalog.get('catalog_products', ctx.tenantId, productId);
    if (currentProduct.status === 'archived') {
      throw new BadRequestException('Produtos arquivados não podem ser alterados.');
    }

    const { stagedPath } = await this.catalog.stageCatalogImage(ctx.tenantId, productId, file);
    let executed: Awaited<ReturnType<PlatformAssistedCatalogConsentService['executeAtomicEdit']>>;
    try {
      executed = await this.consent.executeAtomicEdit({
        sessionToken: token,
        idempotencyKey,
        requestHash,
        actionCode: 'catalog.image.upload',
        targetId: productId,
        payload: { stagedPath, expectedUpdatedAt },
        correlationId: req.correlationId,
      });
    } catch (err) {
      const isDeterministicRollback =
        err instanceof BadRequestException ||
        err instanceof UnauthorizedException ||
        err instanceof ForbiddenException ||
        err instanceof NotFoundException ||
        err instanceof ConflictException;
      const recovery = await this.consent
        .recoverCommittedImageUpload(ctx.requestId, ctx.tenantId, productId, idempotencyKey, stagedPath, requestHash)
        .catch(() => ({ status: 'ambiguous' as const, previousImagePath: null, updated_at: undefined }));
      if (recovery.status === 'committed') {
        const cleanup = recovery.previousImagePath
          ? await this.catalog.runCleanupForPath(ctx.tenantId, recovery.previousImagePath)
          : { cleanupPending: false };
        return {
          uploaded: true,
          cleanupPending: cleanup.cleanupPending,
          updated_at: recovery.updated_at,
        };
      }
      if (isDeterministicRollback && recovery.status === 'uncommitted') {
        await this.catalog.runCleanupForPath(ctx.tenantId, stagedPath);
      }
      throw err;
    }

    if (executed.idempotentReplay) {
      await this.catalog.runCleanupForPath(ctx.tenantId, stagedPath);
      return { uploaded: true, cleanupPending: false, updated_at: executed.responseBody.updated_at };
    }

    const previousPath = typeof executed.responseBody.previousImagePath === 'string'
      ? executed.responseBody.previousImagePath
      : null;
    const cleanup = previousPath
      ? await this.catalog.runCleanupForPath(ctx.tenantId, previousPath)
      : { cleanupPending: false };

    return {
      uploaded: true,
      cleanupPending: cleanup.cleanupPending,
      updated_at: executed.responseBody.updated_at,
    };
  }

  @Delete('image/:productId')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async removeImage(@Req() req: any, @Param('productId', ParseUUIDPipe) productId: string) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const token = this.extractBearer(req);
    const idempotencyKey = this.extractIdempotencyKey(req);
    const expectedUpdatedAtRaw = req.headers?.['x-expected-updated-at'];
    const expectedUpdatedAt = typeof expectedUpdatedAtRaw === 'string' && expectedUpdatedAtRaw.trim()
      ? expectedUpdatedAtRaw.trim()
      : undefined;
    if (!expectedUpdatedAt) {
      throw new BadRequestException('Header x-expected-updated-at obrigatório.');
    }

    const requestHash = sha256Hex(canonicalJson({
      action: 'catalog.image.remove',
      productId,
      expectedUpdatedAt,
    }));

    const ctx = await this.consent.authorizeEditSession(token, 'catalog.image.remove', req.correlationId);
    const executed = await this.consent.executeAtomicEdit({
      sessionToken: token,
      idempotencyKey,
      requestHash,
      actionCode: 'catalog.image.remove',
      targetId: productId,
      payload: { expectedUpdatedAt },
      correlationId: req.correlationId,
    });

    if (executed.idempotentReplay) {
      return { removed: true, cleanupPending: false, updated_at: executed.responseBody.updated_at };
    }

    const previousPath = typeof executed.responseBody.previousImagePath === 'string'
      ? executed.responseBody.previousImagePath
      : null;
    const cleanup = previousPath
      ? await this.catalog.runCleanupForPath(ctx.tenantId, previousPath)
      : { cleanupPending: false };

    return {
      removed: true,
      cleanupPending: cleanup.cleanupPending,
      updated_at: executed.responseBody.updated_at,
    };
  }
}

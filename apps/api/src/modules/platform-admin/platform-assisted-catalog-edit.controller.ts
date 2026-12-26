import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header,
  NotFoundException, Optional, Param, ParseUUIDPipe, Post, Query, Req, Res, StreamableFile, UnauthorizedException, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  cashbackSettingsInputSchema,
  categoryInputSchema,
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
  conversionOverviewQuerySchema,
  createCampaignInputSchema,
  createConversionRuleInputSchema,
  createCouponInputSchema,
  createDeliveryAreaInputSchema,
  createLoyaltyRewardInputSchema,
  crmSegmentsQuerySchema,
  duplicateProductSchema,
  groupInputSchema,
  labelInputSchema,
  loyaltyPointsSettingsInputSchema,
  MENU_IMPORT_MAX_MEDIA_BYTES,
  MENU_IMPORT_MAX_XLSX_BYTES,
  optionInputSchema,
  pizzaCreateSchema,
  pizzaDefinitionSchema,
  pizzaFlavorInputSchema,
  pizzaSelectionSchema,
  pizzaStoreSchema,
  pricingRequestSchema,
  productInputSchema,
  productLabelsInputSchema,
  productModifierGroupRulesInputSchema,
  productSalesModeSchema,
  publishProductInputSchema,
  reorderProductModifierGroupsInputSchema,
  setConversionRuleStatusInputSchema,
  setConversionRuleStoresInputSchema,
  setStoreRuleApplicabilityInputSchema,
  showcaseInputSchema,
  showcaseStatusSchema,
  showcaseStoreApplicabilitySchema,
  storeVariantInputSchema,
  structuredDeliveryAddressSchema,
  testDeliveryPointInputSchema,
  unifiedCatalogQuerySchema,
  updateCampaignInputSchema,
  updateConversionRuleInputSchema,
  updateCouponInputSchema,
  updateDeliveryAreaInputSchema,
  updateLoyaltyRewardInputSchema,
  updateProductInputSchema,
  validateCouponInputSchema,
  variantInputSchema,
  type AssistedCatalogEditAction,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { CombosService } from '../catalog/combos.service.js';
import type { CommercialActor } from '../catalog/commercial-scope.js';
import { LabelsService } from '../catalog/labels.service.js';
import { MenuImportService, type UploadedCsvFile } from '../catalog/menu-import.service.js';
import type { UploadedMediaFile } from '../catalog/menu-media-extractor.service.js';
import { PizzasService } from '../catalog/pizzas.service.js';
import { ShowcasesService } from '../catalog/showcases.service.js';
import { ConversionService } from '../conversion/conversion.service.js';
import { DeliveryAreasService } from '../delivery-areas/delivery-areas.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { MarketingService } from '../marketing/marketing.service.js';
import { OperatingHoursService } from '../operating-hours/operating-hours.service.js';
import { OrdersService } from '../orders/orders.service.js';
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

const deliveryAreaFilterSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  effect: z.enum(['allow', 'exclude']).optional(),
  kind: z.enum(['polygon', 'multipolygon', 'radius', 'distance_band']).optional(),
  active: z.enum(['true', 'false']).optional(),
}).strict();

const deliveryModeSchema = z.object({
  mode: z.enum(['LEGACY', 'SHADOW']),
  confirmed: z.boolean().optional(),
}).strict().refine((v) => v.mode !== 'SHADOW' || v.confirmed === true, { message: 'Confirme o modo de simulação.' });

const mutateBodySchema = z.object({
  method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']),
  endpoint: z.string().min(1).max(300),
  payload: z.unknown().optional(),
}).strict();

function parseSchema<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const res = schema.safeParse(value);
  if (!res.success) {
    throw new BadRequestException(res.error.issues[0]?.message || 'Dados inválidos.');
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
 * Assisted edit gateway for MVP-15B.3-C + Super Admin direct panel editing.
 * Core 10 catalog mutations execute inside the single ACID PostgreSQL RPC
 * (`execute_assisted_catalog_edit_atomic`); extended catalog (pizzas, combos,
 * showcases, labels, publish, availability, complements), conversion,
 * delivery-areas and marketing mutations execute through domain services with
 * session revalidation, entitlement checks and durable `platform_audit_logs`.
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
    @Optional() private readonly orders?: OrdersService,
    @Optional() private readonly pizzas?: PizzasService,
    @Optional() private readonly combos?: CombosService,
    @Optional() private readonly showcases?: ShowcasesService,
    @Optional() private readonly labels?: LabelsService,
    @Optional() private readonly conversion?: ConversionService,
    @Optional() private readonly deliveryAreas?: DeliveryAreasService,
    @Optional() private readonly marketing?: MarketingService,
    @Optional() private readonly menuImport?: MenuImportService,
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

  private async assertModuleEntitlement(tenantId: string, requiredModule: 'catalog' | 'orders' | 'crm_loyalty'): Promise<void> {
    const access = await this.entitlements.getEntitlements(tenantId);
    if ((access.accessLevel !== 'full' && access.accessLevel !== 'grace') ||
        !access.activeModules.includes(requiredModule)) {
      throw new ForbiddenException(`Módulo "${requiredModule}" não habilitado na assinatura.`);
    }
  }

  private async assertCatalogEntitlement(tenantId: string): Promise<void> {
    await this.assertModuleEntitlement(tenantId, 'catalog');
  }

  private async resolvePlatformActorUserId(actorPlatformUserId: string): Promise<string> {
    const { data, error } = await this.supabase.getAdminClient()
      .from('platform_users')
      .select('user_id')
      .eq('id', actorPlatformUserId)
      .maybeSingle();
    if (error || !data?.user_id) {
      throw new ForbiddenException('Operador da plataforma inválido.');
    }
    return String(data.user_id);
  }

  private async recordExtendedAudit(input: {
    actorPlatformUserId: string;
    actorUserId: string;
    sessionId: string;
    requestId: string;
    tenantId: string;
    storeId: string;
    method: string;
    endpoint: string;
    idempotencyKey: string;
    correlationId?: string;
  }): Promise<void> {
    await this.supabase.getAdminClient().from('platform_audit_logs').insert({
      actor_platform_user_id: input.actorPlatformUserId,
      actor_user_id: input.actorUserId,
      actor_role: 'platform_owner',
      action: 'ASSISTED_PANEL_MUTATION',
      entity_type: 'assisted_panel_endpoint',
      entity_id: input.endpoint.slice(0, 120),
      tenant_id: input.tenantId,
      store_id: input.storeId,
      correlation_id: (input.correlationId?.trim() || input.idempotencyKey).slice(0, 120),
      reason: `${input.method} ${input.endpoint}`,
      after_state: {
        sessionId: input.sessionId,
        requestId: input.requestId,
        method: input.method,
        endpoint: input.endpoint,
        idempotencyKey: input.idempotencyKey,
      },
    });
  }

  private resolveCoreAction(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', endpoint: string): {
    action: AssistedCatalogEditAction;
    isUpdate: boolean;
    id: string | null;
  } | null {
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
    return null;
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

    // Store details for active store (used by delivery-areas)
    const storeDetailMatch = new RegExp(`^/stores/(${uuidRe})$`).exec(p);
    if (storeDetailMatch && !url.search) {
      if (storeDetailMatch[1] !== s) throw new ForbiddenException('Loja fora do escopo assistido.');
      const { data, error } = await this.supabase.getAdminClient().from('stores')
        .select('*').eq('tenant_id', t).eq('id', s).single();
      if (error || !data) throw new NotFoundException('Loja não encontrada.');
      return data;
    }

    // Dashboard metrics
    if (p === '/orders/dashboard' && this.orders) {
      await this.assertModuleEntitlement(t, 'orders');
      const period = url.searchParams.get('period') ?? '7d';
      if (!['today', '7d', '30d'].includes(period)) throw new BadRequestException('Período inválido.');
      return this.orders.dashboardMetrics(t, s, period as 'today' | '7d' | '30d');
    }

    // Marketing & Coupons
    if (p.startsWith('/marketing/') && this.marketing) {
      await this.assertModuleEntitlement(t, 'crm_loyalty');
      if (p === '/marketing/overview') return this.marketing.getOverview(t, s);
      if (p === '/marketing/coupons') return this.marketing.listCoupons(t, s);
      if (p === '/marketing/loyalty/cashback/settings') return this.marketing.getCashbackSettings(t, s);
      if (p === '/marketing/loyalty/points/settings') return this.marketing.getPointsSettings(t, s);
      if (p === '/marketing/loyalty/rewards') return this.marketing.listRewards(t, s);
      if (p === '/marketing/segments') {
        const parsed = parseSchema(crmSegmentsQuerySchema, Object.fromEntries(url.searchParams));
        return this.marketing.getSegments(t, s, parsed);
      }
      if (p === '/marketing/campaigns') return this.marketing.listCampaigns(t, s);
      throw new ForbiddenException('Leitura de marketing fora do escopo assistido.');
    }

    // Delivery Areas
    if ((p === '/delivery-areas' || p.startsWith('/delivery-areas/')) && this.deliveryAreas) {
      await this.assertCatalogEntitlement(t);
      const actorUserId = await this.resolvePlatformActorUserId(ctx.actorPlatformUserId);
      const scope = { tenantId: t, storeId: s, actorId: actorUserId };
      if (p === '/delivery-areas') {
        const f = parseSchema(deliveryAreaFilterSchema, Object.fromEntries(url.searchParams));
        return this.deliveryAreas.list(scope, { ...f, limit: f.limit ?? 20, offset: f.offset ?? 0, active: f.active === undefined ? undefined : f.active === 'true' });
      }
      if (p === '/delivery-areas/mode') return this.deliveryAreas.getMode(scope);
      if (p === '/delivery-areas/store-origin') return this.deliveryAreas.getStoreOrigin(scope);
      const areaMatch = new RegExp(`^/delivery-areas/(${uuidRe})$`).exec(p);
      if (areaMatch) return this.deliveryAreas.get(scope, areaMatch[1]);
      throw new ForbiddenException('Leitura de áreas de entrega fora do escopo assistido.');
    }

    // Conversion
    if (p.startsWith('/conversion/') && this.conversion) {
      await this.assertCatalogEntitlement(t);
      if (p === '/conversion/overview') {
        return this.conversion.getOverview(t, s, parseSchema(conversionOverviewQuerySchema, Object.fromEntries(url.searchParams)));
      }
      if (p === '/conversion/rules') return this.conversion.listRules(t, s);
      throw new ForbiddenException('Leitura de conversão fora do escopo assistido.');
    }

    await this.assertCatalogEntitlement(t);

    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 50)));
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
    const search = (url.searchParams.get('search') || '').slice(0, 100);

    // Menu Import (MVP-16G.2 / 16G.3) & Image Maintenance
    if (p === '/catalog/import/capabilities' && this.menuImport) {
      return this.menuImport.getCapabilities();
    }
    if (p === '/catalog/import/history' && this.menuImport) {
      return this.menuImport.listHistory(t, s);
    }
    if (p === '/catalog/image-cleanup' && !url.search) {
      if (ctx.approvedByTenantUserId !== null) {
        throw new ForbiddenException('Manutenção de imagens restrita à sessão direta do Super Admin.');
      }
      return this.catalog.cleanupStatus(t);
    }

    // Pizzas, Combos, Showcases, Labels, Creation Context
    if (p === '/catalog/creation-context' && !url.search) {
      return this.catalog.creationContext(t, s);
    }
    if (p === '/catalog/pizzas' && this.pizzas) {
      return this.pizzas.list(t, s);
    }
    if (p === '/catalog/pizzas/flavors' && this.pizzas) {
      return this.pizzas.flavors(t);
    }
    let m = new RegExp(`^/catalog/pizzas/(${uuidRe})$`).exec(p);
    if (m && this.pizzas) return this.pizzas.getOne(t, s, m[1]);

    if (p === '/catalog/combos' && this.combos) {
      const status = url.searchParams.get('status') as 'draft' | 'published' | 'paused' | 'archived' | null;
      return this.combos.list(t, s, { status: status || undefined, search: search || undefined, limit, offset });
    }
    m = new RegExp(`^/catalog/combos/(${uuidRe})$`).exec(p);
    if (m && this.combos) return this.combos.get(t, s, m[1]);

    if (p === '/catalog/showcases' && this.showcases) {
      const status = url.searchParams.get('status') as 'draft' | 'active' | 'paused' | 'archived' | null;
      return this.showcases.list(t, s, { status: status || undefined, search: search || undefined });
    }
    m = new RegExp(`^/catalog/showcases/(${uuidRe})$`).exec(p);
    if (m && this.showcases) return this.showcases.get(t, s, m[1]);
    m = new RegExp(`^/catalog/showcases/(${uuidRe})/preview$`).exec(p);
    if (m && this.showcases) return this.showcases.preview(t, s, m[1]);

    if (p === '/catalog/labels' && this.labels) {
      return this.labels.list(t, url.searchParams.get('activeOnly') === 'true');
    }
    m = new RegExp(`^/catalog/labels/products/(${uuidRe})$`).exec(p);
    if (m && this.labels) return this.labels.getProductLabels(t, m[1]);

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
    m = categoryIdRe.exec(p);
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
    m = new RegExp(`^/catalog/modifier-groups/(${uuidRe})/products$`).exec(p);
    if (m) return this.catalog.listModifierGroupProducts(t, m[1]);
    throw new ForbiddenException('Leitura fora do escopo assistido.');
  }

  @Get('import-template')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async downloadImportTemplate(
    @Req() req: any,
    @Query('format') format: string | undefined,
    @Query('kind') kind: string | undefined,
    @Res({ passthrough: true }) res: any,
  ) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const ctx = await this.consent.authorizeEditSession(this.extractBearer(req), null, req.correlationId);
    if (ctx.approvedByTenantUserId !== null) {
      throw new ForbiddenException('Importação de cardápio restrita à sessão direta do Super Admin.');
    }
    await this.assertCatalogEntitlement(ctx.tenantId);
    if (!this.menuImport) {
      throw new ForbiddenException('Serviço de importação de cardápio indisponível.');
    }
    if (format === 'xlsx') {
      const template = this.menuImport.getTemplateXlsx();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${template.filename}"`);
      return new StreamableFile(template.buffer);
    }
    const csvKind = kind === 'pizzas' || kind === 'combos' ? kind : 'products';
    const template = this.menuImport.getTemplateCsv(csvKind);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${template.filename}"`);
    return template.content;
  }

  @Post('import-preview')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MENU_IMPORT_MAX_XLSX_BYTES, files: 1 },
    }),
  )
  async importPreview(
    @Req() req: any,
    @UploadedFile() file: UploadedCsvFile | undefined,
    @Body('columnMapping') columnMapping?: string,
    @Body('sheetName') sheetName?: string,
  ) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const ctx = await this.consent.authorizeEditSession(this.extractBearer(req), null, req.correlationId);
    if (ctx.approvedByTenantUserId !== null) {
      throw new ForbiddenException('Importação de cardápio restrita à sessão direta do Super Admin.');
    }
    await this.assertCatalogEntitlement(ctx.tenantId);
    if (!this.menuImport) {
      throw new ForbiddenException('Serviço de importação de cardápio indisponível.');
    }
    const actorUserId = await this.resolvePlatformActorUserId(ctx.actorPlatformUserId);
    return this.menuImport.previewCsv(ctx.tenantId, file, columnMapping, sheetName, {
      tenantId: ctx.tenantId,
      storeId: ctx.storeId,
      userId: actorUserId,
      role: 'super_admin',
    });
  }

  @Post('import-preview-media')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MENU_IMPORT_MAX_MEDIA_BYTES, files: 1 },
    }),
  )
  async importPreviewMedia(
    @Req() req: any,
    @UploadedFile() file: UploadedMediaFile | undefined,
    @Body('externalProcessingConsent') externalProcessingConsent?: string | boolean,
  ) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const ctx = await this.consent.authorizeEditSession(this.extractBearer(req), null, req.correlationId);
    if (ctx.approvedByTenantUserId !== null) {
      throw new ForbiddenException('Importação de cardápio restrita à sessão direta do Super Admin.');
    }
    await this.assertCatalogEntitlement(ctx.tenantId);
    if (!this.menuImport) {
      throw new ForbiddenException('Serviço de importação de cardápio indisponível.');
    }
    const actorUserId = await this.resolvePlatformActorUserId(ctx.actorPlatformUserId);
    const consented = externalProcessingConsent === true || externalProcessingConsent === 'true';
    return this.menuImport.previewMedia(ctx.tenantId, file, consented, {
      tenantId: ctx.tenantId,
      storeId: ctx.storeId,
      userId: actorUserId,
      role: 'super_admin',
    });
  }

  @Post('mutate')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async mutate(@Req() req: any, @Body() rawBody: unknown) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const token = this.extractBearer(req);
    const idempotencyKey = this.extractIdempotencyKey(req);
    const body = parseSchema(mutateBodySchema, rawBody);

    // 1. Core 10 catalog mutations continue using the single ACID PostgreSQL RPC.
    //    In direct platform-owner sessions (approvedByTenantUserId === null), status/active
    //    toggles rejected by the legacy consented-edit RPC fall through to CatalogService + audit.
    const coreTarget = this.resolveCoreAction(body.method, body.endpoint);
    if (coreTarget) {
      const parsedPayload = this.parseMutationPayload(coreTarget.action, coreTarget.isUpdate, body.payload);
      const requestHash = sha256Hex(canonicalJson({
        method: body.method,
        endpoint: body.endpoint,
        action: coreTarget.action,
        targetId: coreTarget.id,
        payload: parsedPayload,
      }));
      try {
        const executed = await this.consent.executeAtomicEdit({
          sessionToken: token,
          idempotencyKey,
          requestHash,
          actionCode: coreTarget.action,
          targetId: coreTarget.id,
          payload: parsedPayload,
          correlationId: req.correlationId,
        });
        return executed.responseBody;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        const isProtectedFieldRejection =
          (err instanceof ForbiddenException &&
            (msg.includes('status/publicação') || msg.includes('campo protegido'))) ||
          (err instanceof BadRequestException && coreTarget.action === 'catalog.product.create');
        if (!isProtectedFieldRejection) throw err;
        const ctx = await this.consent.authorizeEditSession(token, null, req.correlationId);
        if (ctx.approvedByTenantUserId !== null) throw err;
        await this.assertCatalogEntitlement(ctx.tenantId);
        const actorUserId = await this.resolvePlatformActorUserId(ctx.actorPlatformUserId);
        let res: unknown;
        if (coreTarget.action === 'catalog.category.update' && coreTarget.id) {
          res = await this.catalog.update('catalog_categories', ctx.tenantId, coreTarget.id, parsedPayload);
        } else if (coreTarget.action === 'catalog.product.create') {
          res = await this.catalog.createProduct(ctx.tenantId, parsedPayload as any);
        } else if (coreTarget.action === 'catalog.product.update' && coreTarget.id) {
          res = await this.catalog.updateProduct(ctx.tenantId, ctx.storeId, coreTarget.id, parsedPayload as any);
        } else if (coreTarget.action === 'catalog.variant.update' && coreTarget.id) {
          res = await this.catalog.updateVariant(ctx.tenantId, coreTarget.id, parsedPayload as any);
        } else if (coreTarget.action === 'catalog.modifier_group.update' && coreTarget.id) {
          res = await this.catalog.update('catalog_modifier_groups', ctx.tenantId, coreTarget.id, parsedPayload);
        } else if (coreTarget.action === 'catalog.modifier_option.update' && coreTarget.id) {
          res = await this.catalog.update('catalog_modifier_options', ctx.tenantId, coreTarget.id, parsedPayload);
        } else {
          throw err;
        }
        await this.recordExtendedAudit({
          actorPlatformUserId: ctx.actorPlatformUserId,
          actorUserId,
          sessionId: ctx.sessionId,
          requestId: ctx.requestId,
          tenantId: ctx.tenantId,
          storeId: ctx.storeId,
          method: body.method,
          endpoint: body.endpoint,
          idempotencyKey,
          correlationId: req.correlationId,
        });
        return res;
      }
    }

    // 2. Extended panel mutations (full catalog, pizzas, combos, showcases, labels,
    //    conversion, delivery-areas, marketing/coupons) with full session validation + audit.
    const ep = body.endpoint;
    const method = body.method;
    const isExtendedPrefix =
      ep.startsWith('/catalog/') ||
      ep.startsWith('/conversion/rules') ||
      ep === '/delivery-areas' ||
      ep.startsWith('/delivery-areas/') ||
      ep.startsWith('/marketing/');
    if (!isExtendedPrefix) {
      throw new ForbiddenException('Operação fora da allowlist de edição assistida.');
    }

    const ctx = await this.consent.authorizeEditSession(token, null, req.correlationId);
    if (ctx.approvedByTenantUserId !== null) {
      throw new ForbiddenException('Operação fora do consentimento restrito aprovado pelo lojista.');
    }
    const actorUserId = await this.resolvePlatformActorUserId(ctx.actorPlatformUserId);
    const t = ctx.tenantId;
    const s = ctx.storeId;
    const commercialActor: CommercialActor = { tenantId: t, storeId: s, userId: actorUserId, role: 'super_admin' };
    const payload = body.payload;

    const audit = () => this.recordExtendedAudit({
      actorPlatformUserId: ctx.actorPlatformUserId,
      actorUserId,
      sessionId: ctx.sessionId,
      requestId: ctx.requestId,
      tenantId: t,
      storeId: s,
      method,
      endpoint: ep,
      idempotencyKey,
      correlationId: req.correlationId,
    });

    // Extended Catalog mutations
    let m = new RegExp(`^/catalog/products/(${uuidRe})/sales-mode$`).exec(ep);
    if (method === 'PUT' && m) {
      await this.assertCatalogEntitlement(t);
      const res = await this.catalog.setSalesMode(t, m[1], parseSchema(productSalesModeSchema, payload));
      await audit();
      return res;
    }
    m = new RegExp(`^/catalog/products/(${uuidRe})/duplicate$`).exec(ep);
    if (method === 'POST' && m) {
      await this.assertCatalogEntitlement(t);
      const input = parseSchema(duplicateProductSchema, payload);
      const res = await this.catalog.duplicateProduct(t, s, actorUserId, m[1], input.requestId);
      await audit();
      return res;
    }
    m = new RegExp(`^/catalog/products/(${uuidRe})/publish$`).exec(ep);
    if (method === 'POST' && m) {
      await this.assertCatalogEntitlement(t);
      const res = await this.catalog.publishProduct(t, s, m[1], parseSchema(publishProductInputSchema, payload));
      await audit();
      return res;
    }
    m = new RegExp(`^/catalog/products/(${uuidRe})/variants/(${uuidRe})/availability$`).exec(ep);
    if (method === 'PUT' && m) {
      await this.assertCatalogEntitlement(t);
      const res = await this.catalog.availability(t, s, m[1], m[2], parseSchema(storeVariantInputSchema, payload));
      await audit();
      return res;
    }
    m = new RegExp(`^/catalog/products/(${uuidRe})/modifier-groups/(${uuidRe})$`).exec(ep);
    if (m && (method === 'POST' || method === 'DELETE')) {
      await this.assertCatalogEntitlement(t);
      let res: unknown;
      if (method === 'POST') {
        const initialRules =
          payload && typeof payload === 'object' && Object.keys(payload as Record<string, unknown>).length > 0
            ? parseSchema(productModifierGroupRulesInputSchema, payload)
            : undefined;
        res = await this.catalog.associate(t, m[1], m[2], initialRules);
      } else {
        res = await this.catalog.disassociate(t, m[1], m[2]);
      }
      await audit();
      return res;
    }
    m = new RegExp(`^/catalog/products/(${uuidRe})/modifier-groups/reorder$`).exec(ep);
    if (method === 'PUT' && m) {
      await this.assertCatalogEntitlement(t);
      const input = parseSchema(reorderProductModifierGroupsInputSchema, payload);
      const res = await this.catalog.reorderProductGroups(t, m[1], input.groupIds);
      await audit();
      return res;
    }
    m = new RegExp(`^/catalog/products/(${uuidRe})/modifier-groups/(${uuidRe})/rules$`).exec(ep);
    if (method === 'PUT' && m) {
      await this.assertCatalogEntitlement(t);
      const res = await this.catalog.updateProductGroupRules(t, m[1], m[2], parseSchema(productModifierGroupRulesInputSchema, payload));
      await audit();
      return res;
    }
    m = new RegExp(`^/catalog/modifier-groups/(${uuidRe})/pizzas/(${uuidRe})$`).exec(ep);
    if (m && (method === 'POST' || method === 'DELETE')) {
      await this.assertCatalogEntitlement(t);
      let res: unknown;
      if (method === 'POST') {
        const parsed =
          payload && typeof payload === 'object' && Object.keys(payload as Record<string, unknown>).length > 0
            ? parseSchema(z.object({ sizeIds: z.array(z.string().min(1).max(80)).min(1).max(50).optional() }).strict(), payload)
            : undefined;
        res = await this.catalog.linkGroupToPizza(t, actorUserId, m[2], m[1], parsed?.sizeIds);
      } else {
        res = await this.catalog.unlinkGroupFromPizza(t, actorUserId, m[2], m[1]);
      }
      await audit();
      return res;
    }
    m = new RegExp(`^/catalog/products/(${uuidRe})/price$`).exec(ep);
    if (method === 'POST' && m) {
      await this.assertCatalogEntitlement(t);
      const input = parseSchema(pricingRequestSchema, payload);
      return this.catalog.price(t, s, m[1], input.variantId, input.selections);
    }

    // Menu Import commit (MVP-16G.2 / 16G.3)
    if (method === 'POST' && ep === '/catalog/import/commit' && this.menuImport) {
      await this.assertCatalogEntitlement(t);
      const res = await this.menuImport.commitImport(t, s, actorUserId, payload, 'super_admin');
      await audit();
      return res;
    }

    // Catalog Image Maintenance
    if (method === 'POST' && ep === '/catalog/image-cleanup/discover') {
      await this.assertCatalogEntitlement(t);
      const input = parseSchema(
        z.object({
          cursor: z.object({
            folderOffset: z.number().int().min(0).max(1000000),
            fileOffset: z.number().int().min(0).max(1000000),
          }).optional(),
        }).default({}),
        payload ?? {},
      );
      const res = await this.catalog.discoverOrphanImages(t, input.cursor);
      await audit();
      return res;
    }
    m = new RegExp(`^/catalog/image-cleanup/(${uuidRe})/retry$`).exec(ep);
    if (method === 'POST' && m) {
      await this.assertCatalogEntitlement(t);
      const res = await this.catalog.cleanupImage(t, m[1]);
      await audit();
      return res;
    }

    // Pizzas
    if (ep.startsWith('/catalog/pizzas') && this.pizzas) {
      await this.assertCatalogEntitlement(t);
      if (method === 'POST' && ep === '/catalog/pizzas') {
        const res = await this.pizzas.create(commercialActor, parseSchema(pizzaCreateSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/pizzas/flavors/(${uuidRe})$`).exec(ep);
      if (method === 'PUT' && m) {
        const res = await this.pizzas.saveFlavor(commercialActor, m[1], parseSchema(pizzaFlavorInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/pizzas/(${uuidRe})/definition$`).exec(ep);
      if (method === 'PUT' && m) {
        const res = await this.pizzas.save(commercialActor, m[1], parseSchema(pizzaDefinitionSchema, payload), false);
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/pizzas/(${uuidRe})/publish$`).exec(ep);
      if (method === 'POST' && m) {
        const res = await this.pizzas.save(commercialActor, m[1], parseSchema(pizzaDefinitionSchema, payload), true);
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/pizzas/(${uuidRe})/store$`).exec(ep);
      if (method === 'PUT' && m) {
        const res = await this.pizzas.store(commercialActor, m[1], parseSchema(pizzaStoreSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/pizzas/(${uuidRe})/status$`).exec(ep);
      if (method === 'PUT' && m) {
        const input = parseSchema(z.object({ expectedRevision: z.number().int().min(0), status: z.enum(['published', 'paused', 'archived']) }).strict(), payload);
        const res = await this.pizzas.setStatus(commercialActor, m[1], input.expectedRevision, input.status);
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/pizzas/(${uuidRe})/quote$`).exec(ep);
      if (method === 'POST' && m) {
        return this.pizzas.quote(t, s, m[1], parseSchema(pizzaSelectionSchema, payload));
      }
    }

    // Combos
    if (ep.startsWith('/catalog/combos') && this.combos) {
      await this.assertCatalogEntitlement(t);
      if (method === 'POST' && ep === '/catalog/combos') {
        const res = await this.combos.create(commercialActor, parseSchema(comboDraftCreateSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/combos/(${uuidRe})$`).exec(ep);
      if (method === 'PUT' && m) {
        const res = await this.combos.updateMetadata(commercialActor, m[1], parseSchema(comboMetadataUpdateSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/combos/(${uuidRe})/definition$`).exec(ep);
      if (method === 'PUT' && m) {
        const res = await this.combos.saveDraft(commercialActor, m[1], parseSchema(comboDefinitionInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/combos/(${uuidRe})/publish$`).exec(ep);
      if (method === 'POST' && m) {
        const input = parseSchema(comboPublishSchema, payload);
        const res = await this.combos.publish(commercialActor, m[1], input.expectedRevision);
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/combos/(${uuidRe})/preview$`).exec(ep);
      if (method === 'POST' && m) {
        return this.combos.preview(commercialActor, m[1], parseSchema(comboPublishSchema, payload).expectedRevision);
      }
      m = new RegExp(`^/catalog/combos/(${uuidRe})/status$`).exec(ep);
      if (method === 'PUT' && m) {
        const input = parseSchema(comboStatusSchema, payload);
        const res = await this.combos.setStatus(commercialActor, m[1], input.status);
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/combos/(${uuidRe})/duplicate$`).exec(ep);
      if (method === 'POST' && m) {
        const input = parseSchema(comboDuplicateSchema, payload);
        const res = await this.combos.duplicate(commercialActor, m[1], input.name);
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/combos/(${uuidRe})/base-price$`).exec(ep);
      if (method === 'PUT' && m) {
        const input = parseSchema(comboBasePriceSchema, payload);
        const res = await this.combos.setBasePrice(commercialActor, m[1], input.basePriceCents);
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/combos/(${uuidRe})/schedule$`).exec(ep);
      if (method === 'PUT' && m) {
        const res = await this.combos.setSchedule(commercialActor, m[1], parseSchema(commercialScheduleSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/combos/(${uuidRe})/store$`).exec(ep);
      if (method === 'PUT' && m) {
        const res = await this.combos.setStoreConfig(commercialActor, m[1], parseSchema(comboStoreConfigSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/combos/(${uuidRe})/quote$`).exec(ep);
      if (method === 'POST' && m) {
        const input = parseSchema(comboQuoteRequestSchema, payload);
        return this.combos.quote(t, s, { comboProductId: m[1], comboVersion: input.comboVersion, picks: input.picks });
      }
    }

    // Showcases
    if (ep.startsWith('/catalog/showcases') && this.showcases) {
      await this.assertCatalogEntitlement(t);
      if (method === 'POST' && ep === '/catalog/showcases') {
        const res = await this.showcases.create(commercialActor, parseSchema(showcaseInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/showcases/(${uuidRe})$`).exec(ep);
      if (method === 'PUT' && m) {
        const res = await this.showcases.update(commercialActor, m[1], parseSchema(showcaseInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/showcases/(${uuidRe})/status$`).exec(ep);
      if (method === 'PUT' && m) {
        const input = parseSchema(showcaseStatusSchema, payload);
        const res = await this.showcases.setStatus(commercialActor, m[1], input.status, input.expectedRevision);
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/showcases/(${uuidRe})/store$`).exec(ep);
      if (method === 'PUT' && m) {
        const input = parseSchema(showcaseStoreApplicabilitySchema, payload);
        const res = await this.showcases.setStoreApplicability(commercialActor, m[1], input.applies);
        await audit();
        return res;
      }
    }

    // Labels
    if (ep.startsWith('/catalog/labels') && this.labels) {
      await this.assertCatalogEntitlement(t);
      if (method === 'POST' && ep === '/catalog/labels') {
        const res = await this.labels.create(commercialActor, parseSchema(labelInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/labels/(${uuidRe})$`).exec(ep);
      if (method === 'PUT' && m) {
        const res = await this.labels.update(commercialActor, m[1], parseSchema(labelInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/catalog/labels/products/(${uuidRe})$`).exec(ep);
      if (method === 'PUT' && m) {
        const input = parseSchema(productLabelsInputSchema, payload);
        const res = await this.labels.setProductLabels(commercialActor, m[1], input.labelIds);
        await audit();
        return res;
      }
    }

    // Conversion
    if (ep.startsWith('/conversion/rules') && this.conversion) {
      await this.assertCatalogEntitlement(t);
      if (method === 'POST' && ep === '/conversion/rules') {
        const res = await this.conversion.createRule(commercialActor, parseSchema(createConversionRuleInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/conversion/rules/(${uuidRe})$`).exec(ep);
      if (method === 'PATCH' && m) {
        const res = await this.conversion.updateRule(commercialActor, m[1], parseSchema(updateConversionRuleInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/conversion/rules/(${uuidRe})/status$`).exec(ep);
      if (method === 'PATCH' && m) {
        const res = await this.conversion.setRuleStatus(commercialActor, m[1], parseSchema(setConversionRuleStatusInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/conversion/rules/(${uuidRe})/stores$`).exec(ep);
      if (method === 'PUT' && m) {
        const parsed = parseSchema(setConversionRuleStoresInputSchema, payload);
        const res = await this.conversion.setRuleStores(commercialActor, m[1], parsed.storeIds);
        await audit();
        return res;
      }
      m = new RegExp(`^/conversion/rules/(${uuidRe})/store-applicability$`).exec(ep);
      if (method === 'PUT' && m) {
        const parsed = parseSchema(setStoreRuleApplicabilityInputSchema, payload);
        const res = await this.conversion.setStoreApplicability(commercialActor, m[1], s, parsed.applies);
        await audit();
        return res;
      }
    }

    // Delivery Areas
    if ((ep === '/delivery-areas' || ep.startsWith('/delivery-areas/')) && this.deliveryAreas) {
      await this.assertCatalogEntitlement(t);
      const scope = { tenantId: t, storeId: s, actorId: actorUserId };
      if (method === 'PUT' && ep === '/delivery-areas/mode') {
        const value = parseSchema(deliveryModeSchema, payload);
        const res = await this.deliveryAreas.setMode(scope, value.mode);
        await audit();
        return res;
      }
      if (method === 'PUT' && ep === '/delivery-areas/checkout-method') {
        const value = parseSchema(z.object({ method: z.enum(['neighborhood', 'distance_map']), confirmed: z.literal(true) }).strict(), payload);
        const res = await this.deliveryAreas.activateCheckoutMethod(scope, value.method);
        await audit();
        return res;
      }
      if (method === 'POST' && ep === '/delivery-areas/preview-point') {
        return this.deliveryAreas.previewPoint(scope, parseSchema(testDeliveryPointInputSchema, payload));
      }
      if (method === 'POST' && ep === '/delivery-areas/preview-address') {
        return this.deliveryAreas.previewAddress(scope, parseSchema(structuredDeliveryAddressSchema, payload));
      }
      if (method === 'POST' && ep === '/delivery-areas/test-point') {
        return this.deliveryAreas.testPoint(scope, parseSchema(testDeliveryPointInputSchema, payload));
      }
      if (method === 'POST' && ep === '/delivery-areas') {
        const uuidKey = parseSchema(z.string().uuid(), idempotencyKey).toLowerCase();
        const res = await this.deliveryAreas.create(scope, parseSchema(createDeliveryAreaInputSchema, payload), uuidKey);
        await audit();
        return res;
      }
      m = new RegExp(`^/delivery-areas/(${uuidRe})$`).exec(ep);
      if (method === 'PATCH' && m) {
        const input = parseSchema(updateDeliveryAreaInputSchema, payload);
        const res = await this.deliveryAreas.update(scope, m[1], input.expectedVersion, input.area);
        await audit();
        return res;
      }
    }

    // Marketing & Coupons
    if (ep.startsWith('/marketing/') && this.marketing) {
      await this.assertModuleEntitlement(t, 'crm_loyalty');
      if (method === 'POST' && ep === '/marketing/coupons') {
        const res = await this.marketing.createCoupon(t, s, actorUserId, parseSchema(createCouponInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/marketing/coupons/(${uuidRe})$`).exec(ep);
      if (method === 'PATCH' && m) {
        const res = await this.marketing.updateCoupon(t, s, m[1], actorUserId, parseSchema(updateCouponInputSchema, payload));
        await audit();
        return res;
      }
      if (method === 'POST' && ep === '/marketing/coupons/validate') {
        return this.marketing.validateCouponForStore(t, s, parseSchema(validateCouponInputSchema, payload));
      }
      if (method === 'PUT' && ep === '/marketing/loyalty/cashback/settings') {
        const res = await this.marketing.upsertCashbackSettings(t, s, actorUserId, parseSchema(cashbackSettingsInputSchema, payload));
        await audit();
        return res;
      }
      if (method === 'PUT' && ep === '/marketing/loyalty/points/settings') {
        const res = await this.marketing.upsertPointsSettings(t, s, actorUserId, parseSchema(loyaltyPointsSettingsInputSchema, payload));
        await audit();
        return res;
      }
      if (method === 'POST' && ep === '/marketing/loyalty/rewards') {
        const res = await this.marketing.createReward(t, s, actorUserId, parseSchema(createLoyaltyRewardInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/marketing/loyalty/rewards/(${uuidRe})$`).exec(ep);
      if (method === 'PATCH' && m) {
        const res = await this.marketing.updateReward(t, s, m[1], actorUserId, parseSchema(updateLoyaltyRewardInputSchema, payload));
        await audit();
        return res;
      }
      if (method === 'POST' && ep === '/marketing/campaigns') {
        const res = await this.marketing.createCampaign(t, s, actorUserId, parseSchema(createCampaignInputSchema, payload));
        await audit();
        return res;
      }
      m = new RegExp(`^/marketing/campaigns/(${uuidRe})$`).exec(ep);
      if (method === 'PATCH' && m) {
        const res = await this.marketing.updateCampaign(t, s, m[1], actorUserId, parseSchema(updateCampaignInputSchema, payload));
        await audit();
        return res;
      }
    }

    throw new ForbiddenException('Operação fora da allowlist de edição assistida.');
  }

  @Post('image/:productId')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  async uploadImage(
    @Req() req: any,
    @Param('productId', ParseUUIDPipe) productId: string,
    @UploadedFile() file: { buffer: Buffer; originalname: string; mimetype: string } | undefined,
    @Query('kind') kind?: string,
  ) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const token = this.extractBearer(req);
    const idempotencyKey = this.extractIdempotencyKey(req);
    if (!file || !file.buffer?.length) {
      throw new BadRequestException('Imagem inválida ou ausente.');
    }

    // Pizza & Combo image uploads use their dedicated domain services + audit.
    if (kind === 'pizza' && this.pizzas) {
      const ctx = await this.consent.authorizeEditSession(token, 'catalog.image.upload', req.correlationId);
      await this.assertCatalogEntitlement(ctx.tenantId);
      const actorUserId = await this.resolvePlatformActorUserId(ctx.actorPlatformUserId);
      const res = await this.pizzas.uploadImage(
        { tenantId: ctx.tenantId, storeId: ctx.storeId, userId: actorUserId, role: 'super_admin' },
        productId,
        file,
      );
      await this.recordExtendedAudit({
        actorPlatformUserId: ctx.actorPlatformUserId,
        actorUserId,
        sessionId: ctx.sessionId,
        requestId: ctx.requestId,
        tenantId: ctx.tenantId,
        storeId: ctx.storeId,
        method: 'POST',
        endpoint: `/catalog/pizzas/${productId}/image`,
        idempotencyKey,
        correlationId: req.correlationId,
      });
      return res;
    }
    if (kind === 'combo' && this.combos) {
      const ctx = await this.consent.authorizeEditSession(token, 'catalog.image.upload', req.correlationId);
      await this.assertCatalogEntitlement(ctx.tenantId);
      const actorUserId = await this.resolvePlatformActorUserId(ctx.actorPlatformUserId);
      const res = await this.combos.uploadImage(
        { tenantId: ctx.tenantId, storeId: ctx.storeId, userId: actorUserId, role: 'super_admin' },
        productId,
        file,
      );
      await this.recordExtendedAudit({
        actorPlatformUserId: ctx.actorPlatformUserId,
        actorUserId,
        sessionId: ctx.sessionId,
        requestId: ctx.requestId,
        tenantId: ctx.tenantId,
        storeId: ctx.storeId,
        method: 'POST',
        endpoint: `/catalog/combos/${productId}/image`,
        idempotencyKey,
        correlationId: req.correlationId,
      });
      return res;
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
  async removeImage(
    @Req() req: any,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Query('kind') kind?: string,
  ) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const token = this.extractBearer(req);
    const idempotencyKey = this.extractIdempotencyKey(req);

    if (kind === 'pizza' && this.pizzas) {
      const ctx = await this.consent.authorizeEditSession(token, 'catalog.image.remove', req.correlationId);
      await this.assertCatalogEntitlement(ctx.tenantId);
      const actorUserId = await this.resolvePlatformActorUserId(ctx.actorPlatformUserId);
      const res = await this.pizzas.removeImage(
        { tenantId: ctx.tenantId, storeId: ctx.storeId, userId: actorUserId, role: 'super_admin' },
        productId,
      );
      await this.recordExtendedAudit({
        actorPlatformUserId: ctx.actorPlatformUserId,
        actorUserId,
        sessionId: ctx.sessionId,
        requestId: ctx.requestId,
        tenantId: ctx.tenantId,
        storeId: ctx.storeId,
        method: 'DELETE',
        endpoint: `/catalog/pizzas/${productId}/image`,
        idempotencyKey,
        correlationId: req.correlationId,
      });
      return res;
    }
    if (kind === 'combo' && this.combos) {
      const ctx = await this.consent.authorizeEditSession(token, 'catalog.image.remove', req.correlationId);
      await this.assertCatalogEntitlement(ctx.tenantId);
      const actorUserId = await this.resolvePlatformActorUserId(ctx.actorPlatformUserId);
      const res = await this.combos.removeImage(
        { tenantId: ctx.tenantId, storeId: ctx.storeId, userId: actorUserId, role: 'super_admin' },
        productId,
      );
      await this.recordExtendedAudit({
        actorPlatformUserId: ctx.actorPlatformUserId,
        actorUserId,
        sessionId: ctx.sessionId,
        requestId: ctx.requestId,
        tenantId: ctx.tenantId,
        storeId: ctx.storeId,
        method: 'DELETE',
        endpoint: `/catalog/combos/${productId}/image`,
        idempotencyKey,
        correlationId: req.correlationId,
      });
      return res;
    }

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

import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Query,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import { unifiedCatalogQuerySchema } from '@saas/contracts';
import { CatalogService } from '../catalog/catalog.service.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { OperatingHoursService } from '../operating-hours/operating-hours.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { PlatformAssistanceService } from './platform-assistance.service.js';

/**
 * A narrow, audited gateway onto the ACTUAL merchant service methods.
 * No JWT impersonation, no tenant memberships, no dynamic upstream URL.
 * All access is an explicit read-only operation and is revalidated at each call.
 */
const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const productId = new RegExp('^/catalog/products/(' + uuid + ')(?:/(image|variants|readiness|modifier-groups|complements))?$');
const categoryId = new RegExp('^/catalog/categories/(' + uuid + ')$');
const groupId = new RegExp('^/catalog/modifier-groups/(' + uuid + ')(?:/(options))?$');
const orderId = new RegExp('^/orders/(' + uuid + ')$');

const productQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  search: z.string().trim().max(100).default(''),
  status: z.enum(['draft', 'active', 'inactive', 'archived']).optional(),
  categoryId: z.string().uuid().optional(),
  availability: z.enum(['available', 'unavailable']).optional(),
}).strict();

function toSafeUrl(value: unknown): URL {
  if (typeof value !== 'string' || !value.startsWith('/') ||
      value.startsWith('//') || value.length > 1000 || /[\\#\r\n]/.test(value) ||
      /%2f|%5c|%00/i.test(value)) {
    throw new BadRequestException('Rota assistida inválida.');
  }
  const url = new URL(value, 'https://assisted.invalid');
  if (url.origin !== 'https://assisted.invalid' || url.pathname !== decodeURI(url.pathname)) {
    throw new BadRequestException('Rota assistida inválida.');
  }
  const permitted = new Set([
    'limit','offset','search','status','categoryId','availability','productKind','includeOptions',
    'active','period','fulfillment',
  ]);
  for (const key of url.searchParams.keys()) {
    if (!permitted.has(key) || url.searchParams.getAll(key).length !== 1) {
      throw new BadRequestException('Filtro de assistência não autorizado.');
    }
  }
  return url;
}
function page(url: URL) {
  const schema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100000).default(0),
    search: z.string().trim().max(100).default(''),
  }).strict();
  const permitted = ['limit', 'offset', 'search'];
  const filtered = Object.fromEntries([...url.searchParams].filter(([key]) => permitted.includes(key)));
  const parsed = schema.safeParse(filtered);
  if (!parsed.success) throw new BadRequestException('Paginação inválida.');
  return parsed.data;
}

/**
 * Explicit projections prevent leaking unexpected JSON columns added by later
 * orders migrations. Keep display data, not customer identity/contact/address.
 */
const ORDER_PUBLIC_FIELDS = [
  'id','order_number','source','external_provider','external_order_id','external_display_id',
  'external_payment_type','external_payment_status','collection_responsibility',
  'financial_reconciliation_status','fulfillment_type','delivery_ownership',
  'delivery_ownership_source','delivery_zone_name','delivery_fee_cents',
  'subtotal_cents','discount_cents','total_cents','payment_method','payment_status',
  'operational_status','created_at','updated_at','has_unmapped_items',
  'assigned_at','assignment_version',
] as const;
function pickFields(input: Record<string, any>, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of fields) if (Object.prototype.hasOwnProperty.call(input, key)) out[key] = input[key];
  return out;
}
function safeOrder(row: Record<string, any>) {
  const result = pickFields(row, ORDER_PUBLIC_FIELDS);
  result.customer_name = 'Cliente protegido';
  result.customer_phone = null;
  result.delivery_address = null;
  result.notes = null;
  result.assigned_driver = null;
  if (Array.isArray(row.order_items)) {
    result.order_items = row.order_items.map((item: any) => {
      const safe = pickFields(item, ['id','product_id','variant_id','is_unmapped','quantity','product_name','variant_name','total_cents']);
      safe.notes = null;
      safe.order_item_modifiers = Array.isArray(item.order_item_modifiers)
        ? item.order_item_modifiers.map((m: any) => pickFields(m, ['id','quantity','modifier_name','name']))
        : [];
      return safe;
    });
  }
  if (Array.isArray(row.order_status_history)) {
    result.order_status_history = row.order_status_history.map((h: any) =>
      pickFields(h, ['id','previous_status','new_status','created_at']));
  }
  return result;
}
function safeOrderList(value: any) {
  return { items: Array.isArray(value?.items) ? value.items.map(safeOrder) : [], total: Number(value?.total || 0) };
}

@Controller('platform/assistance/gateway')
export class PlatformAssistanceReadController {
  constructor(
    private readonly assistance: PlatformAssistanceService,
    private readonly catalog: CatalogService,
    private readonly orders: OrdersService,
    private readonly entitlements: EntitlementsService,
    private readonly operating: OperatingHoursService,
    private readonly supabase: SupabaseService,
  ) {}

  @Get('read')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async read(@Req() req: any, @Query('endpoint') rawEndpoint: unknown) {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
    const bearer = req.headers?.authorization;
    if (typeof bearer !== 'string' || !bearer.startsWith('Bearer ')) {
      throw new ForbiddenException('Credencial de assistência ausente.');
    }
    const context = await this.assistance.contextFromGateway(bearer.slice(7));
    if (context.scope !== 'read_only' || !context.storeId) {
      throw new ForbiddenException('Escopo de loja ausente ou inválido.');
    }
    const url = toSafeUrl(rawEndpoint);
    const path = url.pathname;
    const t = context.tenantId;
    const s = context.storeId;
    // Assistance does not override the restaurant's SaaS entitlements.
    const access = await this.entitlements.getEntitlements(t);
    if (access.accessLevel !== 'full' && access.accessLevel !== 'grace') {
      throw new ForbiddenException('Assinatura sem acesso ao módulo.');
    }
    const modules = new Set<string>(access.activeModules);
    if ((path.startsWith('/catalog') || path.startsWith('/orders')) &&
        !modules.has('catalog')) {
      throw new ForbiddenException('Catálogo não habilitado para o estabelecimento.');
    }
    if (path.startsWith('/orders') && !modules.has('orders')) {
      throw new ForbiddenException('Pedidos não habilitados para o estabelecimento.');
    }

    if (path === '/assisted/store' && !url.search) {
      const { data, error } = await this.supabase.getAdminClient().from('stores')
        .select('id,name,slug,status').eq('tenant_id', t).eq('id', s).eq('status', 'active').single();
      if (error || !data) throw new ForbiddenException('Loja indisponível para a assistência.');
      return data;
    }
    if (path === '/entitlements' && !url.search) {
      const data = await this.entitlements.getEntitlements(t);
      return { activeModules: data.activeModules, accessLevel: data.accessLevel };
    }
    if (path === '/operating-hours/status' && !url.search) {
      return this.operating.getStatus(t, s);
    }
    if (path === '/catalog/categories/overview' && !url.search) {
      return this.catalog.categoriesOverview(t, s);
    }
    if (path === '/catalog/unified') {
      const parsed = unifiedCatalogQuerySchema.safeParse(Object.fromEntries(url.searchParams));
      if (!parsed.success) throw new BadRequestException('Filtro do catálogo unificado inválido.');
      return this.catalog.searchUnified(t, s, parsed.data);
    }
    if (path === '/catalog/modifier-groups/overview') {
      if ([...url.searchParams.keys()].some(k => !['limit','offset','search','includeOptions'].includes(k))) {
        throw new BadRequestException('Filtro de grupos inválido.');
      }
      const p = page(url);
      const inc = url.searchParams.get('includeOptions');
      if (inc !== null && !['true','false'].includes(inc)) throw new BadRequestException('Filtro inválido.');
      return this.catalog.modifierGroupsOverview(t, { ...p, includeOptions: inc === 'true' });
    }
    if (path === '/catalog/categories') {
      if ([...url.searchParams.keys()].some(k => !['limit','offset','search','active'].includes(k))) {
        throw new BadRequestException('Filtro de categorias inválido.');
      }
      const p = page(url);
      const active = url.searchParams.get('active');
      if (active !== null && !['true','false'].includes(active)) throw new BadRequestException('Filtro inválido.');
      return this.catalog.list('catalog_categories', t, active === null ? {} : { active: active === 'true' }, p.limit, p.offset, p.search);
    }
    if (path === '/catalog/products') {
      const parsed = productQuery.safeParse(Object.fromEntries(url.searchParams));
      if (!parsed.success) throw new BadRequestException('Filtro de produtos inválido.');
      return this.catalog.searchProducts(t, s, parsed.data);
    }
    if (path === '/catalog/modifier-groups') {
      if ([...url.searchParams.keys()].some(k => !['limit','offset','search'].includes(k))) {
        throw new BadRequestException('Filtro de grupos inválido.');
      }
      const p = page(url);
      return this.catalog.list('catalog_modifier_groups', t, {}, p.limit, p.offset, p.search);
    }
    let m = categoryId.exec(path);
    if (m && !url.search) return this.catalog.get('catalog_categories', t, m[1]);
    m = productId.exec(path);
    if (m) {
      if (m[2] === 'variants') {
        if ([...url.searchParams.keys()].some(k => !['limit','offset'].includes(k))) {
          throw new BadRequestException('Filtro de variantes inválido.');
        }
        const p = page(url);
        return this.catalog.variantsForStore(t, s, m[1], p.limit, p.offset);
      }
      if (url.search) throw new BadRequestException('Filtros não autorizados.');
      if (m[2] === 'image') return this.catalog.image(t, m[1]);
      if (m[2] === 'readiness') return this.catalog.evaluateReadiness(t, s, m[1]);
      if (m[2] === 'modifier-groups') return this.catalog.productGroups(t, m[1]);
      if (m[2] === 'complements') return this.catalog.productComplements(t, m[1]);
      return this.catalog.get('catalog_products', t, m[1]);
    }
    m = groupId.exec(path);
    if (m) {
      if (m[2] === 'options') {
        if ([...url.searchParams.keys()].some(k => !['limit','offset'].includes(k))) {
          throw new BadRequestException('Filtro de opções inválido.');
        }
        const p = page(url);
        return this.catalog.list('catalog_modifier_options', t, { group_id: m[1] }, p.limit, p.offset);
      }
      if (!url.search) return this.catalog.get('catalog_modifier_groups', t, m[1]);
    }
    if (path === '/orders/dashboard') {
      const period = url.searchParams.get('period') ?? '7d';
      if (!['today','7d','30d'].includes(period) || url.searchParams.size > 1) throw new BadRequestException('Período inválido.');
      return this.orders.dashboardMetrics(t, s, period as 'today' | '7d' | '30d');
    }
    if (path === '/orders') {
      const params = z.object({
        limit: z.coerce.number().int().min(1).max(100).default(20),
        offset: z.coerce.number().int().min(0).default(0),
        status: z.enum(['pending','accepted','preparing','ready','dispatched','delivered','canceled']).optional(),
        fulfillment: z.enum(['delivery','pickup']).optional(),
        active: z.enum(['true','false']).optional(),
        search: z.string().trim().max(40).regex(/^[0-9]*$/).optional(),
      }).strict().safeParse(Object.fromEntries(url.searchParams));
      if (!params.success) throw new BadRequestException('Filtro de pedidos inválido.');
      const q = params.data;
      const result = await this.orders.listAdmin(t, s, {
        limit:q.limit,offset:q.offset,status:q.status,fulfillment:q.fulfillment,
        activeOnly:q.active === 'true',search:q.search,canViewFinance:false,
      });
      return safeOrderList(result);
    }
    m = orderId.exec(path);
    if (m && !url.search) {
      const result = await this.orders.adminDetail(t, s, m[1], { canViewFinance:false,canViewAudit:false });
      return safeOrder(result);
    }
    throw new ForbiddenException('Consulta não permitida no modo somente leitura.');
  }
}

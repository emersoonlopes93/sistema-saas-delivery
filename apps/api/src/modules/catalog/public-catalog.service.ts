import { Inject, Injectable, InternalServerErrorException, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import {
  DEFAULT_STORE_BRANDING_COLORS,
  buildPublicMenuPath,
  isReservedStorePublicSlug,
  resolveStorefrontPresentation,
  STORE_PUBLIC_SLUG_REGEX,
  type ComboQuoteRequest,
  type StoreBrandingPublic,
  type StorePublicIdentityResponse,
  type StorePublicLinkResolveResponse,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { BrandingService } from '../stores/branding.service.js';
import { CatalogService } from './catalog.service.js';
import { CombosService } from './combos.service.js';
import {
  loadProductOptionOverrides,
  resolveEffectiveGroupForProduct,
  type ProductGroupLinkRow,
} from './modifier-rules-resolver.js';
import { PizzasService } from './pizzas.service.js';
import { LabelsService } from './labels.service.js';
import { ShowcasesService } from './showcases.service.js';

function formatAddressSummary(address: unknown): string | null {
  if (!address || typeof address !== 'object' || Array.isArray(address)) return null;
  const a = address as Record<string, unknown>;
  const parts = [
    a.street && a.number ? `${a.street}, ${a.number}` : a.street,
    a.neighborhood,
    a.city && a.state ? `${a.city}/${a.state}` : a.city,
  ]
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
  return parts.length > 0 ? parts.join(' · ') : null;
}

function isMissingCommercialSchemaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = String((error as any).code ?? '');
  const msg = String((error as any).message ?? '');
  return (
    code === '42P01' ||
    code === '42883' ||
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    /does not exist|Could not find the (table|function)/i.test(msg)
  );
}

/** Public responses deliberately enumerate fields; no administrative rows or object paths escape. */
@Injectable()
export class PublicCatalogService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly entitlements: EntitlementsService,
    private readonly catalog: CatalogService,
    @Optional() @Inject(BrandingService) private readonly brandingService?: BrandingService,
    @Optional() @Inject(CombosService) private readonly combosService?: CombosService,
    @Optional() @Inject(ShowcasesService) private readonly showcasesService?: ShowcasesService,
    @Optional() @Inject(LabelsService) private readonly labelsService?: LabelsService,
    @Optional() @Inject(PizzasService) private readonly pizzasService?: PizzasService,
  ) {}
  private get db() { return this.supabase.getAdminClient(); }
  private check(error: unknown) { if (error) throw new InternalServerErrorException('Não foi possível carregar o cardápio'); }

  async resolve(tenantSlug: string, storeSlug: string) {
    const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
    if (tenantSlug.length > 120 || storeSlug.length > 120 || !slug.test(tenantSlug) || !slug.test(storeSlug)) throw new NotFoundException('Loja indisponível');
    const tenant = await this.db.from('tenants').select('id,name,slug').eq('slug', tenantSlug).eq('status', 'active').maybeSingle(); this.check(tenant.error);
    if (!tenant.data) throw new NotFoundException('Loja indisponível');
    const store = await this.db.from('stores').select('id,name,slug,public_slug,phone,address,minOrderAmount:settings->minOrderAmount,defaultPrepTimeMinutes:settings->defaultPrepTimeMinutes,storefrontPresentation:settings->storefrontPresentation').eq('tenant_id', tenant.data.id).eq('slug', storeSlug).eq('status', 'active').maybeSingle(); this.check(store.error);
    if (!store.data || !(await this.entitlements.getEntitlements(tenant.data.id)).activeModules.includes('catalog')) throw new NotFoundException('Loja indisponível');
    return { tenant: tenant.data, store: store.data };
  }

  async resolvePublicSlug(rawSlug: string): Promise<StorePublicLinkResolveResponse> {
    const normalized = String(rawSlug ?? '').trim().toLowerCase();
    if (
      normalized.length < 3 ||
      normalized.length > 40 ||
      !STORE_PUBLIC_SLUG_REGEX.test(normalized) ||
      isReservedStorePublicSlug(normalized)
    ) {
      throw new NotFoundException('Loja indisponível');
    }

    const { data, error } = await this.db.rpc('resolve_store_public_slug', { p_slug: normalized });
    this.check(error);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || row.tenant_status !== 'active' || row.store_status !== 'active') {
      throw new NotFoundException('Loja indisponível');
    }
    if (!(await this.entitlements.getEntitlements(String(row.tenant_id))).activeModules.includes('catalog')) {
      throw new NotFoundException('Loja indisponível');
    }

    const tenantSlug = String(row.tenant_slug);
    const storeSlug = String(row.store_slug);
    const canonicalPublicSlug =
      typeof row.canonical_public_slug === 'string' && row.canonical_public_slug
        ? String(row.canonical_public_slug)
        : normalized;

    return {
      tenantSlug,
      storeSlug,
      publicSlug: canonicalPublicSlug,
      canonicalPath: buildPublicMenuPath({
        tenantSlug,
        storeSlug,
        publicSlug: canonicalPublicSlug,
      }),
      isHistoricalAlias: Boolean(row.is_historical_alias) && canonicalPublicSlug !== normalized,
    };
  }

  private async resolveBrandingForStore(
    tenant: { id: string; name: string; slug?: string | null },
    store: { id: string; name: string; slug?: string | null; public_slug?: string | null; phone?: string | null; address?: unknown; storefrontPresentation?: unknown },
    tenantSlug: string,
    storeSlug: string,
  ): Promise<StorePublicIdentityResponse> {
    let row: Record<string, any> | null = null;
    try {
      const res = await this.db
        .from('store_branding')
        .select('*')
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id)
        .maybeSingle();
      if (res?.error) this.check(res.error);
      row = res?.data ?? null;
    } catch (err) {
      if (err instanceof InternalServerErrorException) throw err;
      row = null;
    }

    const branding: StoreBrandingPublic = this.brandingService
      ? this.brandingService.buildPublicBranding(tenant.id, store.id, String(store.name), row)
      : {
          displayName: String(store.name),
          description: null,
          primaryColor: DEFAULT_STORE_BRANDING_COLORS.primaryColor,
          accentColor: DEFAULT_STORE_BRANDING_COLORS.accentColor,
          backgroundColor: DEFAULT_STORE_BRANDING_COLORS.backgroundColor,
          surfaceColor: DEFAULT_STORE_BRANDING_COLORS.surfaceColor,
          textColor: DEFAULT_STORE_BRANDING_COLORS.textColor,
          logoUrl: null,
          coverUrl: null,
          appIconUrl: null,
          appIconMime: null,
          pwaIconUrls: { '192': null, '512': null, maskable: null, apple: null },
          shareImageUrl: null,
          hasCustomBranding: false,
          updatedAt: null,
        };

    const resolvedTenantSlug = String(tenant.slug || tenantSlug);
    const resolvedStoreSlug = String(store.slug || storeSlug);
    const publicSlug =
      typeof store.public_slug === 'string' && store.public_slug.trim()
        ? store.public_slug.trim().toLowerCase()
        : null;

    return {
      store: {
        id: String(store.id),
        name: String(store.name),
        slug: resolvedStoreSlug,
        publicSlug,
        canonicalPath: buildPublicMenuPath({
          tenantSlug: resolvedTenantSlug,
          storeSlug: resolvedStoreSlug,
          publicSlug,
        }),
        businessName: String(tenant.name),
        tenantSlug: resolvedTenantSlug,
        phone: store.phone ? String(store.phone) : null,
        addressSummary: formatAddressSummary(store.address),
      },
      branding,
      presentation: resolveStorefrontPresentation(store.storefrontPresentation),
    };
  }

  async branding(tenantSlug: string, storeSlug: string): Promise<StorePublicIdentityResponse> {
    const { tenant, store } = await this.resolve(tenantSlug, storeSlug);
    return this.resolveBrandingForStore(tenant, store, tenantSlug, storeSlug);
  }

  async menu(tenantSlug: string, storeSlug: string, offset: number) {
    const { tenant, store } = await this.resolve(tenantSlug, storeSlug);
    const identity = await this.resolveBrandingForStore(tenant, store, tenantSlug, storeSlug);
    const categories = await this.db.from('catalog_categories').select('id,name,description').eq('tenant_id', tenant.id).eq('active', true).order('position').order('id').limit(100); this.check(categories.error);
    const ids = (categories.data ?? []).map(c => c.id);
    if (!ids.length) {
      return {
        store: {
          name: store.name,
          businessName: tenant.name,
          slug: identity.store.slug,
          publicSlug: identity.store.publicSlug ?? null,
          canonicalPath: identity.store.canonicalPath,
          tenantSlug: identity.store.tenantSlug,
          phone: identity.store.phone,
          addressSummary: identity.store.addressSummary,
        },
        branding: identity.branding,
        presentation: identity.presentation,
        capabilities: {
          combos: Boolean(this.combosService),
          showcases: Boolean(this.showcasesService),
          conversion: true,
        },
        categories: [],
        products: [] as Array<{id:string;name:string;description:string|null;categoryId:string;available:boolean;minPriceCents:number|null;priceFrom:boolean;imageUrl:string|null}>,
        pizzas: [] as import('@saas/contracts').PizzaPublicDetail[],
        nextOffset: null,
      };
    }
    const products = await this.db.from('catalog_products').select('id,name,description,category_id,image_path,sales_mode,position').eq('tenant_id', tenant.id).eq('status', 'active').in('category_id', ids).order('position').order('id').range(offset, offset + 49); this.check(products.error);
    const rows = products.data ?? []; const productIds = rows.map(p => p.id);
    const availability = productIds.length ? await this.db.from('catalog_store_variants').select('product_id,variant_id,price_override_cents').eq('tenant_id', tenant.id).eq('store_id', store.id).eq('available', true).in('product_id', productIds) : { data: [], error: null }; this.check(availability.error);
    const variants = (availability.data ?? []).length ? await this.db.from('catalog_variants').select('id,product_id,price_cents').eq('tenant_id', tenant.id).eq('active', true).in('id', (availability.data ?? []).map(v => v.variant_id)) : { data: [], error: null }; this.check(variants.error);
    const pricesByProduct = new Map<string, number[]>();
    const variantById = new Map((variants.data ?? []).map(v => [v.id, v] as const));
    for (const a of availability.data ?? []) {
      const v = variantById.get(a.variant_id);
      if (!v || v.product_id !== a.product_id) continue;
      const list = pricesByProduct.get(a.product_id) ?? []; list.push(a.price_override_cents ?? v.price_cents); pricesByProduct.set(a.product_id, list);
    }
    // One Storage round-trip per page (was one per product: up to 50 concurrent calls per menu request).
    const imagePaths = rows.filter(p => p.image_path?.startsWith(`${tenant.id}/${p.id}/`) && (pricesByProduct.get(p.id)?.length ?? 0) > 0).map(p => p.image_path as string);
    const signed = new Map<string, string>();
    if (imagePaths.length) {
      const batch = await this.db.storage.from('catalog-images').createSignedUrls(imagePaths, 600);
      if (!batch.error) for (const item of batch.data ?? []) if (!item.error && item.path && item.signedUrl) signed.set(item.path, item.signedUrl);
    }
    let labelsByProduct: Map<string, any[]> | null = null;
    let schemaReady = true;
    if (this.labelsService && productIds.length) {
      try {
        labelsByProduct = await this.labelsService.getLabelsByProducts(tenant.id, productIds, true);
      } catch (err) {
        if (isMissingCommercialSchemaError(err) || (err instanceof InternalServerErrorException)) {
          schemaReady = false;
          labelsByProduct = null;
        } else {
          throw err;
        }
      }
    }
    const commercial = productIds.length ? await this.db.rpc('catalog_public_price_summaries', { p_tenant_id: tenant.id, p_store_id: store.id, p_product_ids: productIds }) : { data: [], error: null };
    this.check(commercial.error);
    const commercialById = new Map<string, any>(((commercial.data as any[]) ?? []).map(p => [p.id, p]));
    const result = rows.map(p => {
      const prices = pricesByProduct.get(p.id) ?? [];
      const imageUrl = p.image_path ? signed.get(p.image_path) ?? null : null;
      const base = { id: p.id, name: p.name, description: p.description, categoryId: p.category_id, position: p.position, available: Boolean(commercialById.get(p.id)), minPriceCents: commercialById.get(p.id)?.minPriceCents ?? null, priceFrom: commercialById.get(p.id)?.priceFrom ?? false, imageUrl };
      return labelsByProduct ? { ...base, labels: labelsByProduct.get(p.id) ?? [] } : base;
    });
    let combos: any[] | undefined;
    let showcases: any[] | undefined;
    let combosReady = Boolean(this.combosService);
    let showcasesReady = Boolean(this.showcasesService);
    if (offset === 0) {
      const [combosRes, showcasesRes] = await Promise.all([
        this.combosService
          ? this.loadPublicCombos(tenant.id, store.id).catch((err) => {
              if (isMissingCommercialSchemaError(err) || err instanceof InternalServerErrorException) {
                combosReady = false;
                schemaReady = false;
                return undefined;
              }
              throw err;
            })
          : Promise.resolve(undefined),
        this.showcasesService
          ? this.showcasesService.resolveShowcasesForStore(tenant.id, store.id).catch((err) => {
              if (isMissingCommercialSchemaError(err) || err instanceof InternalServerErrorException) {
                showcasesReady = false;
                schemaReady = false;
                return undefined;
              }
              throw err;
            })
          : Promise.resolve(undefined),
      ]);
      combos = combosRes;
      showcases = showcasesRes;
    }
    return {
      store: {
        name: store.name,
        businessName: tenant.name,
        slug: identity.store.slug,
        publicSlug: identity.store.publicSlug ?? null,
        canonicalPath: identity.store.canonicalPath,
        tenantSlug: identity.store.tenantSlug,
        phone: identity.store.phone,
        addressSummary: identity.store.addressSummary,
      },
      branding: identity.branding,
      presentation: identity.presentation,
      capabilities: {
        combos: combosReady,
        showcases: showcasesReady,
        conversion: schemaReady,
      },
      categories: categories.data ?? [],
      products: result,
      pizzas: offset === 0 && this.pizzasService ? await this.pizzasService.publicMenu(tenant.id,store.id) : [],
      ...(combos !== undefined ? { combos } : {}),
      ...(showcases !== undefined ? { showcases } : {}),
      nextOffset: rows.length === 50 ? offset + 50 : null,
    };
  }
  private async loadPublicCombos(tenantId: string, storeId: string) {
    const summaryRes = await this.db.rpc('combo_storefront_summary', { p_tenant_id: tenantId, p_store_id: storeId });
    if (summaryRes.error) {
      if (isMissingCommercialSchemaError(summaryRes.error)) throw summaryRes.error;
      this.check(summaryRes.error);
    }
    const summaries = (summaryRes.data as any[]) ?? [];
    if (!summaries.length) return [];
    const comboIds = summaries.map((s) => s.productId);
    const prodsRes = await this.db.from('catalog_products').select('id,name,description,category_id,image_path,sales_mode,position').eq('tenant_id', tenantId).in('id', comboIds);
    this.check(prodsRes.error);
    const pMap = new Map((prodsRes.data ?? []).map((p: any) => [p.id, p]));
    const imagePaths = (prodsRes.data ?? []).filter((p: any) => p.image_path?.startsWith(`${tenantId}/${p.id}/`)).map((p: any) => p.image_path as string);
    const signed = new Map<string, string>();
    if (imagePaths.length) {
      const batch = await this.db.storage.from('catalog-images').createSignedUrls(imagePaths, 600);
      if (!batch.error) for (const item of batch.data ?? []) if (!item.error && item.path && item.signedUrl) signed.set(item.path, item.signedUrl);
    }
    const labelsByCombo = this.labelsService ? await this.labelsService.getLabelsByProducts(tenantId, comboIds, true) : new Map();
    return summaries
      .map((s) => {
        const p: any = pMap.get(s.productId);
        if (!p) return null;
        return {
          id: p.id,
          productKind: 'combo' as const,
          name: p.name,
          description: p.description ?? null,
          categoryId: p.category_id,
          position: p.position,
          comboVariantId: s.variantId,
          version: s.version,
          minPriceCents: s.minPriceCents,
          priceFrom: Boolean(s.priceFrom),
          referenceCents: s.referenceCents,
          savingsCents: s.savingsCents,
          imageUrl: p.image_path ? signed.get(p.image_path) ?? null : null,
          labels: labelsByCombo.get(p.id) ?? [],
        };
      })
      .filter((g): g is NonNullable<typeof g> => g !== null);
  }
  async combo(tenantSlug: string, storeSlug: string, productId: string) {
    if (!this.combosService) throw new ServiceUnavailableException('Configurador de combos indisponível.');
    const { tenant, store } = await this.resolve(tenantSlug, storeSlug);
    const detail = await this.combosService.getPublicDetail(tenant.id, store.id, productId);
    const labelsByProduct = this.labelsService ? await this.labelsService.getLabelsByProducts(tenant.id, [productId], true) : new Map();
    return { ...detail, labels: labelsByProduct.get(productId) ?? [] };
  }
  async pizza(tenantSlug:string,storeSlug:string,productId:string) {
    const {tenant,store}=await this.resolve(tenantSlug,storeSlug);
    const rows=await this.pizzasService?.publicMenu(tenant.id,store.id,productId);
    if(!rows?.[0]) throw new NotFoundException('Pizza indisponível.');
    return rows[0];
  }
  async pizzaPrice(tenantSlug:string,storeSlug:string,productId:string,selection:import('@saas/contracts').PizzaSelection) {
    const {tenant,store}=await this.resolve(tenantSlug,storeSlug);
    if(!this.pizzasService) throw new ServiceUnavailableException('Pizzas indisponíveis.');
    return this.pizzasService.quote(tenant.id,store.id,productId,selection);
  }
  async comboPrice(tenantSlug: string, storeSlug: string, productId: string, input: ComboQuoteRequest) {
    if (!this.combosService) throw new ServiceUnavailableException('Cotação de combos indisponível.');
    const { tenant, store } = await this.resolve(tenantSlug, storeSlug);
    return this.combosService.quote(tenant.id, store.id, { comboProductId: productId, comboVersion: input.comboVersion, picks: input.picks });
  }
  async product(tenantSlug: string, storeSlug: string, productId: string) {
    const { tenant, store } = await this.resolve(tenantSlug, storeSlug);
    const product = await this.db.from('catalog_products').select('id,name,description,category_id,image_path,sales_mode').eq('tenant_id', tenant.id).eq('id', productId).eq('status', 'active').maybeSingle(); this.check(product.error);
    if (!product.data) throw new NotFoundException('Produto indisponível');
    const category = await this.db.from('catalog_categories').select('id').eq('tenant_id', tenant.id).eq('id', product.data.category_id).eq('active', true).maybeSingle(); this.check(category.error); if (!category.data) throw new NotFoundException('Produto indisponível');
    const variants = await this.catalog.variantsForStore(tenant.id, store.id, productId, 100, 0);
    const available = variants.items.filter(v => v.active && v.availability?.available).map(v => ({ id: v.id, name: v.name, priceCents: v.availability.price_override_cents ?? v.price_cents }));
    if (!available.length) throw new NotFoundException('Produto indisponível');
    const links = await this.db
      .from('catalog_product_groups')
      .select('product_id,group_id,position,min_quantity,max_quantity,free_quantity,max_per_option,active,display_name,display_description')
      .eq('tenant_id', tenant.id)
      .eq('product_id', productId)
      .order('position')
      .limit(100);
    this.check(links.error);
    const linkRows = ((links.data ?? []) as ProductGroupLinkRow[]).filter((l) => l.active !== false);
    const ids = linkRows.map(x => x.group_id);
    const [groups, options, overridesMap] = ids.length
      ? await Promise.all([
          this.db.from('catalog_modifier_groups').select('id,name,description,min_quantity,max_quantity,free_quantity,max_per_option,active,position').eq('tenant_id', tenant.id).eq('active', true).in('id', ids).order('position').limit(100),
          this.db.from('catalog_modifier_options').select('id,group_id,name,description,price_cents,max_quantity,active,position').eq('tenant_id', tenant.id).eq('active', true).in('group_id', ids).order('position').limit(1000),
          loadProductOptionOverrides(this.db, tenant.id, [productId]),
        ])
      : [{ data: [], error: null }, { data: [], error: null }, new Map()];
    this.check(groups.error);
    this.check(options.error);
    const groupById = new Map((groups.data ?? []).map((g: any) => [String(g.id), g]));
    const resolvedGroups = linkRows
      .map((link) => {
        const g = groupById.get(String(link.group_id));
        if (!g) return null;
        const eff = resolveEffectiveGroupForProduct(
          g,
          link,
          (options.data ?? []).filter((o: any) => o.group_id === g.id),
          overridesMap.get(`${productId}::${g.id}`) ?? new Map(),
        );
        if (!eff.active) return null;
        return {
          id: eff.id,
          name: eff.name,
          description: eff.description,
          min: eff.min_quantity,
          max: eff.max_quantity,
          free: eff.free_quantity,
          maxPerOption: eff.max_per_option,
          options: eff.options
            .filter((o) => o.active)
            .map((o) => ({
              id: o.id,
              name: o.name,
              description: o.description,
              priceCents: o.price_cents,
              max: o.max_quantity,
            })),
        };
      })
      .filter((g): g is NonNullable<typeof g> => g !== null);
    let imageUrl: string | null = null; if (product.data.image_path?.startsWith(`${tenant.id}/${product.data.id}/`)) { const image = await this.db.storage.from('catalog-images').createSignedUrl(product.data.image_path, 600); if (!image.error) imageUrl = image.data?.signedUrl ?? null; }
    return { id: product.data.id, name: product.data.name, description: product.data.description, imageUrl, salesMode: product.data.sales_mode, variants: available.map(v => ({ ...v, name: product.data!.sales_mode === 'single' ? '' : v.name })), groups: resolvedGroups };
  }
  async price(tenantSlug: string, storeSlug: string, productId: string, variantId: string, selections: { optionId: string; quantity: number }[]) {
    const { tenant, store } = await this.resolve(tenantSlug, storeSlug);
    return this.catalog.price(tenant.id, store.id, productId, variantId, selections);
  }
}

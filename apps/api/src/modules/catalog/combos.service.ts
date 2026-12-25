import { BadRequestException, ConflictException, Inject, Injectable, InternalServerErrorException, Logger, NotFoundException, Optional, UnprocessableEntityException } from '@nestjs/common';
import type { ComboDefinitionInput, ComboMetadataUpdate, ComboSelection, CommercialSchedule } from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from './catalog.service.js';
import { comboCommercialComparison } from './combo-commercial-comparison.js';
import { CommercialActor, CommercialScopeService, mapComboError } from './commercial-scope.js';
import {
  loadProductOptionOverrides,
  resolveEffectiveGroupForProduct,
  type ProductGroupLinkRow,
} from './modifier-rules-resolver.js';

function scheduleColumns(schedule: CommercialSchedule | undefined) {
  if (!schedule) return {};
  return {
    valid_from: schedule.validFrom ?? null,
    valid_until: schedule.validUntil ?? null,
    days_of_week: schedule.daysOfWeek ?? null,
    time_start: schedule.timeStart ?? null,
    time_end: schedule.timeEnd ?? null,
  };
}

@Injectable()
export class CombosService {
  private readonly logger = new Logger(CombosService.name);
  constructor(
    private readonly supabase: SupabaseService,
    private readonly scope: CommercialScopeService,
    @Optional() @Inject(CatalogService) private readonly catalog?: CatalogService,
  ) {}
  private get db() { return this.supabase.getAdminClient(); }

  private async rpc<T = any>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await this.db.rpc(fn, args);
    if (error) throw mapComboError(error, this.logger);
    return data as T;
  }

  /** Listagem do lojista: estado do rascunho/publicação e configuração da unidade ativa. */
  async list(tenantId: string, storeId: string, input: { status?: string; search?: string; limit: number; offset: number }) {
    let query = this.db
      .from('catalog_combo_definitions')
      .select('product_id,combo_variant_id,status,pricing_mode,discount_value,draft_revision,published_version,published_revision,published_at,valid_from,valid_until,days_of_week,time_start,time_end,updated_at', { count: 'exact' })
      .eq('tenant_id', tenantId);
    if (input.status) query = query.eq('status', input.status);
    const defs = await query.order('updated_at', { ascending: false }).order('product_id').range(input.offset, input.offset + input.limit - 1);
    if (defs.error) throw new InternalServerErrorException('Não foi possível listar os combos.');
    const rows = defs.data ?? [];
    const productIds = rows.map((r: any) => r.product_id);
    if (!productIds.length) return { items: [], total: defs.count ?? 0 };
    const [products, variants, store, summary] = await Promise.all([
      this.db.from('catalog_products').select('id,name,description,category_id,status,image_path').eq('tenant_id', tenantId).in('id', productIds),
      this.db.from('catalog_variants').select('id,price_cents').eq('tenant_id', tenantId).in('id', rows.map((r: any) => r.combo_variant_id)),
      this.db.from('catalog_store_variants').select('variant_id,available,price_override_cents').eq('tenant_id', tenantId).eq('store_id', storeId).in('variant_id', rows.map((r: any) => r.combo_variant_id)),
      this.db.rpc('combo_storefront_summary', { p_tenant_id: tenantId, p_store_id: storeId }),
    ]);
    if (products.error || variants.error || store.error || summary.error) throw new InternalServerErrorException('Não foi possível listar os combos.');
    const pMap = new Map((products.data ?? []).map((p: any) => [p.id, p]));
    const vMap = new Map((variants.data ?? []).map((v: any) => [v.id, v]));
    const sMap = new Map((store.data ?? []).map((s: any) => [s.variant_id, s]));
    const sellable = new Map(((summary.data as any[]) ?? []).map((s) => [s.productId, s]));
    const needle = input.search?.trim().toLowerCase();
    const items = rows
      .map((r: any) => {
        const product: any = pMap.get(r.product_id);
        const sv: any = sMap.get(r.combo_variant_id);
        const live: any = sellable.get(r.product_id);
        return {
          productId: r.product_id,
          name: product?.name ?? '',
          categoryId: product?.category_id ?? null,
          status: r.status,
          pricingMode: r.pricing_mode,
          discountValue: r.discount_value,
          draftRevision: r.draft_revision,
          publishedVersion: r.published_version,
          hasUnpublishedChanges: r.published_version > 0 ? r.draft_revision !== r.published_revision : true,
          basePriceCents: (vMap.get(r.combo_variant_id) as any)?.price_cents ?? 0,
          store: { available: Boolean(sv?.available), priceOverrideCents: sv?.price_override_cents ?? null },
          sellableNow: Boolean(live),
          minPriceCents: live?.minPriceCents ?? null,
          savingsCents: live?.savingsCents ?? 0,
          schedule: { validFrom: r.valid_from, validUntil: r.valid_until, daysOfWeek: r.days_of_week, timeStart: r.time_start, timeEnd: r.time_end },
          updatedAt: r.updated_at,
        };
      })
      .filter((item: any) => !needle || item.name.toLowerCase().includes(needle));
    return { items, total: defs.count ?? 0 };
  }

  async get(tenantId: string, storeId: string, productId: string) {
    const def = await this.db.from('catalog_combo_definitions').select('*').eq('tenant_id', tenantId).eq('product_id', productId).maybeSingle();
    if (def.error) throw new InternalServerErrorException('Não foi possível carregar o combo.');
    if (!def.data) throw new NotFoundException('Combo não encontrado.');
    const [product, variant, store, groups] = await Promise.all([
      this.db.from('catalog_products').select('id,name,description,category_id,status,image_path').eq('tenant_id', tenantId).eq('id', productId).maybeSingle(),
      this.db.from('catalog_variants').select('id,price_cents').eq('tenant_id', tenantId).eq('id', def.data.combo_variant_id).maybeSingle(),
      this.db.from('catalog_store_variants').select('available,price_override_cents').eq('tenant_id', tenantId).eq('store_id', storeId).eq('variant_id', def.data.combo_variant_id).maybeSingle(),
      this.db.from('catalog_combo_groups').select('id,name,kind,min_quantity,max_quantity,position').eq('tenant_id', tenantId).eq('combo_product_id', productId).order('position').order('id'),
    ]);
    if (product.error || variant.error || store.error || groups.error) throw new InternalServerErrorException('Não foi possível carregar o combo.');
    const groupIds = (groups.data ?? []).map((g: any) => g.id);
    const items = groupIds.length
      ? await this.db.from('catalog_combo_group_items').select('id,group_id,component_product_id,component_variant_id,component_kind,pizza_size_id,pizza_max_parts,pizza_allowed_flavor_ids,quantity,surcharge_cents,max_picks,is_default,modifiers_included,position').eq('tenant_id', tenantId).in('group_id', groupIds).order('position').order('id')
      : { data: [], error: null };
    if (items.error) throw new InternalServerErrorException('Não foi possível carregar o combo.');
    const productIds = [...new Set((items.data ?? []).map((i: any) => i.component_product_id))];
    const variantIds = [...new Set((items.data ?? []).map((i: any) => i.component_variant_id))];
    const [pNames, vNames] = await Promise.all([
      productIds.length ? this.db.from('catalog_products').select('id,name,status').eq('tenant_id', tenantId).in('id', productIds) : { data: [], error: null },
      variantIds.length ? this.db.from('catalog_variants').select('id,name,price_cents,active').eq('tenant_id', tenantId).in('id', variantIds) : { data: [], error: null },
    ]);
    if (pNames.error || vNames.error) throw new InternalServerErrorException('Não foi possível carregar o combo.');
    const pMap = new Map((pNames.data ?? []).map((p: any) => [p.id, p]));
    const vMap = new Map((vNames.data ?? []).map((v: any) => [v.id, v]));
    return {
      productId,
      name: (product.data as any)?.name,
      description: (product.data as any)?.description ?? null,
      categoryId: (product.data as any)?.category_id,
      imagePath: (product.data as any)?.image_path ?? null,
      comboVariantId: def.data.combo_variant_id,
      status: def.data.status,
      pricingMode: def.data.pricing_mode,
      discountValue: def.data.discount_value,
      draftRevision: def.data.draft_revision,
      publishedVersion: def.data.published_version,
      hasUnpublishedChanges: def.data.published_version > 0 ? def.data.draft_revision !== def.data.published_revision : true,
      basePriceCents: (variant.data as any)?.price_cents ?? 0,
      store: { available: Boolean((store.data as any)?.available), priceOverrideCents: (store.data as any)?.price_override_cents ?? null },
      schedule: { validFrom: def.data.valid_from, validUntil: def.data.valid_until, daysOfWeek: def.data.days_of_week, timeStart: def.data.time_start, timeEnd: def.data.time_end },
      groups: (groups.data ?? []).map((g: any) => ({
        id: g.id, name: g.name, kind: g.kind, minQuantity: g.min_quantity, maxQuantity: g.max_quantity,
        items: (items.data ?? []).filter((i: any) => i.group_id === g.id).map((i: any) => ({
          id: i.id,
          componentProductId: i.component_product_id,
          componentVariantId: i.component_variant_id,
          componentKind: (i.component_kind ?? 'simple') as 'simple' | 'pizza',
          pizzaSizeId: i.pizza_size_id ?? null,
          pizzaMaxParts: i.pizza_max_parts ?? null,
          pizzaAllowedFlavorIds: Array.isArray(i.pizza_allowed_flavor_ids) ? i.pizza_allowed_flavor_ids : null,
          componentName: (pMap.get(i.component_product_id) as any)?.name ?? '',
          componentStatus: (pMap.get(i.component_product_id) as any)?.status ?? 'archived',
          variantName: (vMap.get(i.component_variant_id) as any)?.name ?? '',
          variantPriceCents: (vMap.get(i.component_variant_id) as any)?.price_cents ?? 0,
          quantity: i.quantity,
          surchargeCents: i.surcharge_cents,
          maxPicks: i.max_picks,
          isDefault: i.is_default,
          modifiersIncluded: i.modifiers_included,
        })),
      })),
    };
  }

  async create(actor: CommercialActor, input: { requestId?: string; name: string; categoryId: string; description?: string | null; basePriceCents: number; pricingMode: string; discountValue: number }) {
    await this.scope.assertTenantWide(actor);
    const category = await this.db.from('catalog_categories').select('id').eq('tenant_id', actor.tenantId).eq('id', input.categoryId).maybeSingle();
    if (category.error) throw new InternalServerErrorException('Não foi possível validar a categoria.');
    if (!category.data) throw new BadRequestException('Categoria inválida.');
    return this.rpc(input.requestId ? 'catalog_create_combo_once' : 'create_combo_draft', {
      ...(input.requestId ? { p_request_id: input.requestId } : {}),
      p_tenant_id: actor.tenantId, p_category_id: input.categoryId, p_name: input.name, p_description: input.description ?? null,
      p_base_price_cents: input.basePriceCents, p_pricing_mode: input.pricingMode, p_discount_value: input.discountValue,
    });
  }

  async updateMetadata(actor: CommercialActor, productId: string, input: ComboMetadataUpdate) {
    await this.scope.assertTenantWide(actor);
    const [def, product, category] = await Promise.all([
      this.db.from('catalog_combo_definitions').select('status').eq('tenant_id', actor.tenantId).eq('product_id', productId).maybeSingle(),
      this.db.from('catalog_products').select('id,status,updated_at,product_kind').eq('tenant_id', actor.tenantId).eq('id', productId).maybeSingle(),
      this.db.from('catalog_categories').select('id').eq('tenant_id', actor.tenantId).eq('id', input.categoryId).maybeSingle(),
    ]);
    if (def.error || product.error || category.error) throw new InternalServerErrorException('Não foi possível atualizar o combo.');
    if (!def.data || !product.data || product.data.product_kind !== 'combo') throw new NotFoundException('Combo não encontrado.');
    if (def.data.status === 'archived' || product.data.status === 'archived') throw new ConflictException('Este combo está arquivado.');
    if (!category.data) throw new BadRequestException('Categoria inválida.');
    if (input.expectedUpdatedAt && product.data.updated_at !== input.expectedUpdatedAt) {
      throw new ConflictException('O combo foi alterado por outro processo. Atualize e tente novamente.');
    }
    let query = this.db.from('catalog_products').update({
      name: input.name,
      category_id: input.categoryId,
      description: input.description ?? null,
      ...(input.position !== undefined ? { position: input.position } : {}),
    }).eq('tenant_id', actor.tenantId).eq('id', productId).eq('product_kind', 'combo');
    if (input.expectedUpdatedAt) query = query.eq('updated_at', input.expectedUpdatedAt);
    const upd = await query.select('id,name,description,category_id,position,updated_at').maybeSingle();
    if (upd.error) throw new InternalServerErrorException('Não foi possível atualizar o combo.');
    if (!upd.data) throw new ConflictException('O combo foi alterado por outro processo. Atualize e tente novamente.');
    return upd.data;
  }

  async saveDraft(actor: CommercialActor, productId: string, input: ComboDefinitionInput) {
    await this.scope.assertTenantWide(actor);
    return this.rpc('save_combo_draft', {
      p_tenant_id: actor.tenantId, p_product_id: productId, p_expected_revision: input.expectedRevision,
      p_definition: { pricingMode: input.pricingMode, discountValue: input.discountValue, groups: input.groups },
    });
  }

  async publish(actor: CommercialActor, productId: string, expectedRevision: number) {
    await this.scope.assertTenantWide(actor);
    return this.rpc('publish_combo', { p_tenant_id: actor.tenantId, p_product_id: productId, p_expected_revision: expectedRevision, p_actor_id: actor.userId });
  }
  async preview(actor: CommercialActor, productId: string, expectedRevision: number) {
    await this.scope.assertTenantWide(actor);
    return this.rpc('catalog_preview_combo', { p_tenant_id: actor.tenantId, p_store_id: actor.storeId, p_product_id: productId, p_revision: expectedRevision });
  }

  async setStatus(actor: CommercialActor, productId: string, status: 'published' | 'paused' | 'archived') {
    await this.scope.assertTenantWide(actor);
    return this.rpc('set_combo_status', { p_tenant_id: actor.tenantId, p_product_id: productId, p_status: status });
  }

  async duplicate(actor: CommercialActor, productId: string, name: string) {
    await this.scope.assertTenantWide(actor);
    return this.rpc('duplicate_combo', { p_tenant_id: actor.tenantId, p_source_product_id: productId, p_new_name: name });
  }

  /** Preço base global (efeito imediato; overrides por loja têm precedência). */
  async setBasePrice(actor: CommercialActor, productId: string, basePriceCents: number) {
    await this.scope.assertTenantWide(actor);
    const def = await this.db.from('catalog_combo_definitions').select('combo_variant_id').eq('tenant_id', actor.tenantId).eq('product_id', productId).maybeSingle();
    if (def.error) throw new InternalServerErrorException('Não foi possível atualizar o preço.');
    if (!def.data) throw new NotFoundException('Combo não encontrado.');
    const upd = await this.db.from('catalog_variants').update({ price_cents: basePriceCents }).eq('tenant_id', actor.tenantId).eq('id', def.data.combo_variant_id);
    if (upd.error) throw new InternalServerErrorException('Não foi possível atualizar o preço.');
    return { basePriceCents };
  }

  /** Agendamento comercial (efeito imediato, avaliado no fuso de cada unidade). */
  async setSchedule(actor: CommercialActor, productId: string, schedule: CommercialSchedule) {
    await this.scope.assertTenantWide(actor);
    const upd = await this.db.from('catalog_combo_definitions').update(scheduleColumns(schedule)).eq('tenant_id', actor.tenantId).eq('product_id', productId).select('product_id');
    if (upd.error) throw new UnprocessableEntityException('Agendamento inválido.');
    if (!upd.data?.length) throw new NotFoundException('Combo não encontrado.');
    return { ok: true };
  }

  /** Disponibilidade e preço da UNIDADE ativa (nunca de outras lojas). */
  async setStoreConfig(actor: CommercialActor, productId: string, input: { available: boolean; priceOverrideCents?: number | null }) {
    await this.scope.assertStoreScope(actor, actor.storeId);
    const def = await this.db.from('catalog_combo_definitions').select('combo_variant_id,status').eq('tenant_id', actor.tenantId).eq('product_id', productId).maybeSingle();
    if (def.error) throw new InternalServerErrorException('Não foi possível atualizar a unidade.');
    if (!def.data) throw new NotFoundException('Combo não encontrado.');
    if (def.data.status === 'archived') throw new BadRequestException('Combo arquivado.');
    const up = await this.db.from('catalog_store_variants').upsert({
      tenant_id: actor.tenantId, store_id: actor.storeId, product_id: productId, variant_id: def.data.combo_variant_id,
      available: input.available, price_override_cents: input.priceOverrideCents ?? null,
    }, { onConflict: 'tenant_id,store_id,variant_id' });
    if (up.error) throw new InternalServerErrorException('Não foi possível atualizar a unidade.');
    return { available: input.available, priceOverrideCents: input.priceOverrideCents ?? null };
  }

  /** Cotação/pré-visualização: usa exatamente a função autoritativa que o checkout revalida. */
  async quote(tenantId: string, storeId: string, selection: ComboSelection) {
    const result = await this.rpc('resolve_combo_sale', { p_tenant_id: tenantId, p_store_id: storeId, p_selection: selection });
    return { ...result, commercialComparison: comboCommercialComparison(result) };
  }

  /** Detalhe público do combo vendável na unidade, com opções disponíveis e grupos de complementos. */
  async getPublicDetail(tenantId: string, storeId: string, productId: string) {
    const summaryRes = await this.db.rpc('combo_storefront_summary', { p_tenant_id: tenantId, p_store_id: storeId });
    if (summaryRes.error) throw new InternalServerErrorException('Não foi possível carregar o combo.');
    const summary = ((summaryRes.data as any[]) ?? []).find((row) => row.productId === productId);
    if (!summary) throw new NotFoundException('Combo indisponível');

    const [productRes, defRes] = await Promise.all([
      this.db.from('catalog_products').select('id,name,description,category_id,image_path').eq('tenant_id', tenantId).eq('id', productId).eq('product_kind', 'combo').maybeSingle(),
      this.db.from('catalog_combo_definitions').select('combo_variant_id,published_version,published_snapshot').eq('tenant_id', tenantId).eq('product_id', productId).maybeSingle(),
    ]);
    if (productRes.error || defRes.error) throw new InternalServerErrorException('Não foi possível carregar o combo.');
    if (!productRes.data || !defRes.data?.published_snapshot) throw new NotFoundException('Combo indisponível');

    const snap = defRes.data.published_snapshot as {
      pricingMode: string;
      discountValue: number;
      comboVariantId: string;
      version: number;
      groups: Array<{
        id: string; name: string; kind: 'fixed' | 'choice'; minQuantity: number; maxQuantity: number; position: number;
        items: Array<{
          id: string; componentProductId: string; componentVariantId: string;
          componentKind?: 'simple' | 'pizza';
          pizzaSizeId?: string | null;
          pizzaMaxParts?: number | null;
          pizzaAllowedFlavorIds?: string[] | null;
          quantity: number;
          surchargeCents: number; maxPicks: number | null; isDefault: boolean; modifiersIncluded: boolean; position: number;
        }>;
      }>;
    };

    const compProductIds = [...new Set(snap.groups.flatMap((g) => g.items.map((i) => i.componentProductId)))];
    const compVariantIds = [...new Set(snap.groups.flatMap((g) => g.items.map((i) => i.componentVariantId)))];
    const pizzaCompProductIds = [
      ...new Set(
        snap.groups.flatMap((g) =>
          g.items.filter((i) => i.componentKind === 'pizza').map((i) => i.componentProductId),
        ),
      ),
    ];

    const [compProducts, compVariants, compStoreVariants, compGroupLinks, pizzaPublicList] = await Promise.all([
      compProductIds.length
        ? this.db.from('catalog_products').select('id,name,category_id,status,product_kind,image_path').eq('tenant_id', tenantId).in('id', compProductIds)
        : { data: [], error: null },
      compVariantIds.length
        ? this.db.from('catalog_variants').select('id,product_id,name,price_cents,active').eq('tenant_id', tenantId).in('id', compVariantIds)
        : { data: [], error: null },
      compVariantIds.length
        ? this.db.from('catalog_store_variants').select('variant_id,available,price_override_cents').eq('tenant_id', tenantId).eq('store_id', storeId).in('variant_id', compVariantIds)
        : { data: [], error: null },
      compProductIds.length
        ? this.db.from('catalog_product_groups').select('product_id,group_id,position,min_quantity,max_quantity,free_quantity,max_per_option,active,display_name,display_description').eq('tenant_id', tenantId).in('product_id', compProductIds).order('position')
        : { data: [], error: null },
      pizzaCompProductIds.length
        ? Promise.all(
            pizzaCompProductIds.map((pid) =>
              this.db.rpc('pizza_public_menu', { p_tenant_id: tenantId, p_store_id: storeId, p_product_id: pid }),
            ),
          )
        : Promise.resolve([]),
    ]);
    const pizzaPublicById = new Map<string, any>();
    for (const res of pizzaPublicList) {
      for (const p of ((res?.data as any[]) ?? [])) {
        if (p?.id) pizzaPublicById.set(String(p.id), p);
      }
    }
    if (compProducts.error || compVariants.error || compStoreVariants.error || compGroupLinks.error) {
      throw new InternalServerErrorException('Não foi possível carregar os componentes do combo.');
    }

    const compCategoryIds = [...new Set((compProducts.data ?? []).map((p: any) => p.category_id))];
    const activeLinks = ((compGroupLinks.data ?? []) as ProductGroupLinkRow[]).filter((l) => l.active !== false);
    const modGroupIds = [...new Set(activeLinks.map((l) => l.group_id))];
    const [compCategories, modGroups, modOptions, compOptionOverrides] = await Promise.all([
      compCategoryIds.length ? this.db.from('catalog_categories').select('id,active').eq('tenant_id', tenantId).in('id', compCategoryIds) : { data: [], error: null },
      modGroupIds.length ? this.db.from('catalog_modifier_groups').select('id,name,description,min_quantity,max_quantity,free_quantity,max_per_option,active,position').eq('tenant_id', tenantId).eq('active', true).in('id', modGroupIds).order('position') : { data: [], error: null },
      modGroupIds.length ? this.db.from('catalog_modifier_options').select('id,group_id,name,description,price_cents,max_quantity,active,position').eq('tenant_id', tenantId).eq('active', true).in('group_id', modGroupIds).order('position') : { data: [], error: null },
      loadProductOptionOverrides(this.db, tenantId, compProductIds),
    ]);
    if (compCategories.error || modGroups.error || modOptions.error) {
      throw new InternalServerErrorException('Não foi possível carregar os complementos do combo.');
    }

    const activeCatSet = new Set((compCategories.data ?? []).filter((c: any) => c.active).map((c: any) => c.id));
    const prodMap = new Map((compProducts.data ?? []).map((p: any) => [p.id, p]));
    const varMap = new Map((compVariants.data ?? []).map((v: any) => [v.id, v]));
    const svMap = new Map((compStoreVariants.data ?? []).map((sv: any) => [sv.variant_id, sv]));
    const modGroupMap = new Map((modGroups.data ?? []).map((g: any) => [g.id, g]));
    const rawOptionsByGroup = new Map<string, any[]>();
    for (const opt of modOptions.data ?? []) {
      const list = rawOptionsByGroup.get(opt.group_id) ?? [];
      list.push(opt);
      rawOptionsByGroup.set(opt.group_id, list);
    }
    const groupsByProduct = new Map<string, any[]>();
    for (const link of activeLinks) {
      const mg: any = modGroupMap.get(link.group_id);
      if (!mg) continue;
      const eff = resolveEffectiveGroupForProduct(
        mg,
        link,
        rawOptionsByGroup.get(mg.id) ?? [],
        compOptionOverrides.get(`${link.product_id}::${mg.id}`) ?? new Map(),
      );
      if (!eff.active) continue;
      const list = groupsByProduct.get(link.product_id) ?? [];
      list.push({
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
      });
      groupsByProduct.set(link.product_id, list);
    }

    let imageUrl: string | null = null;
    if (productRes.data.image_path?.startsWith(`${tenantId}/${productId}/`)) {
      const signed = await this.db.storage.from('catalog-images').createSignedUrl(productRes.data.image_path, 600);
      if (!signed.error) imageUrl = signed.data?.signedUrl ?? null;
    }

    return {
      id: productRes.data.id,
      name: productRes.data.name,
      description: productRes.data.description,
      categoryId: productRes.data.category_id,
      imageUrl,
      comboVariantId: defRes.data.combo_variant_id,
      version: defRes.data.published_version,
      pricingMode: snap.pricingMode,
      discountValue: snap.discountValue,
      minPriceCents: summary.minPriceCents,
      referenceCents: summary.referenceCents,
      savingsCents: summary.savingsCents,
      groups: snap.groups.map((g) => ({
        id: g.id,
        name: g.name,
        kind: g.kind,
        minQuantity: g.minQuantity,
        maxQuantity: g.maxQuantity,
        position: g.position,
        items: g.items.map((item) => {
          const cp: any = prodMap.get(item.componentProductId);
          const cv: any = varMap.get(item.componentVariantId);
          const sv: any = svMap.get(item.componentVariantId);
          const isPizza = item.componentKind === 'pizza' || cp?.product_kind === 'pizza';

          if (isPizza) {
            const pPub = pizzaPublicById.get(item.componentProductId);
            const rawSize = Array.isArray(pPub?.sizes)
              ? pPub.sizes.find((s: any) => s.id === item.pizzaSizeId || s.variantId === item.componentVariantId)
              : null;
            const allowedSet =
              Array.isArray(item.pizzaAllowedFlavorIds) && item.pizzaAllowedFlavorIds.length > 0
                ? new Set(item.pizzaAllowedFlavorIds.map((id) => id.toLowerCase()))
                : null;
            const filteredFlavors = rawSize && Array.isArray(rawSize.flavors)
              ? rawSize.flavors.filter((f: any) => !allowedSet || allowedSet.has(String(f.id).toLowerCase()))
              : [];
            const filteredDivisions = rawSize && Array.isArray(rawSize.divisions)
              ? rawSize.divisions.filter((d: number) => !item.pizzaMaxParts || d <= item.pizzaMaxParts)
              : [];
            const minFlavorPrice = filteredFlavors.length
              ? Math.min(...filteredFlavors.map((f: any) => Number(f.priceCents ?? 0)))
              : 0;
            const available = Boolean(pPub && rawSize && filteredFlavors.length > 0 && filteredDivisions.length > 0);
            return {
              id: item.id,
              componentKind: 'pizza' as const,
              componentProductId: item.componentProductId,
              componentVariantId: item.componentVariantId,
              pizzaSizeId: item.pizzaSizeId ?? rawSize?.id ?? null,
              pizzaMaxParts: item.pizzaMaxParts ?? null,
              pizzaAllowedFlavorIds: item.pizzaAllowedFlavorIds ?? null,
              componentName: pPub?.name ?? cp?.name ?? '',
              variantName: rawSize?.name ?? cv?.name ?? '',
              quantity: item.quantity,
              surchargeCents: snap.pricingMode === 'fixed' ? 0 : item.surchargeCents,
              maxPicks: item.maxPicks,
              isDefault: item.isDefault,
              modifiersIncluded: item.modifiersIncluded,
              available,
              unitPriceCents: minFlavorPrice,
              modifierGroups: rawSize?.modifierGroups ?? [],
              pizzaDetail: available
                ? {
                    pizzaVersion: Number(pPub.version ?? 1),
                    pricingPolicy: pPub.pricingPolicy,
                    size: {
                      ...rawSize,
                      divisions: filteredDivisions,
                      flavors: filteredFlavors,
                    },
                  }
                : null,
            };
          }

          const modGroupsForComp = groupsByProduct.get(item.componentProductId) ?? [];
          const hasSatisfiableModifiers = modGroupsForComp.every((mg: any) => {
            if (mg.min <= 0) return true;
            const cap = mg.options.reduce((sum: number, o: any) => sum + Math.min(mg.maxPerOption, o.max ?? mg.maxPerOption), 0);
            return cap >= mg.min;
          });
          const available = Boolean(
            cp && cp.status === 'active' && cp.product_kind === 'simple' && activeCatSet.has(cp.category_id)
            && cv && cv.active && sv && sv.available && hasSatisfiableModifiers,
          );
          return {
            id: item.id,
            componentKind: 'simple' as const,
            componentProductId: item.componentProductId,
            componentVariantId: item.componentVariantId,
            componentName: cp?.name ?? '',
            variantName: cv?.name ?? '',
            quantity: item.quantity,
            surchargeCents: snap.pricingMode === 'fixed' ? 0 : item.surchargeCents,
            maxPicks: item.maxPicks,
            isDefault: item.isDefault,
            modifiersIncluded: item.modifiersIncluded,
            available,
            unitPriceCents: sv?.price_override_cents ?? cv?.price_cents ?? 0,
            modifierGroups: modGroupsForComp,
          };
        }),
      })),
    };
  }

  async uploadImage(
    actor: CommercialActor,
    productId: string,
    file?: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    await this.scope.assertTenantWide(actor);
    if (!this.catalog) throw new InternalServerErrorException('Serviço de imagens indisponível.');
    return this.catalog.uploadComboImage(actor.tenantId, productId, file);
  }

  async removeImage(actor: CommercialActor, productId: string) {
    await this.scope.assertTenantWide(actor);
    if (!this.catalog) throw new InternalServerErrorException('Serviço de imagens indisponível.');
    return this.catalog.removeComboImage(actor.tenantId, productId);
  }

  async assertNotCombo(tenantId: string, productId: string) {
    const row = await this.db.from('catalog_products').select('product_kind').eq('tenant_id', tenantId).eq('id', productId).maybeSingle();
    if (row.error) throw new InternalServerErrorException('Não foi possível validar o produto.');
    if (row.data?.product_kind === 'combo') {
      throw new UnprocessableEntityException('Este item é um combo. Use a área de Combos para editá-lo.');
    }
  }
}

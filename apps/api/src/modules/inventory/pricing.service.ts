import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  ApplyCatalogPriceInput,
  ListPricingCatalogQuery,
  PricingCatalogStatus,
  PricingChannel,
  PricingChannelProfileInput,
  PricingCostReferenceMode,
  PricingProductSettingsInput,
  PricingSimulateBasketInput,
  PricingSimulateUnitInput,
  RoleCode,
  SmartPricingRateSpec,
} from '@saas/contracts';
import {
  allocateSharedOrderCosts,
  calculateSmartPricing,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  PricingCostEngineService,
  type ResolvedProductCost,
  type StoreCostContext,
} from './pricing-cost-engine.service.js';

export interface ChannelProfileDto {
  id: string;
  tenantId: string;
  storeId: string;
  channel: PricingChannel;
  deliveryMode: string;
  paymentMode: string;
  name: string;
  commissionBps: number | null;
  commissionBase: 'gross_price' | 'net_after_merchant_discount' | 'gross_plus_delivery';
  paymentFeeBps: number | null;
  paymentFeeBase: 'gross_price' | 'net_after_merchant_discount' | 'gross_plus_delivery';
  estimatedTaxBps: number | null;
  taxBase: 'gross_price' | 'net_after_merchant_discount';
  otherVariableBps: number | null;
  merchantDiscountBps: number | null;
  fixedFeePerOrderCents: number | null;
  merchantDeliverySubsidyCents: number | null;
  otherFixedPerOrderCents: number | null;
  targetContributionMarginBps: number | null;
  revision: number;
  effectiveFrom: string;
  sourceNote: string | null;
  notes: string | null;
  active: boolean;
  updatedAt: string;
}

function mapProfileRow(row: Record<string, any>): ChannelProfileDto {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    storeId: String(row.store_id),
    channel: String(row.channel) as PricingChannel,
    deliveryMode: String(row.delivery_mode ?? 'any'),
    paymentMode: String(row.payment_mode ?? 'any'),
    name: String(row.name),
    commissionBps: row.commission_bps !== null && row.commission_bps !== undefined ? Number(row.commission_bps) : null,
    commissionBase: String(row.commission_base ?? 'gross_price') as any,
    paymentFeeBps: row.payment_fee_bps !== null && row.payment_fee_bps !== undefined ? Number(row.payment_fee_bps) : null,
    paymentFeeBase: String(row.payment_fee_base ?? 'net_after_merchant_discount') as any,
    estimatedTaxBps: row.estimated_tax_bps !== null && row.estimated_tax_bps !== undefined ? Number(row.estimated_tax_bps) : null,
    taxBase: String(row.tax_base ?? 'net_after_merchant_discount') as any,
    otherVariableBps: row.other_variable_bps !== null && row.other_variable_bps !== undefined ? Number(row.other_variable_bps) : null,
    merchantDiscountBps: row.merchant_discount_bps !== null && row.merchant_discount_bps !== undefined ? Number(row.merchant_discount_bps) : null,
    fixedFeePerOrderCents: row.fixed_fee_per_order_cents !== null && row.fixed_fee_per_order_cents !== undefined ? Number(row.fixed_fee_per_order_cents) : null,
    merchantDeliverySubsidyCents: row.merchant_delivery_subsidy_cents !== null && row.merchant_delivery_subsidy_cents !== undefined ? Number(row.merchant_delivery_subsidy_cents) : null,
    otherFixedPerOrderCents: row.other_fixed_per_order_cents !== null && row.other_fixed_per_order_cents !== undefined ? Number(row.other_fixed_per_order_cents) : null,
    targetContributionMarginBps: row.target_contribution_margin_bps !== null && row.target_contribution_margin_bps !== undefined ? Number(row.target_contribution_margin_bps) : null,
    revision: Number(row.revision ?? 1),
    effectiveFrom: String(row.effective_from ?? row.created_at),
    sourceNote: row.source_note ?? null,
    notes: row.notes ?? null,
    active: row.active !== false,
    updatedAt: String(row.updated_at ?? row.created_at),
  };
}

function profileToRateSpec(profile: ChannelProfileDto | null): SmartPricingRateSpec {
  if (!profile) {
    return {
      commissionBps: null,
      commissionBase: 'gross_price',
      paymentFeeBps: null,
      paymentFeeBase: 'net_after_merchant_discount',
      estimatedTaxBps: null,
      taxBase: 'net_after_merchant_discount',
      otherVariableBps: 0,
      merchantDiscountBps: 0,
      fixedFeePerOrderCents: null,
      merchantDeliverySubsidyCents: 0,
      otherFixedPerOrderCents: 0,
      targetContributionMarginBps: null,
    };
  }
  return {
    commissionBps: profile.commissionBps,
    commissionBase: profile.commissionBase,
    paymentFeeBps: profile.paymentFeeBps,
    paymentFeeBase: profile.paymentFeeBase,
    estimatedTaxBps: profile.estimatedTaxBps,
    taxBase: profile.taxBase,
    otherVariableBps: profile.otherVariableBps ?? 0,
    merchantDiscountBps: profile.merchantDiscountBps ?? 0,
    fixedFeePerOrderCents: profile.fixedFeePerOrderCents,
    merchantDeliverySubsidyCents: profile.merchantDeliverySubsidyCents ?? 0,
    otherFixedPerOrderCents: profile.otherFixedPerOrderCents ?? 0,
    targetContributionMarginBps: profile.targetContributionMarginBps,
  };
}

@Injectable()
export class PricingService {
  private readonly logger = new Logger(PricingService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly costEngine: PricingCostEngineService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  async listProfiles(tenantId: string, storeId: string, includeArchived = false): Promise<{ items: ChannelProfileDto[] }> {
    let q = this.db
      .from('pricing_channel_profiles')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('active', { ascending: false })
      .order('channel', { ascending: true })
      .order('name', { ascending: true });
    if (!includeArchived) {
      q = q.eq('active', true);
    }
    const { data, error } = await q;
    if (error) {
      throw new BadRequestException('Não foi possível listar os perfis de taxas por canal.');
    }
    return { items: (data ?? []).map(mapProfileRow) };
  }

  async createProfile(tenantId: string, storeId: string, actorId: string, input: PricingChannelProfileInput) {
    const { data, error } = await this.db
      .from('pricing_channel_profiles')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        channel: input.channel,
        delivery_mode: input.deliveryMode,
        payment_mode: input.paymentMode,
        name: input.name.trim(),
        commission_bps: input.commissionBps ?? null,
        commission_base: input.commissionBase,
        payment_fee_bps: input.paymentFeeBps ?? null,
        payment_fee_base: input.paymentFeeBase,
        estimated_tax_bps: input.estimatedTaxBps ?? null,
        tax_base: input.taxBase,
        other_variable_bps: input.otherVariableBps ?? null,
        merchant_discount_bps: input.merchantDiscountBps ?? null,
        fixed_fee_per_order_cents: input.fixedFeePerOrderCents ?? null,
        merchant_delivery_subsidy_cents: input.merchantDeliverySubsidyCents ?? null,
        other_fixed_per_order_cents: input.otherFixedPerOrderCents ?? null,
        target_contribution_margin_bps: input.targetContributionMarginBps ?? null,
        source_note: input.sourceNote?.trim() || null,
        notes: input.notes?.trim() || null,
        active: input.active ?? true,
        created_by: actorId,
        updated_by: actorId,
      })
      .select('*')
      .single();

    if (error?.code === '23505') {
      throw new ConflictException(
        'Já existe um perfil ativo para esta combinação de canal, modalidade de entrega e pagamento nesta loja.',
      );
    }
    if (error || !data) {
      throw new BadRequestException('Não foi possível criar o perfil de precificação.');
    }
    return mapProfileRow(data);
  }

  async updateProfile(
    tenantId: string,
    storeId: string,
    profileId: string,
    actorId: string,
    input: PricingChannelProfileInput,
  ) {
    let q = this.db
      .from('pricing_channel_profiles')
      .update({
        channel: input.channel,
        delivery_mode: input.deliveryMode,
        payment_mode: input.paymentMode,
        name: input.name.trim(),
        commission_bps: input.commissionBps ?? null,
        commission_base: input.commissionBase,
        payment_fee_bps: input.paymentFeeBps ?? null,
        payment_fee_base: input.paymentFeeBase,
        estimated_tax_bps: input.estimatedTaxBps ?? null,
        tax_base: input.taxBase,
        other_variable_bps: input.otherVariableBps ?? null,
        merchant_discount_bps: input.merchantDiscountBps ?? null,
        fixed_fee_per_order_cents: input.fixedFeePerOrderCents ?? null,
        merchant_delivery_subsidy_cents: input.merchantDeliverySubsidyCents ?? null,
        other_fixed_per_order_cents: input.otherFixedPerOrderCents ?? null,
        target_contribution_margin_bps: input.targetContributionMarginBps ?? null,
        source_note: input.sourceNote?.trim() || null,
        notes: input.notes?.trim() || null,
        active: input.active ?? true,
        updated_by: actorId,
      })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', profileId);

    if (input.expectedRevision !== undefined && input.expectedRevision !== null) {
      q = q.eq('revision', input.expectedRevision);
    }

    const { data, error } = await q.select('*').maybeSingle();
    if (error?.code === '23505') {
      throw new ConflictException('Já existe outro perfil ativo com este mesmo canal e modalidade.');
    }
    if (error) {
      throw new BadRequestException('Não foi possível atualizar o perfil de precificação.');
    }
    if (!data) {
      throw new ConflictException('Perfil não encontrado ou atualizado por outra sessão.');
    }
    return mapProfileRow(data);
  }

  async archiveProfile(tenantId: string, storeId: string, profileId: string, actorId: string) {
    const { data, error } = await this.db
      .from('pricing_channel_profiles')
      .update({ active: false, updated_by: actorId })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', profileId)
      .select('*')
      .maybeSingle();

    if (error || !data) {
      throw new NotFoundException('Perfil de precificação não encontrado nesta loja.');
    }
    return mapProfileRow(data);
  }

  async upsertProductSettings(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: PricingProductSettingsInput,
  ) {
    // Impede dupla inclusão automática se o operador marcou que embalagem/perda já constam na ficha
    const extraPackagingCents = input.packagingAlreadyInRecipe ? 0 : input.extraPackagingCents;
    const estimatedLossBps = input.lossAlreadyInYield ? 0 : input.estimatedLossBps;

    const { data: existing } = await this.db
      .from('pricing_product_settings')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('product_id', input.productId)
      .is('variant_id', input.variantId ?? null)
      .maybeSingle();

    const payload = {
      tenant_id: tenantId,
      store_id: storeId,
      product_id: input.productId,
      variant_id: input.variantId ?? null,
      extra_packaging_cents: extraPackagingCents,
      estimated_loss_bps: estimatedLossBps,
      other_variable_unit_cents: input.otherVariableUnitCents,
      target_margin_override_bps: input.targetMarginOverrideBps ?? null,
      packaging_already_in_recipe: input.packagingAlreadyInRecipe,
      loss_already_in_yield: input.lossAlreadyInYield,
      notes: input.notes?.trim() || null,
      updated_by: actorId,
    };

    const res = existing?.id
      ? await this.db
          .from('pricing_product_settings')
          .update(payload)
          .eq('id', existing.id)
          .select('*')
          .single()
      : await this.db.from('pricing_product_settings').insert(payload).select('*').single();

    if (res.error || !res.data) {
      throw new BadRequestException('Não foi possível salvar os custos adicionais do produto.');
    }
    return res.data;
  }

  private async resolveChannelProfile(
    tenantId: string,
    storeId: string,
    channel: PricingChannel,
    channelProfileId?: string | null,
  ): Promise<ChannelProfileDto | null> {
    if (channelProfileId) {
      const { data } = await this.db
        .from('pricing_channel_profiles')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', channelProfileId)
        .maybeSingle();
      return data ? mapProfileRow(data) : null;
    }

    const { data } = await this.db
      .from('pricing_channel_profiles')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('channel', channel)
      .eq('active', true)
      .order('delivery_mode', { ascending: true })
      .limit(1);

    return data?.[0] ? mapProfileRow(data[0]) : null;
  }

  /** Resolve custo de combos e pizzas sem explosão combinatória ilimitada. */
  private async resolveProductCostForEntity(
    ctx: StoreCostContext,
    product: { id: string; product_kind: string; name: string },
    variantId: string | null,
    mode: PricingCostReferenceMode,
    options?: {
      manualDirectCostCents?: number | null;
      selectedModifierOptionIds?: string[];
      pizzaSizeId?: string | null;
      pizzaFlavorIds?: string[];
    },
  ): Promise<ResolvedProductCost> {
    if (mode === 'manual_simulation' && options?.manualDirectCostCents !== undefined && options?.manualDirectCostCents !== null) {
      return this.costEngine.resolveSimpleVariantCost(ctx, variantId ?? '', [], 'manual_simulation', options.manualDirectCostCents);
    }

    if (product.product_kind === 'combo') {
      const { data: groups } = await this.db
        .from('catalog_combo_groups')
        .select('id, kind, min_quantity, max_quantity, catalog_combo_group_items(component_variant_id, quantity, is_default)')
        .eq('tenant_id', ctx.tenantId)
        .eq('combo_product_id', product.id);

      const fixedLines: Array<{ ingredientId: string; quantityMilli: number }> = [];
      let minChoiceCents = 0;
      let maxChoiceCents = 0;
      let hasChoiceGroups = false;
      let missingAny = false;

      for (const g of groups ?? []) {
        const items = (g.catalog_combo_group_items ?? []) as Array<any>;
        if (g.kind === 'fixed') {
          for (const it of items) {
            const compLines = ctx.variantRecipes.get(String(it.component_variant_id)) ?? [];
            if (compLines.length === 0) missingAny = true;
            const qty = Math.max(1, Number(it.quantity ?? 1));
            for (const cl of compLines) {
              fixedLines.push({ ingredientId: cl.ingredientId, quantityMilli: cl.quantityMilli * qty });
            }
          }
        } else {
          hasChoiceGroups = true;
          const optionCosts: number[] = [];
          for (const it of items) {
            const compRes = this.costEngine.resolveSimpleVariantCost(ctx, String(it.component_variant_id), [], mode);
            if (compRes.costCoverage === 'complete' && compRes.directCostCents !== null) {
              optionCosts.push(compRes.directCostCents * Math.max(1, Number(it.quantity ?? 1)));
            } else {
              missingAny = true;
            }
          }
          if (optionCosts.length > 0) {
            const minPick = Math.max(1, Number(g.min_quantity ?? 1));
            minChoiceCents += Math.min(...optionCosts) * minPick;
            maxChoiceCents += Math.max(...optionCosts) * minPick;
          } else {
            missingAny = true;
          }
        }
      }

      if ((groups ?? []).length === 0) {
        return {
          directCostCents: null,
          costCoverage: 'unavailable',
          missingRecipe: true,
          hasPackagingInRecipe: false,
          referenceMode: mode,
          referenceDate: null,
          referenceSourceLabel: 'Combo sem grupos configurados',
          components: [],
          configurableWarning: 'Combo configurável sem itens definidos.',
          costRangeCents: null,
        };
      }

      const fixedResolved =
        fixedLines.length > 0
          ? this.costEngine.resolveIngredientLinesCost(ctx, fixedLines, mode)
          : {
              directCostCents: 0,
              costCoverage: 'complete' as const,
              hasPackagingInRecipe: false,
              referenceMode: mode,
              referenceDate: null,
              referenceSourceLabel: 'Custo dos componentes do combo',
              components: [],
            };

      const baseFixed = fixedResolved.directCostCents ?? 0;
      const canCalcComplete = !missingAny && fixedResolved.costCoverage === 'complete';
      return {
        ...fixedResolved,
        directCostCents: canCalcComplete ? baseFixed + maxChoiceCents : null,
        costCoverage: canCalcComplete ? 'complete' : fixedResolved.components.length > 0 ? 'partial' : 'unavailable',
        missingRecipe: false,
        configurableWarning: hasChoiceGroups
          ? 'Combo com grupos de escolha: o custo varia conforme as seleções do cliente (faixa conservadora exibida).'
          : null,
        costRangeCents: canCalcComplete
          ? { minCents: baseFixed + minChoiceCents, maxCents: baseFixed + maxChoiceCents, exactBounds: true }
          : null,
      };
    }

    if (product.product_kind === 'pizza') {
      const { data: sfRows } = await this.db
        .from('catalog_pizza_size_flavors')
        .select('size_id, flavor_id, recipe_variant_id')
        .eq('tenant_id', ctx.tenantId)
        .eq('product_id', product.id)
        .eq('state', 'published');

      const rows = sfRows ?? [];
      if (rows.length === 0) {
        return {
          directCostCents: null,
          costCoverage: 'unavailable',
          missingRecipe: true,
          hasPackagingInRecipe: false,
          referenceMode: mode,
          referenceDate: null,
          referenceSourceLabel: 'Pizza sem sabores publicados',
          components: [],
          configurableWarning: 'Pizza fracionada exige configuração de tamanho e sabores para cálculo exato.',
          costRangeCents: null,
        };
      }

      // Se uma combinação específica de tamanho + sabores (1..4 partes) foi informada, calcula fração exata 1/k
      if (options?.pizzaSizeId && options.pizzaFlavorIds && options.pizzaFlavorIds.length > 0) {
        const k = options.pizzaFlavorIds.length;
        const fracLines: Array<{ ingredientId: string; quantityMilli: number }> = [];
        let missingFlavor = false;
        for (const fId of options.pizzaFlavorIds) {
          const match = rows.find((r: any) => String(r.size_id) === options.pizzaSizeId && String(r.flavor_id) === fId);
          const recLines = match?.recipe_variant_id ? ctx.variantRecipes.get(String(match.recipe_variant_id)) : undefined;
          if (!recLines || recLines.length === 0) {
            missingFlavor = true;
          } else {
            for (const rl of recLines) {
              fracLines.push({ ingredientId: rl.ingredientId, quantityMilli: Math.round(rl.quantityMilli / k) });
            }
          }
        }
        const resolved = this.costEngine.resolveIngredientLinesCost(ctx, fracLines, mode);
        return {
          ...resolved,
          directCostCents: missingFlavor ? null : resolved.directCostCents,
          costCoverage: missingFlavor ? (resolved.components.length > 0 ? 'partial' : 'unavailable') : resolved.costCoverage,
          missingRecipe: missingFlavor && resolved.components.length === 0,
          configurableWarning: `Simulação específica para pizza ${k > 1 ? `fracionada (${k} sabores)` : 'inteira'}; outras combinações de sabores possuem custos diferentes.`,
          costRangeCents: null,
        };
      }

      // Sem combinação específica: calcula faixa representativa entre os sabores da variante/tamanho sem explosão combinatória
      const flavorCosts: number[] = [];
      let anyMissing = false;
      for (const r of rows) {
        const res = this.costEngine.resolveSimpleVariantCost(ctx, String(r.recipe_variant_id), [], mode);
        if (res.costCoverage === 'complete' && res.directCostCents !== null) {
          flavorCosts.push(res.directCostCents);
        } else {
          anyMissing = true;
        }
      }

      if (flavorCosts.length === 0) {
        return {
          directCostCents: null,
          costCoverage: 'unavailable',
          missingRecipe: true,
          hasPackagingInRecipe: false,
          referenceMode: mode,
          referenceDate: null,
          referenceSourceLabel: 'Sabores da pizza sem ficha técnica valorizada',
          components: [],
          configurableWarning: 'Pizza configurável: selecione tamanho e sabores no simulador para margem exata.',
          costRangeCents: null,
        };
      }

      const minCents = Math.min(...flavorCosts);
      const maxCents = Math.max(...flavorCosts);
      return {
        directCostCents: anyMissing ? null : maxCents,
        costCoverage: anyMissing ? 'partial' : 'complete',
        missingRecipe: false,
        hasPackagingInRecipe: false,
        referenceMode: mode,
        referenceDate: null,
        referenceSourceLabel: 'Faixa entre sabores publicados (pior caso conservador)',
        components: [],
        configurableWarning:
          'Pizza configurável: uma única margem não representa todas as frações/sabores; use o simulador para a combinação exata.',
        costRangeCents: { minCents, maxCents, exactBounds: !anyMissing },
      };
    }

    return this.costEngine.resolveSimpleVariantCost(
      ctx,
      variantId ?? '',
      options?.selectedModifierOptionIds ?? [],
      mode,
      options?.manualDirectCostCents,
    );
  }

  async getCatalogProfitability(tenantId: string, storeId: string, query: ListPricingCatalogQuery) {
    const [ctx, profile, prodRes, storeVarRes, settingsRes, alertSettingsRes] = await Promise.all([
      this.costEngine.loadStoreCostContext(tenantId, storeId),
      this.resolveChannelProfile(tenantId, storeId, query.channel, query.channelProfileId),
      this.db
        .from('catalog_products')
        .select('id, name, status, product_kind, category_id, catalog_categories(name), catalog_variants(id, name, price_cents, active, updated_at)')
        .eq('tenant_id', tenantId)
        .order('name', { ascending: true }),
      this.db
        .from('catalog_store_variants')
        .select('variant_id, available, price_override_cents')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db
        .from('pricing_product_settings')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db
        .from('store_operational_alert_settings')
        .select('margin_alerts_enabled, margin_alert_tolerance_bps')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .maybeSingle(),
    ]);

    const storeVarMap = new Map<string, { available: boolean; priceOverrideCents: number | null }>();
    for (const sv of storeVarRes.data ?? []) {
      storeVarMap.set(String(sv.variant_id), {
        available: sv.available !== false,
        priceOverrideCents:
          sv.price_override_cents !== null && sv.price_override_cents !== undefined
            ? Number(sv.price_override_cents)
            : null,
      });
    }

    const settingsMap = new Map<string, Record<string, any>>();
    for (const st of settingsRes.data ?? []) {
      settingsMap.set(`${st.product_id}:${st.variant_id ?? 'all'}`, st);
    }

    const rates = profileToRateSpec(profile);
    const search = query.search?.trim().toLowerCase() ?? '';
    const isExternalChannel = query.channel === 'ifood' || query.channel === '99food';
    const marginAlertsEnabled = alertSettingsRes.data?.margin_alerts_enabled === true;

    const allRows: Array<Record<string, any>> = [];
    const statusCounts: Record<PricingCatalogStatus, number> = {
      margin_ok: 0,
      below_target: 0,
      negative_contribution: 0,
      incomplete_cost: 0,
      missing_recipe: 0,
      incomplete_profile: 0,
      external_price_unavailable: 0,
      archived: 0,
    };

    for (const prod of prodRes.data ?? []) {
      if (!query.includeArchived && prod.status === 'archived') continue;
      if (query.categoryId && String(prod.category_id ?? '') !== query.categoryId) continue;

      const variants = Array.isArray(prod.catalog_variants) ? prod.catalog_variants : [];
      const activeVariants = variants.length > 0 ? variants : [{ id: null, name: 'Padrão', price_cents: null, active: true, updated_at: null }];

      for (const v of activeVariants) {
        if (!query.includeArchived && v.active === false) continue;
        const fullName = variants.length > 1 && v.name ? `${prod.name} · ${v.name}` : String(prod.name);
        if (search && !fullName.toLowerCase().includes(search)) continue;

        const sv = v.id ? storeVarMap.get(String(v.id)) : undefined;
        const baseLocalPriceCents =
          sv?.priceOverrideCents !== null && sv?.priceOverrideCents !== undefined
            ? sv.priceOverrideCents
            : v.price_cents !== null && v.price_cents !== undefined
              ? Number(v.price_cents)
              : null;

        // Para canais externos sem sincronização de preço externo, sinaliza explicitamente quando não há preço externo informado
        const currentPriceCents = isExternalChannel ? null : baseLocalPriceCents;
        const priceScope = sv?.priceOverrideCents !== null && sv?.priceOverrideCents !== undefined ? 'store_override' : 'tenant_global';

        const cost = await this.resolveProductCostForEntity(
          ctx,
          { id: String(prod.id), product_kind: String(prod.product_kind ?? 'simple'), name: String(prod.name) },
          v.id ? String(v.id) : null,
          query.costReferenceMode,
        );

        const pSettings =
          settingsMap.get(`${prod.id}:${v.id ?? 'all'}`) ?? settingsMap.get(`${prod.id}:all`) ?? null;
        const extraPackaging = pSettings?.packaging_already_in_recipe ? 0 : Number(pSettings?.extra_packaging_cents ?? 0);
        const estimatedLossBps = pSettings?.loss_already_in_yield ? 0 : Number(pSettings?.estimated_loss_bps ?? 0);
        const otherVarUnit = Number(pSettings?.other_variable_unit_cents ?? 0);
        const targetOverrideBps =
          pSettings?.target_margin_override_bps !== null && pSettings?.target_margin_override_bps !== undefined
            ? Number(pSettings.target_margin_override_bps)
            : null;

        const calc = calculateSmartPricing({
          directCostCents: cost.directCostCents,
          costCoverage: cost.costCoverage,
          extraVariableUnitCents: extraPackaging + otherVarUnit,
          estimatedLossBps,
          currentPriceCents: isExternalChannel ? baseLocalPriceCents : currentPriceCents,
          rates,
          targetMarginBpsOverride: targetOverrideBps,
          isSingleItemOrderScenario: true,
        });

        let status: PricingCatalogStatus;
        if (prod.status === 'archived' || v.active === false) {
          status = 'archived';
        } else if (cost.missingRecipe) {
          status = 'missing_recipe';
        } else if (cost.costCoverage !== 'complete') {
          status = 'incomplete_cost';
        } else if (!profile || calc.errorCode === 'incomplete_profile') {
          status = 'incomplete_profile';
        } else if (isExternalChannel) {
          status = 'external_price_unavailable';
        } else if (calc.currentEvaluation && calc.currentEvaluation.contributionCents < 0) {
          status = 'negative_contribution';
        } else if (
          calc.currentEvaluation &&
          calc.targetMarginBps !== null &&
          calc.currentEvaluation.contributionMarginBps !== null &&
          calc.currentEvaluation.contributionMarginBps < calc.targetMarginBps
        ) {
          status = 'below_target';
        } else {
          status = 'margin_ok';
        }

        statusCounts[status] += 1;

        // Sincroniza alerta deduplicado de margem quando habilitado na loja (não-bloqueante)
        if (marginAlertsEnabled && prod.status === 'active' && !isExternalChannel && v.id) {
          const alertState =
            status === 'negative_contribution'
              ? 'negative_contribution'
              : status === 'below_target'
                ? 'below_target'
                : 'ok';
          if (alertState !== 'ok' || status === 'margin_ok') {
            void this.db
              .rpc('sync_pricing_margin_alert', {
                p_tenant_id: tenantId,
                p_store_id: storeId,
                p_product_id: prod.id,
                p_variant_id: v.id,
                p_channel_key: query.channel,
                p_product_name: fullName,
                p_status: alertState,
                p_margin_bps: calc.currentEvaluation?.contributionMarginBps ?? null,
                p_target_bps: calc.targetMarginBps,
                p_contribution_cents: calc.currentEvaluation?.contributionCents ?? null,
              })
              .then(() => undefined, () => undefined);
          }
        }

        if (query.status && status !== query.status) continue;

        const cat = Array.isArray(prod.catalog_categories) ? prod.catalog_categories[0] : prod.catalog_categories;
        allRows.push({
          productId: String(prod.id),
          variantId: v.id ? String(v.id) : null,
          productName: String(prod.name),
          variantName: v.name ? String(v.name) : null,
          displayName: fullName,
          productKind: String(prod.product_kind ?? 'simple'),
          categoryId: prod.category_id ? String(prod.category_id) : null,
          categoryName: cat?.name ?? null,
          status,
          priceScope,
          currentPriceCents,
          referenceLocalPriceCents: baseLocalPriceCents,
          variantUpdatedAt: v.updated_at ? String(v.updated_at) : null,
          directCostCents: cost.directCostCents,
          costCoverage: cost.costCoverage,
          costReferenceMode: cost.referenceMode,
          costReferenceDate: cost.referenceDate,
          costReferenceSourceLabel: cost.referenceSourceLabel,
          hasPackagingInRecipe: cost.hasPackagingInRecipe,
          configurableWarning: cost.configurableWarning,
          costRangeCents: cost.costRangeCents,
          breakEvenPriceCents: calc.breakEvenPriceCents,
          suggestedPriceCents: calc.suggestedPriceCents,
          targetMarginBps: calc.targetMarginBps,
          currentMarginPercent: calc.currentEvaluation?.contributionMarginPercent ?? null,
          currentContributionCents: calc.currentEvaluation?.contributionCents ?? null,
          currentMarkupPercent: calc.currentEvaluation?.markupPercent ?? null,
          priceDifferenceCents: calc.priceDifferenceCents,
          missingProfileFields: calc.missingProfileFields,
          productSettings: pSettings
            ? {
                extraPackagingCents: Number(pSettings.extra_packaging_cents ?? 0),
                estimatedLossBps: Number(pSettings.estimated_loss_bps ?? 0),
                otherVariableUnitCents: Number(pSettings.other_variable_unit_cents ?? 0),
                targetMarginOverrideBps: pSettings.target_margin_override_bps ?? null,
                packagingAlreadyInRecipe: Boolean(pSettings.packaging_already_in_recipe),
                lossAlreadyInYield: Boolean(pSettings.loss_already_in_yield),
              }
            : null,
        });
      }
    }

    const total = allRows.length;
    const paged = allRows.slice(query.offset, query.offset + query.limit);

    return {
      channel: query.channel,
      profile,
      costReferenceMode: query.costReferenceMode,
      statusCounts,
      total,
      limit: query.limit,
      offset: query.offset,
      items: paged,
    };
  }

  async getOverview(tenantId: string, storeId: string, channel: PricingChannel = 'storefront') {
    const [catalog, profiles, mappings] = await Promise.all([
      this.getCatalogProfitability(tenantId, storeId, {
        channel,
        costReferenceMode: 'store_average_cost',
        includeArchived: false,
        limit: 1,
        offset: 0,
      }),
      this.listProfiles(tenantId, storeId, false),
      this.getMappingsCoverage(tenantId, storeId),
    ]);

    return {
      channel,
      activeProfilesCount: profiles.items.length,
      statusCounts: catalog.statusCounts,
      totalAnalyzedProducts: catalog.total,
      externalMappingsCount: mappings.totalMappings,
      mappingsWithoutRecipeCount: mappings.mappingsWithoutRecipeCount,
    };
  }

  async simulateUnit(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: PricingSimulateUnitInput,
  ) {
    const [ctx, profile, prodRes, storeVarRes, settingsRes] = await Promise.all([
      this.costEngine.loadStoreCostContext(tenantId, storeId),
      this.resolveChannelProfile(tenantId, storeId, input.channel, input.channelProfileId),
      this.db
        .from('catalog_products')
        .select('id, name, product_kind, status, catalog_variants(id, name, price_cents, updated_at)')
        .eq('tenant_id', tenantId)
        .eq('id', input.productId)
        .maybeSingle(),
      input.variantId
        ? this.db
            .from('catalog_store_variants')
            .select('price_override_cents')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .eq('variant_id', input.variantId)
            .maybeSingle()
        : Promise.resolve({ data: null } as any),
      this.db
        .from('pricing_product_settings')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('product_id', input.productId)
        .maybeSingle(),
    ]);

    if (!prodRes.data) {
      throw new NotFoundException('Produto não encontrado neste estabelecimento.');
    }

    const variants = Array.isArray(prodRes.data.catalog_variants) ? prodRes.data.catalog_variants : [];
    const targetVariant = input.variantId
      ? variants.find((v: any) => String(v.id) === input.variantId)
      : variants[0];

    const currentPriceCents =
      input.simulatedPriceCents !== undefined && input.simulatedPriceCents !== null
        ? input.simulatedPriceCents
        : storeVarRes.data?.price_override_cents !== null && storeVarRes.data?.price_override_cents !== undefined
          ? Number(storeVarRes.data.price_override_cents)
          : targetVariant?.price_cents !== null && targetVariant?.price_cents !== undefined
            ? Number(targetVariant.price_cents)
            : null;

    const cost = await this.resolveProductCostForEntity(
      ctx,
      { id: String(prodRes.data.id), product_kind: String(prodRes.data.product_kind ?? 'simple'), name: String(prodRes.data.name) },
      targetVariant?.id ? String(targetVariant.id) : null,
      input.costReferenceMode,
      {
        manualDirectCostCents: input.manualDirectCostCents,
        selectedModifierOptionIds: input.selectedModifierOptionIds,
        pizzaSizeId: input.pizzaSizeId,
        pizzaFlavorIds: input.pizzaFlavorIds,
      },
    );

    const pSettings = settingsRes.data;
    const extraPackaging = pSettings?.packaging_already_in_recipe ? 0 : Number(pSettings?.extra_packaging_cents ?? 0);
    const estimatedLossBps = pSettings?.loss_already_in_yield ? 0 : Number(pSettings?.estimated_loss_bps ?? 0);
    const otherVarUnit = Number(pSettings?.other_variable_unit_cents ?? 0);

    const calc = calculateSmartPricing({
      directCostCents: cost.directCostCents,
      costCoverage: cost.costCoverage,
      extraVariableUnitCents: extraPackaging + otherVarUnit,
      estimatedLossBps,
      customerDeliveryFeeCents: input.customerDeliveryFeeCents,
      currentPriceCents,
      rates: profileToRateSpec(profile),
      targetMarginBpsOverride: input.targetMarginBps ?? pSettings?.target_margin_override_bps ?? null,
      roundingMode: input.roundingMode,
      optionalFixedAllocationCents: input.optionalMonthlyFixedAllocationCents,
      isSingleItemOrderScenario: true,
    });

    const isIncompleteOrHypothetical =
      input.costReferenceMode === 'manual_simulation' || !calc.valid || cost.costCoverage !== 'complete';

    let simulationId: string | null = null;
    if (input.persistSimulation) {
      const { data: saved } = await this.db
        .from('pricing_simulations')
        .insert({
          tenant_id: tenantId,
          store_id: storeId,
          simulation_kind: 'unit',
          channel: input.channel,
          channel_profile_id: profile?.id ?? null,
          channel_profile_revision: profile?.revision ?? null,
          channel_profile_snapshot: profile ?? { missing: true, channel: input.channel },
          cost_reference_mode: input.costReferenceMode,
          is_incomplete_or_hypothetical: isIncompleteOrHypothetical,
          input_snapshot: input,
          result_snapshot: { cost, pricing: calc },
          created_by: actorId,
        })
        .select('id')
        .single();
      simulationId = saved?.id ? String(saved.id) : null;
    }

    return {
      simulationId,
      productId: String(prodRes.data.id),
      productName: String(prodRes.data.name),
      variantId: targetVariant?.id ? String(targetVariant.id) : null,
      variantName: targetVariant?.name ? String(targetVariant.name) : null,
      channel: input.channel,
      profile,
      isIncompleteOrHypothetical,
      cost,
      pricing: calc,
    };
  }

  async simulateBasket(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: PricingSimulateBasketInput,
  ) {
    const [ctx, profile] = await Promise.all([
      this.costEngine.loadStoreCostContext(tenantId, storeId),
      this.resolveChannelProfile(tenantId, storeId, input.channel, input.channelProfileId),
    ]);

    const rates = profileToRateSpec(profile);
    const productIds = Array.from(new Set(input.items.map((i) => i.productId)));
    const { data: prods } = await this.db
      .from('catalog_products')
      .select('id, name, product_kind, catalog_variants(id, name, price_cents)')
      .eq('tenant_id', tenantId)
      .in('id', productIds);
    const prodMap = new Map<string, any>((prods ?? []).map((p: any) => [String(p.id), p]));

    const lineDrafts: Array<{
      productId: string;
      productName: string;
      variantId: string | null;
      quantity: number;
      unitPriceCents: number;
      grossLineCents: number;
      directCostUnitCents: number | null;
      costCoverage: 'complete' | 'partial' | 'unavailable';
    }> = [];

    for (const item of input.items) {
      const prod = prodMap.get(item.productId);
      if (!prod) {
        throw new NotFoundException(`Produto ${item.productId} não encontrado.`);
      }
      const variants = Array.isArray(prod.catalog_variants) ? prod.catalog_variants : [];
      const v = item.variantId ? variants.find((x: any) => String(x.id) === item.variantId) : variants[0];
      const unitPriceCents =
        item.unitPriceCents !== undefined && item.unitPriceCents !== null
          ? item.unitPriceCents
          : Number(v?.price_cents ?? 0);

      const cost = await this.resolveProductCostForEntity(
        ctx,
        { id: String(prod.id), product_kind: String(prod.product_kind ?? 'simple'), name: String(prod.name) },
        v?.id ? String(v.id) : null,
        input.costReferenceMode,
        {
          manualDirectCostCents: item.manualDirectCostCents,
          selectedModifierOptionIds: item.selectedModifierOptionIds,
        },
      );

      lineDrafts.push({
        productId: String(prod.id),
        productName: String(prod.name),
        variantId: v?.id ? String(v.id) : null,
        quantity: item.quantity,
        unitPriceCents,
        grossLineCents: unitPriceCents * item.quantity,
        directCostUnitCents: cost.directCostCents,
        costCoverage: cost.costCoverage,
      });
    }

    // Rateio determinístico da taxa fixa e custos compartilhados por pedido (nunca multiplica taxa fixa por item!)
    const totalSharedFixedCents =
      (rates.fixedFeePerOrderCents ?? 0) +
      (rates.merchantDeliverySubsidyCents ?? 0) +
      (rates.otherFixedPerOrderCents ?? 0);

    const sharedAllocations = allocateSharedOrderCosts(
      lineDrafts.map((l) => l.grossLineCents),
      totalSharedFixedCents,
    );

    const totalBasketPriceCents = lineDrafts.reduce((s, l) => s + l.grossLineCents, 0);
    const allComplete = lineDrafts.every((l) => l.costCoverage === 'complete' && l.directCostUnitCents !== null);
    const totalDirectCostCents = allComplete
      ? lineDrafts.reduce((s, l) => s + (l.directCostUnitCents ?? 0) * l.quantity, 0)
      : null;

    const basketPricing = calculateSmartPricing({
      directCostCents: totalDirectCostCents,
      costCoverage: allComplete ? 'complete' : 'partial',
      customerDeliveryFeeCents: input.customerDeliveryFeeCents,
      currentPriceCents: totalBasketPriceCents,
      rates,
      isSingleItemOrderScenario: false,
    });

    const lines = lineDrafts.map((l, idx) => ({
      ...l,
      allocatedSharedFixedCents: sharedAllocations[idx] ?? 0,
      lineDirectCostCents: l.directCostUnitCents !== null ? l.directCostUnitCents * l.quantity : null,
    }));

    let simulationId: string | null = null;
    if (input.persistSimulation) {
      const { data: saved } = await this.db
        .from('pricing_simulations')
        .insert({
          tenant_id: tenantId,
          store_id: storeId,
          simulation_kind: 'basket',
          channel: input.channel,
          channel_profile_id: profile?.id ?? null,
          channel_profile_revision: profile?.revision ?? null,
          channel_profile_snapshot: profile ?? { missing: true, channel: input.channel },
          cost_reference_mode: input.costReferenceMode,
          is_incomplete_or_hypothetical: !allComplete || !basketPricing.valid,
          input_snapshot: input,
          result_snapshot: { totalSharedFixedCents, lines, basketPricing },
          created_by: actorId,
        })
        .select('id')
        .single();
      simulationId = saved?.id ? String(saved.id) : null;
    }

    return {
      simulationId,
      channel: input.channel,
      profile,
      totalBasketPriceCents,
      totalSharedFixedCents,
      totalDirectCostCents,
      allComplete,
      lines,
      basketPricing,
    };
  }

  async compareChannels(
    tenantId: string,
    storeId: string,
    productId: string,
    variantId: string | null,
    costReferenceMode: PricingCostReferenceMode = 'store_average_cost',
  ) {
    const [{ items: profiles }, ctx, prodRes, storeVarRes, settingsRes] = await Promise.all([
      this.listProfiles(tenantId, storeId, false),
      this.costEngine.loadStoreCostContext(tenantId, storeId),
      this.db
        .from('catalog_products')
        .select('id, name, product_kind, catalog_variants(id, name, price_cents)')
        .eq('tenant_id', tenantId)
        .eq('id', productId)
        .maybeSingle(),
      variantId
        ? this.db
            .from('catalog_store_variants')
            .select('price_override_cents')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .eq('variant_id', variantId)
            .maybeSingle()
        : Promise.resolve({ data: null } as any),
      this.db
        .from('pricing_product_settings')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('product_id', productId)
        .maybeSingle(),
    ]);

    if (!prodRes.data) {
      throw new NotFoundException('Produto não encontrado.');
    }

    const variants = Array.isArray(prodRes.data.catalog_variants) ? prodRes.data.catalog_variants : [];
    const targetVar = variantId ? variants.find((v: any) => String(v.id) === variantId) : variants[0];
    const localPriceCents =
      storeVarRes.data?.price_override_cents !== null && storeVarRes.data?.price_override_cents !== undefined
        ? Number(storeVarRes.data.price_override_cents)
        : targetVar?.price_cents !== null && targetVar?.price_cents !== undefined
          ? Number(targetVar.price_cents)
          : null;

    const cost = await this.resolveProductCostForEntity(
      ctx,
      { id: String(prodRes.data.id), product_kind: String(prodRes.data.product_kind ?? 'simple'), name: String(prodRes.data.name) },
      targetVar?.id ? String(targetVar.id) : null,
      costReferenceMode,
    );

    const pSettings = settingsRes.data;
    const extraVar =
      (pSettings?.packaging_already_in_recipe ? 0 : Number(pSettings?.extra_packaging_cents ?? 0)) +
      Number(pSettings?.other_variable_unit_cents ?? 0);
    const lossBps = pSettings?.loss_already_in_yield ? 0 : Number(pSettings?.estimated_loss_bps ?? 0);

    const comparisons = profiles.map((prof) => {
      const calc = calculateSmartPricing({
        directCostCents: cost.directCostCents,
        costCoverage: cost.costCoverage,
        extraVariableUnitCents: extraVar,
        estimatedLossBps: lossBps,
        currentPriceCents: localPriceCents,
        rates: profileToRateSpec(prof),
        targetMarginBpsOverride: pSettings?.target_margin_override_bps ?? null,
      });
      return {
        profile: prof,
        pricing: calc,
      };
    });

    return {
      productId: String(prodRes.data.id),
      productName: String(prodRes.data.name),
      variantId: targetVar?.id ? String(targetVar.id) : null,
      localPriceCents,
      cost,
      comparisons,
    };
  }

  /** Aplicação voluntária e segura de preço local (nunca envia preços automaticamente a marketplaces). */
  async applyCatalogPrice(
    tenantId: string,
    storeId: string,
    actorId: string,
    role: RoleCode | string | undefined,
    input: ApplyCatalogPriceInput,
  ) {
    if (input.channel === 'ifood' || input.channel === '99food') {
      throw new BadRequestException(
        'Atualização automática de preços em marketplaces (iFood/99Food) não é suportada. Use o valor sugerido de forma consultiva ou exporte para atualização manual no portal do parceiro.',
      );
    }

    if (!role || !hasPermission(role as RoleCode, Permissions.CATALOG_UPDATE)) {
      throw new ForbiddenException('Permissão `catalog:update` necessária para aplicar preços no catálogo.');
    }

    if (input.scope === 'tenant_global') {
      if (!hasPermission(role as RoleCode, Permissions.CATALOG_COMMERCIAL_MANAGE)) {
        throw new ForbiddenException(
          'Permissão global de catálogo (`catalog:commercial_manage`) necessária para alterar o preço base compartilhado entre lojas.',
        );
      }
      if (!input.confirmTenantWideScope) {
        throw new BadRequestException(
          'Confirme explicitamente que deseja alterar o preço global compartilhado entre todas as lojas do estabelecimento.',
        );
      }
    }

    const { data: variant, error: varErr } = await this.db
      .from('catalog_variants')
      .select('id, product_id, price_cents, updated_at, catalog_products!inner(id, product_kind, status)')
      .eq('tenant_id', tenantId)
      .eq('product_id', input.productId)
      .eq('id', input.variantId)
      .maybeSingle();

    if (varErr || !variant) {
      throw new NotFoundException('Variante não encontrada no catálogo.');
    }

    const prod = Array.isArray(variant.catalog_products) ? variant.catalog_products[0] : variant.catalog_products;
    if (prod?.product_kind === 'pizza') {
      throw new BadRequestException(
        'Pizzas fracionadas possuem matriz de preços por tamanho × sabor. Aplique os preços diretamente no editor de pizzas.',
      );
    }

    if (input.expectedVariantUpdatedAt && String(variant.updated_at) !== input.expectedVariantUpdatedAt) {
      throw new ConflictException(
        'Esta variante foi alterada por outra sessão após a simulação. Recarregue antes de aplicar o preço.',
      );
    }

    const { data: existingStoreVar } = await this.db
      .from('catalog_store_variants')
      .select('available, price_override_cents')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('variant_id', input.variantId)
      .maybeSingle();

    const currentEffectivePrice =
      input.scope === 'store_override'
        ? (existingStoreVar?.price_override_cents ?? variant.price_cents)
        : variant.price_cents;

    if (Number(currentEffectivePrice) !== input.expectedCurrentPriceCents) {
      throw new ConflictException(
        'O preço atual divergente indica alteração concorrente. Atualize a tela e simule novamente antes de aplicar.',
      );
    }

    let affectedStoreCount = 1;

    if (input.scope === 'store_override') {
      const { error: upErr } = await this.db
        .from('catalog_store_variants')
        .upsert(
          {
            tenant_id: tenantId,
            store_id: storeId,
            product_id: input.productId,
            variant_id: input.variantId,
            available: existingStoreVar?.available ?? true,
            price_override_cents: input.newPriceCents,
          },
          { onConflict: 'tenant_id,store_id,variant_id' },
        );
      if (upErr) {
        throw new BadRequestException('Não foi possível aplicar o preço específico desta loja.');
      }
    } else {
      const { count } = await this.db
        .from('stores')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .neq('status', 'archived');
      affectedStoreCount = Math.max(1, Number(count ?? 1));

      const { data: updated, error: upErr } = await this.db
        .from('catalog_variants')
        .update({ price_cents: input.newPriceCents, updated_at: new Date().toISOString() })
        .eq('tenant_id', tenantId)
        .eq('id', input.variantId)
        .eq('price_cents', input.expectedCurrentPriceCents)
        .select('id')
        .maybeSingle();

      if (upErr || !updated) {
        throw new ConflictException('Conflito de concorrência ao atualizar o preço global da variante.');
      }
    }

    const { data: audit } = await this.db
      .from('pricing_price_applications')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        product_id: input.productId,
        variant_id: input.variantId,
        price_scope: input.scope,
        channel: input.channel,
        previous_price_cents: Number(currentEffectivePrice),
        applied_price_cents: input.newPriceCents,
        affected_store_count: affectedStoreCount,
        simulation_id: input.simulationId ?? null,
        reason: input.reason?.trim() || null,
        actor_user_id: actorId,
      })
      .select('id, created_at')
      .single();

    return {
      applicationId: audit?.id ?? null,
      productId: input.productId,
      variantId: input.variantId,
      scope: input.scope,
      previousPriceCents: Number(currentEffectivePrice),
      appliedPriceCents: input.newPriceCents,
      affectedStoreCount,
    };
  }

  async listSimulations(tenantId: string, storeId: string, limit = 30) {
    const { data, error } = await this.db
      .from('pricing_simulations')
      .select('id, simulation_kind, channel, channel_profile_id, channel_profile_revision, cost_reference_mode, is_incomplete_or_hypothetical, input_snapshot, result_snapshot, created_at')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(Math.min(100, Math.max(1, limit)));
    if (error) {
      throw new BadRequestException('Não foi possível listar o histórico de simulações.');
    }
    return { items: data ?? [] };
  }

  async getMappingsCoverage(tenantId: string, storeId: string) {
    const [mappingsRes, recipesRes] = await Promise.all([
      this.db
        .from('integration_product_mappings')
        .select(
          'id, provider, external_product_id, external_product_name, external_variant_id, external_variant_name, external_modifier_option_id, external_modifier_name, product_id, variant_id, modifier_option_id, active, updated_at, catalog_products(name), catalog_variants(name)',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('active', true)
        .order('provider', { ascending: true })
        .order('external_product_name', { ascending: true }),
      this.db
        .from('inventory_recipes')
        .select('target_type, variant_id, modifier_option_id')
        .eq('tenant_id', tenantId),
    ]);

    const variantRecipeSet = new Set<string>();
    const modifierRecipeSet = new Set<string>();
    for (const r of recipesRes.data ?? []) {
      if (r.target_type === 'variant' && r.variant_id) variantRecipeSet.add(String(r.variant_id));
      if (r.target_type === 'modifier_option' && r.modifier_option_id) modifierRecipeSet.add(String(r.modifier_option_id));
    }

    const items = (mappingsRes.data ?? []).map((m: any) => {
      const hasLocalRecipe = m.modifier_option_id
        ? modifierRecipeSet.has(String(m.modifier_option_id))
        : variantRecipeSet.has(String(m.variant_id));
      const p = Array.isArray(m.catalog_products) ? m.catalog_products[0] : m.catalog_products;
      const v = Array.isArray(m.catalog_variants) ? m.catalog_variants[0] : m.catalog_variants;
      return {
        id: String(m.id),
        provider: String(m.provider),
        externalProductId: String(m.external_product_id),
        externalProductName: String(m.external_product_name),
        externalVariantId: m.external_variant_id ?? null,
        externalVariantName: m.external_variant_name ?? null,
        externalModifierOptionId: m.external_modifier_option_id ?? null,
        externalModifierName: m.external_modifier_name ?? null,
        productId: String(m.product_id),
        productName: p?.name ?? null,
        variantId: String(m.variant_id),
        variantName: v?.name ?? null,
        modifierOptionId: m.modifier_option_id ?? null,
        hasLocalRecipe,
        updatedAt: String(m.updated_at),
      };
    });

    const mappingsWithoutRecipeCount = items.filter((i) => !i.hasLocalRecipe).length;
    return {
      totalMappings: items.length,
      mappingsWithRecipeCount: items.length - mappingsWithoutRecipeCount,
      mappingsWithoutRecipeCount,
      items,
    };
  }
}


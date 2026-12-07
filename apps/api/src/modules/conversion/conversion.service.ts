import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import type {
  CartConversionIncentive,
  ConversionOverviewQuery,
  ConversionOverviewResponse,
  ConversionRecommendationItem,
  ConversionRuleView,
  CreateConversionRuleInput,
  ModifierCompatibilityInfo,
  PublicConversionEventsBatch,
  PublicRecommendationsRequest,
  PublicRecommendationsResponse,
  UpdateConversionRuleInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CommercialScopeService, type CommercialActor } from '../catalog/commercial-scope.js';
import { LabelsService, type ProductLabelView } from '../catalog/labels.service.js';
import { PublicCatalogService } from '../catalog/public-catalog.service.js';
import { PizzasService } from '../catalog/pizzas.service.js';

const RULE_ERRORS: Array<[string, () => Error]> = [
  ['rule_revision_conflict', () => new ConflictException('A regra de conversão foi alterada por outra pessoa. Recarregue e tente novamente.')],
  ['rule_not_found', () => new NotFoundException('Regra de conversão não encontrada.')],
  ['rule_archived', () => new ConflictException('Esta regra de conversão está arquivada.')],
  ['rule_invalid_action_mode', () => new UnprocessableEntityException('Regras de cross-sell só suportam adição ao carrinho.')],
  ['rule_self_replace', () => new UnprocessableEntityException('Substituição de upsell exige outro produto ou outra variante.')],
  ['rule_invalid_target', () => new UnprocessableEntityException('Produto ou variante alvo inválido ou arquivado.')],
  ['rule_invalid_trigger', () => new UnprocessableEntityException('Gatilho de produto, variante ou categoria inválido.')],
  ['rule_invalid_store', () => new BadRequestException('Uma ou mais unidades informadas são inválidas.')],
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_TOKEN_RE = /^[a-f0-9]{16,64}$/;
const INACTIVITY_WINDOW_MINUTES = 30;
const ATTRIBUTION_NOTICE =
  'Receita atribuída por item com janela last-touch de até 24h sobre pedidos válidos da loja (não representa incremento causal).';

function mapRuleRpcError(error: { message?: string; code?: string } | null | undefined, log: Logger): never {
  const msg = String(error?.message ?? '');
  for (const [needle, make] of RULE_ERRORS) {
    if (msg.includes(needle)) throw make();
  }
  const safeCode = String(error?.code ?? 'unknown').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32) || 'unknown';
  log.error(`conversion RPC failed code=${safeCode}`);
  throw new InternalServerErrorException('Não foi possível salvar a regra de conversão.');
}

function formatCentsBrl(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

interface CandidateDraft {
  sourceKind: 'manual_rule' | 'co_purchase';
  ruleId: string | null;
  kind: 'upsell' | 'cross_sell';
  actionMode: 'add' | 'replace';
  headline: string | null;
  productId: string;
  targetVariantId: string | null;
  preserveModifiers: boolean;
  coPurchaseOrdersCount: number | null;
}

@Injectable()
export class ConversionService {
  private readonly logger = new Logger(ConversionService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly publicCatalog: PublicCatalogService,
    private readonly scope: CommercialScopeService,
    @Optional() @Inject(LabelsService) private readonly labelsService?: LabelsService,
    @Optional() @Inject(PizzasService) private readonly pizzas?: PizzasService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  async listRules(tenantId: string, storeId: string): Promise<{ items: ConversionRuleView[] }> {
    const res = await this.db
      .from('conversion_rules')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('priority', { ascending: true })
      .order('id', { ascending: true });
    if (res.error) throw new InternalServerErrorException('Não foi possível listar as regras de conversão.');
    const rows = (res.data ?? []) as any[];
    if (!rows.length) return { items: [] };

    const ruleIds = rows.map((r) => r.id);
    const productIds = [
      ...new Set(
        rows.flatMap((r) => [r.trigger_product_id, r.target_product_id].filter((id): id is string => Boolean(id))),
      ),
    ];
    const categoryIds = [...new Set(rows.map((r) => r.trigger_category_id).filter((id): id is string => Boolean(id)))];

    const [linksRes, prodsRes, catsRes] = await Promise.all([
      this.db.from('conversion_rule_stores').select('rule_id,store_id').eq('tenant_id', tenantId).in('rule_id', ruleIds),
      productIds.length
        ? this.db.from('catalog_products').select('id,name,product_kind').eq('tenant_id', tenantId).in('id', productIds)
        : Promise.resolve({ data: [], error: null }),
      categoryIds.length
        ? this.db.from('catalog_categories').select('id,name').eq('tenant_id', tenantId).in('id', categoryIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (linksRes.error || prodsRes.error || catsRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar os metadados das regras.');
    }

    const storesByRule = new Map<string, string[]>();
    for (const link of (linksRes.data ?? []) as any[]) {
      const list = storesByRule.get(link.rule_id) ?? [];
      list.push(link.store_id);
      storesByRule.set(link.rule_id, list);
    }
    const prodMap = new Map<string, any>(((prodsRes.data ?? []) as any[]).map((p) => [p.id, p]));
    const catMap = new Map<string, any>(((catsRes.data ?? []) as any[]).map((c) => [c.id, c]));

    return {
      items: rows.map((r) => {
        const sIds = storesByRule.get(r.id) ?? [];
        const trigProd = r.trigger_product_id ? prodMap.get(r.trigger_product_id) : null;
        const targProd = prodMap.get(r.target_product_id);
        const trigCat = r.trigger_category_id ? catMap.get(r.trigger_category_id) : null;
        return {
          id: r.id,
          name: r.name,
          description: r.description ?? null,
          kind: r.kind,
          placement: r.placement,
          status: r.status,
          priority: r.priority,
          triggerProductId: r.trigger_product_id ?? null,
          triggerProductName: trigProd?.name ?? null,
          triggerVariantId: r.trigger_variant_id ?? null,
          triggerCategoryId: r.trigger_category_id ?? null,
          triggerCategoryName: trigCat?.name ?? null,
          triggerCartProductIds: Array.isArray(r.trigger_cart_product_ids) ? r.trigger_cart_product_ids : [],
          triggerMinCartCents: r.trigger_min_cart_cents ?? null,
          triggerMaxCartCents: r.trigger_max_cart_cents ?? null,
          targetProductId: r.target_product_id,
          targetProductName: targProd?.name ?? null,
          targetProductKind: targProd?.product_kind ?? null,
          targetVariantId: r.target_variant_id ?? null,
          actionMode: r.action_mode,
          preserveModifiers: Boolean(r.preserve_modifiers),
          headline: r.headline ?? null,
          schedule: {
            validFrom: r.valid_from ?? null,
            validUntil: r.valid_until ?? null,
            daysOfWeek: r.days_of_week ?? null,
            timeStart: r.time_start ?? null,
            timeEnd: r.time_end ?? null,
          },
          revision: r.revision,
          appliesToStore: sIds.includes(storeId),
          storeIds: sIds,
          updatedAt: r.updated_at,
        };
      }),
    };
  }

  async getRule(tenantId: string, storeId: string, ruleId: string): Promise<ConversionRuleView> {
    const list = await this.listRules(tenantId, storeId);
    const found = list.items.find((item) => item.id === ruleId);
    if (!found) throw new NotFoundException('Regra de conversão não encontrada.');
    return found;
  }

  private toSaveFields(input: CreateConversionRuleInput | UpdateConversionRuleInput) {
    return {
      name: input.name,
      description: input.description ?? null,
      kind: input.kind,
      placement: input.placement,
      priority: input.priority,
      triggerProductId: input.triggerProductId ?? null,
      triggerVariantId: input.triggerVariantId ?? null,
      triggerCategoryId: input.triggerCategoryId ?? null,
      triggerCartProductIds: input.triggerCartProductIds ?? [],
      triggerMinCartCents: input.triggerMinCartCents ?? null,
      triggerMaxCartCents: input.triggerMaxCartCents ?? null,
      targetProductId: input.targetProductId,
      targetVariantId: input.targetVariantId ?? null,
      actionMode: input.actionMode,
      preserveModifiers: input.preserveModifiers,
      headline: input.headline ?? null,
      schedule: input.schedule ?? {},
    };
  }

  async createRule(actor: CommercialActor, input: CreateConversionRuleInput): Promise<ConversionRuleView> {
    await this.scope.assertTenantWide(actor);
    const storeIds = input.storeIds ?? [actor.storeId];
    const { data, error } = await this.db.rpc('save_conversion_rule', {
      p_tenant_id: actor.tenantId,
      p_rule_id: null,
      p_expected_revision: null,
      p_actor_id: actor.userId,
      p_fields: this.toSaveFields(input),
      p_store_ids: storeIds,
    });
    if (error) mapRuleRpcError(error, this.logger);
    return this.getRule(actor.tenantId, actor.storeId, String((data as any).id));
  }

  async updateRule(actor: CommercialActor, ruleId: string, input: UpdateConversionRuleInput): Promise<ConversionRuleView> {
    await this.scope.assertTenantWide(actor);
    const { data, error } = await this.db.rpc('save_conversion_rule', {
      p_tenant_id: actor.tenantId,
      p_rule_id: ruleId,
      p_expected_revision: input.expectedRevision,
      p_actor_id: actor.userId,
      p_fields: this.toSaveFields(input),
      p_store_ids: input.storeIds ?? null,
    });
    if (error) mapRuleRpcError(error, this.logger);
    return this.getRule(actor.tenantId, actor.storeId, String((data as any).id));
  }

  async setRuleStatus(
    actor: CommercialActor,
    ruleId: string,
    input: { expectedRevision: number; status: 'active' | 'paused' | 'archived' },
  ): Promise<ConversionRuleView> {
    await this.scope.assertTenantWide(actor);
    const current = await this.db
      .from('conversion_rules')
      .select('id,status,revision')
      .eq('tenant_id', actor.tenantId)
      .eq('id', ruleId)
      .maybeSingle();
    if (current.error) throw new InternalServerErrorException('Não foi possível atualizar o status da regra.');
    if (!current.data) throw new NotFoundException('Regra de conversão não encontrada.');
    if (current.data.status === 'archived') throw new ConflictException('Esta regra de conversão está arquivada.');
    if (current.data.revision !== input.expectedRevision) {
      throw new ConflictException('A regra de conversão foi alterada por outra pessoa. Recarregue e tente novamente.');
    }
    const upd = await this.db
      .from('conversion_rules')
      .update({
        status: input.status,
        revision: Number(current.data.revision) + 1,
        updated_by: actor.userId,
      })
      .eq('tenant_id', actor.tenantId)
      .eq('id', ruleId)
      .eq('revision', input.expectedRevision)
      .select('id')
      .maybeSingle();
    if (upd.error) throw new InternalServerErrorException('Não foi possível atualizar o status da regra.');
    if (!upd.data) {
      throw new ConflictException('A regra de conversão foi alterada por outra pessoa. Recarregue e tente novamente.');
    }
    return this.getRule(actor.tenantId, actor.storeId, ruleId);
  }

  async setRuleStores(actor: CommercialActor, ruleId: string, storeIds: string[]) {
    await this.scope.assertTenantWide(actor);
    const existing = await this.db
      .from('conversion_rules')
      .select('id,status')
      .eq('tenant_id', actor.tenantId)
      .eq('id', ruleId)
      .maybeSingle();
    if (existing.error) throw new InternalServerErrorException('Não foi possível atualizar as lojas da regra.');
    if (!existing.data) throw new NotFoundException('Regra de conversão não encontrada.');
    if (existing.data.status === 'archived') throw new ConflictException('Esta regra de conversão está arquivada.');

    if (storeIds.length) {
      const storesRes = await this.db.from('stores').select('id').eq('tenant_id', actor.tenantId).in('id', storeIds);
      if (storesRes.error) throw new InternalServerErrorException('Não foi possível validar as unidades.');
      const validSet = new Set((storesRes.data ?? []).map((s: any) => s.id));
      if (storeIds.some((id) => !validSet.has(id))) {
        throw new BadRequestException('Uma ou mais unidades informadas são inválidas.');
      }
    }

    const del = await this.db.from('conversion_rule_stores').delete().eq('tenant_id', actor.tenantId).eq('rule_id', ruleId);
    if (del.error) throw new InternalServerErrorException('Não foi possível atualizar as lojas da regra.');
    if (storeIds.length) {
      const ins = await this.db
        .from('conversion_rule_stores')
        .insert(storeIds.map((sid) => ({ tenant_id: actor.tenantId, rule_id: ruleId, store_id: sid })));
      if (ins.error) throw new InternalServerErrorException('Não foi possível vincular as lojas à regra.');
    }
    return { ruleId, storeIds };
  }

  async setStoreApplicability(actor: CommercialActor, ruleId: string, targetStoreId: string, applies: boolean) {
    await this.scope.assertStoreScope(actor, targetStoreId);
    const existing = await this.db
      .from('conversion_rules')
      .select('id,status')
      .eq('tenant_id', actor.tenantId)
      .eq('id', ruleId)
      .maybeSingle();
    if (existing.error) throw new InternalServerErrorException('Não foi possível atualizar a unidade.');
    if (!existing.data) throw new NotFoundException('Regra de conversão não encontrada.');
    if (existing.data.status === 'archived') throw new ConflictException('Esta regra de conversão está arquivada.');

    if (applies) {
      const storeRow = await this.db
        .from('stores')
        .select('id')
        .eq('tenant_id', actor.tenantId)
        .eq('id', targetStoreId)
        .maybeSingle();
      if (storeRow.error || !storeRow.data) throw new BadRequestException('Unidade inválida.');
      const up = await this.db
        .from('conversion_rule_stores')
        .upsert(
          { tenant_id: actor.tenantId, rule_id: ruleId, store_id: targetStoreId },
          { onConflict: 'tenant_id,rule_id,store_id' },
        );
      if (up.error) throw new InternalServerErrorException('Não foi possível vincular a regra à unidade.');
    } else {
      const del = await this.db
        .from('conversion_rule_stores')
        .delete()
        .eq('tenant_id', actor.tenantId)
        .eq('rule_id', ruleId)
        .eq('store_id', targetStoreId);
      if (del.error) throw new InternalServerErrorException('Não foi possível desvincular a regra da unidade.');
    }
    return { ruleId, storeId: targetStoreId, applies };
  }

  async getOverview(tenantId: string, storeId: string, query: ConversionOverviewQuery): Promise<ConversionOverviewResponse> {
    const toDate = query.to ? new Date(query.to) : new Date();
    const days = query.days ?? 30;
    const fromDate = query.from ? new Date(query.from) : new Date(toDate.getTime() - days * 86_400_000);

    const { data, error } = await this.db.rpc('conversion_store_overview', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_from: fromDate.toISOString(),
      p_to: toDate.toISOString(),
      p_inactivity_minutes: INACTIVITY_WINDOW_MINUTES,
    });
    if (error || !data || typeof data !== 'object') {
      throw new InternalServerErrorException('Não foi possível carregar os indicadores de conversão.');
    }

    const raw = data as any;
    return {
      period: {
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
        inactivityWindowMinutes: INACTIVITY_WINDOW_MINUTES,
      },
      revenueAttributionNotice: ATTRIBUTION_NOTICE,
      sessions: raw.sessions,
      orders: raw.orders,
      combos: raw.combos,
      funnel: raw.funnel,
      attribution: raw.attribution,
      rulePerformance: Array.isArray(raw.rulePerformance) ? raw.rulePerformance : [],
    };
  }

  async getPublicRecommendations(
    tenantSlug: string,
    storeSlug: string,
    input: PublicRecommendationsRequest,
  ): Promise<PublicRecommendationsResponse> {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const maxItems = input.placement === 'cart' ? 6 : 4;

    const cartProductIds = new Set(input.cartItems.map((i) => i.productId));
    const cartVariantIds = new Set(input.cartItems.map((i) => i.variantId).filter((v): v is string => Boolean(v)));
    const dismissedIds = new Set(input.dismissedProductIds ?? []);

    const [rulesRes, contextProdsRes] = await Promise.all([
      this.db.rpc('conversion_rules_for_store', {
        p_tenant_id: tenant.id,
        p_store_id: store.id,
        p_placement: input.placement,
      }),
      (() => {
        const ids = [...new Set([...(input.productId ? [input.productId] : []), ...cartProductIds])];
        return ids.length
          ? this.db.from('catalog_products').select('id,category_id').eq('tenant_id', tenant.id).in('id', ids)
          : Promise.resolve({ data: [], error: null });
      })(),
    ]);

    if (rulesRes.error || contextProdsRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar recomendações.');
    }

    const catByProd = new Map<string, string>(
      ((contextProdsRes.data ?? []) as any[]).map((p) => [String(p.id), String(p.category_id)]),
    );
    const currentCategoryId = input.productId ? catByProd.get(input.productId) ?? null : null;
    const cartCategoryIds = new Set(
      [...cartProductIds].map((pid) => catByProd.get(pid)).filter((cid): cid is string => Boolean(cid)),
    );

    const activeRules = (rulesRes.data as any[]) ?? [];
    const drafts: CandidateDraft[] = [];
    const seenDraftKeys = new Set<string>();

    for (const rule of activeRules) {
      if (drafts.length >= maxItems) break;
      if (!this.matchesRuleTriggers(rule, input, cartProductIds, cartVariantIds, currentCategoryId, cartCategoryIds)) {
        continue;
      }

      const targetProductId = String(rule.target_product_id);
      const targetVariantId: string | null = rule.target_variant_id ? String(rule.target_variant_id) : null;
      const actionMode: 'add' | 'replace' = rule.action_mode === 'replace' && rule.kind === 'upsell' ? 'replace' : 'add';

      if (dismissedIds.has(targetProductId)) continue;
      if (actionMode === 'add') {
        if (input.productId && targetProductId === input.productId) continue;
        if (cartProductIds.has(targetProductId)) continue;
      } else {
        if (input.productId && targetProductId === input.productId && (!targetVariantId || targetVariantId === input.variantId)) {
          continue;
        }
        if (
          input.placement !== 'product_detail' &&
          input.cartItems.some(
            (ci) => ci.productId === targetProductId && (!targetVariantId || ci.variantId === targetVariantId),
          )
        ) {
          continue;
        }
      }

      const dedupeKey = `${actionMode}:${targetProductId}:${targetVariantId ?? '*'}`;
      if (seenDraftKeys.has(dedupeKey)) continue;
      seenDraftKeys.add(dedupeKey);

      drafts.push({
        sourceKind: 'manual_rule',
        ruleId: String(rule.id),
        kind: rule.kind,
        actionMode,
        headline: rule.headline ?? null,
        productId: targetProductId,
        targetVariantId,
        preserveModifiers: Boolean(rule.preserve_modifiers),
        coPurchaseOrdersCount: null,
      });
    }

    if (drafts.length < maxItems) {
      const seedIds =
        input.placement === 'cart'
          ? [...cartProductIds]
          : input.productId
            ? [input.productId]
            : [...cartProductIds];
      if (seedIds.length) {
        const excludeIds = [
          ...new Set([
            ...cartProductIds,
            ...dismissedIds,
            ...(input.productId ? [input.productId] : []),
            ...drafts.map((d) => d.productId),
          ]),
        ];
        const coRes = await this.db.rpc('conversion_co_purchase_candidates', {
          p_tenant_id: tenant.id,
          p_store_id: store.id,
          p_seed_product_ids: seedIds,
          p_exclude_product_ids: excludeIds,
          p_limit: maxItems - drafts.length,
        });
        if (!coRes.error && Array.isArray(coRes.data)) {
          for (const row of coRes.data as any[]) {
            if (drafts.length >= maxItems) break;
            const pid = String(row.product_id);
            if (seenDraftKeys.has(`add:${pid}:*`)) continue;
            seenDraftKeys.add(`add:${pid}:*`);
            drafts.push({
              sourceKind: 'co_purchase',
              ruleId: null,
              kind: 'cross_sell',
              actionMode: 'add',
              headline: 'Quem pediu também levou',
              productId: pid,
              targetVariantId: null,
              preserveModifiers: false,
              coPurchaseOrdersCount: Number(row.co_orders ?? 0),
            });
          }
        }
      }
    }

    const [items, incentives] = await Promise.all([
      this.hydrateRecommendationDrafts(tenant.id, store.id, input, drafts),
      input.placement === 'cart'
        ? this.buildCartIncentives(tenant.id, store.id, input)
        : Promise.resolve<CartConversionIncentive[]>([]),
    ]);

    return {
      placement: input.placement,
      items: items.slice(0, maxItems),
      incentives,
    };
  }

  private matchesRuleTriggers(
    rule: any,
    input: PublicRecommendationsRequest,
    cartProductIds: Set<string>,
    cartVariantIds: Set<string>,
    currentCategoryId: string | null,
    cartCategoryIds: Set<string>,
  ): boolean {
    const isCartPlacement = input.placement === 'cart';

    if (rule.trigger_product_id) {
      const trigProd = String(rule.trigger_product_id);
      if (isCartPlacement) {
        if (!cartProductIds.has(trigProd)) return false;
      } else if (input.productId !== trigProd) {
        return false;
      }
    }

    if (rule.trigger_variant_id) {
      const trigVar = String(rule.trigger_variant_id);
      if (isCartPlacement) {
        if (!cartVariantIds.has(trigVar)) return false;
      } else if (input.variantId !== trigVar) {
        return false;
      }
    }

    if (rule.trigger_category_id) {
      const trigCat = String(rule.trigger_category_id);
      if (isCartPlacement) {
        if (!cartCategoryIds.has(trigCat)) return false;
      } else if (currentCategoryId !== trigCat) {
        return false;
      }
    }

    const reqCartProds = Array.isArray(rule.trigger_cart_product_ids) ? (rule.trigger_cart_product_ids as string[]) : [];
    if (reqCartProds.length && !reqCartProds.some((pid) => cartProductIds.has(String(pid)))) {
      return false;
    }

    if (rule.trigger_min_cart_cents != null && input.cartSubtotalCents < Number(rule.trigger_min_cart_cents)) {
      return false;
    }
    if (rule.trigger_max_cart_cents != null && input.cartSubtotalCents > Number(rule.trigger_max_cart_cents)) {
      return false;
    }

    return true;
  }

  private async hydrateRecommendationDrafts(
    tenantId: string,
    storeId: string,
    input: PublicRecommendationsRequest,
    drafts: CandidateDraft[],
  ): Promise<ConversionRecommendationItem[]> {
    if (!drafts.length) return [];

    const candidateProductIds = [...new Set(drafts.map((d) => d.productId))];
    const [prodsRes, catsRes, variantsRes, storeVarsRes, comboSummaryRes, prodGroupsRes, labelsByProduct] =
      await Promise.all([
        this.db
          .from('catalog_products')
          .select('id,name,description,category_id,status,product_kind,image_path')
          .eq('tenant_id', tenantId)
          .in('id', candidateProductIds),
        this.db.from('catalog_categories').select('id,active').eq('tenant_id', tenantId),
        this.db
          .from('catalog_variants')
          .select('id,product_id,name,price_cents,active,position')
          .eq('tenant_id', tenantId)
          .eq('active', true)
          .in('product_id', candidateProductIds),
        this.db
          .from('catalog_store_variants')
          .select('product_id,variant_id,available,price_override_cents')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('available', true)
          .in('product_id', candidateProductIds),
        this.db.rpc('combo_storefront_summary', { p_tenant_id: tenantId, p_store_id: storeId }),
        this.db
          .from('catalog_product_groups')
          .select('product_id,group_id')
          .eq('tenant_id', tenantId)
          .in('product_id', candidateProductIds),
        this.labelsService
          ? this.labelsService.getLabelsByProducts(tenantId, candidateProductIds, true)
          : Promise.resolve(new Map<string, ProductLabelView[]>()),
      ]);

    if (
      prodsRes.error ||
      catsRes.error ||
      variantsRes.error ||
      storeVarsRes.error ||
      comboSummaryRes.error ||
      prodGroupsRes.error
    ) {
      throw new InternalServerErrorException('Não foi possível resolver os itens recomendados.');
    }

    const activeCatSet = new Set(((catsRes.data ?? []) as any[]).filter((c) => c.active).map((c) => String(c.id)));
    const prodMap = new Map<string, any>(((prodsRes.data ?? []) as any[]).map((p) => [String(p.id), p]));
    const comboSummaryMap = new Map<string, any>(
      ((comboSummaryRes.data as any[]) ?? []).map((s) => [String(s.productId), s]),
    );

    const availMap = new Map<string, number | null>();
    for (const sv of (storeVarsRes.data ?? []) as any[]) {
      availMap.set(String(sv.variant_id), sv.price_override_cents != null ? Number(sv.price_override_cents) : null);
    }

    const variantsByProduct = new Map<string, any[]>();
    for (const v of (variantsRes.data ?? []) as any[]) {
      if (!availMap.has(String(v.id))) continue;
      const list = variantsByProduct.get(String(v.product_id)) ?? [];
      list.push(v);
      variantsByProduct.set(String(v.product_id), list);
    }

    const groupLinksByProduct = new Map<string, string[]>();
    const allGroupIds = new Set<string>();
    for (const link of (prodGroupsRes.data ?? []) as any[]) {
      const pid = String(link.product_id);
      const gid = String(link.group_id);
      allGroupIds.add(gid);
      const list = groupLinksByProduct.get(pid) ?? [];
      list.push(gid);
      groupLinksByProduct.set(pid, list);
    }

    const [modGroupsRes, modOptsRes] =
      allGroupIds.size > 0
        ? await Promise.all([
            this.db
              .from('catalog_modifier_groups')
              .select('id,min_quantity,max_quantity,active')
              .eq('tenant_id', tenantId)
              .eq('active', true)
              .in('id', [...allGroupIds]),
            this.db
              .from('catalog_modifier_options')
              .select('id,group_id,active')
              .eq('tenant_id', tenantId)
              .eq('active', true)
              .in('group_id', [...allGroupIds]),
          ])
        : [{ data: [], error: null }, { data: [], error: null }];

    if (modGroupsRes.error || modOptsRes.error) {
      throw new InternalServerErrorException('Não foi possível verificar complementos recomendados.');
    }

    const activeModGroupMap = new Map<string, any>(((modGroupsRes.data ?? []) as any[]).map((g) => [String(g.id), g]));
    const activeOptionsByGroup = new Map<string, Set<string>>();
    for (const opt of (modOptsRes.data ?? []) as any[]) {
      const gid = String(opt.group_id);
      const set = activeOptionsByGroup.get(gid) ?? new Set<string>();
      set.add(String(opt.id));
      activeOptionsByGroup.set(gid, set);
    }

    const selectedOptSet = new Set(input.selectedModifierOptionIds ?? []);
    const pizzaSummaryMap=new Map((await this.pizzas?.publicMenu(tenantId,storeId)??[]).map((p)=>[p.id,p]));
    const resolved: Array<ConversionRecommendationItem & { _imagePath: string | null }> = [];

    for (const draft of drafts) {
      const prod = prodMap.get(draft.productId);
      if (!prod || !activeCatSet.has(String(prod.category_id))) continue;
      if(prod.product_kind==='pizza'){
        const pizza=pizzaSummaryMap.get(draft.productId);if(!pizza?.variantId)continue;
        resolved.push({sourceKind:draft.sourceKind,ruleId:draft.ruleId,kind:draft.kind,placement:input.placement,actionMode:draft.actionMode,headline:draft.headline,
          productId:pizza.id,productKind:'pizza',name:pizza.name,description:pizza.description,categoryId:pizza.categoryId,variantId:pizza.variantId,variantName:'Pizza',
          priceCents:pizza.minPriceCents,originalPriceCents:null,savingsCents:0,requiresConfiguration:true,
          modifierCompatibility:{status:draft.actionMode==='replace'?'requires_reconfig':'not_applicable',preservedOptionIds:[],droppedOptionIds:[...selectedOptSet],requiresConfirmation:!!selectedOptSet.size},
          coPurchaseOrdersCount:draft.coPurchaseOrdersCount,imageUrl:null,labels:labelsByProduct.get(pizza.id)??[],_imagePath:prod.image_path??null});
        continue;
      }

      if (prod.product_kind === 'combo') {
        const summary = comboSummaryMap.get(draft.productId);
        if (!summary) continue;
        const priceCents = Number(summary.minPriceCents);
        const savingsCents = Number(summary.savingsCents ?? 0);
        const originalPriceCents = savingsCents > 0 ? Number(summary.referenceCents) : null;
        const compatibility: ModifierCompatibilityInfo =
          draft.actionMode === 'replace'
            ? {
                status: 'requires_reconfig',
                preservedOptionIds: [],
                droppedOptionIds: [...selectedOptSet],
                requiresConfirmation: selectedOptSet.size > 0,
              }
            : {
                status: 'not_applicable',
                preservedOptionIds: [],
                droppedOptionIds: [],
                requiresConfirmation: false,
              };

        resolved.push({
          sourceKind: draft.sourceKind,
          ruleId: draft.ruleId,
          kind: draft.kind,
          placement: input.placement,
          actionMode: draft.actionMode,
          headline: draft.headline,
          productId: String(prod.id),
          productKind: 'combo',
          name: String(prod.name),
          description: prod.description ?? null,
          categoryId: String(prod.category_id),
          variantId: String(summary.variantId),
          variantName: 'Combo',
          priceCents,
          originalPriceCents,
          savingsCents,
          requiresConfiguration: true,
          modifierCompatibility: compatibility,
          coPurchaseOrdersCount: draft.coPurchaseOrdersCount,
          imageUrl: null,
          labels: labelsByProduct.get(String(prod.id)) ?? [],
          _imagePath: prod.image_path ?? null,
        });
        continue;
      }

      if (prod.status !== 'active') continue;
      const availVars = variantsByProduct.get(draft.productId) ?? [];
      if (!availVars.length) continue;

      let chosenVariant: any = null;
      if (draft.targetVariantId) {
        chosenVariant = availVars.find((v) => String(v.id) === draft.targetVariantId) ?? null;
      } else {
        const sorted = [...availVars].sort((a, b) => {
          const pa = availMap.get(String(a.id)) ?? Number(a.price_cents);
          const pb = availMap.get(String(b.id)) ?? Number(b.price_cents);
          return pa - pb || Number(a.position ?? 0) - Number(b.position ?? 0);
        });
        chosenVariant = sorted[0] ?? null;
      }
      if (!chosenVariant) continue;

      const override = availMap.get(String(chosenVariant.id)) ?? null;
      const baseCents = Number(chosenVariant.price_cents);
      const effectiveCents = override ?? baseCents;
      const hasDiscount = override !== null && override < baseCents;

      const targetGroupIds = (groupLinksByProduct.get(draft.productId) ?? []).filter((gid) => activeModGroupMap.has(gid));
      const targetOptionIds = new Set<string>();
      for (const gid of targetGroupIds) {
        for (const oid of activeOptionsByGroup.get(gid) ?? []) targetOptionIds.add(oid);
      }
      const mandatoryGroups = targetGroupIds
        .map((gid) => activeModGroupMap.get(gid))
        .filter((g) => Number(g.min_quantity ?? 0) > 0);

      let modifierCompatibility: ModifierCompatibilityInfo = {
        status: 'not_applicable',
        preservedOptionIds: [],
        droppedOptionIds: [],
        requiresConfirmation: false,
      };
      let requiresConfiguration = mandatoryGroups.length > 0;

      if (draft.actionMode === 'replace') {
        const selected = [...selectedOptSet];
        const preservedOptionIds = draft.preserveModifiers ? selected.filter((id) => targetOptionIds.has(id)) : [];
        const droppedOptionIds = selected.filter((id) => !preservedOptionIds.includes(id));

        const preservedSet = new Set(preservedOptionIds);
        const unsatisfiedMandatory = mandatoryGroups.some((g) => {
          const groupOpts = activeOptionsByGroup.get(String(g.id)) ?? new Set<string>();
          let matched = 0;
          for (const oid of preservedSet) if (groupOpts.has(oid)) matched += 1;
          return matched < Number(g.min_quantity ?? 0);
        });

        requiresConfiguration = unsatisfiedMandatory;
        if (droppedOptionIds.length === 0 && !unsatisfiedMandatory) {
          modifierCompatibility = {
            status: 'preserved',
            preservedOptionIds,
            droppedOptionIds: [],
            requiresConfirmation: false,
          };
        } else {
          modifierCompatibility = {
            status: unsatisfiedMandatory && preservedOptionIds.length === 0 ? 'requires_reconfig' : 'partial_loss',
            preservedOptionIds,
            droppedOptionIds,
            requiresConfirmation: true,
          };
        }
      }

      resolved.push({
        sourceKind: draft.sourceKind,
        ruleId: draft.ruleId,
        kind: draft.kind,
        placement: input.placement,
        actionMode: draft.actionMode,
        headline: draft.headline,
        productId: String(prod.id),
        productKind: 'simple',
        name: String(prod.name),
        description: prod.description ?? null,
        categoryId: String(prod.category_id),
        variantId: String(chosenVariant.id),
        variantName: String(chosenVariant.name),
        priceCents: effectiveCents,
        originalPriceCents: hasDiscount ? baseCents : null,
        savingsCents: hasDiscount ? Math.max(0, baseCents - effectiveCents) : 0,
        requiresConfiguration,
        modifierCompatibility,
        coPurchaseOrdersCount: draft.coPurchaseOrdersCount,
        imageUrl: null,
        labels: labelsByProduct.get(String(prod.id)) ?? [],
        _imagePath: prod.image_path ?? null,
      });
    }

    const imagePaths = resolved
      .filter((r) => r._imagePath && r._imagePath.startsWith(`${tenantId}/${r.productId}/`))
      .map((r) => r._imagePath as string);
    const signed = new Map<string, string>();
    if (imagePaths.length) {
      const batch = await this.db.storage.from('catalog-images').createSignedUrls([...new Set(imagePaths)], 600);
      if (!batch.error) {
        for (const entry of batch.data ?? []) {
          if (!entry.error && entry.path && entry.signedUrl) signed.set(entry.path, entry.signedUrl);
        }
      }
    }

    return resolved.map(({ _imagePath, ...item }) => ({
      ...item,
      imageUrl: _imagePath ? signed.get(_imagePath) ?? null : null,
    }));
  }

  private async buildCartIncentives(
    tenantId: string,
    storeId: string,
    input: PublicRecommendationsRequest,
  ): Promise<CartConversionIncentive[]> {
    const incentives: CartConversionIncentive[] = [];
    const subtotal = input.cartSubtotalCents;

    const [cashbackRes, couponRes, zoneRes] = await Promise.all([
      this.db
        .from('cashback_settings')
        .select('enabled,percent_bps,min_order_cents')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .maybeSingle(),
      input.couponCode
        ? this.db
            .from('coupons')
            .select('code,min_order_cents,starts_at,expires_at,active')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .eq('code', input.couponCode.trim().toUpperCase())
            .eq('active', true)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      input.fulfillmentType === 'delivery' && input.deliveryZoneId
        ? this.db
            .from('delivery_zones')
            .select('id,name,fee_cents,active')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .eq('id', input.deliveryZoneId)
            .eq('active', true)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);

    const cb = cashbackRes.data as any;
    if (!cashbackRes.error && cb?.enabled && Number(cb.percent_bps ?? 0) > 0 && Number(cb.min_order_cents ?? 0) > 0) {
      const threshold = Number(cb.min_order_cents);
      const missing = Math.max(0, threshold - subtotal);
      const pct = (Number(cb.percent_bps) / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
      incentives.push({
        kind: 'cashback_min_order',
        title: missing === 0 ? `Cashback de ${pct}% liberado` : `Faltam ${formatCentsBrl(missing)} para ganhar ${pct}% de cashback`,
        description: `Pedido mínimo de ${formatCentsBrl(threshold)} para receber cashback nesta unidade.`,
        thresholdCents: threshold,
        currentCents: subtotal,
        missingCents: missing,
        achieved: missing === 0,
      });
    }

    const cp = couponRes.data as any;
    if (!couponRes.error && cp && Number(cp.min_order_cents ?? 0) > 0) {
      const nowMs = Date.now();
      const started = !cp.starts_at || new Date(cp.starts_at).getTime() <= nowMs;
      const notExpired = !cp.expires_at || new Date(cp.expires_at).getTime() > nowMs;
      if (started && notExpired) {
        const threshold = Number(cp.min_order_cents);
        const missing = Math.max(0, threshold - subtotal);
        incentives.push({
          kind: 'coupon_min_order',
          title:
            missing === 0
              ? `Valor mínimo do cupom ${cp.code} atingido`
              : `Faltam ${formatCentsBrl(missing)} para usar o cupom ${cp.code}`,
          description: `O cupom ${cp.code} exige pedido mínimo de ${formatCentsBrl(threshold)}.`,
          thresholdCents: threshold,
          currentCents: subtotal,
          missingCents: missing,
          achieved: missing === 0,
        });
      }
    }

    const zone = zoneRes.data as any;
    if (!zoneRes.error && zone && Number(zone.fee_cents) === 0) {
      incentives.push({
        kind: 'free_delivery_zone',
        title: `Entrega gratuita para ${zone.name}`,
        description: 'Esta região possui taxa de entrega R$ 0,00 configurada pela loja.',
        thresholdCents: null,
        currentCents: subtotal,
        missingCents: 0,
        achieved: true,
      });
    }

    return incentives;
  }

  async ingestPublicEvents(tenantSlug: string, storeSlug: string, batch: PublicConversionEventsBatch) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);

    const ruleIds = [...new Set(batch.events.map((e) => e.ruleId).filter((id): id is string => Boolean(id)))];
    const showcaseIds = [...new Set(batch.events.map((e) => e.showcaseId).filter((id): id is string => Boolean(id)))];
    const productIds = [...new Set(batch.events.map((e) => e.productId).filter((id): id is string => Boolean(id)))];
    const variantIds = [...new Set(batch.events.map((e) => e.variantId).filter((id): id is string => Boolean(id)))];

    const [validRules, validRuleStores, validShowcases, validShowcaseStores, validProducts, validVariants, validStoreVariants] =
      await Promise.all([
        ruleIds.length
          ? this.db
              .from('conversion_rules')
              .select('id,status,placement,target_product_id,target_variant_id')
              .eq('tenant_id', tenant.id)
              .in('id', ruleIds)
          : Promise.resolve({ data: [], error: null }),
        ruleIds.length
          ? this.db
              .from('conversion_rule_stores')
              .select('rule_id')
              .eq('tenant_id', tenant.id)
              .eq('store_id', store.id)
              .in('rule_id', ruleIds)
          : Promise.resolve({ data: [], error: null }),
        showcaseIds.length
          ? this.db.from('catalog_showcases').select('id,status').eq('tenant_id', tenant.id).in('id', showcaseIds)
          : Promise.resolve({ data: [], error: null }),
        showcaseIds.length
          ? this.db
              .from('catalog_showcase_stores')
              .select('showcase_id')
              .eq('tenant_id', tenant.id)
              .eq('store_id', store.id)
              .in('showcase_id', showcaseIds)
          : Promise.resolve({ data: [], error: null }),
        productIds.length
          ? this.db
              .from('catalog_products')
              .select('id,product_kind,status')
              .eq('tenant_id', tenant.id)
              .in('id', productIds)
          : Promise.resolve({ data: [], error: null }),
        variantIds.length
          ? this.db
              .from('catalog_variants')
              .select('id,product_id,active')
              .eq('tenant_id', tenant.id)
              .in('id', variantIds)
          : Promise.resolve({ data: [], error: null }),
        variantIds.length
          ? this.db
              .from('catalog_store_variants')
              .select('variant_id,available')
              .eq('tenant_id', tenant.id)
              .eq('store_id', store.id)
              .in('variant_id', variantIds)
          : Promise.resolve({ data: [], error: null }),
      ]);

    const ruleStoreSet = new Set(((validRuleStores.data ?? []) as any[]).map((r) => String(r.rule_id)));
    const ruleMap = new Map<string, any>(
      ((validRules.data ?? []) as any[])
        .filter((r) => ruleStoreSet.has(String(r.id)))
        .map((r) => [String(r.id), r]),
    );
    const showcaseStoreSet = new Set(((validShowcaseStores.data ?? []) as any[]).map((s) => String(s.showcase_id)));
    const showcaseMap = new Map<string, any>(
      ((validShowcases.data ?? []) as any[])
        .filter((s) => showcaseStoreSet.has(String(s.id)))
        .map((s) => [String(s.id), s]),
    );
    const productMap = new Map<string, any>(((validProducts.data ?? []) as any[]).map((p) => [String(p.id), p]));
    const variantMap = new Map<string, any>(((validVariants.data ?? []) as any[]).map((v) => [String(v.id), v]));
    const storeVarAvail = new Map<string, boolean>(
      ((validStoreVariants.data ?? []) as any[]).map((sv) => [String(sv.variant_id), Boolean(sv.available)]),
    );

    const rows = [];
    for (const ev of batch.events) {
      if (ev.productId) {
        const prod = productMap.get(ev.productId);
        if (!prod) {
          throw new BadRequestException('Produto do evento não pertence ao catálogo desta loja.');
        }
        if (ev.itemKind && prod.product_kind !== ev.itemKind) {
          throw new BadRequestException('Tipo de item incompatível com o produto informado.');
        }
      }
      if (ev.variantId) {
        const variant = variantMap.get(ev.variantId);
        if (!variant || (ev.productId && String(variant.product_id) !== ev.productId) || !variant.active) {
          throw new BadRequestException('Variante inválida para o produto informado.');
        }
        if (storeVarAvail.get(ev.variantId) !== true && !(ev.productId&&productMap.get(ev.productId)?.product_kind==='pizza')) {
          throw new BadRequestException('Variante indisponível nesta unidade.');
        }
      }

      const isRecEvent =
        ev.eventType === 'recommendation_impression' ||
        ev.eventType === 'recommendation_click' ||
        ev.eventType === 'recommendation_config_start' ||
        ev.eventType === 'recommendation_accept';

      if (isRecEvent) {
        if (!ev.placement || !['product_detail', 'post_add', 'cart'].includes(ev.placement)) {
          throw new BadRequestException('Posicionamento inválido para evento de recomendação.');
        }
        if (!ev.sourceKind || !['manual_rule', 'co_purchase'].includes(ev.sourceKind)) {
          throw new BadRequestException('Origem inválida para evento de recomendação.');
        }
        if (!ev.productId) {
          throw new BadRequestException('Produto obrigatório em evento de recomendação.');
        }
        if (ev.sourceKind === 'manual_rule') {
          if (!ev.ruleId) {
            throw new BadRequestException('Regra obrigatória para recomendação manual.');
          }
          const rule = ruleMap.get(ev.ruleId);
          if (!rule || rule.status !== 'active') {
            throw new BadRequestException('Regra de conversão inválida ou inativa nesta unidade.');
          }
          if (String(rule.placement) !== ev.placement) {
            throw new BadRequestException('Posicionamento incompatível com a regra de conversão.');
          }
          if (String(rule.target_product_id) !== ev.productId) {
            throw new BadRequestException('Produto alvo incompatível com a regra de conversão.');
          }
          if (rule.target_variant_id && ev.variantId && String(rule.target_variant_id) !== ev.variantId) {
            throw new BadRequestException('Variante alvo incompatível com a regra de conversão.');
          }
        } else if (ev.ruleId) {
          throw new BadRequestException('Recomendação por co-compra não aceita identificador de regra.');
        }
      } else if (ev.eventType === 'showcase_view') {
        if (!ev.showcaseId) {
          throw new BadRequestException('Vitrine obrigatória em visualização de vitrine.');
        }
        const sc = showcaseMap.get(ev.showcaseId);
        if (!sc || sc.status !== 'active') {
          throw new BadRequestException('Vitrine inválida ou indisponível nesta unidade.');
        }
      }

      rows.push({
        tenant_id: tenant.id,
        store_id: store.id,
        session_hash: ev.sessionHash,
        attribution_token: ev.attributionToken ?? null,
        event_key: ev.eventKey,
        event_type: ev.eventType,
        placement: ev.placement ?? null,
        source_kind: ev.sourceKind ?? null,
        rule_id: ev.ruleId ?? null,
        showcase_id: ev.showcaseId ?? null,
        product_id: ev.productId ?? null,
        variant_id: ev.variantId ?? null,
        item_kind: ev.itemKind ?? null,
      });
    }

    const { error } = await this.db.from('conversion_events').upsert(rows, {
      onConflict: 'tenant_id,store_id,session_hash,event_key',
      ignoreDuplicates: true,
    });
    if (error) {
      throw new InternalServerErrorException('Não foi possível registrar os eventos de conversão.');
    }
    return { accepted: rows.length };
  }

  async recordOrderAttributionSafe(
    tenantId: string,
    storeId: string,
    orderId: string,
    sessionHash?: string,
    attributionToken?: string,
    acceptedItems?: unknown[],
  ): Promise<void> {
    const cleanSession = sessionHash && HEX_TOKEN_RE.test(sessionHash) ? sessionHash : null;
    const cleanToken = attributionToken && HEX_TOKEN_RE.test(attributionToken) ? attributionToken : null;
    if (!cleanSession && !cleanToken) return;
    const rpcArgs = {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_session_hash: cleanSession,
      p_attribution_token: cleanToken,
      p_accepted_items: Array.isArray(acceptedItems) ? acceptedItems : [],
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { error } = await this.db.rpc('record_order_conversion_attribution', rpcArgs);
        if (!error) return;
        const safeCode = String(error.code ?? 'unknown').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32);
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 120));
          continue;
        }
        this.logger.warn(`conversion attribution skipped order=${orderId} code=${safeCode}`);
        return;
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 120));
          continue;
        }
        this.logger.warn(`conversion attribution exception order=${orderId}`);
      }
    }
  }
}

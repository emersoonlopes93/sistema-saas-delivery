import { Injectable, InternalServerErrorException } from '@nestjs/common';
import type { PricingCostReferenceMode } from '@saas/contracts';
import { getInventoryUnitFactorMilli, getInventoryUnitFamily } from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

export interface ResolvedCostComponent {
  ingredientId: string;
  ingredientName: string;
  itemKind: string;
  unit: string;
  quantityMilli: number;
  unitCostCents: number | null;
  totalCostCents: number | null;
  costCoverage: 'complete' | 'partial' | 'unavailable';
  referenceSource: 'store_average_cost' | 'latest_purchase_replacement' | 'unavailable';
  referenceDate: string | null;
}

export interface ResolvedProductCost {
  directCostCents: number | null;
  costCoverage: 'complete' | 'partial' | 'unavailable';
  missingRecipe: boolean;
  hasPackagingInRecipe: boolean;
  referenceMode: PricingCostReferenceMode;
  referenceDate: string | null;
  referenceSourceLabel: string;
  components: ResolvedCostComponent[];
  configurableWarning: string | null;
  costRangeCents: { minCents: number; maxCents: number; exactBounds: boolean } | null;
}

export interface StoreCostContext {
  tenantId: string;
  storeId: string;
  ingredientsById: Map<string, { id: string; name: string; unit: string; itemKind: string; active: boolean }>;
  balancesByIngredient: Map<
    string,
    {
      currentQtyMilli: number;
      knownCostQtyMilli: number;
      knownValueCents: number;
      valuationUpdatedAt: string | null;
    }
  >;
  latestPurchaseByIngredient: Map<
    string,
    { unitCostCents: number; referenceUnit?: string; purchaseDate: string; createdAt?: string }
  >;
  variantRecipes: Map<string, Array<{ ingredientId: string; quantityMilli: number }>>;
  modifierRecipes: Map<string, Array<{ ingredientId: string; quantityMilli: number }>>;
}

@Injectable()
export class PricingCostEngineService {
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async fetchAllPages<T>(
    label: string,
    fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
    pageSize = 1000,
    maxPages = 50,
  ): Promise<T[]> {
    const out: T[] = [];
    for (let page = 0; page < maxPages; page += 1) {
      const from = page * pageSize;
      const to = from + pageSize - 1;
      const { data, error } = await fetchPage(from, to);
      if (error) {
        throw new InternalServerErrorException(
          `Falha ao carregar ${label} do motor de custos (${error.message ?? 'erro_consulta'}).`,
        );
      }
      const rows = data ?? [];
      out.push(...rows);
      if (rows.length < pageSize) break;
    }
    return out;
  }

  /** Carrega todo o contexto de custo da loja em lote (paginado, sem N+1 e usando o motor SQL autoritativo). */
  async loadStoreCostContext(tenantId: string, storeId: string): Promise<StoreCostContext> {
    const [ingRows, balRows, recipeRows, expandedRows, purchaseItemRows] = await Promise.all([
      this.fetchAllPages<any>('insumos', (from, to) =>
        this.db
          .from('inventory_ingredients')
          .select('id, name, unit, item_kind, active')
          .eq('tenant_id', tenantId)
          .order('id', { ascending: true })
          .range(from, to),
      ),
      this.fetchAllPages<any>('saldos da loja', (from, to) =>
        this.db
          .from('inventory_store_balances')
          .select('ingredient_id, current_qty_milli, known_cost_qty_milli, known_value_cents, valuation_updated_at')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .order('ingredient_id', { ascending: true })
          .range(from, to),
      ),
      this.fetchAllPages<any>('fichas técnicas', (from, to) =>
        this.db
          .from('inventory_recipes')
          .select('id, target_type, variant_id, modifier_option_id')
          .eq('tenant_id', tenantId)
          .order('id', { ascending: true })
          .range(from, to),
      ),
      this.fetchAllPages<any>('itens expandidos de receitas', (from, to) =>
        this.db
          .rpc('inventory_expanded_recipe_items', {
            p_tenant: tenantId,
            p_store: storeId,
          })
          .order('recipe_id', { ascending: true })
          .order('ingredient_id', { ascending: true })
          .range(from, to),
      ),
      this.fetchAllPages<any>('histórico de compras confirmadas', (from, to) =>
        this.db
          .from('inventory_purchase_items')
          .select(
            'id, ingredient_id, reference_unit, base_qty_milli, effective_unit_cost_cents, created_at, inventory_purchases!inner(purchase_date, status, confirmed_at)',
          )
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('inventory_purchases.status', 'confirmed')
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      ),
    ]);

    const ingredientsById = new Map<
      string,
      { id: string; name: string; unit: string; itemKind: string; active: boolean }
    >();
    for (const row of ingRows) {
      ingredientsById.set(String(row.id), {
        id: String(row.id),
        name: String(row.name),
        unit: String(row.unit),
        itemKind: String(row.item_kind ?? 'raw'),
        active: row.active !== false,
      });
    }

    const balancesByIngredient = new Map<
      string,
      {
        currentQtyMilli: number;
        knownCostQtyMilli: number;
        knownValueCents: number;
        valuationUpdatedAt: string | null;
      }
    >();
    for (const row of balRows) {
      balancesByIngredient.set(String(row.ingredient_id), {
        currentQtyMilli: Number(row.current_qty_milli ?? 0),
        knownCostQtyMilli: Number(row.known_cost_qty_milli ?? 0),
        knownValueCents: Number(row.known_value_cents ?? 0),
        valuationUpdatedAt: row.valuation_updated_at ? String(row.valuation_updated_at) : null,
      });
    }

    const latestPurchaseByIngredient = new Map<
      string,
      { unitCostCents: number; referenceUnit?: string; purchaseDate: string; createdAt?: string }
    >();
    for (const row of purchaseItemRows) {
      const ingId = String(row.ingredient_id);
      const ing = ingredientsById.get(ingId);
      const pur = Array.isArray(row.inventory_purchases)
        ? row.inventory_purchases[0]
        : row.inventory_purchases;
      const pDate = String(pur?.purchase_date ?? '');
      const createdAt = String(row.created_at ?? '');
      const refUnit = row.reference_unit ? String(row.reference_unit) : ing?.unit;
      // Não reinterpreta compra histórica cuja unidade de referência pertence a outra família
      if (ing && refUnit && getInventoryUnitFamily(refUnit as any) !== getInventoryUnitFamily(ing.unit as any)) {
        continue;
      }
      if (Number(row.base_qty_milli ?? 0) <= 0) continue;

      const prev = latestPurchaseByIngredient.get(ingId);
      const isNewer =
        !prev ||
        pDate > prev.purchaseDate ||
        (pDate === prev.purchaseDate && createdAt > (prev.createdAt ?? ''));
      if (isNewer) {
        latestPurchaseByIngredient.set(ingId, {
          unitCostCents: Number(row.effective_unit_cost_cents ?? 0),
          referenceUnit: refUnit,
          purchaseDate: pDate,
          createdAt,
        });
      }
    }

    // Reutiliza exclusivamente inventory_expanded_recipe_items(p_tenant, p_store),
    // que já normaliza unidades e expande preparos virtuais mantendo preparos físicos no saldo da loja.
    const itemsByRecipe = new Map<string, Array<{ ingredientId: string; quantityMilli: number }>>();
    for (const row of expandedRows) {
      const rid = String(row.recipe_id);
      const qtyMilli = Number(row.quantity_milli ?? 0);
      if (qtyMilli <= 0) continue;
      const list = itemsByRecipe.get(rid) ?? [];
      list.push({ ingredientId: String(row.ingredient_id), quantityMilli: qtyMilli });
      itemsByRecipe.set(rid, list);
    }

    const variantRecipes = new Map<string, Array<{ ingredientId: string; quantityMilli: number }>>();
    const modifierRecipes = new Map<string, Array<{ ingredientId: string; quantityMilli: number }>>();
    for (const rec of recipeRows) {
      const lines = itemsByRecipe.get(String(rec.id)) ?? [];
      if (lines.length === 0) continue;
      if (rec.target_type === 'variant' && rec.variant_id) {
        variantRecipes.set(String(rec.variant_id), lines);
      } else if (rec.target_type === 'modifier_option' && rec.modifier_option_id) {
        modifierRecipes.set(String(rec.modifier_option_id), lines);
      }
    }

    return {
      tenantId,
      storeId,
      ingredientsById,
      balancesByIngredient,
      latestPurchaseByIngredient,
      variantRecipes,
      modifierRecipes,
    };
  }

  /**
   * Resolve custo de uma lista consolidada de ingredientes (soma física antes de arredondar).
   * Nunca converte custo desconhecido em zero.
   */
  resolveIngredientLinesCost(
    ctx: StoreCostContext,
    lines: Array<{ ingredientId: string; quantityMilli: number }>,
    mode: PricingCostReferenceMode,
  ): Omit<ResolvedProductCost, 'missingRecipe' | 'configurableWarning' | 'costRangeCents'> {
    const merged = new Map<string, number>();
    for (const l of lines) {
      if (l.quantityMilli <= 0) continue;
      merged.set(l.ingredientId, (merged.get(l.ingredientId) ?? 0) + l.quantityMilli);
    }

    const components: ResolvedCostComponent[] = [];
    let totalExactCents = 0;
    let hasKnown = false;
    let hasUnknownOrPartial = false;
    let hasPackagingInRecipe = false;
    let latestDate: string | null = null;

    for (const [ingredientId, quantityMilli] of merged.entries()) {
      const ing = ctx.ingredientsById.get(ingredientId);
      const unit = ing?.unit ?? 'unit';
      const factor = getInventoryUnitFactorMilli(unit as any) || 1000;
      if (ing?.itemKind === 'packaging') {
        hasPackagingInRecipe = true;
      }

      let unitCostCents: number | null = null;
      let totalCostCents: number | null = null;
      let coverage: 'complete' | 'partial' | 'unavailable' = 'unavailable';
      let refSource: 'store_average_cost' | 'latest_purchase_replacement' | 'unavailable' = 'unavailable';
      let refDate: string | null = null;

      if (mode === 'latest_purchase_replacement') {
        const latestPur = ctx.latestPurchaseByIngredient.get(ingredientId);
        const purUnit = latestPur?.referenceUnit ?? unit;
        if (latestPur && getInventoryUnitFamily(purUnit as any) === getInventoryUnitFamily(unit as any)) {
          const purFactor = getInventoryUnitFactorMilli(purUnit as any) || 1000;
          unitCostCents = latestPur.unitCostCents;
          const exactCost = (quantityMilli * unitCostCents) / purFactor;
          totalCostCents = Math.round(exactCost);
          coverage = 'complete';
          refSource = 'latest_purchase_replacement';
          refDate = latestPur.purchaseDate || null;
          totalExactCents += exactCost;
          hasKnown = true;
        }
      }

      if (coverage === 'unavailable') {
        const bal = ctx.balancesByIngredient.get(ingredientId);
        if (bal && bal.currentQtyMilli > 0 && bal.knownCostQtyMilli > 0) {
          const avgPerUnit = (bal.knownValueCents * factor) / bal.knownCostQtyMilli;
          unitCostCents = Number(avgPerUnit.toFixed(6));
          if (bal.knownCostQtyMilli >= bal.currentQtyMilli) {
            const exactCost = (quantityMilli * bal.knownValueCents) / bal.currentQtyMilli;
            totalCostCents = Math.round(exactCost);
            coverage = 'complete';
            totalExactCents += exactCost;
            hasKnown = true;
          } else {
            // Valorização parcial na loja: não declarar completo
            coverage = 'partial';
            totalCostCents = null;
            hasUnknownOrPartial = true;
          }
          refSource = 'store_average_cost';
          refDate = bal.valuationUpdatedAt;
        } else {
          hasUnknownOrPartial = true;
        }
      }

      if (refDate && (!latestDate || refDate > latestDate)) {
        latestDate = refDate;
      }

      components.push({
        ingredientId,
        ingredientName: ing?.name ?? 'Insumo',
        itemKind: ing?.itemKind ?? 'raw',
        unit,
        quantityMilli,
        unitCostCents,
        totalCostCents,
        costCoverage: coverage,
        referenceSource: refSource,
        referenceDate: refDate,
      });
    }

    const costCoverage: 'complete' | 'partial' | 'unavailable' =
      components.length === 0
        ? 'unavailable'
        : !hasUnknownOrPartial
          ? 'complete'
          : hasKnown
            ? 'partial'
            : 'unavailable';

    return {
      directCostCents: costCoverage === 'complete' ? Math.round(totalExactCents) : null,
      costCoverage,
      hasPackagingInRecipe,
      referenceMode: mode,
      referenceDate: latestDate,
      referenceSourceLabel:
        mode === 'latest_purchase_replacement'
          ? 'Custo de reposição (última compra confirmada na loja, fallback custo médio)'
          : 'Custo médio atual do estoque da loja',
      components,
    };
  }

  /** Resolve custo de variante simples + complementos selecionados (inclusive gratuitos). */
  resolveSimpleVariantCost(
    ctx: StoreCostContext,
    variantId: string,
    selectedModifierOptionIds: string[],
    mode: PricingCostReferenceMode,
    manualDirectCostCents?: number | null,
  ): ResolvedProductCost {
    if (mode === 'manual_simulation' && manualDirectCostCents !== undefined && manualDirectCostCents !== null) {
      return {
        directCostCents: Math.max(0, Math.round(manualDirectCostCents)),
        costCoverage: 'complete',
        missingRecipe: false,
        hasPackagingInRecipe: false,
        referenceMode: 'manual_simulation',
        referenceDate: new Date().toISOString().slice(0, 10),
        referenceSourceLabel: 'Custo manual informado para simulação hipotética',
        components: [],
        configurableWarning: null,
        costRangeCents: null,
      };
    }

    const baseLines = ctx.variantRecipes.get(variantId) ?? [];
    const allLines = [...baseLines];
    let missingModifierRecipe = false;

    for (const optId of selectedModifierOptionIds) {
      const optLines = ctx.modifierRecipes.get(optId);
      if (!optLines || optLines.length === 0) {
        missingModifierRecipe = true;
      } else {
        allLines.push(...optLines);
      }
    }

    if (baseLines.length === 0) {
      return {
        directCostCents: null,
        costCoverage: 'unavailable',
        missingRecipe: true,
        hasPackagingInRecipe: false,
        referenceMode: mode,
        referenceDate: null,
        referenceSourceLabel: 'Ficha técnica ausente para esta variante',
        components: [],
        configurableWarning: null,
        costRangeCents: null,
      };
    }

    const resolved = this.resolveIngredientLinesCost(ctx, allLines, mode);
    if (missingModifierRecipe) {
      return {
        ...resolved,
        directCostCents: null,
        costCoverage: resolved.costCoverage === 'complete' ? 'partial' : resolved.costCoverage,
        missingRecipe: false,
        configurableWarning:
          'Um ou mais complementos selecionados não possuem ficha técnica cadastrada; o custo direto está incompleto.',
        costRangeCents: null,
      };
    }

    return {
      ...resolved,
      missingRecipe: false,
      configurableWarning: null,
      costRangeCents: null,
    };
  }
}


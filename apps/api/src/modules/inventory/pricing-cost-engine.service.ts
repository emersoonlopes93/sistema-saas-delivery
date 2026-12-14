import { Injectable } from '@nestjs/common';
import type { PricingCostReferenceMode } from '@saas/contracts';
import { getInventoryUnitFactorMilli } from '@saas/contracts';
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
  latestPurchaseByIngredient: Map<string, { unitCostCents: number; purchaseDate: string }>;
  variantRecipes: Map<string, Array<{ ingredientId: string; quantityMilli: number }>>;
  modifierRecipes: Map<string, Array<{ ingredientId: string; quantityMilli: number }>>;
}

@Injectable()
export class PricingCostEngineService {
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  /** Carrega todo o contexto de custo da loja em lote (evita N+1 por produto/ingrediente). */
  async loadStoreCostContext(tenantId: string, storeId: string): Promise<StoreCostContext> {
    const [
      ingRes,
      balRes,
      recipesRes,
      recipeItemsRes,
      sheetPrepsRes,
      prepsRes,
      prepCompsRes,
      prepModesRes,
      prepStockRes,
      purchaseItemsRes,
    ] = await Promise.all([
      this.db
        .from('inventory_ingredients')
        .select('id, name, unit, item_kind, active')
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_store_balances')
        .select('ingredient_id, current_qty_milli, known_cost_qty_milli, known_value_cents, valuation_updated_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db
        .from('inventory_recipes')
        .select('id, target_type, variant_id, modifier_option_id')
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_recipe_items')
        .select('recipe_id, ingredient_id, quantity_milli, unit')
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_sheet_preparations')
        .select('recipe_id, preparation_id, quantity_milli, unit')
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_preparations')
        .select('id, yield_milli, yield_unit')
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_preparation_components')
        .select('preparation_id, ingredient_id, child_preparation_id, quantity_milli, unit')
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_preparation_store_modes')
        .select('preparation_id, mode')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db
        .from('inventory_preparation_stock_items')
        .select('preparation_id, ingredient_id')
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_purchase_items')
        .select('ingredient_id, effective_unit_cost_cents, inventory_purchases!inner(purchase_date, status)')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('inventory_purchases.status', 'confirmed')
        .order('created_at', { ascending: false })
        .limit(1000),
    ]);

    const ingredientsById = new Map<
      string,
      { id: string; name: string; unit: string; itemKind: string; active: boolean }
    >();
    for (const row of ingRes.data ?? []) {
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
    for (const row of balRes.data ?? []) {
      balancesByIngredient.set(String(row.ingredient_id), {
        currentQtyMilli: Number(row.current_qty_milli ?? 0),
        knownCostQtyMilli: Number(row.known_cost_qty_milli ?? 0),
        knownValueCents: Number(row.known_value_cents ?? 0),
        valuationUpdatedAt: row.valuation_updated_at ? String(row.valuation_updated_at) : null,
      });
    }

    const latestPurchaseByIngredient = new Map<string, { unitCostCents: number; purchaseDate: string }>();
    for (const row of purchaseItemsRes.data ?? []) {
      const ingId = String(row.ingredient_id);
      const pur = Array.isArray(row.inventory_purchases)
        ? row.inventory_purchases[0]
        : row.inventory_purchases;
      const pDate = String(pur?.purchase_date ?? '');
      const prev = latestPurchaseByIngredient.get(ingId);
      if (!prev || pDate > prev.purchaseDate) {
        latestPurchaseByIngredient.set(ingId, {
          unitCostCents: Number(row.effective_unit_cost_cents ?? 0),
          purchaseDate: pDate,
        });
      }
    }

    const toBaseMilli = (qtyMilli: number, unit: string): number => {
      // inventory_recipe_items.quantity_milli em g/ml/unit já está em milli-base (factor 1000),
      // enquanto kg/l precisam multiplicar por 1000 se salvos em milli-kg/milli-l.
      const factor = getInventoryUnitFactorMilli(unit as any) || 1000;
      return Math.round((qtyMilli * factor) / 1000);
    };

    const prepsById = new Map<string, { yieldBaseMilli: number }>();
    for (const p of prepsRes.data ?? []) {
      prepsById.set(String(p.id), {
        yieldBaseMilli: Math.max(1, toBaseMilli(Number(p.yield_milli ?? 0), String(p.yield_unit ?? 'unit'))),
      });
    }
    const prepCompsByParent = new Map<string, Array<{ ingredientId: string | null; childPrepId: string | null; qtyBaseMilli: number }>>();
    for (const c of prepCompsRes.data ?? []) {
      const pid = String(c.preparation_id);
      const list = prepCompsByParent.get(pid) ?? [];
      list.push({
        ingredientId: c.ingredient_id ? String(c.ingredient_id) : null,
        childPrepId: c.child_preparation_id ? String(c.child_preparation_id) : null,
        qtyBaseMilli: toBaseMilli(Number(c.quantity_milli ?? 0), String(c.unit ?? 'unit')),
      });
      prepCompsByParent.set(pid, list);
    }
    const physicalPrepStockByPrep = new Map<string, string>();
    const modeByPrep = new Map<string, string>();
    for (const m of prepModesRes.data ?? []) {
      modeByPrep.set(String(m.preparation_id), String(m.mode));
    }
    for (const s of prepStockRes.data ?? []) {
      if (modeByPrep.get(String(s.preparation_id)) === 'physical' && s.ingredient_id) {
        physicalPrepStockByPrep.set(String(s.preparation_id), String(s.ingredient_id));
      }
    }

    const expandPreparation = (
      prepId: string,
      requestedBaseMilli: number,
      depth = 0,
    ): Array<{ ingredientId: string; quantityMilli: number }> => {
      if (requestedBaseMilli <= 0 || depth > 8) return [];
      const physicalIngId = physicalPrepStockByPrep.get(prepId);
      if (physicalIngId) {
        // Preparo físico nesta loja: usa estoque/custo médio do preparo sem re-explodir matérias-primas
        return [{ ingredientId: physicalIngId, quantityMilli: requestedBaseMilli }];
      }
      const prep = prepsById.get(prepId);
      const comps = prepCompsByParent.get(prepId) ?? [];
      if (!prep || comps.length === 0) return [];
      const out: Array<{ ingredientId: string; quantityMilli: number }> = [];
      for (const comp of comps) {
        const scaled = Math.round((comp.qtyBaseMilli * requestedBaseMilli) / prep.yieldBaseMilli);
        if (scaled <= 0) continue;
        if (comp.ingredientId) {
          out.push({ ingredientId: comp.ingredientId, quantityMilli: scaled });
        } else if (comp.childPrepId) {
          out.push(...expandPreparation(comp.childPrepId, scaled, depth + 1));
        }
      }
      return out;
    };

    const itemsByRecipe = new Map<string, Array<{ ingredientId: string; quantityMilli: number }>>();
    for (const row of recipeItemsRes.data ?? []) {
      const rid = String(row.recipe_id);
      const qtyBase = toBaseMilli(Number(row.quantity_milli ?? 0), String(row.unit ?? 'unit'));
      if (qtyBase <= 0) continue;
      const list = itemsByRecipe.get(rid) ?? [];
      list.push({ ingredientId: String(row.ingredient_id), quantityMilli: qtyBase });
      itemsByRecipe.set(rid, list);
    }
    for (const row of sheetPrepsRes.data ?? []) {
      const rid = String(row.recipe_id);
      const qtyBase = toBaseMilli(Number(row.quantity_milli ?? 0), String(row.unit ?? 'unit'));
      if (qtyBase <= 0) continue;
      const expanded = expandPreparation(String(row.preparation_id), qtyBase);
      if (expanded.length > 0) {
        const list = itemsByRecipe.get(rid) ?? [];
        list.push(...expanded);
        itemsByRecipe.set(rid, list);
      }
    }

    const variantRecipes = new Map<string, Array<{ ingredientId: string; quantityMilli: number }>>();
    const modifierRecipes = new Map<string, Array<{ ingredientId: string; quantityMilli: number }>>();
    for (const rec of recipesRes.data ?? []) {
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
        if (latestPur) {
          unitCostCents = latestPur.unitCostCents;
          totalCostCents = Math.round((quantityMilli * unitCostCents) / factor);
          coverage = 'complete';
          refSource = 'latest_purchase_replacement';
          refDate = latestPur.purchaseDate || null;
        }
      }

      if (coverage === 'unavailable') {
        const bal = ctx.balancesByIngredient.get(ingredientId);
        if (bal && bal.currentQtyMilli > 0 && bal.knownCostQtyMilli > 0) {
          const avgPerUnit = (bal.knownValueCents * factor) / bal.knownCostQtyMilli;
          unitCostCents = Number(avgPerUnit.toFixed(6));
          if (bal.knownCostQtyMilli >= bal.currentQtyMilli) {
            totalCostCents = Math.round((quantityMilli * bal.knownValueCents) / bal.currentQtyMilli);
            coverage = 'complete';
          } else {
            // Valorização parcial na loja: não declarar completo
            coverage = 'partial';
            totalCostCents = null;
          }
          refSource = 'store_average_cost';
          refDate = bal.valuationUpdatedAt;
        }
      }

      if (coverage === 'complete' && totalCostCents !== null) {
        totalExactCents += totalCostCents;
        hasKnown = true;
      } else {
        hasUnknownOrPartial = true;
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
      directCostCents: costCoverage === 'complete' ? totalExactCents : null,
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


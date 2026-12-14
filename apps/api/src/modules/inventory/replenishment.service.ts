import { BadRequestException, Injectable } from '@nestjs/common';
import {
  convertMilliToInventoryUnit,
  getInventoryUnitFactorMilli,
  type InventoryUnit,
  type ReplenishmentItemDto,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

@Injectable()
export class ReplenishmentService {
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  async getSuggestions(tenantId: string, storeId: string) {
    const [
      { data: ingredients, error: ingErr },
      { data: balances, error: balErr },
      { data: presentations, error: presErr },
      { data: prepLinks, error: linkErr },
      { data: prepModes, error: modeErr },
      { data: draftPurchases, error: draftErr },
      { data: confirmedHistory, error: histErr },
    ] = await Promise.all([
      this.db
        .from('inventory_ingredients')
        .select('id, name, internal_code, item_kind, unit, active')
        .eq('tenant_id', tenantId)
        .eq('active', true)
        .order('name', { ascending: true }),
      this.db
        .from('inventory_store_balances')
        .select(
          'ingredient_id, current_qty_milli, min_qty_milli, desired_qty_milli, known_cost_qty_milli, known_value_cents',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db
        .from('inventory_ingredient_presentations')
        .select('id, ingredient_id, name, kind, content_amount, content_unit, base_qty_milli, active')
        .eq('tenant_id', tenantId)
        .eq('active', true)
        .order('base_qty_milli', { ascending: true }),
      this.db
        .from('inventory_preparation_stock_items')
        .select('preparation_id, ingredient_id')
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_preparation_store_modes')
        .select('preparation_id, mode')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db
        .from('inventory_purchases')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('status', 'draft'),
      this.db
        .from('inventory_purchase_items')
        .select(
          'ingredient_id, presentation_id, effective_unit_cost_cents, created_at, inventory_purchases!inner(id, purchase_date, status, supplier_id, supplier_name_snapshot)',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('inventory_purchases.status', 'confirmed')
        .order('created_at', { ascending: false })
        .limit(500),
    ]);

    if (ingErr || balErr || presErr || linkErr || modeErr || draftErr || histErr) {
      throw new BadRequestException('Não foi possível calcular as sugestões de reposição.');
    }

    const draftPurchaseIds = (draftPurchases ?? []).map((d: any) => String(d.id));
    const draftQtyMap = new Map<string, { qtyMilli: number; count: number }>();
    if (draftPurchaseIds.length > 0) {
      const { data: draftItems, error: diErr } = await this.db
        .from('inventory_purchase_items')
        .select('ingredient_id, purchase_id, base_qty_milli')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('purchase_id', draftPurchaseIds);

      if (diErr) {
        throw new BadRequestException('Não foi possível consultar rascunhos de compra.');
      }

      const seenPurchasesByIng = new Map<string, Set<string>>();
      for (const di of draftItems ?? []) {
        const iid = String(di.ingredient_id);
        const curr = draftQtyMap.get(iid) ?? { qtyMilli: 0, count: 0 };
        curr.qtyMilli += Number(di.base_qty_milli ?? 0);
        const pidSet = seenPurchasesByIng.get(iid) ?? new Set<string>();
        pidSet.add(String(di.purchase_id));
        seenPurchasesByIng.set(iid, pidSet);
        curr.count = pidSet.size;
        draftQtyMap.set(iid, curr);
      }
    }

    const balMap = new Map<string, any>();
    for (const b of balances ?? []) {
      balMap.set(String(b.ingredient_id), b);
    }

    const presMap = new Map<string, any[]>();
    for (const p of presentations ?? []) {
      const iid = String(p.ingredient_id);
      const list = presMap.get(iid) ?? [];
      list.push({
        id: String(p.id),
        name: String(p.name),
        kind: String(p.kind),
        contentAmount: Number(p.content_amount),
        contentUnit: p.content_unit as InventoryUnit,
        baseQtyMilli: Number(p.base_qty_milli),
        active: Boolean(p.active),
      });
      presMap.set(iid, list);
    }

    const prepByIngredient = new Map<string, string>();
    for (const l of prepLinks ?? []) {
      prepByIngredient.set(String(l.ingredient_id), String(l.preparation_id));
    }

    const prepModeMap = new Map<string, string>();
    for (const m of prepModes ?? []) {
      prepModeMap.set(String(m.preparation_id), String(m.mode));
    }

    // Última aquisição confirmada por insumo nesta loja
    const lastHistMap = new Map<
      string,
      {
        unitCostCents: number;
        purchaseDate: string;
        supplierId: string | null;
        supplierName: string | null;
        presentationId: string | null;
      }
    >();
    const histRowsSorted = [...(confirmedHistory ?? [])].sort((a: any, b: any) => {
      const pA = Array.isArray(a.inventory_purchases) ? a.inventory_purchases[0] : a.inventory_purchases;
      const pB = Array.isArray(b.inventory_purchases) ? b.inventory_purchases[0] : b.inventory_purchases;
      const da = String(pA?.purchase_date ?? '');
      const db = String(pB?.purchase_date ?? '');
      if (da !== db) return da < db ? 1 : -1;
      return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''));
    });

    for (const row of histRowsSorted) {
      const iid = String(row.ingredient_id);
      if (lastHistMap.has(iid)) continue;
      const pRow: any = Array.isArray(row.inventory_purchases)
        ? row.inventory_purchases[0]
        : row.inventory_purchases;
      lastHistMap.set(iid, {
        unitCostCents: Number(row.effective_unit_cost_cents ?? 0),
        purchaseDate: String(pRow?.purchase_date ?? ''),
        supplierId: pRow?.supplier_id ?? null,
        supplierName: pRow?.supplier_name_snapshot ?? null,
        presentationId: row.presentation_id ?? null,
      });
    }

    const items: ReplenishmentItemDto[] = [];

    for (const ing of ingredients ?? []) {
      const iid = String(ing.id);
      const itemKind = (ing.item_kind ?? 'raw') as 'raw' | 'packaging' | 'prepared';
      const prepId = prepByIngredient.get(iid) ?? null;

      // Preparos virtuais NÃO entram como itens a reabastecer
      if (itemKind === 'prepared' || prepId) {
        const mode = prepId ? (prepModeMap.get(prepId) ?? 'virtual') : 'virtual';
        if (mode !== 'physical') {
          continue;
        }
      }

      const unit = ing.unit as InventoryUnit;
      const factorMilli = getInventoryUnitFactorMilli(unit);
      const bal = balMap.get(iid);
      const currentQtyMilli = Number(bal?.current_qty_milli ?? 0);
      const minQtyMilli = Number(bal?.min_qty_milli ?? 0);
      const desiredQtyMilli = bal?.desired_qty_milli != null ? Number(bal.desired_qty_milli) : null;
      const knownCostQtyMilli = Number(bal?.known_cost_qty_milli ?? 0);
      const knownValueCents = Number(bal?.known_value_cents ?? 0);

      let targetQtyMilli = 0;
      let suggestionBasis: ReplenishmentItemDto['suggestionBasis'] = 'zero_without_target';
      let isEstimatedSuggestion = false;
      if (desiredQtyMilli != null && desiredQtyMilli > 0) {
        targetQtyMilli = desiredQtyMilli;
        suggestionBasis = 'desired_stock';
      } else if (minQtyMilli > 0) {
        targetQtyMilli = minQtyMilli * 2;
        suggestionBasis = 'estimated_double_min';
        isEstimatedSuggestion = true;
      }

      const stockState: ReplenishmentItemDto['stockState'] =
        currentQtyMilli < 0
          ? 'negative'
          : currentQtyMilli === 0
            ? 'zero'
            : minQtyMilli > 0 && currentQtyMilli <= minQtyMilli
              ? 'low'
              : 'normal';

      const needsAction =
        minQtyMilli > 0
          ? currentQtyMilli <= minQtyMilli
          : desiredQtyMilli != null
            ? currentQtyMilli < desiredQtyMilli
            : currentQtyMilli <= 0;

      const suggestedQtyMilli =
        targetQtyMilli > 0 ? Math.max(0, targetQtyMilli - currentQtyMilli) : 0;

      const ingPres = presMap.get(iid) ?? [];
      const hist = lastHistMap.get(iid) ?? null;

      const pickedPres =
        (hist?.presentationId
          ? ingPres.find((p) => p.id === hist.presentationId)
          : undefined) ??
        ingPres[0] ??
        null;

      const recommendedPacks =
        pickedPres && suggestedQtyMilli > 0 && pickedPres.baseQtyMilli > 0
          ? Math.ceil(suggestedQtyMilli / pickedPres.baseQtyMilli)
          : null;
      const recommendedPackBaseQtyMilli =
        pickedPres && recommendedPacks != null
          ? recommendedPacks * pickedPres.baseQtyMilli
          : null;

      // Último custo de aquisição conhecido ou custo médio conhecido na loja (nunca legado global)
      let unitCostCents: number | null = hist ? hist.unitCostCents : null;
      if (
        unitCostCents === null &&
        currentQtyMilli > 0 &&
        knownCostQtyMilli >= currentQtyMilli &&
        knownCostQtyMilli > 0
      ) {
        unitCostCents = Math.round((knownValueCents * factorMilli) / knownCostQtyMilli);
      }

      const costUnknown = unitCostCents === null;
      const estimatedReplenishmentCostCents =
        !costUnknown && suggestedQtyMilli > 0
          ? Math.round((suggestedQtyMilli * unitCostCents!) / factorMilli)
          : null;
      const estimatedPackCostCents =
        !costUnknown && recommendedPackBaseQtyMilli != null && recommendedPackBaseQtyMilli > 0
          ? Math.round((recommendedPackBaseQtyMilli * unitCostCents!) / factorMilli)
          : null;

      const draftStats = draftQtyMap.get(iid);

      items.push({
        ingredientId: iid,
        ingredientName: String(ing.name),
        internalCode: ing.internal_code ?? null,
        itemKind,
        referenceUnit: unit,
        currentQtyMilli,
        currentQty: convertMilliToInventoryUnit(currentQtyMilli, unit),
        minQtyMilli,
        minQty: convertMilliToInventoryUnit(minQtyMilli, unit),
        desiredQtyMilli,
        desiredQty: desiredQtyMilli != null ? convertMilliToInventoryUnit(desiredQtyMilli, unit) : null,
        targetQtyMilli,
        targetQty: convertMilliToInventoryUnit(targetQtyMilli, unit),
        suggestedQtyMilli,
        suggestedQty: convertMilliToInventoryUnit(suggestedQtyMilli, unit),
        suggestionBasis,
        isEstimatedSuggestion,
        needsAction,
        stockState,
        draftPurchaseQtyMilli: draftStats?.qtyMilli ?? 0,
        draftPurchaseCount: draftStats?.count ?? 0,
        preferredPresentation: pickedPres
          ? {
              ...pickedPres,
              recommendedPacks,
              recommendedPackBaseQtyMilli,
            }
          : null,
        presentations: ingPres,
        lastAcquisitionUnitCostCents: hist?.unitCostCents ?? null,
        lastAcquisitionDate: hist?.purchaseDate ?? null,
        habitualSupplierId: hist?.supplierId ?? null,
        habitualSupplierName: hist?.supplierName ?? null,
        estimatedReplenishmentCostCents,
        estimatedPackCostCents,
        costUnknown,
        actionType: itemKind === 'prepared' || prepId ? 'production' : 'purchase',
        preparationId: prepId,
      });
    }

    const severityRank = { negative: 0, zero: 1, low: 2, normal: 3 } as const;
    items.sort(
      (a, b) =>
        severityRank[a.stockState] - severityRank[b.stockState] ||
        a.ingredientName.localeCompare(b.ingredientName),
    );

    const pendingItems = items.filter((it) => it.needsAction);
    const totalEstimatedCostCents = pendingItems
      .filter((it) => it.actionType === 'purchase' && it.estimatedReplenishmentCostCents != null)
      .reduce((sum, it) => sum + (it.estimatedReplenishmentCostCents ?? 0), 0);
    const hasUnknownCostEstimates = pendingItems.some(
      (it) => it.actionType === 'purchase' && it.suggestedQtyMilli > 0 && it.costUnknown,
    );

    return {
      items,
      summary: {
        needsActionCount: pendingItems.length,
        purchaseSuggestionsCount: pendingItems.filter((it) => it.actionType === 'purchase').length,
        productionSuggestionsCount: pendingItems.filter((it) => it.actionType === 'production').length,
        totalEstimatedCostCents,
        hasUnknownCostEstimates,
      },
    };
  }
}

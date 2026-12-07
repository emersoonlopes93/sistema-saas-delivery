import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  assertCompatibleInventoryUnits,
  calculateRecipeItemCostCents,
  convertInventoryUnitToMilli,
  convertMilliToInventoryUnit,
  getInventoryUnitFamily,
  type CreateIngredientInput,
  type InventoryUnit,
  type ListIngredientsQuery,
  type ListInventoryMovementsQuery,
  type RecordInventoryMovementInput,
  type UpdateIngredientInput,
  type UpdateStoreIngredientMinQtyInput,
  type UpdateStoreInventorySettingsInput,
  type UpsertRecipeInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

function hashRequest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

@Injectable()
export class InventoryService {
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async getStoreBlockingSetting(tenantId: string, storeId: string): Promise<boolean> {
    const { data, error } = await this.db
      .from('store_order_settings')
      .select('inventory_block_on_insufficient')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (error) {
      throw new BadRequestException('Não foi possível consultar a configuração de estoque da loja.');
    }
    return Boolean(data?.inventory_block_on_insufficient);
  }

  async updateStoreSettings(
    tenantId: string,
    storeId: string,
    input: UpdateStoreInventorySettingsInput,
  ) {
    const { data: existing } = await this.db
      .from('store_order_settings')
      .select('store_id')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (!existing) {
      throw new BadRequestException(
        'Configure primeiro as definições de pedidos da loja antes de ajustar a política de estoque.',
      );
    }

    const { data, error } = await this.db
      .from('store_order_settings')
      .update({
        inventory_block_on_insufficient: input.blockOnInsufficientStock,
        updated_at: new Date().toISOString(),
      })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .select('inventory_block_on_insufficient')
      .single();

    if (error) {
      throw new BadRequestException('Não foi possível atualizar a política de estoque da loja.');
    }

    return {
      blockOnInsufficientStock: Boolean(data.inventory_block_on_insufficient),
    };
  }

  async listIngredients(tenantId: string, storeId: string, query: ListIngredientsQuery = {}) {
    let ingQuery = this.db
      .from('inventory_ingredients')
      .select('id, name, internal_code, unit, unit_family, unit_cost_cents, active, created_at, updated_at')
      .eq('tenant_id', tenantId)
      .order('name', { ascending: true });

    if (query.activeOnly) {
      ingQuery = ingQuery.eq('active', true);
    }

    const [{ data: ingredients, error: ingError }, { data: balances, error: balError }, blockOnInsufficientStock] =
      await Promise.all([
        ingQuery,
        this.db
          .from('inventory_store_balances')
          .select('ingredient_id, current_qty_milli, min_qty_milli, updated_at')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId),
        this.getStoreBlockingSetting(tenantId, storeId),
      ]);

    if (ingError || balError) {
      throw new BadRequestException('Não foi possível carregar os ingredientes e saldos de estoque.');
    }

    const balanceMap = new Map<string, { current_qty_milli: number; min_qty_milli: number; updated_at: string }>();
    for (const row of balances ?? []) {
      balanceMap.set(row.ingredient_id, row);
    }

    const searchTerm = query.search?.trim().toLowerCase() ?? '';
    const items = (ingredients ?? [])
      .filter((ing) => {
        if (!searchTerm) return true;
        return (
          ing.name.toLowerCase().includes(searchTerm) ||
          (ing.internal_code?.toLowerCase().includes(searchTerm) ?? false)
        );
      })
      .map((ing) => {
        const unit = ing.unit as InventoryUnit;
        const bal = balanceMap.get(ing.id);
        const currentQtyMilli = Number(bal?.current_qty_milli ?? 0);
        const minQtyMilli = Number(bal?.min_qty_milli ?? 0);
        const currentQty = convertMilliToInventoryUnit(currentQtyMilli, unit);
        const minQty = convertMilliToInventoryUnit(minQtyMilli, unit);
        const isOutOfStock = currentQtyMilli <= 0;
        const isLowStock = minQtyMilli > 0 ? currentQtyMilli <= minQtyMilli : currentQtyMilli <= 0;
        const stockValueCents =
          currentQtyMilli > 0
            ? calculateRecipeItemCostCents(currentQtyMilli, unit, Number(ing.unit_cost_cents ?? 0))
            : 0;

        return {
          id: ing.id,
          name: ing.name,
          internalCode: ing.internal_code ?? null,
          unit,
          unitFamily: ing.unit_family,
          unitCostCents: Number(ing.unit_cost_cents ?? 0),
          active: Boolean(ing.active),
          currentQtyMilli,
          currentQty,
          minQtyMilli,
          minQty,
          isOutOfStock,
          isLowStock,
          stockValueCents,
          balanceUpdatedAt: bal?.updated_at ?? null,
          createdAt: ing.created_at,
          updatedAt: ing.updated_at,
        };
      });

    return {
      blockOnInsufficientStock,
      items,
    };
  }

  async createIngredient(tenantId: string, storeId: string, input: CreateIngredientInput) {
    const unitFamily = getInventoryUnitFamily(input.unit);
    const internalCode = input.internalCode?.trim() || null;

    const { data: created, error } = await this.db
      .from('inventory_ingredients')
      .insert({
        tenant_id: tenantId,
        name: input.name.trim(),
        internal_code: internalCode,
        unit: input.unit,
        unit_family: unitFamily,
        unit_cost_cents: input.unitCostCents,
        active: input.active,
      })
      .select('id, name, internal_code, unit, unit_family, unit_cost_cents, active, created_at, updated_at')
      .single();

    if (error?.code === '23505') {
      throw new ConflictException('Já existe um ingrediente com este código interno.');
    }
    if (error || !created) {
      throw new BadRequestException('Não foi possível cadastrar o ingrediente.');
    }

    const minQtyMilli = convertInventoryUnitToMilli(input.minQty ?? 0, input.unit);
    const { error: balError } = await this.db.from('inventory_store_balances').upsert(
      {
        tenant_id: tenantId,
        store_id: storeId,
        ingredient_id: created.id,
        current_qty_milli: 0,
        min_qty_milli: minQtyMilli,
      },
      { onConflict: 'store_id,ingredient_id' },
    );

    if (balError) {
      throw new BadRequestException('Ingrediente criado, mas falhou ao inicializar o saldo da loja.');
    }

    return {
      id: created.id,
      name: created.name,
      internalCode: created.internal_code ?? null,
      unit: created.unit as InventoryUnit,
      unitFamily: created.unit_family,
      unitCostCents: Number(created.unit_cost_cents ?? 0),
      active: Boolean(created.active),
      currentQtyMilli: 0,
      currentQty: 0,
      minQtyMilli,
      minQty: convertMilliToInventoryUnit(minQtyMilli, input.unit),
      isOutOfStock: true,
      isLowStock: true,
      stockValueCents: 0,
    };
  }

  async updateIngredient(
    tenantId: string,
    storeId: string,
    id: string,
    input: UpdateIngredientInput,
  ) {
    const { data: existing, error: fetchError } = await this.db
      .from('inventory_ingredients')
      .select('id, unit, unit_family')
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (fetchError || !existing) {
      throw new NotFoundException('Ingrediente não encontrado.');
    }

    const nextUnit = (input.unit ?? existing.unit) as InventoryUnit;
    const nextFamily = getInventoryUnitFamily(nextUnit);

    if (nextFamily !== existing.unit_family) {
      const [{ count: recipeCount }, { count: movCount }] = await Promise.all([
        this.db
          .from('inventory_recipe_items')
          .select('id', { count: 'exact', head: true })
          .eq('tenant_id', tenantId)
          .eq('ingredient_id', id),
        this.db
          .from('inventory_movements')
          .select('id', { count: 'exact', head: true })
          .eq('tenant_id', tenantId)
          .eq('ingredient_id', id),
      ]);

      if ((recipeCount ?? 0) > 0 || (movCount ?? 0) > 0) {
        throw new BadRequestException(
          'Não é permitido alterar a família de unidade de um ingrediente já utilizado em fichas técnicas ou movimentações.',
        );
      }
    }

    const updatePayload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (input.name !== undefined) updatePayload.name = input.name.trim();
    if (input.internalCode !== undefined) {
      updatePayload.internal_code = input.internalCode?.trim() || null;
    }
    if (input.unit !== undefined) {
      updatePayload.unit = input.unit;
      updatePayload.unit_family = nextFamily;
    }
    if (input.unitCostCents !== undefined) updatePayload.unit_cost_cents = input.unitCostCents;
    if (input.active !== undefined) updatePayload.active = input.active;

    const { data: updated, error: updateError } = await this.db
      .from('inventory_ingredients')
      .update(updatePayload)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id, name, internal_code, unit, unit_family, unit_cost_cents, active, updated_at')
      .single();

    if (updateError?.code === '23505') {
      throw new ConflictException('Já existe outro ingrediente com este código interno.');
    }
    if (updateError || !updated) {
      throw new BadRequestException('Não foi possível atualizar o ingrediente.');
    }

    if (input.minQty !== undefined) {
      await this.updateStoreIngredientMinQty(tenantId, storeId, id, { minQty: input.minQty });
    }

    return updated;
  }

  async updateStoreIngredientMinQty(
    tenantId: string,
    storeId: string,
    ingredientId: string,
    input: UpdateStoreIngredientMinQtyInput,
  ) {
    const { data: ing, error: ingError } = await this.db
      .from('inventory_ingredients')
      .select('id, unit')
      .eq('id', ingredientId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (ingError || !ing) {
      throw new NotFoundException('Ingrediente não encontrado.');
    }

    const minQtyMilli = convertInventoryUnitToMilli(input.minQty, ing.unit as InventoryUnit);
    const { data: existingBal } = await this.db
      .from('inventory_store_balances')
      .select('id, current_qty_milli')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('ingredient_id', ingredientId)
      .maybeSingle();

    if (existingBal) {
      const { error } = await this.db
        .from('inventory_store_balances')
        .update({ min_qty_milli: minQtyMilli, updated_at: new Date().toISOString() })
        .eq('id', existingBal.id);
      if (error) {
        throw new BadRequestException('Não foi possível atualizar o estoque mínimo.');
      }
    } else {
      const { error } = await this.db.from('inventory_store_balances').insert({
        tenant_id: tenantId,
        store_id: storeId,
        ingredient_id: ingredientId,
        current_qty_milli: 0,
        min_qty_milli: minQtyMilli,
      });
      if (error) {
        throw new BadRequestException('Não foi possível inicializar o estoque mínimo.');
      }
    }

    return {
      ingredientId,
      minQtyMilli,
      minQty: convertMilliToInventoryUnit(minQtyMilli, ing.unit as InventoryUnit),
    };
  }

  async recordMovement(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: RecordInventoryMovementInput,
  ) {
    const { data: ing, error: ingError } = await this.db
      .from('inventory_ingredients')
      .select('id, unit, active')
      .eq('id', input.ingredientId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (ingError || !ing) {
      throw new NotFoundException('Ingrediente não encontrado.');
    }

    const baseUnit = ing.unit as InventoryUnit;
    const movementUnit = input.unit ?? baseUnit;
    try {
      assertCompatibleInventoryUnits(movementUnit, baseUnit);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Unidade incompatível.');
    }

    const absMilli = convertInventoryUnitToMilli(Math.abs(input.quantity), movementUnit);
    if (absMilli === 0) {
      throw new BadRequestException('A quantidade informada resulta em zero após conversão.');
    }

    let qtyDeltaMilli: number;
    if (input.movementType === 'entry') {
      qtyDeltaMilli = absMilli;
    } else if (input.movementType === 'loss' || input.movementType === 'manual_out') {
      qtyDeltaMilli = -absMilli;
    } else {
      qtyDeltaMilli = input.quantity < 0 ? -absMilli : absMilli;
    }

    const minQtyMilli =
      input.minQty != null ? convertInventoryUnitToMilli(input.minQty, baseUnit) : null;

    const requestHash = hashRequest({
      ingredientId: input.ingredientId,
      movementType: input.movementType,
      qtyDeltaMilli,
      reason: input.reason ?? null,
      unitCostCents: input.unitCostCents ?? null,
      totalCostCents: input.totalCostCents ?? null,
    });

    const { data, error } = await this.db.rpc('record_inventory_movement', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_ingredient_id: input.ingredientId,
      p_movement_type: input.movementType,
      p_qty_delta_milli: qtyDeltaMilli,
      p_reason: input.reason ?? null,
      p_unit_cost_cents: input.unitCostCents ?? null,
      p_total_cost_cents: input.totalCostCents ?? null,
      p_actor_user_id: actorId,
      p_idempotency_key: input.idempotencyKey ?? null,
      p_request_hash: requestHash,
      p_min_qty_milli: minQtyMilli,
    });

    if (error?.message?.includes('idempotency_key_reused')) {
      throw new ConflictException('Chave de idempotência já utilizada para outra movimentação.');
    }
    if (error?.message?.includes('ingredient_not_found')) {
      throw new NotFoundException('Ingrediente não encontrado.');
    }
    if (error) {
      throw new BadRequestException(
        'Não foi possível registrar a movimentação de estoque: ' + error.message,
      );
    }

    return data;
  }

  async listMovements(
    tenantId: string,
    storeId: string,
    query: ListInventoryMovementsQuery,
  ) {
    let dbQuery = this.db
      .from('inventory_movements')
      .select(
        'id, ingredient_id, movement_type, qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents, reason, order_id, actor_user_id, created_at, inventory_ingredients!inner(name, unit)',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .range(query.offset, query.offset + query.limit - 1);

    if (query.ingredientId) {
      dbQuery = dbQuery.eq('ingredient_id', query.ingredientId);
    }
    if (query.movementType) {
      dbQuery = dbQuery.eq('movement_type', query.movementType);
    }
    if (query.orderId) {
      dbQuery = dbQuery.eq('order_id', query.orderId);
    }

    const { data, error } = await dbQuery;
    if (error) {
      throw new BadRequestException('Não foi possível carregar o histórico de movimentações.');
    }

    return (data ?? []).map((row: any) => {
      const unit = (row.inventory_ingredients?.unit ?? 'unit') as InventoryUnit;
      const qtyDeltaMilli = Number(row.qty_delta_milli);
      const balanceAfterMilli = Number(row.balance_after_milli);
      return {
        id: row.id,
        ingredientId: row.ingredient_id,
        ingredientName: row.inventory_ingredients?.name ?? 'Ingrediente',
        unit,
        movementType: row.movement_type,
        qtyDeltaMilli,
        qtyDelta: convertMilliToInventoryUnit(qtyDeltaMilli, unit),
        balanceAfterMilli,
        balanceAfter: convertMilliToInventoryUnit(balanceAfterMilli, unit),
        unitCostCents: row.unit_cost_cents != null ? Number(row.unit_cost_cents) : null,
        totalCostCents: row.total_cost_cents != null ? Number(row.total_cost_cents) : null,
        reason: row.reason ?? null,
        orderId: row.order_id ?? null,
        actorUserId: row.actor_user_id ?? null,
        createdAt: row.created_at,
      };
    });
  }

  async listRecipes(tenantId: string) {
    const [
      { data: products, error: prodErr },
      { data: variants, error: varErr },
      { data: modGroups, error: grpErr },
      { data: modOptions, error: optErr },
      { data: recipes, error: recErr },
      { data: recipeItems, error: itemErr },
      { data: ingredients, error: ingErr },
    ] = await Promise.all([
      this.db.from('catalog_products').select('id, name, status, product_kind').eq('tenant_id', tenantId).order('name'),
      this.db
        .from('catalog_variants')
        .select('id, product_id, name, price_cents, active')
        .eq('tenant_id', tenantId)
        .order('name'),
      this.db.from('catalog_modifier_groups').select('id, name').eq('tenant_id', tenantId),
      this.db
        .from('catalog_modifier_options')
        .select('id, group_id, name, price_cents, active')
        .eq('tenant_id', tenantId)
        .order('name'),
      this.db
        .from('inventory_recipes')
        .select('id, target_type, variant_id, modifier_option_id, notes, updated_at')
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_recipe_items')
        .select('id, recipe_id, ingredient_id, quantity_milli, unit')
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_ingredients')
        .select('id, name, unit, unit_family, unit_cost_cents, active')
        .eq('tenant_id', tenantId),
    ]);

    if (prodErr || varErr || grpErr || optErr || recErr || itemErr || ingErr) {
      throw new BadRequestException('Não foi possível carregar as fichas técnicas e o catálogo.');
    }

    const productMap = new Map((products ?? []).map((p) => [p.id, p]));
    const groupMap = new Map((modGroups ?? []).map((g) => [g.id, g]));
    const ingMap = new Map((ingredients ?? []).map((i) => [i.id, i]));

    const itemsByRecipe = new Map<string, any[]>();
    for (const item of recipeItems ?? []) {
      const list = itemsByRecipe.get(item.recipe_id) ?? [];
      list.push(item);
      itemsByRecipe.set(item.recipe_id, list);
    }

    const mappedRecipes = (recipes ?? []).map((rec) => {
      const rawItems = itemsByRecipe.get(rec.id) ?? [];
      let totalCostCents = 0;

      const items = rawItems.map((ri) => {
        const ing = ingMap.get(ri.ingredient_id);
        const ingUnit = (ing?.unit ?? ri.unit) as InventoryUnit;
        const unitCostCents = Number(ing?.unit_cost_cents ?? 0);
        const qtyMilli = Number(ri.quantity_milli);
        const itemCostCents = calculateRecipeItemCostCents(qtyMilli, ingUnit, unitCostCents);
        totalCostCents += itemCostCents;
        return {
          id: ri.id,
          ingredientId: ri.ingredient_id,
          ingredientName: ing?.name ?? 'Ingrediente',
          ingredientUnit: ingUnit,
          unit: ri.unit as InventoryUnit,
          quantityMilli: qtyMilli,
          quantity: convertMilliToInventoryUnit(qtyMilli, ri.unit as InventoryUnit),
          unitCostCents,
          itemCostCents,
        };
      });

      return {
        id: rec.id,
        targetType: rec.target_type as 'variant' | 'modifier_option',
        variantId: rec.variant_id ?? null,
        modifierOptionId: rec.modifier_option_id ?? null,
        notes: rec.notes ?? null,
        totalCostCents,
        updatedAt: rec.updated_at,
        items,
      };
    });

    const recipeByVariant = new Map(
      mappedRecipes.filter((r) => r.variantId).map((r) => [r.variantId!, r]),
    );
    const recipeByOption = new Map(
      mappedRecipes.filter((r) => r.modifierOptionId).map((r) => [r.modifierOptionId!, r]),
    );

    const variantTargets = (variants ?? []).map((v) => {
      const prod = productMap.get(v.product_id);
      const recipe = recipeByVariant.get(v.id) ?? null;
      const salePriceCents = Number(v.price_cents ?? 0);
      const costCents = recipe?.totalCostCents ?? 0;
      const marginCents = salePriceCents - costCents;
      const marginPercent =
        salePriceCents > 0 ? Number(((marginCents / salePriceCents) * 100).toFixed(1)) : 0;

      return {
        targetType: 'variant' as const,
        targetId: v.id,
        label: `${prod?.name ?? 'Produto'} — ${v.name}`,
        productName: prod?.name ?? 'Produto',
        variantName: v.name,
        priceFromComposition: prod?.product_kind==='pizza',
        salePriceCents,
        active: Boolean(v.active) && (prod?.status === 'active'||prod?.product_kind==='pizza'&&prod?.status!=='archived'),
        recipe,
        marginCents: recipe&&prod?.product_kind!=='pizza' ? marginCents : null,
        marginPercent: recipe&&prod?.product_kind!=='pizza' ? marginPercent : null,
      };
    });

    const modifierTargets = (modOptions ?? []).map((opt) => {
      const grp = groupMap.get(opt.group_id);
      const recipe = recipeByOption.get(opt.id) ?? null;
      const salePriceCents = Number(opt.price_cents ?? 0);
      const costCents = recipe?.totalCostCents ?? 0;
      const marginCents = salePriceCents - costCents;
      const marginPercent =
        salePriceCents > 0 ? Number(((marginCents / salePriceCents) * 100).toFixed(1)) : 0;

      return {
        targetType: 'modifier_option' as const,
        targetId: opt.id,
        label: `${grp?.name ?? 'Adicional'} — ${opt.name}`,
        groupName: grp?.name ?? 'Adicional',
        optionName: opt.name,
        salePriceCents,
        active: Boolean(opt.active),
        recipe,
        marginCents: recipe ? marginCents : null,
        marginPercent: recipe ? marginPercent : null,
      };
    });

    return {
      variants: variantTargets,
      modifierOptions: modifierTargets,
    };
  }

  async upsertRecipe(tenantId: string, input: UpsertRecipeInput) {
    if (input.targetType === 'variant') {
      const { data: variant } = await this.db
        .from('catalog_variants')
        .select('id')
        .eq('id', input.variantId!)
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (!variant) throw new NotFoundException('Variação de produto não encontrada.');
    } else {
      const { data: opt } = await this.db
        .from('catalog_modifier_options')
        .select('id')
        .eq('id', input.modifierOptionId!)
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (!opt) throw new NotFoundException('Opção de adicional não encontrada.');
    }

    const ingIds = input.items.map((i) => i.ingredientId);
    const { data: ings, error: ingErr } = await this.db
      .from('inventory_ingredients')
      .select('id, name, unit')
      .eq('tenant_id', tenantId)
      .in('id', ingIds);

    if (ingErr) {
      throw new BadRequestException('Não foi possível validar os ingredientes da ficha técnica.');
    }

    const ingMap = new Map((ings ?? []).map((i) => [i.id, i]));
    const normalizedItems = input.items.map((item) => {
      const ing = ingMap.get(item.ingredientId);
      if (!ing) {
        throw new BadRequestException('Um dos ingredientes informados não pertence à empresa.');
      }
      try {
        assertCompatibleInventoryUnits(item.unit, ing.unit as InventoryUnit);
      } catch (err) {
        throw new BadRequestException(
          err instanceof Error
            ? err.message
            : `Unidade incompatível para o ingrediente "${ing.name}".`,
        );
      }
      return {
        ingredient_id: item.ingredientId,
        quantity_milli: convertInventoryUnitToMilli(item.quantity, item.unit),
        unit: item.unit,
      };
    });

    let existingRecipeId: string | null = null;
    if (input.targetType === 'variant') {
      const { data: existing } = await this.db
        .from('inventory_recipes')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('variant_id', input.variantId!)
        .maybeSingle();
      existingRecipeId = existing?.id ?? null;
    } else {
      const { data: existing } = await this.db
        .from('inventory_recipes')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('modifier_option_id', input.modifierOptionId!)
        .maybeSingle();
      existingRecipeId = existing?.id ?? null;
    }

    let recipeId = existingRecipeId;
    if (recipeId) {
      const { error: updErr } = await this.db
        .from('inventory_recipes')
        .update({
          notes: input.notes?.trim() || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', recipeId)
        .eq('tenant_id', tenantId);
      if (updErr) {
        throw new BadRequestException('Não foi possível atualizar a ficha técnica.');
      }

      const { error: delErr } = await this.db
        .from('inventory_recipe_items')
        .delete()
        .eq('tenant_id', tenantId)
        .eq('recipe_id', recipeId);
      if (delErr) {
        throw new BadRequestException('Não foi possível atualizar os itens da ficha técnica.');
      }
    } else {
      const { data: inserted, error: insErr } = await this.db
        .from('inventory_recipes')
        .insert({
          tenant_id: tenantId,
          target_type: input.targetType,
          variant_id: input.targetType === 'variant' ? input.variantId! : null,
          modifier_option_id:
            input.targetType === 'modifier_option' ? input.modifierOptionId! : null,
          notes: input.notes?.trim() || null,
        })
        .select('id')
        .single();
      if (insErr || !inserted) {
        throw new BadRequestException('Não foi possível criar a ficha técnica.');
      }
      recipeId = inserted.id;
    }

    const { error: itemsErr } = await this.db.from('inventory_recipe_items').insert(
      normalizedItems.map((ni) => ({
        tenant_id: tenantId,
        recipe_id: recipeId!,
        ingredient_id: ni.ingredient_id,
        quantity_milli: ni.quantity_milli,
        unit: ni.unit,
      })),
    );

    if (itemsErr) {
      throw new BadRequestException('Não foi possível salvar os ingredientes da ficha técnica.');
    }

    return { id: recipeId };
  }

  async deleteRecipe(tenantId: string, recipeId: string) {
    const { data, error } = await this.db
      .from('inventory_recipes')
      .delete()
      .eq('id', recipeId)
      .eq('tenant_id', tenantId)
      .select('id')
      .maybeSingle();

    if (error || !data) {
      throw new NotFoundException('Ficha técnica não encontrada.');
    }
    return { deleted: true, id: data.id };
  }

  async getOverview(tenantId: string, storeId: string) {
    const [{ blockOnInsufficientStock, items }, recentMovements, { count: recipesCount }] =
      await Promise.all([
        this.listIngredients(tenantId, storeId, {}),
        this.listMovements(tenantId, storeId, { limit: 8, offset: 0 }),
        this.db
          .from('inventory_recipes')
          .select('id', { count: 'exact', head: true })
          .eq('tenant_id', tenantId),
      ]);

    const activeItems = items.filter((i) => i.active);
    const lowStockItems = activeItems.filter((i) => i.isLowStock);
    const outOfStockItems = activeItems.filter((i) => i.isOutOfStock);
    const totalStockValueCents = activeItems.reduce((sum, i) => sum + i.stockValueCents, 0);

    return {
      blockOnInsufficientStock,
      summary: {
        totalIngredients: items.length,
        activeIngredients: activeItems.length,
        lowStockCount: lowStockItems.length,
        outOfStockCount: outOfStockItems.length,
        recipesCount: recipesCount ?? 0,
        totalStockValueCents,
      },
      lowStockItems: lowStockItems.slice(0, 10),
      recentMovements,
    };
  }
}


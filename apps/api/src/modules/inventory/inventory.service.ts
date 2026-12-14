import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  assertCompatibleInventoryUnits,
  convertInventoryAmountExactMilli,
  convertInventoryUnitToMilli,
  convertMilliToInventoryUnit,
  getInventoryUnitFactorMilli,
  getInventoryUnitFamily,
  type CancelInventoryCountSessionInput,
  type CloseInventoryCountSessionInput,
  type CorrectInventoryValuationInput,
  type CreateIngredientInput,
  type CreateInventoryCountSessionInput,
  type InventoryCostStatus,
  type InventoryUnit,
  type ListIngredientsQuery,
  type ListInventoryMovementsQuery,
  type OpenInventoryStockInput,
  type RecordInventoryCountItemInput,
  type RecordInventoryMovementInput,
  type UpdateIngredientInput,
  type UpdateStoreIngredientMinQtyInput,
  type UpdateStoreIngredientThresholdsInput,
  type UpdateStoreInventorySettingsInput,
  type UpsertPresentationInput,
  type UpsertRecipeInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

function hashRequest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function mapInventoryRpcError(error: { message?: string; code?: string } | null | undefined, fallback: string): never {
  const msg = error?.message ?? '';
  if (
    error?.code === '23505' ||
    msg.includes('idempotency_key_reused') ||
    msg.includes('opening_already_exists') ||
    msg.includes('opening_history_exists') ||
    msg.includes('balance_version_conflict') ||
    msg.includes('count_conflict') ||
    msg.includes('count_session_not_open') ||
    msg.includes('inventory_presentations_active_name_uidx') ||
    msg.includes('inventory_ingredients_tenant_code_uidx')
  ) {
    if (msg.includes('count_conflict:')) {
      const ids = msg.split('count_conflict:')[1]?.split(/\s/)[0] ?? '';
      throw new ConflictException(
        `O saldo de um ou mais insumos mudou durante a contagem (${ids}). Atualize os itens divergentes antes de encerrar.`,
      );
    }
    if (msg.includes('balance_version_conflict')) {
      throw new ConflictException('O saldo foi alterado por outra operação. Recarregue os dados e tente novamente.');
    }
    if (msg.includes('opening_already_exists')) {
      throw new ConflictException('O estoque inicial deste insumo já foi aberto nesta loja.');
    }
    if (msg.includes('opening_history_exists')) {
      throw new ConflictException(
        'Não é possível abrir estoque inicial sobre insumo com movimentações anteriores nesta loja. Utilize ajuste ou inventário físico.',
      );
    }
    if (msg.includes('count_session_not_open')) {
      throw new ConflictException('Esta sessão de inventário já foi encerrada ou cancelada.');
    }
    if (msg.includes('idempotency_key_reused')) {
      throw new ConflictException('Chave de idempotência já utilizada para outra operação.');
    }
    throw new ConflictException('Conflito de unicidade ou concorrência no estoque.');
  }
  if (
    msg.includes('ingredient_not_found') ||
    msg.includes('presentation_not_found') ||
    msg.includes('count_session_not_found') ||
    msg.includes('count_item_not_found') ||
    msg.includes('balance_not_found')
  ) {
    throw new NotFoundException('Registro de estoque não encontrado.');
  }
  if (msg.includes('prepared_stock_requires_production_or_opening')) { throw new BadRequestException('Para preparos, registre uma produção ou a abertura inicial.'); }
  if (msg.includes('preparation_physical_mode_required')) { throw new BadRequestException('Ative o controle físico do preparo nesta loja antes de movimentar ou inventariar.'); }
  if (msg.includes('insufficient_inventory')) {
    throw new BadRequestException('Saldo insuficiente na loja para realizar a operação.');
  }
  if (msg.includes('ingredient_archived')) {
    throw new BadRequestException('Insumo arquivado não aceita abertura ou novas entradas.');
  }
  if (msg.includes('incompatible_unit_family')) {
    throw new BadRequestException('Unidade incompatível com a família do insumo.');
  }
  if (msg.includes('inexact_conversion')) {
    throw new BadRequestException('A quantidade informada não pode ser convertida exatamente sem perda de precisão.');
  }
  if (msg.includes('desired_qty_must_exceed_min')) {
    throw new BadRequestException('O estoque desejado deve ser maior que o estoque mínimo.');
  }
  if (msg.includes('invalid_pack_equivalence')) {
    throw new BadRequestException('O conteúdo total da apresentação não equivale às embalagens internas informadas.');
  }
  if (msg.includes('presentation_content_locked')) {
    throw new BadRequestException('Esta apresentação já foi utilizada em movimentações ou compras e seu conteúdo não pode ser alterado. Arquive-a e crie uma nova.');
  }
  if (msg.includes('count_incomplete')) {
    throw new BadRequestException('Informe a contagem física de todos os insumos selecionados antes de encerrar.');
  }
  if (msg.includes('count_reason_required')) {
    throw new BadRequestException('Informe o motivo para todos os insumos com divergência antes de encerrar.');
  }
  throw new BadRequestException(msg ? `${fallback}: ${msg}` : fallback);
}

function computeStoreValuationSummary(
  currentQtyMilli: number,
  knownCostQtyMilli: number,
  knownValueCents: number,
  unit: InventoryUnit,
) {
  const factor = getInventoryUnitFactorMilli(unit);
  const avgUnitCostCents =
    knownCostQtyMilli > 0 ? Math.round((knownValueCents * factor) / knownCostQtyMilli) : null;
  let costStatus: InventoryCostStatus;
  if (currentQtyMilli <= 0) {
    costStatus = 'not_applicable';
  } else if (knownCostQtyMilli <= 0) {
    costStatus = 'unknown';
  } else if (knownCostQtyMilli < currentQtyMilli) {
    costStatus = 'partial';
  } else {
    costStatus = 'known';
  }
  const costCoveragePercent =
    currentQtyMilli > 0 ? Math.round((knownCostQtyMilli / currentQtyMilli) * 10000) / 100 : 100;
  const roundedKnownValueCents = Math.round(knownValueCents);
  return {
    avgUnitCostCents,
    costStatus,
    costCoveragePercent,
    knownValueCents: roundedKnownValueCents,
  };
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
      .select('id, name, internal_code, item_kind, unit, unit_family, unit_cost_cents, active, archived_at, created_at, updated_at')
      .eq('tenant_id', tenantId)
      .order('name', { ascending: true });

    if (query.activeOnly) {
      ingQuery = ingQuery.eq('active', true);
    }

    const [
      { data: ingredients, error: ingError },
      { data: balances, error: balError },
      { data: presentations, error: presError },
      { data: openings, error: openError },
      { data: preparationLinks, error: linkError },
      { data: physicalModes, error: modeError },
      blockOnInsufficientStock,
    ] = await Promise.all([
      ingQuery,
      this.db
        .from('inventory_store_balances')
        .select(
          'ingredient_id, current_qty_milli, min_qty_milli, desired_qty_milli, known_cost_qty_milli, known_value_cents, version, legacy_global_unit_cost_cents, valuation_updated_at, updated_at',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db
        .from('inventory_ingredient_presentations')
        .select('id, ingredient_id, name, kind, content_amount, content_unit, base_qty_milli, pack_count, pack_unit_amount, pack_unit, active, archived_at')
        .eq('tenant_id', tenantId)
        .order('active', { ascending: false })
        .order('name', { ascending: true }),
      this.db
        .from('inventory_openings')
        .select('ingredient_id, qty_milli, cost_status, total_value_cents, presentation_id, presentation_qty, created_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db.from('inventory_preparation_stock_items').select('preparation_id, ingredient_id').eq('tenant_id', tenantId),
      this.db.from('inventory_preparation_store_modes').select('preparation_id').eq('tenant_id', tenantId).eq('store_id', storeId).eq('mode', 'physical'),
      this.getStoreBlockingSetting(tenantId, storeId),
    ]);

    if (ingError || balError || presError || openError || linkError || modeError) {
      throw new BadRequestException('Não foi possível carregar os ingredientes e saldos de estoque.');
    }

    const balanceMap = new Map<string, any>();
    for (const row of balances ?? []) {
      balanceMap.set(row.ingredient_id, row);
    }

    const presMap = new Map<string, any[]>();
    for (const row of presentations ?? []) {
      const list = presMap.get(row.ingredient_id) ?? [];
      list.push({
        id: row.id,
        ingredientId: row.ingredient_id,
        name: row.name,
        kind: row.kind,
        contentAmount: Number(row.content_amount),
        contentUnit: row.content_unit as InventoryUnit,
        baseQtyMilli: Number(row.base_qty_milli),
        packCount: row.pack_count != null ? Number(row.pack_count) : null,
        packUnitAmount: row.pack_unit_amount != null ? Number(row.pack_unit_amount) : null,
        packUnit: (row.pack_unit as InventoryUnit | null) ?? null,
        active: Boolean(row.active),
        archivedAt: row.archived_at ?? null,
      });
      presMap.set(row.ingredient_id, list);
    }

    const openingMap = new Map<string, any>();
    for (const row of openings ?? []) {
      openingMap.set(row.ingredient_id, {
        qtyMilli: Number(row.qty_milli),
        costStatus: row.cost_status as InventoryCostStatus,
        totalValueCents: row.total_value_cents != null ? Number(row.total_value_cents) : null,
        presentationId: row.presentation_id ?? null,
        presentationQty: row.presentation_qty != null ? Number(row.presentation_qty) : null,
        createdAt: row.created_at,
      });
    }

    const searchTerm = query.search?.trim().toLowerCase() ?? '';
    const physicalIds = new Set((physicalModes ?? []).map((mode: any) => mode.preparation_id));
    const visiblePrepared = new Set((preparationLinks ?? []).filter((link: any) => physicalIds.has(link.preparation_id)).map((link: any) => link.ingredient_id));
    const items = (ingredients ?? [])
      .filter((ing) => {
        if (ing.item_kind === 'prepared' && !visiblePrepared.has(ing.id)) return false;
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
        const desiredQtyMilli =
          bal?.desired_qty_milli != null ? Number(bal.desired_qty_milli) : null;
        const knownCostQtyMilli = Number(bal?.known_cost_qty_milli ?? 0);
        const rawKnownValueCents = Number(bal?.known_value_cents ?? 0);
        const currentQty = convertMilliToInventoryUnit(currentQtyMilli, unit);
        const minQty = convertMilliToInventoryUnit(minQtyMilli, unit);
        const desiredQty =
          desiredQtyMilli != null ? convertMilliToInventoryUnit(desiredQtyMilli, unit) : null;
        const isOutOfStock = currentQtyMilli <= 0;
        const isLowStock = minQtyMilli > 0 ? currentQtyMilli <= minQtyMilli : currentQtyMilli <= 0;
        const val = computeStoreValuationSummary(
          currentQtyMilli,
          knownCostQtyMilli,
          rawKnownValueCents,
          unit,
        );
        const opening = openingMap.get(ing.id) ?? null;

        return {
          id: ing.id,
          name: ing.name,
          internalCode: ing.internal_code ?? null,
          itemKind: ing.item_kind ?? 'raw',
          unit,
          unitFamily: ing.unit_family,
          unitCostCents: val.avgUnitCostCents ?? 0,
          avgUnitCostCents: val.avgUnitCostCents,
          costStatus: val.costStatus,
          costCoveragePercent: val.costCoveragePercent,
          knownCostQtyMilli,
          knownCostQty: convertMilliToInventoryUnit(knownCostQtyMilli, unit),
          knownValueCents: val.knownValueCents,
          stockValueCents: val.knownValueCents,
          balanceVersion: Number(bal?.version ?? 1),
          legacyGlobalUnitCostCents:
            bal?.legacy_global_unit_cost_cents != null
              ? Number(bal.legacy_global_unit_cost_cents)
              : ing.unit_cost_cents
                ? Number(ing.unit_cost_cents)
                : null,
          active: Boolean(ing.active),
          archivedAt: ing.archived_at ?? null,
          currentQtyMilli,
          currentQty,
          minQtyMilli,
          minQty,
          desiredQtyMilli,
          desiredQty,
          isOutOfStock,
          isLowStock,
          hasOpening: Boolean(opening),
          opening,
          presentations: presMap.get(ing.id) ?? [],
          balanceUpdatedAt: bal?.updated_at ?? null,
          valuationUpdatedAt: bal?.valuation_updated_at ?? null,
          createdAt: ing.created_at,
          updatedAt: ing.updated_at,
        };
      });

    return {
      blockOnInsufficientStock,
      items,
    };
  }

  async createIngredient(
    tenantId: string,
    storeId: string,
    actorIdOrInput: string | CreateIngredientInput,
    maybeInput?: CreateIngredientInput,
  ) {
    const actorId = typeof actorIdOrInput === 'string' ? actorIdOrInput : null;
    const input = typeof actorIdOrInput === 'string' ? maybeInput! : actorIdOrInput;

    const minQtyMilli = convertInventoryUnitToMilli(input.minQty ?? 0, input.unit);
    const presentations = (input.presentations ?? []).map((p) => {
      assertCompatibleInventoryUnits(p.contentUnit, input.unit);
      convertInventoryAmountExactMilli(p.contentAmount, p.contentUnit);
      return {
        name: p.name.trim(),
        kind: p.kind ?? 'other',
        contentAmount: String(p.contentAmount),
        contentUnit: p.contentUnit,
      };
    });

    let openingPayload: Record<string, unknown> | null = null;
    if (input.opening) {
      const openUnit = input.opening.unit ?? input.unit;
      assertCompatibleInventoryUnits(openUnit, input.unit);
      const qtyMilli = convertInventoryUnitToMilli(input.opening.quantity, openUnit);
      openingPayload = {
        qtyMilli,
        costKnown: input.opening.costKnown,
        totalCostCents: input.opening.costKnown ? (input.opening.totalCostCents ?? (qtyMilli === 0 ? 0 : null)) : null,
        presentationIndex: input.opening.presentationIndex ?? null,
        presentationQty: input.opening.presentationQty != null ? String(input.opening.presentationQty) : null,
        notes: input.opening.notes?.trim() || null,
      };
    }

    const rpcPayload = {
      name: input.name.trim(),
      internalCode: input.internalCode?.trim() || null,
      unit: input.unit,
      minQtyMilli,
      presentations,
      opening: openingPayload,
    };

    const idempotencyKey = input.idempotencyKey ?? randomUUID();
    const requestHash = hashRequest(rpcPayload);

    const { data, error } = await this.db.rpc('create_inventory_ingredient', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor: actorId,
      p_payload: rpcPayload,
      p_idempotency_key: idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error || !data?.ingredientId) {
      mapInventoryRpcError(error, 'Não foi possível cadastrar o ingrediente');
    }

    const { items } = await this.listIngredients(tenantId, storeId, {});
    const found = items.find((i) => i.id === data.ingredientId);
    if (found) {
      return { ...found, replayed: Boolean(data.replayed) };
    }

    return {
      id: data.ingredientId,
      name: rpcPayload.name,
      internalCode: rpcPayload.internalCode,
      unit: input.unit,
      unitFamily: getInventoryUnitFamily(input.unit),
      unitCostCents: 0,
      avgUnitCostCents: null,
      costStatus: 'not_applicable' as InventoryCostStatus,
      active: input.active ?? true,
      currentQtyMilli: 0,
      currentQty: 0,
      minQtyMilli,
      minQty: convertMilliToInventoryUnit(minQtyMilli, input.unit),
      isOutOfStock: true,
      isLowStock: true,
      stockValueCents: 0,
      replayed: Boolean(data.replayed),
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

    if (input.unit !== undefined && input.unit !== existing.unit) {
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
          'Não é permitido alterar a unidade de referência de um ingrediente já utilizado em fichas técnicas ou movimentações.',
        );
      }

      const [{ count: presCount }, { count: openCount }, { count: countItems }, { data: nonzeroBals }] =
        await Promise.all([
          this.db
            .from('inventory_ingredient_presentations')
            .select('id', { count: 'exact', head: true })
            .eq('tenant_id', tenantId)
            .eq('ingredient_id', id),
          this.db
            .from('inventory_openings')
            .select('id', { count: 'exact', head: true })
            .eq('tenant_id', tenantId)
            .eq('ingredient_id', id),
          this.db
            .from('inventory_count_items')
            .select('id', { count: 'exact', head: true })
            .eq('tenant_id', tenantId)
            .eq('ingredient_id', id),
          this.db
            .from('inventory_store_balances')
            .select('id, current_qty_milli, min_qty_milli, known_cost_qty_milli, known_value_cents')
            .eq('tenant_id', tenantId)
            .eq('ingredient_id', id),
        ]);

      const hasNonZeroBalance = (nonzeroBals ?? []).some(
        (b: any) =>
          Number(b.current_qty_milli ?? 0) !== 0 ||
          Number(b.min_qty_milli ?? 0) !== 0 ||
          Number(b.known_cost_qty_milli ?? 0) !== 0 ||
          Number(b.known_value_cents ?? 0) !== 0,
      );

      if ((presCount ?? 0) > 0 || (openCount ?? 0) > 0 || (countItems ?? 0) > 0 || hasNonZeroBalance) {
        throw new BadRequestException(
          'Não é permitido alterar a unidade de referência após cadastrar apresentações, abertura, inventários ou saldos.',
        );
      }
    }

    const updatePayload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (input.itemKind !== undefined) updatePayload.item_kind = input.itemKind;
    if (input.name !== undefined) updatePayload.name = input.name.trim();
    if (input.internalCode !== undefined) {
      updatePayload.internal_code = input.internalCode?.trim() || null;
    }
    if (input.unit !== undefined) {
      updatePayload.unit = input.unit;
      updatePayload.unit_family = nextFamily;
    }
    if (input.active !== undefined) updatePayload.active = input.active;

    const { data: updated, error: updateError } = await this.db
      .from('inventory_ingredients')
      .update(updatePayload)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id, name, internal_code, unit, unit_family, unit_cost_cents, active, archived_at, updated_at')
      .single();

    if (updateError?.code === '23505') {
      throw new ConflictException('Já existe outro ingrediente com este código interno.');
    }
    if (updateError?.message?.includes('ingredient_unit_locked')) {
      throw new BadRequestException('Unidade de referência bloqueada por dependências existentes.');
    }
    if (updateError || !updated) {
      throw new BadRequestException('Não foi possível atualizar o ingrediente.');
    }

    if (input.minQty !== undefined) {
      await this.updateStoreIngredientMinQty(tenantId, storeId, id, { minQty: input.minQty });
    }

    return updated;
  }

  async upsertPresentation(
    tenantId: string,
    ingredientId: string,
    presentationId: string | null,
    actorId: string,
    input: UpsertPresentationInput,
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

    try {
      assertCompatibleInventoryUnits(input.contentUnit, ing.unit as InventoryUnit);
      convertInventoryAmountExactMilli(input.contentAmount, input.contentUnit);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Apresentação inválida.');
    }

    const { data, error } = await this.db.rpc('upsert_inventory_presentation_v2', {
      p_tenant_id: tenantId,
      p_ingredient_id: ingredientId,
      p_presentation_id: presentationId,
      p_name: input.name.trim(),
      p_kind: input.kind ?? 'other',
      p_content_amount: input.contentAmount,
      p_content_unit: input.contentUnit,
      p_pack_count: input.packCount ?? null,
      p_pack_unit_amount: input.packUnitAmount ?? null,
      p_pack_unit: input.packUnit ?? null,
      p_actor: actorId,
    });

    if (error) {
      mapInventoryRpcError(error, 'Não foi possível salvar a apresentação');
    }

    return data;
  }

  async setPresentationActive(
    tenantId: string,
    ingredientId: string,
    presentationId: string,
    active: boolean,
  ) {
    const { data, error } = await this.db
      .from('inventory_ingredient_presentations')
      .update({ active })
      .eq('id', presentationId)
      .eq('ingredient_id', ingredientId)
      .eq('tenant_id', tenantId)
      .select('id, ingredient_id, name, kind, content_amount, content_unit, base_qty_milli, active, archived_at')
      .maybeSingle();

    if (error) {
      mapInventoryRpcError(error, 'Não foi possível atualizar a situação da apresentação');
    }
    if (!data) {
      throw new NotFoundException('Apresentação não encontrada.');
    }
    return {
      id: data.id,
      ingredientId: data.ingredient_id,
      name: data.name,
      kind: data.kind,
      contentAmount: Number(data.content_amount),
      contentUnit: data.content_unit,
      baseQtyMilli: Number(data.base_qty_milli),
      active: Boolean(data.active),
      archivedAt: data.archived_at ?? null,
    };
  }

  async openStock(
    tenantId: string,
    storeId: string,
    ingredientId: string,
    actorId: string,
    input: OpenInventoryStockInput,
  ) {
    const { data: ing, error: ingError } = await this.db
      .from('inventory_ingredients')
      .select('id, unit, active')
      .eq('id', ingredientId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (ingError || !ing) {
      throw new NotFoundException('Ingrediente não encontrado.');
    }

    const baseUnit = ing.unit as InventoryUnit;
    const openUnit = input.unit ?? baseUnit;
    try {
      assertCompatibleInventoryUnits(openUnit, baseUnit);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Unidade incompatível.');
    }

    const qtyMilli = convertInventoryUnitToMilli(input.quantity, openUnit);
    const minQtyMilli = input.minQty != null ? convertInventoryUnitToMilli(input.minQty, baseUnit) : null;

    const requestHash = hashRequest({
      ingredientId,
      qtyMilli,
      costKnown: input.costKnown,
      totalCostCents: input.costKnown ? (input.totalCostCents ?? (qtyMilli === 0 ? 0 : null)) : null,
      presentationId: input.presentationId ?? null,
      presentationQty: input.presentationQty ?? null,
      minQtyMilli,
      notes: input.notes?.trim() || null,
    });

    const { data, error } = await this.db.rpc('open_inventory_stock', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_ingredient_id: ingredientId,
      p_qty_milli: qtyMilli,
      p_cost_known: input.costKnown,
      p_total_cost_cents: input.costKnown ? (input.totalCostCents ?? (qtyMilli === 0 ? 0 : null)) : null,
      p_presentation_id: input.presentationId ?? null,
      p_presentation_qty: input.presentationQty ?? null,
      p_notes: input.notes?.trim() || null,
      p_min_qty_milli: minQtyMilli,
      p_actor: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapInventoryRpcError(error, 'Não foi possível registrar o estoque inicial');
    }
    return data;
  }

  async correctValuation(
    tenantId: string,
    storeId: string,
    ingredientId: string,
    actorId: string,
    input: CorrectInventoryValuationInput,
  ) {
    const requestHash = hashRequest({
      ingredientId,
      totalValueCents: input.totalValueCents,
      expectedVersion: input.expectedVersion,
      reason: input.reason.trim(),
    });

    const { data, error } = await this.db.rpc('correct_inventory_valuation', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_ingredient_id: ingredientId,
      p_total_value_cents: input.totalValueCents,
      p_expected_version: input.expectedVersion,
      p_reason: input.reason.trim(),
      p_actor: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapInventoryRpcError(error, 'Não foi possível atualizar a valorização do estoque');
    }
    return data;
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

  async updateStoreIngredientThresholds(
    tenantId: string,
    storeId: string,
    ingredientId: string,
    input: UpdateStoreIngredientThresholdsInput,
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

    const baseUnit = ing.unit as InventoryUnit;
    const minQtyMilli = convertInventoryUnitToMilli(input.minQty, baseUnit);
    const desiredQtyMilli =
      input.desiredQty !== null && input.desiredQty !== undefined
        ? convertInventoryUnitToMilli(input.desiredQty, baseUnit)
        : null;

    const { data, error } = await this.db.rpc('set_inventory_store_thresholds', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_ingredient_id: ingredientId,
      p_min_qty_milli: minQtyMilli,
      p_desired_qty_milli: desiredQtyMilli,
    });

    if (error) {
      mapInventoryRpcError(error, 'Não foi possível atualizar os parâmetros de estoque da loja');
    }

    return {
      ingredientId,
      minQtyMilli,
      minQty: convertMilliToInventoryUnit(minQtyMilli, baseUnit),
      desiredQtyMilli,
      desiredQty: desiredQtyMilli != null ? convertMilliToInventoryUnit(desiredQtyMilli, baseUnit) : null,
      version: Number((data as any)?.version ?? 1),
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
      unit: movementUnit,
      reason: input.reason ?? null,
      unitCostCents: input.unitCostCents ?? null,
      totalCostCents: input.totalCostCents ?? null,
      minQtyMilli,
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

    if (error) {
      mapInventoryRpcError(error, 'Não foi possível registrar a movimentação de estoque');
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
        'id, ingredient_id, movement_type, qty_delta_milli, qty_before_milli, balance_after_milli, unit_cost_cents, total_cost_cents, cost_status, value_delta_cents, value_after_cents, known_qty_after_milli, covered_qty_milli, presentation_id, presentation_qty, count_session_id, purchase_id, source, reason, order_id, actor_user_id, created_at, inventory_ingredients!inventory_movements_ingredient_id_fkey!inner(name, unit)',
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
      const qtyBeforeMilli =
        row.qty_before_milli != null
          ? Number(row.qty_before_milli)
          : balanceAfterMilli - qtyDeltaMilli;
      return {
        id: row.id,
        ingredientId: row.ingredient_id,
        ingredientName: row.inventory_ingredients?.name ?? 'Ingrediente',
        unit,
        movementType: row.movement_type,
        qtyDeltaMilli,
        qtyDelta: convertMilliToInventoryUnit(qtyDeltaMilli, unit),
        qtyBeforeMilli,
        qtyBefore: convertMilliToInventoryUnit(qtyBeforeMilli, unit),
        balanceAfterMilli,
        balanceAfter: convertMilliToInventoryUnit(balanceAfterMilli, unit),
        unitCostCents: row.unit_cost_cents != null ? Number(row.unit_cost_cents) : null,
        totalCostCents: row.total_cost_cents != null ? Number(row.total_cost_cents) : null,
        costStatus: (row.cost_status ?? null) as InventoryCostStatus | null,
        valueDeltaCents: row.value_delta_cents != null ? Number(row.value_delta_cents) : null,
        valueAfterCents: row.value_after_cents != null ? Number(row.value_after_cents) : null,
        knownQtyAfterMilli: row.known_qty_after_milli != null ? Number(row.known_qty_after_milli) : null,
        coveredQtyMilli: row.covered_qty_milli != null ? Number(row.covered_qty_milli) : null,
        presentationId: row.presentation_id ?? null,
        presentationQty: row.presentation_qty != null ? Number(row.presentation_qty) : null,
        countSessionId: row.count_session_id ?? null,
        purchaseId: row.purchase_id ?? null,
        source: row.source ?? null,
        reason: row.reason ?? null,
        orderId: row.order_id ?? null,
        actorUserId: row.actor_user_id ?? null,
        createdAt: row.created_at,
      };
    });
  }

  async listCountSessions(tenantId: string, storeId: string) {
    const { data: sessions, error } = await this.db
      .from('inventory_count_sessions')
      .select('id, name, status, notes, created_by, created_at, closed_by, closed_at, canceled_by, canceled_at, cancel_reason, summary')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      throw new BadRequestException('Não foi possível listar as sessões de inventário.');
    }

    const sessionIds = (sessions ?? []).map((s: any) => s.id);
    const countsBySession = new Map<string, { total: number; counted: number; divergent: number }>();
    if (sessionIds.length > 0) {
      const { data: items } = await this.db
        .from('inventory_count_items')
        .select('session_id, theoretical_qty_milli, counted_qty_milli')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('session_id', sessionIds);
      for (const item of items ?? []) {
        const curr = countsBySession.get(item.session_id) ?? { total: 0, counted: 0, divergent: 0 };
        curr.total += 1;
        if (item.counted_qty_milli != null) {
          curr.counted += 1;
          if (Number(item.counted_qty_milli) !== Number(item.theoretical_qty_milli)) {
            curr.divergent += 1;
          }
        }
        countsBySession.set(item.session_id, curr);
      }
    }

    return (sessions ?? []).map((s: any) => {
      const stats = countsBySession.get(s.id) ?? { total: 0, counted: 0, divergent: 0 };
      return {
        id: s.id,
        name: s.name ?? null,
        status: s.status,
        notes: s.notes ?? null,
        createdBy: s.created_by ?? null,
        createdAt: s.created_at,
        closedBy: s.closed_by ?? null,
        closedAt: s.closed_at ?? null,
        canceledBy: s.canceled_by ?? null,
        canceledAt: s.canceled_at ?? null,
        cancelReason: s.cancel_reason ?? null,
        summary: s.summary ?? null,
        totalItems: stats.total,
        countedItems: stats.counted,
        divergentItems: stats.divergent,
      };
    });
  }

  async getCountSession(tenantId: string, storeId: string, sessionId: string) {
    const { data: session, error: sessErr } = await this.db
      .from('inventory_count_sessions')
      .select('id, name, status, notes, created_by, created_at, closed_by, closed_at, canceled_by, canceled_at, cancel_reason, summary')
      .eq('id', sessionId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (sessErr || !session) {
      throw new NotFoundException('Sessão de inventário não encontrada.');
    }

    const { data: items, error: itemsErr } = await this.db
      .from('inventory_count_items')
      .select(
        'id, ingredient_id, theoretical_qty_milli, balance_version, counted_qty_milli, counted_by, counted_at, diff_milli, reason, notes, movement_id, inventory_ingredients!inner(name, unit, unit_family)',
      )
      .eq('session_id', sessionId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId);

    if (itemsErr) {
      throw new BadRequestException('Não foi possível carregar os itens da contagem.');
    }

    const mappedItems = (items ?? [])
      .map((row: any) => {
        const unit = (row.inventory_ingredients?.unit ?? 'unit') as InventoryUnit;
        const theoreticalQtyMilli = Number(row.theoretical_qty_milli);
        const countedQtyMilli = row.counted_qty_milli != null ? Number(row.counted_qty_milli) : null;
        const diffMilli =
          row.diff_milli != null
            ? Number(row.diff_milli)
            : countedQtyMilli != null
              ? countedQtyMilli - theoreticalQtyMilli
              : null;
        return {
          id: row.id,
          ingredientId: row.ingredient_id,
          ingredientName: row.inventory_ingredients?.name ?? 'Ingrediente',
          unit,
          unitFamily: row.inventory_ingredients?.unit_family ?? 'unit',
          theoreticalQtyMilli,
          theoreticalQty: convertMilliToInventoryUnit(theoreticalQtyMilli, unit),
          balanceVersion: Number(row.balance_version),
          countedQtyMilli,
          countedQty:
            countedQtyMilli != null ? convertMilliToInventoryUnit(countedQtyMilli, unit) : null,
          countedBy: row.counted_by ?? null,
          countedAt: row.counted_at ?? null,
          diffMilli,
          diffQty: diffMilli != null ? convertMilliToInventoryUnit(diffMilli, unit) : null,
          reason: row.reason ?? null,
          notes: row.notes ?? null,
          movementId: row.movement_id ?? null,
        };
      })
      .sort((a: any, b: any) => a.ingredientName.localeCompare(b.ingredientName));

    return {
      id: session.id,
      name: session.name ?? null,
      status: session.status,
      notes: session.notes ?? null,
      createdBy: session.created_by ?? null,
      createdAt: session.created_at,
      closedBy: session.closed_by ?? null,
      closedAt: session.closed_at ?? null,
      canceledBy: session.canceled_by ?? null,
      canceledAt: session.canceled_at ?? null,
      cancelReason: session.cancel_reason ?? null,
      summary: session.summary ?? null,
      items: mappedItems,
    };
  }

  async createCountSession(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreateInventoryCountSessionInput,
  ) {
    const requestHash = hashRequest({
      ingredientIds: Array.from(new Set(input.ingredientIds)).sort(),
      name: input.name?.trim() || null,
      notes: input.notes?.trim() || null,
    });

    const { data, error } = await this.db.rpc('create_inventory_count_session', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_ingredient_ids: input.ingredientIds,
      p_name: input.name?.trim() || null,
      p_notes: input.notes?.trim() || null,
      p_actor: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error || !data?.sessionId) {
      mapInventoryRpcError(error, 'Não foi possível iniciar o inventário físico');
    }

    return this.getCountSession(tenantId, storeId, data.sessionId);
  }

  async recordCountItem(
    tenantId: string,
    storeId: string,
    sessionId: string,
    ingredientId: string,
    actorId: string,
    input: RecordInventoryCountItemInput,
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

    const baseUnit = ing.unit as InventoryUnit;
    const countUnit = input.unit ?? baseUnit;
    try {
      assertCompatibleInventoryUnits(countUnit, baseUnit);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Unidade incompatível.');
    }

    const countedQtyMilli =
      input.countedQuantity != null ? convertInventoryUnitToMilli(input.countedQuantity, countUnit) : null;

    const { data, error } = await this.db.rpc('record_inventory_count_item', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_session_id: sessionId,
      p_ingredient_id: ingredientId,
      p_counted_qty_milli: countedQtyMilli,
      p_reason: input.reason?.trim() || null,
      p_notes: input.notes?.trim() || null,
      p_actor: actorId,
    });

    if (error) {
      mapInventoryRpcError(error, 'Não foi possível registrar a contagem do item');
    }

    return data;
  }

  async refreshCountSession(tenantId: string, storeId: string, sessionId: string, actorId: string) {
    const { data, error } = await this.db.rpc('refresh_inventory_count_items', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_session_id: sessionId,
      p_actor: actorId,
    });

    if (error) {
      mapInventoryRpcError(error, 'Não foi possível atualizar os saldos da sessão');
    }
    return data;
  }

  async closeCountSession(
    tenantId: string,
    storeId: string,
    sessionId: string,
    actorId: string,
    input: CloseInventoryCountSessionInput,
  ) {
    const requestHash = hashRequest({ sessionId, action: 'close' });
    const { data, error } = await this.db.rpc('close_inventory_count_session', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_session_id: sessionId,
      p_actor: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapInventoryRpcError(error, 'Não foi possível encerrar o inventário físico');
    }
    return data;
  }

  async cancelCountSession(
    tenantId: string,
    storeId: string,
    sessionId: string,
    actorId: string,
    input: CancelInventoryCountSessionInput,
  ) {
    const { data, error } = await this.db.rpc('cancel_inventory_count_session', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_session_id: sessionId,
      p_actor: actorId,
      p_reason: input.reason?.trim() || null,
    });

    if (error) {
      mapInventoryRpcError(error, 'Não foi possível cancelar o inventário físico');
    }
    return data;
  }

  private async recipeRows(factory: () => any) {
    const data: any[] = [];
    for (let offset = 0; offset < 50000; offset += 500) {
      const page = await factory().range(offset, offset + 499);
      if (page.error) return { data: [], error: page.error };
      data.push(...(page.data ?? []));
      if ((page.data ?? []).length < 500) return { data, error: null };
    }
    throw new BadRequestException('Refine o catálogo: a consulta ultrapassa o limite seguro.');
  }

  async listRecipes(tenantId: string, storeId?: string) {
    if (!storeId) throw new BadRequestException('Selecione a loja para consultar custos.');
    const [
      { data: products, error: prodErr },
      { data: variants, error: varErr },
      { data: modGroups, error: grpErr },
      { data: modOptions, error: optErr },
      { data: recipes, error: recErr },
      { data: recipeItems, error: itemErr },
      { data: ingredients, error: ingErr },
      balancesRes,
    ] = await Promise.all([
      this.recipeRows(() => this.db.from('catalog_products').select('id, name, status, product_kind').eq('tenant_id', tenantId).order('name').order('id')),
      this.recipeRows(() => this.db
        .from('catalog_variants')
        .select('id, product_id, name, price_cents, active')
        .eq('tenant_id', tenantId)
        .order('name').order('id')),
      this.recipeRows(() => this.db.from('catalog_modifier_groups').select('id, name').eq('tenant_id', tenantId).order('id')),
      this.recipeRows(() => this.db
        .from('catalog_modifier_options')
        .select('id, group_id, name, price_cents, active')
        .eq('tenant_id', tenantId)
        .order('name').order('id')),
      this.recipeRows(() => this.db
        .from('inventory_recipes')
        .select('id, target_type, variant_id, modifier_option_id, notes, updated_at')
        .eq('tenant_id', tenantId).order('id')),
      this.recipeRows(() => this.db.rpc('inventory_expanded_recipe_items', { p_tenant: tenantId, p_store: storeId }).order('recipe_id').order('ingredient_id').order('unit').order('quantity_milli')),
      this.recipeRows(() => this.db
        .from('inventory_ingredients')
        .select('id, name, unit, unit_family, unit_cost_cents, active')
        .eq('tenant_id', tenantId).order('id')),
      storeId
        ? this.recipeRows(() => this.db
            .from('inventory_store_balances')
            .select('ingredient_id, current_qty_milli, known_cost_qty_milli, known_value_cents')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId).order('ingredient_id'))
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (prodErr || varErr || grpErr || optErr || recErr || itemErr || ingErr || balancesRes.error) {
      throw new BadRequestException('Não foi possível carregar as fichas técnicas e o catálogo.');
    }

    const productMap = new Map((products ?? []).map((p) => [p.id, p]));
    const groupMap = new Map((modGroups ?? []).map((g) => [g.id, g]));
    const ingMap = new Map((ingredients ?? []).map((i) => [i.id, i]));
    const balMap = new Map(((balancesRes.data as any[]) ?? []).map((b) => [b.ingredient_id, b]));

    const itemsByRecipe = new Map<string, any[]>();
    for (const item of recipeItems ?? []) {
      const list = itemsByRecipe.get(item.recipe_id) ?? [];
      list.push(item);
      itemsByRecipe.set(item.recipe_id, list);
    }

    const mappedRecipes = (recipes ?? []).map((rec) => {
      const rawItems = itemsByRecipe.get(rec.id) ?? [];
      let totalCostCents = 0;
      let hasUnknownCost = false;

      const items = rawItems.map((ri) => {
        const ing = ingMap.get(ri.ingredient_id);
        const ingUnit = (ing?.unit ?? ri.unit) as InventoryUnit;
        const bal = balMap.get(ri.ingredient_id);
        const storeKnownQty = Number(bal?.known_cost_qty_milli ?? 0);
        const storeKnownVal = Number(bal?.known_value_cents ?? 0);
        let unitCostCents: number | null = null;
        const storeQty = Number(bal?.current_qty_milli ?? 0);
        if (storeQty > 0 && storeKnownQty > 0) {
          unitCostCents = storeKnownVal * getInventoryUnitFactorMilli(ingUnit) / storeQty;
        }
        if (storeQty <= 0 || storeKnownQty < storeQty) hasUnknownCost = true;
        const qtyMilli = Number(ri.quantity_milli);
        const itemCostCents = storeQty > 0 ? qtyMilli * storeKnownVal / storeQty : 0;
        totalCostCents += itemCostCents;
        return {
          id: ri.id ?? `${rec.id}-${ri.ingredient_id}`,
          ingredientId: ri.ingredient_id,
          ingredientName: ing?.name ?? 'Ingrediente',
          ingredientUnit: ingUnit,
          unit: ri.unit as InventoryUnit,
          quantityMilli: qtyMilli,
          quantity: convertMilliToInventoryUnit(qtyMilli, ri.unit as InventoryUnit),
          unitCostCents: unitCostCents ?? 0,
          costKnown: unitCostCents != null && storeKnownQty >= Number(bal?.current_qty_milli ?? 0),
          itemCostCents,
        };
      });

      return {
        id: rec.id,
        targetType: rec.target_type as 'variant' | 'modifier_option',
        variantId: rec.variant_id ?? null,
        modifierOptionId: rec.modifier_option_id ?? null,
        notes: rec.notes ?? null,
        totalCostCents: Math.round(totalCostCents),
        hasUnknownCost,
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
        productKind: prod?.product_kind ?? 'simple',
        variantName: v.name,
        priceFromComposition: prod?.product_kind === 'pizza',
        salePriceCents,
        active: Boolean(v.active) && (prod?.status === 'active' || (prod?.product_kind === 'pizza' && prod?.status !== 'archived')),
        recipe,
        marginCents: recipe && !recipe.hasUnknownCost && prod?.product_kind !== 'pizza' ? marginCents : null,
        marginPercent: recipe && !recipe.hasUnknownCost && prod?.product_kind !== 'pizza' ? marginPercent : null,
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
        marginCents: recipe && !recipe.hasUnknownCost ? marginCents : null,
        marginPercent: recipe && !recipe.hasUnknownCost ? marginPercent : null,
      };
    });

    return {
      variants: variantTargets,
      modifierOptions: modifierTargets,
    };
  }

  async upsertRecipe(tenantId: string, input: UpsertRecipeInput) {
    const { data, error } = await this.db.rpc('save_inventory_legacy_sheet', { p_tenant: tenantId, p_payload: input });
    if (error?.message?.includes('legacy_sheet_requires_advanced_editor')) throw new ConflictException('Esta ficha contém receitas reutilizáveis. Atualize a interface e utilize o editor avançado para alterá-la.');
    if (error) mapInventoryRpcError(error, 'Não foi possível salvar a ficha técnica. Confira as referências, unidades e quantidades.');
    return { id: data };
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
    const [
      { blockOnInsufficientStock, items },
      recentMovements,
      { count: recipesCount },
      { count: openCountSessionsCount },
    ] = await Promise.all([
      this.listIngredients(tenantId, storeId, {}),
      this.listMovements(tenantId, storeId, { limit: 8, offset: 0 }),
      this.db
        .from('inventory_recipes')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId),
      this.db
        .from('inventory_count_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('status', 'open'),
    ]);

    const activeItems = items.filter((i) => i.active);
    const lowStockItems = activeItems.filter((i) => i.isLowStock);
    const outOfStockItems = activeItems.filter((i) => i.isOutOfStock);
    const unknownCostItems = activeItems.filter((i) => i.costStatus === 'unknown');
    const partialCostItems = activeItems.filter((i) => i.costStatus === 'partial');
    const totalStockValueCents = activeItems.reduce((sum, i) => sum + i.knownValueCents, 0);

    return {
      blockOnInsufficientStock,
      summary: {
        totalIngredients: items.length,
        activeIngredients: activeItems.length,
        lowStockCount: lowStockItems.length,
        outOfStockCount: outOfStockItems.length,
        unknownCostCount: unknownCostItems.length,
        partialCostCount: partialCostItems.length,
        incompleteValuationCount: unknownCostItems.length + partialCostItems.length,
        openCountSessionsCount: openCountSessionsCount ?? 0,
        recipesCount: recipesCount ?? 0,
        totalStockValueCents,
      },
      lowStockItems: lowStockItems.slice(0, 10),
      recentMovements,
    };
  }
}

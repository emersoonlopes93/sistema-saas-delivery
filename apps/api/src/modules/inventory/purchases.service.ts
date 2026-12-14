import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  CancelPurchaseDraftInput,
  ConfirmPurchaseInput,
  CorrectPurchaseInput,
  ListPurchasesQuery,
  PriceHistoryQuery,
  RoleCode,
  SavePurchaseDraftInput,
} from '@saas/contracts';
import { getInventoryUnitFactorMilli } from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { EntitlementsService } from '../../core/guards/entitlements.service.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

function hashCanonicalRequest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function mapPurchaseRpcError(
  error: { message?: string; code?: string } | null | undefined,
  fallback: string,
): never {
  const msg = error?.message ?? '';
  if (
    error?.code === '23505' ||
    msg.includes('idempotency_key_reused') ||
    msg.includes('purchase_revision_conflict') ||
    msg.includes('purchase_revision_required') ||
    msg.includes('purchase_immutable_after_confirmation') ||
    msg.includes('purchase_not_confirmable') ||
    msg.includes('purchase_not_correctable') ||
    msg.includes('purchase_correction_blocked_financial_settlement') ||
    msg.includes('purchase_correction_blocked_insufficient_balance') ||
    msg.includes('purchase_correction_blocked_after_movement') ||
    msg.includes('purchase_correction_blocked_movement_conflict')
  ) {
    if (msg.includes('purchase_revision_conflict')) {
      throw new ConflictException(
        'Este rascunho foi atualizado por outra sessão. Recarregue a compra antes de salvar ou confirmar.',
      );
    }
    if (msg.includes('purchase_revision_required')) {
      throw new BadRequestException(
        'Informe a revisão esperada (expectedRevision) para confirmar um rascunho existente.',
      );
    }
    if (msg.includes('purchase_correction_blocked_financial_settlement')) {
      throw new ConflictException(
        'Esta compra possui conta a pagar já quitada ou parcialmente paga e não pode ser revertida automaticamente. Realize o ajuste manual de estoque e trate a quitação no Financeiro.',
      );
    }
    if (msg.includes('purchase_correction_blocked_insufficient_balance')) {
      throw new ConflictException(
        'Parte dos insumos desta compra já foi consumida ou movimentada e não há saldo suficiente para reversão automática. Utilize um ajuste de estoque ou inventário físico.',
      );
    }
    if (msg.includes('purchase_correction_blocked_after_movement') || msg.includes('purchase_correction_blocked_movement_conflict')) {
      throw new ConflictException(
        'Não foi possível recompor exatamente o saldo e custo anteriores devido a movimentações incompatíveis posteriores.',
      );
    }
    if (msg.includes('idempotency_key_reused')) {
      throw new ConflictException('Chave de idempotência já utilizada para outra compra ou payload.');
    }
    if (msg.includes('purchase_immutable_after_confirmation')) {
      throw new ConflictException('Compras confirmadas, corrigidas ou canceladas não podem ser editadas diretamente.');
    }
    throw new ConflictException(msg || 'Conflito de estado na compra.');
  }
  if (msg.includes('finance_posting_unauthorized')) {
    throw new ForbiddenException(
      'Permissão financeira necessária (`finance:manage`) para gerar obrigação financeira nesta compra.',
    );
  }
  if (
    msg.includes('purchase_not_found') ||
    msg.includes('supplier_not_found') ||
    msg.includes('ingredient_not_found') ||
    msg.includes('presentation_not_found')
  ) {
    throw new NotFoundException('Registro vinculado à compra não encontrado ou inativo nesta loja.');
  }
  if (msg.includes('prepared_item_cannot_be_purchased')) {
    throw new BadRequestException(
      'Preparos produzidos internamente não podem ser lançados em compras. Registre uma produção na aba Produção.',
    );
  }
  if (msg.includes('incompatible_unit_family')) {
    throw new BadRequestException('Unidade informada é incompatível com a família do insumo.');
  }
  if (msg.includes('invalid_payable_amount_for_purchase')) {
    throw new BadRequestException('Contas a pagar exigem valor total maior que zero.');
  }
  if (msg.includes('finance_inventory_purchase_category_missing')) {
    throw new BadRequestException('Categoria financeira de compras de estoque não configurada.');
  }
  if (msg.includes('general_discount_exceeds_net_items')) {
    throw new BadRequestException('O desconto geral não pode ultrapassar o valor líquido dos itens.');
  }
  throw new BadRequestException(msg ? `${fallback}: ${msg}` : fallback);
}

@Injectable()
export class PurchasesService {
  private readonly entitlementsService: EntitlementsService;

  constructor(private readonly supabase: SupabaseService) {
    this.entitlementsService = new EntitlementsService(supabase);
  }

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async checkFinancialIntegrationAuthorization(
    tenantId: string,
    role: RoleCode | string | undefined,
  ): Promise<{ authorized: boolean; message?: string }> {
    if (!role || !hasPermission(role as RoleCode, Permissions.FINANCE_MANAGE)) {
      return {
        authorized: false,
        message:
          'Permissão financeira necessária (`finance:manage`) para gerar ou corrigir obrigação financeira nesta compra.',
      };
    }
    const ent = await this.entitlementsService.checkTenantModules(tenantId, ['finance']);
    if (!ent.ok) {
      if (ent.reason === 'transient_error') {
        throw new ServiceUnavailableException(ent.message);
      }
      return { authorized: false, message: ent.message };
    }
    return { authorized: true };
  }

  private async assertFinancialIntegrationAuthorized(
    tenantId: string,
    role: RoleCode | string | undefined,
  ): Promise<void> {
    const check = await this.checkFinancialIntegrationAuthorization(tenantId, role);
    if (!check.authorized) {
      throw new ForbiddenException(check.message);
    }
  }

  async list(tenantId: string, storeId: string, query: ListPurchasesQuery) {
    let pQuery = this.db
      .from('inventory_purchases')
      .select(
        'id, tenant_id, store_id, supplier_id, supplier_name_snapshot, supplier_tax_id_snapshot, supplier_snapshot, purchase_date, document_ref, status, revision, items_subtotal_cents, item_discounts_cents, general_discount_cents, freight_cents, other_expenses_cents, total_cost_cents, notes, financial_mode, payable_id, due_date, payment_method, payment_proof_ref, confirmed_at, confirmed_by, canceled_at, cancel_reason, corrected_at, correction_reason, created_at, updated_at',
        { count: 'exact' },
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('purchase_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(query.offset, query.offset + query.limit - 1);

    if (query.status) pQuery = pQuery.eq('status', query.status);
    if (query.supplierId) pQuery = pQuery.eq('supplier_id', query.supplierId);
    if (query.startDate) pQuery = pQuery.gte('purchase_date', query.startDate);
    if (query.endDate) pQuery = pQuery.lte('purchase_date', query.endDate);
    if (query.search?.trim()) {
      const term = `%${query.search.trim()}%`;
      pQuery = pQuery.or(`document_ref.ilike.${term},supplier_name_snapshot.ilike.${term}`);
    }

    if (query.ingredientId) {
      const { data: matchingIds, error: matchErr } = await this.db
        .from('inventory_purchase_items')
        .select('purchase_id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('ingredient_id', query.ingredientId);
      if (matchErr) {
        throw new BadRequestException('Não foi possível filtrar compras por insumo.');
      }
      const ids = Array.from(new Set((matchingIds ?? []).map((x: any) => String(x.purchase_id))));
      if (ids.length === 0) {
        return { items: [], total: 0 };
      }
      pQuery = pQuery.in('id', ids);
    }

    const { data: purchases, error, count } = await pQuery;
    if (error) {
      throw new BadRequestException('Não foi possível listar as compras.');
    }

    const rows = purchases ?? [];
    const purchaseIds = rows.map((r: any) => String(r.id));
    const payableIds = rows.map((r: any) => r.payable_id).filter(Boolean).map(String);

    const [itemsRes, payablesRes] = await Promise.all([
      purchaseIds.length > 0
        ? this.db
            .from('inventory_purchase_items')
            .select(
              'id, purchase_id, ingredient_id, ingredient_name_snapshot, reference_unit, presentation_id, presentation_snapshot, input_quantity, input_unit, base_qty_milli, pricing_mode, entered_unit_price_cents, gross_line_cents, item_discount_cents, net_supplier_cents, allocated_general_discount_cents, allocated_freight_cents, allocated_other_expenses_cents, allocated_total_cost_cents, effective_unit_cost_cents, effective_presentation_cost_cents, movement_id, negative_absorbed_qty_milli, negative_absorbed_value_cents, landed_known_qty_milli, landed_known_value_cents, sort_order',
            )
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('purchase_id', purchaseIds)
            .order('sort_order', { ascending: true })
        : Promise.resolve({ data: [], error: null }),
      payableIds.length > 0
        ? this.db
            .from('finance_payables')
            .select('id, status, paid_amount_cents')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('id', payableIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (itemsRes.error || payablesRes.error) {
      throw new BadRequestException('Não foi possível carregar os itens das compras.');
    }

    const itemsByPurchase = new Map<string, any[]>();
    for (const it of itemsRes.data ?? []) {
      const pid = String(it.purchase_id);
      const list = itemsByPurchase.get(pid) ?? [];
      list.push({
        id: String(it.id),
        ingredientId: String(it.ingredient_id),
        ingredientName: String(it.ingredient_name_snapshot),
        referenceUnit: it.reference_unit,
        presentationId: it.presentation_id ?? null,
        presentationSnapshot: it.presentation_snapshot ?? null,
        inputQuantity: Number(it.input_quantity),
        inputUnit: it.input_unit,
        baseQtyMilli: Number(it.base_qty_milli),
        pricingMode: it.pricing_mode,
        enteredUnitPriceCents: Number(it.entered_unit_price_cents),
        grossLineCents: Number(it.gross_line_cents),
        itemDiscountCents: Number(it.item_discount_cents),
        netSupplierCents: Number(it.net_supplier_cents),
        allocatedGeneralDiscountCents: Number(it.allocated_general_discount_cents),
        allocatedFreightCents: Number(it.allocated_freight_cents),
        allocatedOtherExpensesCents: Number(it.allocated_other_expenses_cents),
        allocatedTotalCostCents: Number(it.allocated_total_cost_cents),
        effectiveUnitCostCents: Number(it.effective_unit_cost_cents),
        effectivePresentationCostCents:
          it.effective_presentation_cost_cents != null
            ? Number(it.effective_presentation_cost_cents)
            : null,
        movementId: it.movement_id ?? null,
        negativeAbsorbedQtyMilli: Number(it.negative_absorbed_qty_milli ?? 0),
        negativeAbsorbedValueCents: Number(it.negative_absorbed_value_cents ?? 0),
        landedKnownQtyMilli: Number(it.landed_known_qty_milli ?? 0),
        landedKnownValueCents: Number(it.landed_known_value_cents ?? 0),
      });
      itemsByPurchase.set(pid, list);
    }

    const payableById = new Map<string, any>();
    for (const fp of payablesRes.data ?? []) {
      payableById.set(String(fp.id), fp);
    }

    return {
      items: rows.map((p: any) => {
        const fp = p.payable_id ? payableById.get(String(p.payable_id)) : null;
        return {
          id: String(p.id),
          tenantId: String(p.tenant_id),
          storeId: String(p.store_id),
          supplierId: p.supplier_id ?? null,
          supplierName: p.supplier_name_snapshot ?? null,
          supplierTaxId: p.supplier_tax_id_snapshot ?? null,
          supplierSnapshot: p.supplier_snapshot ?? null,
          purchaseDate: String(p.purchase_date),
          documentRef: p.document_ref ?? null,
          status: p.status,
          revision: Number(p.revision),
          itemsSubtotalCents: Number(p.items_subtotal_cents),
          itemDiscountsCents: Number(p.item_discounts_cents),
          generalDiscountCents: Number(p.general_discount_cents),
          freightCents: Number(p.freight_cents),
          otherExpensesCents: Number(p.other_expenses_cents),
          totalCostCents: Number(p.total_cost_cents),
          notes: p.notes ?? null,
          financialMode: p.financial_mode,
          payableId: p.payable_id ?? null,
          payableStatus: fp?.status ?? null,
          payablePaidCents: fp?.paid_amount_cents != null ? Number(fp.paid_amount_cents) : null,
          dueDate: p.due_date ?? null,
          paymentMethod: p.payment_method ?? null,
          paymentProofRef: p.payment_proof_ref ?? null,
          confirmedAt: p.confirmed_at ?? null,
          confirmedBy: p.confirmed_by ?? null,
          canceledAt: p.canceled_at ?? null,
          cancelReason: p.cancel_reason ?? null,
          correctedAt: p.corrected_at ?? null,
          correctionReason: p.correction_reason ?? null,
          createdAt: String(p.created_at),
          updatedAt: String(p.updated_at),
          items: itemsByPurchase.get(String(p.id)) ?? [],
        };
      }),
      total: count ?? rows.length,
    };
  }

  async getOne(tenantId: string, storeId: string, purchaseId: string) {
    const { data, error } = await this.db.rpc('inventory_purchase_json', {
      p_purchase_id: purchaseId,
    });

    if (error || !data || (data as any).tenantId !== tenantId || (data as any).storeId !== storeId) {
      throw new NotFoundException('Compra não encontrada nesta loja.');
    }

    const row = data as any;
    if (row.payableId) {
      const { data: fp } = await this.db
        .from('finance_payables')
        .select('status, paid_amount_cents')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', row.payableId)
        .maybeSingle();
      row.payableStatus = fp?.status ?? null;
      row.payablePaidCents = fp?.paid_amount_cents != null ? Number(fp.paid_amount_cents) : null;
    }

    return row;
  }

  async saveDraft(
    tenantId: string,
    storeId: string,
    actorId: string,
    role: RoleCode | string | undefined,
    input: SavePurchaseDraftInput,
  ) {
    if (input.financialMode && input.financialMode !== 'inventory_only') {
      await this.assertFinancialIntegrationAuthorized(tenantId, role);
    }

    const { data, error } = await this.db.rpc('save_inventory_purchase_draft', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor: actorId,
      p_payload: input,
    });

    if (error) {
      mapPurchaseRpcError(error, 'Não foi possível salvar o rascunho da compra');
    }

    return data;
  }

  async cancelDraft(
    tenantId: string,
    storeId: string,
    purchaseId: string,
    actorId: string,
    input: CancelPurchaseDraftInput,
  ) {
    const { data, error } = await this.db.rpc('cancel_inventory_purchase_draft', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_purchase_id: purchaseId,
      p_actor: actorId,
      p_reason: input.reason ?? null,
    });

    if (error) {
      mapPurchaseRpcError(error, 'Não foi possível cancelar o rascunho da compra');
    }

    return data;
  }

  async confirm(
    tenantId: string,
    storeId: string,
    purchaseId: string | null,
    actorId: string,
    role: RoleCode | string | undefined,
    input: ConfirmPurchaseInput,
  ) {
    const expectedRevision = input.expectedRevision ?? input.payload?.expectedRevision ?? null;
    if (purchaseId && expectedRevision == null) {
      throw new BadRequestException(
        'Informe a revisão esperada (expectedRevision) para confirmar um rascunho existente.',
      );
    }

    const finAuth = await this.checkFinancialIntegrationAuthorization(tenantId, role);
    let effectiveFinancialMode = input.payload?.financialMode ?? null;
    if (!effectiveFinancialMode && purchaseId) {
      const { data: existingDraft, error: draftErr } = await this.db
        .from('inventory_purchases')
        .select('financial_mode, revision, status')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', purchaseId)
        .maybeSingle();
      if (draftErr) {
        throw new ServiceUnavailableException(
          'Não foi possível consultar o rascunho da compra para validar a confirmação.',
        );
      }
      effectiveFinancialMode = existingDraft?.financial_mode ?? 'inventory_only';
    }

    if (effectiveFinancialMode && effectiveFinancialMode !== 'inventory_only' && !finAuth.authorized) {
      throw new ForbiddenException(finAuth.message);
    }

    const requestHash = hashCanonicalRequest({
      tenantId,
      storeId,
      purchaseId,
      expectedRevision,
      payload: input.payload ?? null,
    });

    const { data, error } = await this.db.rpc('confirm_inventory_purchase', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_purchase_id: purchaseId,
      p_actor: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_payload: input.payload ?? null,
      p_expected_revision: expectedRevision,
      p_allow_finance_posting: finAuth.authorized,
    });

    if (error) {
      mapPurchaseRpcError(error, 'Não foi possível confirmar o recebimento da compra');
    }

    return data;
  }

  async correct(
    tenantId: string,
    storeId: string,
    purchaseId: string,
    actorId: string,
    role: RoleCode | string | undefined,
    input: CorrectPurchaseInput,
  ) {
    const { data: existing, error: existingErr } = await this.db
      .from('inventory_purchases')
      .select('id, payable_id, financial_mode')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', purchaseId)
      .maybeSingle();

    if (existingErr) {
      throw new ServiceUnavailableException('Não foi possível consultar a compra para correção.');
    }

    if (!existing) {
      throw new NotFoundException('Compra não encontrada nesta loja.');
    }

    if (existing.payable_id || existing.financial_mode !== 'inventory_only') {
      await this.assertFinancialIntegrationAuthorized(tenantId, role);
    }

    const requestHash = hashCanonicalRequest({
      tenantId,
      storeId,
      purchaseId,
      reason: input.reason.trim(),
    });

    const { data, error } = await this.db.rpc('correct_inventory_purchase', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_purchase_id: purchaseId,
      p_actor: actorId,
      p_reason: input.reason.trim(),
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapPurchaseRpcError(error, 'Não foi possível corrigir a compra');
    }

    return data;
  }

  async getPriceHistoryAndComparison(
    tenantId: string,
    storeId: string,
    query: PriceHistoryQuery,
  ) {
    let itemsQuery = this.db
      .from('inventory_purchase_items')
      .select(
        'id, purchase_id, ingredient_id, ingredient_name_snapshot, reference_unit, presentation_id, presentation_snapshot, input_quantity, input_unit, base_qty_milli, entered_unit_price_cents, gross_line_cents, item_discount_cents, net_supplier_cents, allocated_total_cost_cents, effective_unit_cost_cents, effective_presentation_cost_cents, created_at, inventory_purchases!inner(id, purchase_date, document_ref, status, supplier_id, supplier_name_snapshot)',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('inventory_purchases.status', 'confirmed')
      .order('created_at', { ascending: false })
      .limit(query.limit);

    if (query.ingredientId) itemsQuery = itemsQuery.eq('ingredient_id', query.ingredientId);
    if (query.presentationId) itemsQuery = itemsQuery.eq('presentation_id', query.presentationId);
    if (query.supplierId) itemsQuery = itemsQuery.eq('inventory_purchases.supplier_id', query.supplierId);
    if (query.startDate) itemsQuery = itemsQuery.gte('inventory_purchases.purchase_date', query.startDate);
    if (query.endDate) itemsQuery = itemsQuery.lte('inventory_purchases.purchase_date', query.endDate);

    const { data: rows, error } = await itemsQuery;
    if (error) {
      throw new BadRequestException('Não foi possível consultar o histórico e comparação de preços.');
    }

    const entries = (rows ?? []).map((row: any) => {
      const p = row.inventory_purchases;
      const baseQtyMilli = Number(row.base_qty_milli);
      const factor = getInventoryUnitFactorMilli(row.reference_unit);
      const netSupplierUnitCostCents =
        baseQtyMilli > 0 ? Number(((Number(row.net_supplier_cents) * factor) / baseQtyMilli).toFixed(6)) : 0;

      return {
        purchaseItemId: String(row.id),
        purchaseId: String(row.purchase_id),
        purchaseDate: String(p.purchase_date),
        documentRef: p.document_ref ?? null,
        supplierId: p.supplier_id ?? null,
        supplierName: p.supplier_name_snapshot ?? 'Compra avulsa',
        ingredientId: String(row.ingredient_id),
        ingredientName: String(row.ingredient_name_snapshot),
        referenceUnit: row.reference_unit,
        presentationId: row.presentation_id ?? null,
        presentationName: (row.presentation_snapshot as any)?.name ?? null,
        inputQuantity: Number(row.input_quantity),
        inputUnit: row.input_unit,
        baseQtyMilli,
        supplierPriceCents: Number(row.net_supplier_cents),
        supplierUnitCostCents: netSupplierUnitCostCents,
        landedTotalCostCents: Number(row.allocated_total_cost_cents),
        effectiveUnitCostCents: Number(row.effective_unit_cost_cents),
        effectivePresentationCostCents:
          row.effective_presentation_cost_cents != null
            ? Number(row.effective_presentation_cost_cents)
            : null,
      };
    });

    entries.sort((a, b) => (a.purchaseDate < b.purchaseDate ? 1 : a.purchaseDate > b.purchaseDate ? -1 : 0));

    // Normalized comparison grouped by (ingredientId, supplierKey)
    const supplierComparisonMap = new Map<
      string,
      {
        ingredientId: string;
        ingredientName: string;
        referenceUnit: string;
        supplierId: string | null;
        supplierName: string;
        lastPurchaseDate: string;
        lastEffectiveUnitCostCents: number;
        lastSupplierUnitCostCents: number;
        previousEffectiveUnitCostCents: number | null;
        variationPercent: number | null;
        minEffectiveUnitCostCents: number;
        maxEffectiveUnitCostCents: number;
        purchaseCount: number;
      }
    >();

    for (const entry of entries) {
      const supKey = `${entry.ingredientId}:${entry.supplierId ?? entry.supplierName}`;
      const existing = supplierComparisonMap.get(supKey);
      if (!existing) {
        supplierComparisonMap.set(supKey, {
          ingredientId: entry.ingredientId,
          ingredientName: entry.ingredientName,
          referenceUnit: entry.referenceUnit,
          supplierId: entry.supplierId,
          supplierName: entry.supplierName,
          lastPurchaseDate: entry.purchaseDate,
          lastEffectiveUnitCostCents: entry.effectiveUnitCostCents,
          lastSupplierUnitCostCents: entry.supplierUnitCostCents,
          previousEffectiveUnitCostCents: null,
          variationPercent: null,
          minEffectiveUnitCostCents: entry.effectiveUnitCostCents,
          maxEffectiveUnitCostCents: entry.effectiveUnitCostCents,
          purchaseCount: 1,
        });
      } else {
        existing.purchaseCount += 1;
        if (existing.previousEffectiveUnitCostCents === null) {
          existing.previousEffectiveUnitCostCents = entry.effectiveUnitCostCents;
          if (existing.previousEffectiveUnitCostCents > 0) {
            existing.variationPercent = Number(
              (
                ((existing.lastEffectiveUnitCostCents - existing.previousEffectiveUnitCostCents) /
                  existing.previousEffectiveUnitCostCents) *
                100
              ).toFixed(2),
            );
          }
        }
        existing.minEffectiveUnitCostCents = Math.min(
          existing.minEffectiveUnitCostCents,
          entry.effectiveUnitCostCents,
        );
        existing.maxEffectiveUnitCostCents = Math.max(
          existing.maxEffectiveUnitCostCents,
          entry.effectiveUnitCostCents,
        );
      }
    }

    const comparisons = Array.from(supplierComparisonMap.values()).sort(
      (a, b) =>
        a.ingredientName.localeCompare(b.ingredientName) ||
        a.lastEffectiveUnitCostCents - b.lastEffectiveUnitCostCents,
    );

    return {
      entries,
      comparisons,
    };
  }
}

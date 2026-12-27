import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  CancelFinanceItemInput,
  CashFlowEntry,
  CashFlowResponse,
  CreateFinanceCategoryInput,
  CreateManualReceivableInput,
  CreatePayableInput,
  DreCategoryLine,
  DreResponse,
  FinanceCategory,
  FinanceDreGroup,
  FinanceOverviewResponse,
  FinancePeriodQuery,
  FinanceTrendPoint,
  ListPayablesQuery,
  ListReconciliationQuery,
  ListReceivablesQuery,
  PayableDetail,
  PayablesListResponse,
  PayableSummary,
  ReceivableEventItem,
  ReceivableItem,
  ReceivablesListResponse,
  ReconcileOrderPaymentInput,
  ReconciliationItem,
  ReconciliationResponse,
  SettleManualReceivableInput,
  SettlePayableInput,
  UpdateFinanceCategoryInput,
  UpdatePayableInput,
} from '@saas/contracts';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  formatDateInTimezone,
  resolveFinanceDateRange,
  resolveStoreTimezone,
} from '../../core/utils/timezone.js';

function hashPayload(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function mapRpcError(error: { message?: string; code?: string }): never {
  const msg = error.message ?? 'Erro inesperado no módulo financeiro';
  if (msg.includes('idempotency_key_mismatch')) {
    throw new BadRequestException('Chave de idempotência já utilizada com dados divergentes');
  }
  if (msg.includes('idempotency_key_required')) {
    throw new BadRequestException('Chave de idempotência obrigatória');
  }
  if (msg.includes('payable_not_found') || msg.includes('receivable_not_found') || msg.includes('order_not_found')) {
    throw new NotFoundException('Registro financeiro não encontrado');
  }
  if (
    msg.includes('payable_canceled') ||
    msg.includes('payable_already_paid') ||
    msg.includes('cannot_cancel_settled_payable') ||
    msg.includes('receivable_canceled') ||
    msg.includes('receivable_already_received') ||
    msg.includes('cannot_cancel_settled_receivable')
  ) {
    throw new ConflictException('Operação não permitida para o estado atual do título');
  }
  if (
    msg.includes('settlement_exceeds_remaining_balance') ||
    msg.includes('invalid_settlement_amount') ||
    msg.includes('invalid_informed_amount') ||
    msg.includes('cancel_reason_required')
  ) {
    throw new BadRequestException('Valor ou justificativa inválida para liquidação/cancelamento');
  }
  throw new InternalServerErrorException('Falha ao processar operação financeira');
}

@Injectable()
export class FinanceService {
  constructor(private readonly supabase: SupabaseService) { }

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async getStoreTimezone(tenantId: string, storeId: string): Promise<string> {
    const { data, error } = await this.db
      .from('stores')
      .select('settings')
      .eq('tenant_id', tenantId)
      .eq('id', storeId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar o fuso horário da loja');
    }
    const rawSettings =
      data?.settings && typeof data.settings === 'object'
        ? (data.settings as Record<string, unknown>)
        : null;
    return resolveStoreTimezone(rawSettings?.timezone).timezone;
  }

  private async ensureDefaultCategories(tenantId: string): Promise<void> {
    const { error } = await this.db.rpc('ensure_default_finance_categories', {
      p_tenant_id: tenantId,
    });
    if (error) {
      throw new InternalServerErrorException('Não foi possível inicializar categorias financeiras');
    }
  }

  // ===========================================================================
  // CATEGORIAS FINANCEIRAS
  // ===========================================================================

  async listCategories(tenantId: string): Promise<FinanceCategory[]> {
    await this.ensureDefaultCategories(tenantId);
    const { data, error } = await this.db
      .from('finance_categories')
      .select('id, tenant_id, code, name, kind, dre_group, active, is_system, created_at, updated_at')
      .eq('tenant_id', tenantId)
      .order('kind', { ascending: true })
      .order('name', { ascending: true });

    if (error) {
      throw new InternalServerErrorException('Não foi possível listar categorias financeiras');
    }

    return (data ?? []).map((row: any) => ({
      id: row.id,
      tenantId: row.tenant_id,
      code: row.code ?? null,
      name: row.name,
      kind: row.kind,
      dreGroup: row.dre_group,
      active: Boolean(row.active),
      isSystem: Boolean(row.is_system),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  async createCategory(
    tenantId: string,
    actorId: string,
    input: CreateFinanceCategoryInput,
  ): Promise<FinanceCategory> {
    await this.ensureDefaultCategories(tenantId);

    const { data, error } = await this.db
      .from('finance_categories')
      .insert({
        tenant_id: tenantId,
        name: input.name.trim(),
        kind: input.kind,
        dre_group: input.dreGroup,
        active: true,
        is_system: false,
      })
      .select('id, tenant_id, code, name, kind, dre_group, active, is_system, created_at, updated_at')
      .single();

    if (error) {
      if (error.code === '23505') {
        throw new ConflictException('Já existe uma categoria com este nome e tipo');
      }
      throw new InternalServerErrorException('Não foi possível criar categoria financeira');
    }

    await this.db.from('finance_audit_logs').insert({
      tenant_id: tenantId,
      entity_type: 'category',
      entity_id: data.id,
      action: 'create',
      actor_user_id: actorId,
      payload_json: { name: data.name, kind: data.kind, dre_group: data.dre_group },
    });

    return {
      id: data.id,
      tenantId: data.tenant_id,
      code: data.code ?? null,
      name: data.name,
      kind: data.kind,
      dreGroup: data.dre_group,
      active: Boolean(data.active),
      isSystem: Boolean(data.is_system),
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async updateCategory(
    tenantId: string,
    categoryId: string,
    actorId: string,
    input: UpdateFinanceCategoryInput,
  ): Promise<FinanceCategory> {
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.dreGroup !== undefined) patch.dre_group = input.dreGroup;
    if (input.active !== undefined) patch.active = input.active;

    if (Object.keys(patch).length === 0) {
      throw new BadRequestException('Nenhum campo informado para atualização');
    }

    const { data, error } = await this.db
      .from('finance_categories')
      .update(patch)
      .eq('tenant_id', tenantId)
      .eq('id', categoryId)
      .select('id, tenant_id, code, name, kind, dre_group, active, is_system, created_at, updated_at')
      .maybeSingle();

    if (error) {
      if (error.code === '23505') {
        throw new ConflictException('Já existe outra categoria com este nome');
      }
      throw new InternalServerErrorException('Não foi possível atualizar categoria');
    }
    if (!data) {
      throw new NotFoundException('Categoria financeira não encontrada');
    }

    await this.db.from('finance_audit_logs').insert({
      tenant_id: tenantId,
      entity_type: 'category',
      entity_id: data.id,
      action: 'update',
      actor_user_id: actorId,
      payload_json: patch,
    });

    return {
      id: data.id,
      tenantId: data.tenant_id,
      code: data.code ?? null,
      name: data.name,
      kind: data.kind,
      dreGroup: data.dre_group,
      active: Boolean(data.active),
      isSystem: Boolean(data.is_system),
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  // ===========================================================================
  // CONTAS A PAGAR
  // ===========================================================================

  async listPayables(
    tenantId: string,
    storeId: string,
    query: ListPayablesQuery,
    options?: { canViewEmployeeComp?: boolean },
  ): Promise<PayablesListResponse> {
    const canViewEmployeeComp = options?.canViewEmployeeComp === true;
    const timezone = await this.getStoreTimezone(tenantId, storeId);
    const todayStr = formatDateInTimezone(new Date(), timezone);

    const { data: allRows, error } = await this.db
      .from('finance_payables')
      .select(`
        id, store_id, category_id, supplier_name, description,
        amount_cents, paid_amount_cents, competence_date, due_date,
        paid_at, payment_method, status, document_ref, notes, created_at,
        employee_settlement_id, employee_advance_id,
        finance_categories!inner(name, dre_group)
      `)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('due_date', { ascending: true })
      .order('created_at', { ascending: false });

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar contas a pagar');
    }

    const mappedAll: Array<PayableSummary & { isEmployeeLinked: boolean }> = (allRows ?? []).map((row: any) => {
      const remainingCents = Math.max(0, row.amount_cents - row.paid_amount_cents);
      const isOverdue =
        (row.status === 'open' || row.status === 'partially_paid') &&
        row.due_date < todayStr;
      return {
        id: row.id,
        storeId: row.store_id,
        categoryId: row.category_id,
        categoryName: row.finance_categories?.name ?? 'Sem categoria',
        categoryDreGroup: (row.finance_categories?.dre_group ?? 'operating_expense') as FinanceDreGroup,
        supplierName: row.supplier_name,
        description: row.description,
        amountCents: row.amount_cents,
        paidAmountCents: row.paid_amount_cents,
        remainingCents,
        competenceDate: row.competence_date,
        dueDate: row.due_date,
        paidAt: row.paid_at ?? null,
        paymentMethod: row.payment_method ?? null,
        status: row.status,
        isOverdue,
        documentRef: row.document_ref ?? null,
        notes: row.notes ?? null,
        createdAt: row.created_at,
        isEmployeeLinked: Boolean(row.employee_settlement_id || row.employee_advance_id),
      };
    });

    // Totais agregados preservam todas as obrigações da loja sem expor nomes/IDs de funcionários.
    const overview = mappedAll.reduce(
      (acc, item) => {
        if (item.status === 'open' || item.status === 'partially_paid') {
          acc.openTotalCents += item.remainingCents;
          if (item.isOverdue) {
            acc.overdueTotalCents += item.remainingCents;
            acc.overdueCount += 1;
          }
        }
        if (item.status !== 'canceled') {
          acc.paidTotalCents += item.paidAmountCents;
        }
        return acc;
      },
      { openTotalCents: 0, overdueTotalCents: 0, overdueCount: 0, paidTotalCents: 0 },
    );

    // Linhas nominais de funcionários só são retornadas para quem possui EMPLOYEES_COMPENSATION_VIEW.
    const mapped: PayableSummary[] = mappedAll
      .filter((item) => canViewEmployeeComp || !item.isEmployeeLinked)
      .map(({ isEmployeeLinked: _ignore, ...rest }) => rest);

    const supplierSearch = query.supplier?.trim().toLowerCase();
    const filtered = mapped.filter((item) => {
      if (query.status === 'overdue') {
        if (!item.isOverdue) return false;
      } else if (query.status !== 'all' && item.status !== query.status) {
        return false;
      }
      if (query.categoryId && item.categoryId !== query.categoryId) return false;
      if (supplierSearch && !item.supplierName.toLowerCase().includes(supplierSearch)) {
        return false;
      }
      if (query.dueStart && item.dueDate < query.dueStart) return false;
      if (query.dueEnd && item.dueDate > query.dueEnd) return false;
      return true;
    });

    return {
      items: filtered.slice(query.offset, query.offset + query.limit),
      total: filtered.length,
      overview,
    };
  }

  async getPayableDetail(
    tenantId: string,
    storeId: string,
    payableId: string,
    options?: { canViewEmployeeComp?: boolean },
  ): Promise<PayableDetail> {
    const canViewEmployeeComp = options?.canViewEmployeeComp === true;
    const timezone = await this.getStoreTimezone(tenantId, storeId);
    const todayStr = formatDateInTimezone(new Date(), timezone);

    const { data: row, error } = await this.db
      .from('finance_payables')
      .select(`
        id, store_id, category_id, supplier_name, description,
        amount_cents, paid_amount_cents, competence_date, due_date,
        paid_at, payment_method, status, document_ref, notes,
        cancel_reason, canceled_at, created_at,
        employee_settlement_id, employee_advance_id,
        finance_categories!inner(name, dre_group)
      `)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', payableId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar detalhe da conta a pagar');
    }
    if (!row) {
      throw new NotFoundException('Conta a pagar não encontrada');
    }
    if (((row as any).employee_settlement_id || (row as any).employee_advance_id) && !canViewEmployeeComp) {
      throw new ForbiddenException('Sem permissão para consultar títulos de funcionários');
    }

    const { data: settlements, error: settleError } = await this.db
      .from('finance_payable_settlements')
      .select('id, payable_id, amount_cents, payment_method, settled_at, proof_reference, notes, performed_by_user_id')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('payable_id', payableId)
      .order('settled_at', { ascending: false });

    if (settleError) {
      throw new InternalServerErrorException('Não foi possível consultar liquidações da conta');
    }

    const remainingCents = Math.max(0, row.amount_cents - row.paid_amount_cents);
    const isOverdue =
      (row.status === 'open' || row.status === 'partially_paid') &&
      row.due_date < todayStr;

    return {
      id: row.id,
      storeId: row.store_id,
      categoryId: row.category_id,
      categoryName: (row as any).finance_categories?.name ?? 'Sem categoria',
      categoryDreGroup: ((row as any).finance_categories?.dre_group ?? 'operating_expense') as FinanceDreGroup,
      supplierName: row.supplier_name,
      description: row.description,
      amountCents: row.amount_cents,
      paidAmountCents: row.paid_amount_cents,
      remainingCents,
      competenceDate: row.competence_date,
      dueDate: row.due_date,
      paidAt: row.paid_at ?? null,
      paymentMethod: row.payment_method ?? null,
      status: row.status,
      isOverdue,
      documentRef: row.document_ref ?? null,
      notes: row.notes ?? null,
      createdAt: row.created_at,
      cancelReason: row.cancel_reason ?? null,
      canceledAt: row.canceled_at ?? null,
      settlements: (settlements ?? []).map((s: any) => ({
        id: s.id,
        payableId: s.payable_id,
        amountCents: s.amount_cents,
        paymentMethod: s.payment_method,
        settledAt: s.settled_at,
        proofReference: s.proof_reference ?? null,
        notes: s.notes ?? null,
        performedByUserId: s.performed_by_user_id,
      })),
    };
  }

  async createPayable(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreatePayableInput,
  ): Promise<PayableDetail> {
    const requestHash = hashPayload({
      categoryId: input.categoryId,
      supplierName: input.supplierName.trim(),
      description: input.description.trim(),
      amountCents: input.amountCents,
      competenceDate: input.competenceDate,
      dueDate: input.dueDate,
    });

    const { data: existing } = await this.db
      .from('finance_payables')
      .select('id, request_hash')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('idempotency_key', input.idempotencyKey)
      .maybeSingle();

    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new BadRequestException('Chave de idempotência já utilizada com dados divergentes');
      }
      return this.getPayableDetail(tenantId, storeId, existing.id);
    }

    const { data: cat } = await this.db
      .from('finance_categories')
      .select('id, kind')
      .eq('tenant_id', tenantId)
      .eq('id', input.categoryId)
      .maybeSingle();

    if (!cat) {
      throw new BadRequestException('Categoria financeira não encontrada para este estabelecimento');
    }

    const { data: inserted, error } = await this.db
      .from('finance_payables')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        category_id: input.categoryId,
        supplier_name: input.supplierName.trim(),
        description: input.description.trim(),
        amount_cents: input.amountCents,
        paid_amount_cents: 0,
        competence_date: input.competenceDate,
        due_date: input.dueDate,
        payment_method: input.paymentMethod ?? null,
        status: 'open',
        document_ref: input.documentRef?.trim() || null,
        notes: input.notes?.trim() || null,
        created_by_user_id: actorId,
        idempotency_key: input.idempotencyKey,
        request_hash: requestHash,
      })
      .select('id')
      .single();

    if (error) {
      if (error.code === '23505') {
        const { data: replay } = await this.db
          .from('finance_payables')
          .select('id, request_hash')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('idempotency_key', input.idempotencyKey)
          .maybeSingle();
        if (replay && replay.request_hash === requestHash) {
          return this.getPayableDetail(tenantId, storeId, replay.id);
        }
        throw new BadRequestException('Chave de idempotência em conflito');
      }
      throw new InternalServerErrorException('Não foi possível cadastrar conta a pagar');
    }

    await this.db.from('finance_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      entity_type: 'payable',
      entity_id: inserted.id,
      action: 'create',
      actor_user_id: actorId,
      payload_json: {
        supplier_name: input.supplierName.trim(),
        amount_cents: input.amountCents,
        due_date: input.dueDate,
      },
    });

    return this.getPayableDetail(tenantId, storeId, inserted.id);
  }

  async updatePayable(
    tenantId: string,
    storeId: string,
    payableId: string,
    actorId: string,
    input: UpdatePayableInput,
    options?: { canManageEmployeePayments?: boolean },
  ): Promise<PayableDetail> {
    const canManageEmployeePayments = options?.canManageEmployeePayments === true;
    const { data: current, error: fetchError } = await this.db
      .from('finance_payables')
      .select('id, status, paid_amount_cents, employee_settlement_id, employee_advance_id')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', payableId)
      .maybeSingle();

    if (fetchError) {
      throw new InternalServerErrorException('Erro ao consultar conta a pagar');
    }
    if (!current) {
      throw new NotFoundException('Conta a pagar não encontrada');
    }
    if (((current as any).employee_settlement_id || (current as any).employee_advance_id) && !canManageEmployeePayments) {
      throw new ForbiddenException('Sem permissão para alterar títulos de funcionários');
    }
    if (current.status === 'paid' || current.status === 'canceled' || current.paid_amount_cents > 0) {
      throw new ConflictException(
        'Não é permitido alterar títulos já liquidados, parcialmente pagos ou cancelados',
      );
    }

    if (input.categoryId) {
      const { data: cat } = await this.db
        .from('finance_categories')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('id', input.categoryId)
        .maybeSingle();
      if (!cat) {
        throw new BadRequestException('Categoria financeira inválida');
      }
    }

    const patch: Record<string, unknown> = {};
    if (input.categoryId !== undefined) patch.category_id = input.categoryId;
    if (input.supplierName !== undefined) patch.supplier_name = input.supplierName.trim();
    if (input.description !== undefined) patch.description = input.description.trim();
    if (input.competenceDate !== undefined) patch.competence_date = input.competenceDate;
    if (input.dueDate !== undefined) patch.due_date = input.dueDate;
    if (input.documentRef !== undefined) patch.document_ref = input.documentRef?.trim() || null;
    if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;

    if (Object.keys(patch).length === 0) {
      return this.getPayableDetail(tenantId, storeId, payableId);
    }

    const { error: updateError } = await this.db
      .from('finance_payables')
      .update(patch)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', payableId);

    if (updateError) {
      throw new InternalServerErrorException('Não foi possível atualizar conta a pagar');
    }

    await this.db.from('finance_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      entity_type: 'payable',
      entity_id: payableId,
      action: 'update',
      actor_user_id: actorId,
      payload_json: patch,
    });

    return this.getPayableDetail(tenantId, storeId, payableId);
  }

  async settlePayable(
    tenantId: string,
    storeId: string,
    payableId: string,
    actorId: string,
    input: SettlePayableInput,
    options?: { canManageEmployeePayments?: boolean },
  ) {
    const canManageEmployeePayments = options?.canManageEmployeePayments === true;
    if (!canManageEmployeePayments) {
      const { data: linked, error: linkErr } = await this.db
        .from('finance_payables')
        .select('employee_settlement_id, employee_advance_id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', payableId)
        .maybeSingle();
      if (linkErr) {
        throw new InternalServerErrorException('Não foi possível validar o vínculo do título');
      }
      if (!linked) {
        throw new NotFoundException('Conta a pagar não encontrada');
      }
      if ((linked as any).employee_settlement_id || (linked as any).employee_advance_id) {
        throw new ForbiddenException('Sem permissão para baixar pagamentos de funcionários');
      }
    }

    // Preserva hash legado para compatibilidade total de replay de chaves históricas
    const requestHash = hashPayload({
      payableId,
      amountCents: input.amountCents,
      paymentMethod: input.paymentMethod,
      proofReference: input.proofReference?.trim() || null,
    });

    const { data, error } = await this.db.rpc('settle_finance_payable', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_payable_id: payableId,
      p_amount_cents: input.amountCents,
      p_payment_method: input.paymentMethod,
      p_settled_at: input.settledAt ?? null,
      p_proof_reference: input.proofReference?.trim() || null,
      p_notes: input.notes?.trim() || null,
      p_actor_id: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapRpcError(error);
    }
    return data;
  }

  async cancelPayable(
    tenantId: string,
    storeId: string,
    payableId: string,
    actorId: string,
    input: CancelFinanceItemInput,
    options?: { canManageEmployeePayments?: boolean },
  ) {
    const canManageEmployeePayments = options?.canManageEmployeePayments === true;
    if (!canManageEmployeePayments) {
      const { data: linked, error: linkErr } = await this.db
        .from('finance_payables')
        .select('employee_settlement_id, employee_advance_id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', payableId)
        .maybeSingle();
      if (linkErr) {
        throw new InternalServerErrorException('Não foi possível validar o vínculo do título');
      }
      if (!linked) {
        throw new NotFoundException('Conta a pagar não encontrada');
      }
      if ((linked as any).employee_settlement_id || (linked as any).employee_advance_id) {
        throw new ForbiddenException('Sem permissão para cancelar títulos de funcionários');
      }
    }

    const { data, error } = await this.db.rpc('cancel_finance_payable', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_payable_id: payableId,
      p_reason: input.reason,
      p_actor_id: actorId,
    });

    if (error) {
      mapRpcError(error);
    }
    return data;
  }

  // ===========================================================================
  // CONTAS A RECEBER (INTEGRADO COM ORDERS + RECEBÍVEIS AVULSOS MANUAIS)
  // ===========================================================================

  async listReceivables(
    tenantId: string,
    storeId: string,
    query: ListReceivablesQuery,
    now = new Date(),
  ): Promise<ReceivablesListResponse> {
    const timezone = await this.getStoreTimezone(tenantId, storeId);
    const range = resolveFinanceDateRange(
      query.period,
      timezone,
      query.startDate,
      query.endDate,
      now,
    );

    const items: ReceivableItem[] = [];

    if (query.source === 'all' || query.source === 'order') {
      const { data: orders, error: ordersError } = await this.db
        .from('orders')
        .select('id, order_number, customer_id, customer_name, payment_method, payment_status, operational_status, total_cents, source, external_provider, external_payment_type, external_payment_status, collection_responsibility, financial_reconciliation_status, amount_to_collect_cents, expected_payout_cents, confirmed_payout_cents, external_financial_snapshot, created_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('created_at', range.rangeStartUtc.toISOString())
        .lt('created_at', range.rangeEndExclusiveUtc.toISOString())
        .order('created_at', { ascending: false });

      if (ordersError) {
        throw new InternalServerErrorException('Não foi possível consultar pedidos para contas a receber');
      }

      const orderIds = (orders ?? []).map((o: any) => o.id);
      const eventsByOrder = new Map<string, ReceivableEventItem[]>();

      if (orderIds.length > 0) {
        const { data: events, error: eventsError } = await this.db
          .from('payment_events')
          .select('id, order_id, action, method, amount_cents, created_at, proof_reference, reason')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .in('order_id', orderIds)
          .order('created_at', { ascending: false });

        if (eventsError) {
          throw new InternalServerErrorException('Não foi possível consultar eventos de pagamento');
        }

        for (const ev of events ?? []) {
          const list = eventsByOrder.get(ev.order_id) ?? [];
          list.push({
            id: ev.id,
            action: ev.action,
            method: ev.method,
            amountCents: ev.amount_cents,
            createdAt: ev.created_at,
            proofReference: ev.proof_reference ?? null,
            reason: ev.reason ?? null,
          });
          eventsByOrder.set(ev.order_id, list);
        }
      }

      for (const order of orders ?? []) {
        const evs = eventsByOrder.get(order.id) ?? [];
        const confirmEvent = evs.find((e) => e.action === 'confirm');
        const isMarketplace =
          order.source === '99food' ||
          order.source === 'ifood' ||
          order.external_provider === '99food' ||
          order.external_provider === 'ifood';
        const isUnknownPayment =
          order.external_payment_status === 'unknown' ||
          order.collection_responsibility === 'unknown';
        const isRefundPending =
          order.external_payment_status === 'refund_pending' ||
          order.financial_reconciliation_status === 'refund_pending';
        const isMarketplaceCollection =
          order.external_payment_type === 'platform_online' ||
          order.collection_responsibility === 'marketplace';

        let originalAmountCents = order.total_cents;
        let receivedAmountCents = 0;
        let refundedAmountCents = 0;
        let pendingAmountCents = 0;

        if (isMarketplace && isUnknownPayment) {
          // Pagamento desconhecido não gera recebido nem pendente artificial
          originalAmountCents = order.total_cents;
        } else if (isMarketplace && isMarketplaceCollection) {
          // Proteção Fase 2B:
          // - Ganhos demonstrados (`demonstrated_payout_cents`) != liquidação confirmada (`confirmed_payout_cents`).
          // - `receivedAmountCents` aceita exclusivamente `confirmed_payout_cents` com proveniência financeira oficial.
          // - `price.real_price -> expected_payout_cents` sem comprovação não entra em `pendingAmountCents`.
          const extSnapshot =
            order.external_financial_snapshot &&
              typeof order.external_financial_snapshot === 'object'
              ? (order.external_financial_snapshot as Record<string, any>)
              : null;
          const provenance =
            (order as any).financial_provenance ??
            extSnapshot?.structuredBreakdown?.components ??
            null;
          const confirmedSource = provenance?.confirmed_payout?.source ?? null;
          const isConfirmedSourceTrusted =
            confirmedSource === null ||
            confirmedSource === 'official_financial_api' ||
            confirmedSource === 'official_statement_import';
          const verifiedConfirmedPayoutCents =
            typeof order.confirmed_payout_cents === 'number' &&
              Number.isFinite(order.confirmed_payout_cents) &&
              isConfirmedSourceTrusted
              ? order.confirmed_payout_cents
              : null;

          const demonstratedFromRow =
            typeof (order as any).demonstrated_payout_cents === 'number' &&
              Number.isFinite((order as any).demonstrated_payout_cents)
              ? (order as any).demonstrated_payout_cents
              : typeof extSnapshot?.demonstratedPayoutCents === 'number' &&
                Number.isFinite(extSnapshot.demonstratedPayoutCents)
                ? extSnapshot.demonstratedPayoutCents
                : null;

          const expectedSource = provenance?.expected_payout?.source ?? null;
          const hasUnverifiedRealPriceOnly =
            expectedSource === 'unknown' ||
            expectedSource === 'internally_calculated' ||
            (provenance?.provider_real_price_unverified?.valueCents != null &&
              order.expected_payout_cents === provenance.provider_real_price_unverified.valueCents &&
              order.financial_reconciliation_status !== 'settled');

          const trustedPendingPayoutCents =
            demonstratedFromRow ??
            (!hasUnverifiedRealPriceOnly &&
              typeof order.expected_payout_cents === 'number' &&
              Number.isFinite(order.expected_payout_cents)
              ? order.expected_payout_cents
              : null);

          originalAmountCents =
            verifiedConfirmedPayoutCents ??
            demonstratedFromRow ??
            trustedPendingPayoutCents ??
            order.total_cents;
          receivedAmountCents = verifiedConfirmedPayoutCents ?? 0;
          refundedAmountCents = 0;
          pendingAmountCents =
            order.operational_status !== 'canceled' && verifiedConfirmedPayoutCents == null
              ? (trustedPendingPayoutCents ?? 0)
              : 0;
        } else if (isMarketplace && order.collection_responsibility === 'merchant') {
          const storeCollectCents = order.amount_to_collect_cents ?? order.total_cents;
          originalAmountCents = storeCollectCents;
          receivedAmountCents = order.payment_status === 'paid' ? storeCollectCents : 0;
          refundedAmountCents = order.payment_status === 'refunded' ? storeCollectCents : 0;
          pendingAmountCents =
            order.payment_status === 'pending' && order.operational_status !== 'canceled'
              ? storeCollectCents
              : 0;
        } else {
          receivedAmountCents = order.payment_status === 'paid' ? order.total_cents : 0;
          refundedAmountCents = order.payment_status === 'refunded' ? order.total_cents : 0;
          pendingAmountCents =
            order.payment_status === 'pending' && order.operational_status !== 'canceled'
              ? order.total_cents
              : 0;
        }

        items.push({
          id: order.id,
          source: 'order',
          orderId: order.id,
          orderNumber: order.order_number,
          description: `Pedido #${order.order_number}`,
          customerId: order.customer_id ?? null,
          customerName: order.customer_name ?? 'Cliente balcão',
          paymentMethod: order.payment_method,
          originalAmountCents,
          receivedAmountCents,
          pendingAmountCents,
          refundedAmountCents,
          status: isUnknownPayment
            ? 'unknown'
            : isRefundPending
              ? 'refund_pending'
              : order.payment_status,
          externalPaymentStatus: order.external_payment_status ?? null,
          financialReconciliationStatus: order.financial_reconciliation_status ?? null,
          operationalStatus: order.operational_status,
          competenceDate: formatDateInTimezone(new Date(order.created_at), timezone),
          dueDate: null,
          settledAt: confirmEvent?.createdAt ?? null,
          createdAt: order.created_at,
          events: evs,
        });
      }
    }

    if (query.source === 'all' || query.source === 'manual') {
      const { data: manuals, error: manualError } = await this.db
        .from('finance_manual_receivables')
        .select(`
          id, customer_id, description, amount_cents, received_amount_cents,
          competence_date, due_date, received_at, payment_method, status, created_at,
          customers(name)
        `)
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('competence_date', range.startDateStr)
        .lte('competence_date', range.endDateStr)
        .order('created_at', { ascending: false });

      if (manualError) {
        throw new InternalServerErrorException('Não foi possível consultar recebíveis manuais');
      }

      const manualIds = (manuals ?? []).map((m: any) => m.id);
      const manualEvents = new Map<string, ReceivableEventItem[]>();

      if (manualIds.length > 0) {
        const { data: settlements } = await this.db
          .from('finance_receivable_settlements')
          .select('id, receivable_id, amount_cents, payment_method, settled_at, proof_reference, notes')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .in('receivable_id', manualIds)
          .order('settled_at', { ascending: false });

        for (const s of settlements ?? []) {
          const list = manualEvents.get(s.receivable_id) ?? [];
          list.push({
            id: s.id,
            action: 'confirm',
            method: s.payment_method,
            amountCents: s.amount_cents,
            createdAt: s.settled_at,
            proofReference: s.proof_reference ?? null,
            reason: s.notes ?? null,
          });
          manualEvents.set(s.receivable_id, list);
        }
      }

      for (const m of manuals ?? []) {
        const mappedStatus =
          m.status === 'received'
            ? 'paid'
            : m.status === 'open'
              ? 'pending'
              : m.status;
        const pendingAmountCents =
          m.status === 'canceled' ? 0 : Math.max(0, m.amount_cents - m.received_amount_cents);

        items.push({
          id: m.id,
          source: 'manual',
          orderId: null,
          orderNumber: null,
          description: m.description,
          customerId: m.customer_id ?? null,
          customerName: (m as any).customers?.name ?? null,
          paymentMethod: m.payment_method,
          originalAmountCents: m.amount_cents,
          receivedAmountCents: m.received_amount_cents,
          pendingAmountCents,
          refundedAmountCents: 0,
          status: mappedStatus,
          externalPaymentStatus: null,
          financialReconciliationStatus: null,
          operationalStatus: null,
          competenceDate: m.competence_date,
          dueDate: m.due_date,
          settledAt: m.received_at ?? null,
          createdAt: m.created_at,
          events: manualEvents.get(m.id) ?? [],
        });
      }
    }

    const searchLower = query.search?.trim().toLowerCase();
    const filtered = items
      .filter((item) => {
        if (query.method !== 'all' && item.paymentMethod !== query.method) return false;
        if (query.status !== 'all' && item.status !== query.status) return false;
        if (searchLower) {
          const matchesDesc = item.description.toLowerCase().includes(searchLower);
          const matchesCustomer = (item.customerName ?? '').toLowerCase().includes(searchLower);
          const matchesNum = item.orderNumber ? String(item.orderNumber).includes(searchLower) : false;
          if (!matchesDesc && !matchesCustomer && !matchesNum) return false;
        }
        return true;
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

    const overview = filtered.reduce(
      (acc, item) => {
        acc.originalTotalCents += item.originalAmountCents;
        acc.receivedTotalCents += item.receivedAmountCents;
        acc.pendingTotalCents += item.pendingAmountCents;
        acc.refundedTotalCents += item.refundedAmountCents;
        return acc;
      },
      { originalTotalCents: 0, receivedTotalCents: 0, pendingTotalCents: 0, refundedTotalCents: 0 },
    );

    return {
      items: filtered.slice(query.offset, query.offset + query.limit),
      total: filtered.length,
      timezone,
      periodStart: range.startDateStr,
      periodEnd: range.endDateStr,
      overview,
    };
  }

  async createManualReceivable(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreateManualReceivableInput,
  ) {
    const requestHash = hashPayload({
      customerId: input.customerId ?? null,
      categoryId: input.categoryId ?? null,
      description: input.description.trim(),
      amountCents: input.amountCents,
      competenceDate: input.competenceDate,
      dueDate: input.dueDate,
    });

    const { data: existing } = await this.db
      .from('finance_manual_receivables')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('idempotency_key', input.idempotencyKey)
      .maybeSingle();

    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new BadRequestException('Chave de idempotência já utilizada com dados divergentes');
      }
      return existing;
    }

    if (input.customerId) {
      const { data: cust } = await this.db
        .from('customers')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('id', input.customerId)
        .maybeSingle();
      if (!cust) {
        throw new BadRequestException('Cliente não encontrado para este estabelecimento');
      }
    }

    if (input.categoryId) {
      const { data: cat } = await this.db
        .from('finance_categories')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('id', input.categoryId)
        .maybeSingle();
      if (!cat) {
        throw new BadRequestException('Categoria financeira não encontrada');
      }
    }

    const { data: inserted, error } = await this.db
      .from('finance_manual_receivables')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        customer_id: input.customerId ?? null,
        category_id: input.categoryId ?? null,
        description: input.description.trim(),
        amount_cents: input.amountCents,
        received_amount_cents: 0,
        competence_date: input.competenceDate,
        due_date: input.dueDate,
        payment_method: input.paymentMethod,
        status: 'open',
        document_ref: input.documentRef?.trim() || null,
        notes: input.notes?.trim() || null,
        created_by_user_id: actorId,
        idempotency_key: input.idempotencyKey,
        request_hash: requestHash,
      })
      .select('*')
      .single();

    if (error) {
      throw new InternalServerErrorException('Não foi possível cadastrar recebível avulso');
    }

    await this.db.from('finance_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      entity_type: 'manual_receivable',
      entity_id: inserted.id,
      action: 'create',
      actor_user_id: actorId,
      payload_json: {
        description: inserted.description,
        amount_cents: inserted.amount_cents,
      },
    });

    return inserted;
  }

  async settleManualReceivable(
    tenantId: string,
    storeId: string,
    receivableId: string,
    actorId: string,
    input: SettleManualReceivableInput,
  ) {
    const requestHash = hashPayload({
      receivableId,
      amountCents: input.amountCents,
      paymentMethod: input.paymentMethod,
      proofReference: input.proofReference?.trim() || null,
    });

    const { data, error } = await this.db.rpc('settle_finance_manual_receivable', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_receivable_id: receivableId,
      p_amount_cents: input.amountCents,
      p_payment_method: input.paymentMethod,
      p_settled_at: input.settledAt ?? null,
      p_proof_reference: input.proofReference?.trim() || null,
      p_notes: input.notes?.trim() || null,
      p_actor_id: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapRpcError(error);
    }
    return data;
  }

  async cancelManualReceivable(
    tenantId: string,
    storeId: string,
    receivableId: string,
    actorId: string,
    input: CancelFinanceItemInput,
  ) {
    const { data, error } = await this.db.rpc('cancel_finance_manual_receivable', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_receivable_id: receivableId,
      p_reason: input.reason,
      p_actor_id: actorId,
    });

    if (error) {
      mapRpcError(error);
    }
    return data;
  }

  // ===========================================================================
  // CONCILIAÇÃO FINANCEIRA OPERACIONAL
  // ===========================================================================

  async listReconciliation(
    tenantId: string,
    storeId: string,
    query: ListReconciliationQuery,
    now = new Date(),
  ): Promise<ReconciliationResponse> {
    const timezone = await this.getStoreTimezone(tenantId, storeId);
    const range = resolveFinanceDateRange(
      query.period,
      timezone,
      query.startDate,
      query.endDate,
      now,
    );

    const { data: orders, error: ordersError } = await this.db
      .from('orders')
      .select('id, order_number, customer_name, payment_method, payment_status, external_payment_status, financial_reconciliation_status, operational_status, total_cents, created_at')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .gte('created_at', range.rangeStartUtc.toISOString())
      .lt('created_at', range.rangeEndExclusiveUtc.toISOString())
      .order('created_at', { ascending: false });

    if (ordersError) {
      throw new InternalServerErrorException('Não foi possível carregar pedidos para conciliação');
    }

    const orderIds = (orders ?? []).map((o: any) => o.id);
    const recMap = new Map<string, any>();
    const eventsMap = new Map<string, ReceivableEventItem[]>();

    if (orderIds.length > 0) {
      const [{ data: recs }, { data: events }] = await Promise.all([
        this.db
          .from('finance_reconciliations')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .in('order_id', orderIds),
        this.db
          .from('payment_events')
          .select('id, order_id, action, method, amount_cents, created_at, proof_reference, reason')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .in('order_id', orderIds)
          .order('created_at', { ascending: false }),
      ]);

      for (const r of recs ?? []) {
        recMap.set(r.order_id, r);
      }
      for (const ev of events ?? []) {
        const list = eventsMap.get(ev.order_id) ?? [];
        list.push({
          id: ev.id,
          action: ev.action,
          method: ev.method,
          amountCents: ev.amount_cents,
          createdAt: ev.created_at,
          proofReference: ev.proof_reference ?? null,
          reason: ev.reason ?? null,
        });
        eventsMap.set(ev.order_id, list);
      }
    }

    const allItems: ReconciliationItem[] = (orders ?? []).map((order: any) => {
      const rec = recMap.get(order.id);
      const expectedCents = order.payment_status === 'paid' ? order.total_cents : 0;
      const reconciliationStatus = rec ? rec.status : 'pending';
      return {
        orderId: order.id,
        orderNumber: order.order_number,
        orderCreatedAt: order.created_at,
        customerName: order.customer_name ?? 'Cliente balcão',
        method: order.payment_method,
        paymentStatus: order.payment_status,
        externalPaymentStatus: order.external_payment_status ?? null,
        financialReconciliationStatus: order.financial_reconciliation_status ?? null,
        operationalStatus: order.operational_status,
        expectedCents,
        informedCents: rec ? rec.informed_cents : null,
        differenceCents: rec ? rec.difference_cents : null,
        reconciliationStatus,
        reconciledAt: rec ? rec.reconciled_at : null,
        reconciledByUserId: rec ? rec.reconciled_by_user_id : null,
        notes: rec ? rec.notes : null,
        events: eventsMap.get(order.id) ?? [],
      };
    });

    const filtered = allItems.filter((item) => {
      if (query.method !== 'all' && item.method !== query.method) return false;
      if (query.reconciliationStatus !== 'all' && item.reconciliationStatus !== query.reconciliationStatus) {
        return false;
      }
      return true;
    });

    const summary = filtered.reduce(
      (acc, item) => {
        if (item.method === 'cash') acc.cashExpectedCents += item.expectedCents;
        if (item.method === 'pix') acc.pixExpectedCents += item.expectedCents;
        if (item.method === 'card') acc.cardExpectedCents += item.expectedCents;
        acc.totalExpectedCents += item.expectedCents;
        if (item.informedCents !== null) acc.totalInformedCents += item.informedCents;
        if (item.differenceCents !== null) acc.totalDifferenceCents += item.differenceCents;
        if (item.reconciliationStatus === 'reconciled') acc.reconciledCount += 1;
        else if (item.reconciliationStatus === 'divergent') acc.divergentCount += 1;
        else acc.pendingCount += 1;
        return acc;
      },
      {
        cashExpectedCents: 0,
        pixExpectedCents: 0,
        cardExpectedCents: 0,
        totalExpectedCents: 0,
        totalInformedCents: 0,
        totalDifferenceCents: 0,
        reconciledCount: 0,
        divergentCount: 0,
        pendingCount: 0,
      },
    );

    return {
      items: filtered.slice(query.offset, query.offset + query.limit),
      total: filtered.length,
      timezone,
      periodStart: range.startDateStr,
      periodEnd: range.endDateStr,
      summary,
    };
  }

  async reconcileOrder(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorId: string,
    input: ReconcileOrderPaymentInput,
  ) {
    const requestHash = hashPayload({
      orderId,
      informedCents: input.informedCents,
      notes: input.notes?.trim() || null,
    });

    const { data, error } = await this.db.rpc('reconcile_order_payment', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_informed_cents: input.informedCents,
      p_notes: input.notes?.trim() || null,
      p_actor_id: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapRpcError(error);
    }
    return data;
  }

  // ===========================================================================
  // DRE OPERACIONAL (POR COMPETÊNCIA, COM SNAPSHOT DE CMV DO MVP-07)
  // ===========================================================================

  async getDre(
    tenantId: string,
    storeId: string,
    query: FinancePeriodQuery,
    now = new Date(),
  ): Promise<DreResponse> {
    const timezone = await this.getStoreTimezone(tenantId, storeId);
    const range = resolveFinanceDateRange(
      query.period,
      timezone,
      query.startDate,
      query.endDate,
      now,
    );

    if (typeof (this.db as any).rpc === 'function') {
      const { data: rpcDre, error: rpcDreErr } = await (this.db as any).rpc('get_dre_analytics', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_start_utc: range.rangeStartUtc.toISOString(),
        p_end_utc: range.rangeEndExclusiveUtc.toISOString(),
        p_start_date: range.startDateStr,
        p_end_date: range.endDateStr,
      });

      if (rpcDreErr) {
        throw new InternalServerErrorException(
          `Não foi possível agregar DRE no servidor: ${rpcDreErr.message}`,
        );
      }

      if (rpcDre && typeof rpcDre === 'object' && rpcDre.orders) {
        const ord = rpcDre.orders as Record<string, any>;
        const exp = (rpcDre.expenses ?? {}) as Record<string, any>;
        const grossRevenueCents = Number(ord.grossRevenueCents ?? 0);
        const discountsCents = Number(ord.discountsCents ?? 0);
        const canceledOrdersCents = Number(ord.canceledOrdersCents ?? 0);
        const refundedOrdersCents = Number(ord.refundedOrdersCents ?? 0);
        const deductionsTotalCents = discountsCents + canceledOrdersCents + refundedOrdersCents;
        const netRevenueCents = grossRevenueCents - deductionsTotalCents;
        const marketplaceFeesCents = Number(ord.marketplaceFeesCents ?? 0);
        const gatewayFeesCents =
          Number(ord.orderPaymentProcessingFeesCents ?? 0) + Number(rpcDre.gatewayFallbackFeesCents ?? 0);
        const logisticsCostsCents = Number(ord.logisticsCostsCents ?? 0);
        const marketplaceSubsidiesCents = Number(ord.marketplaceSubsidiesCents ?? 0);
        const cmvCents = Number(rpcDre.cmvCents ?? 0);
        const unrecoverableCancelledCmvCents = Number(rpcDre.unrecoverableCancelledCmvCents ?? 0);
        const otherRevenueCents = Number(rpcDre.otherRevenueCents ?? 0);
        const operatingExpensesCents = Number(exp.operatingExpensesCents ?? 0);
        const inventoryPurchasesExcludedCents = Number(exp.inventoryPurchasesCents ?? 0);
        const eligibleOrdersCount = Number(ord.eligibleOrdersCount ?? 0);
        const knownFinancialCount = Number(ord.knownFinancialOrdersCount ?? 0);
        const costedOrdersCount =
          rpcDre.cmvCostedOrdersCount !== undefined
            ? Number(rpcDre.cmvCostedOrdersCount)
            : eligibleOrdersCount;
        const partialOrdersCount = Number(rpcDre.cmvPartialOrdersCount ?? 0);
        const uncostedOrdersCount = Math.max(0, eligibleOrdersCount - costedOrdersCount);
        const uncostedRevenueCents = Number(rpcDre.cmvUncostedRevenueCents ?? 0);
        const unrecoverableCancelledCmvPartialCount = Number(
          rpcDre.unrecoverableCancelledCmvPartialCount ?? 0,
        );
        const unrecoverableCancelledCmvUnknownCount = Number(
          rpcDre.unrecoverableCancelledCmvUnknownCount ?? 0,
        );
        const unrecoverableCancelledCmvIsPartial =
          unrecoverableCancelledCmvPartialCount > 0 || unrecoverableCancelledCmvUnknownCount > 0;
        const cmvCoveragePercent =
          eligibleOrdersCount > 0
            ? Math.round((costedOrdersCount / eligibleOrdersCount) * 10000) / 100
            : 100;
        const grossProfitCents = netRevenueCents - cmvCents;
        const contributionMarginCents =
          grossProfitCents +
          marketplaceSubsidiesCents -
          marketplaceFeesCents -
          gatewayFeesCents -
          logisticsCostsCents -
          unrecoverableCancelledCmvCents;
        const operatingResultCents =
          contributionMarginCents + otherRevenueCents - operatingExpensesCents;

        return {
          timezone,
          periodStart: range.startDateStr,
          periodEnd: range.endDateStr,
          accountingPolicy:
            'Competência baseada na data de criação dos pedidos (receita), data de consumo em order_inventory_consumptions (CMV snapshot), fatos de marketplace/gateway sem dupla dedução e data de competência das despesas. Compras de insumos são excluídas das despesas operacionais.',
          disclaimer:
            'Demonstrativo gerencial operacional (Margem Bruta, Margem de Contribuição e Resultado Operacional). Não substitui escrituração contábil oficial nem chama margem de contribuição de lucro líquido.',
          dre: {
            grossRevenueCents,
            discountsCents,
            canceledOrdersCents,
            refundedOrdersCents,
            deductionsTotalCents,
            netRevenueCents,
            otherRevenueCents,
            cmvCents,
            grossProfitCents,
            operatingExpensesCents,
            operatingResultCents,
            grossMarginPercent:
              netRevenueCents > 0 ? Math.round((grossProfitCents / netRevenueCents) * 10000) / 100 : 0,
            operatingMarginPercent:
              netRevenueCents > 0 ? Math.round((operatingResultCents / netRevenueCents) * 10000) / 100 : 0,
            inventoryPurchasesExcludedCents,
            marketplaceFeesCents,
            gatewayFeesCents,
            logisticsCostsCents,
            marketplaceSubsidiesCents,
            unrecoverableCancelledCmvCents,
            contributionMarginCents,
            contributionMarginPercent:
              netRevenueCents > 0 ? Math.round((contributionMarginCents / netRevenueCents) * 10000) / 100 : 0,
            financialCoveragePercent:
              eligibleOrdersCount > 0 ? Math.round((knownFinancialCount / eligibleOrdersCount) * 10000) / 100 : 100,
            financialIsPartial: knownFinancialCount < eligibleOrdersCount,
          },
          cmvCoverage: {
            eligibleOrdersCount,
            costedOrdersCount,
            partialOrdersCount,
            uncostedOrdersCount,
            uncostedRevenueCents,
            coveragePercent: cmvCoveragePercent,
            isPartial: uncostedOrdersCount > 0 || partialOrdersCount > 0,
            unrecoverableCancelledCmvPartialCount,
            unrecoverableCancelledCmvUnknownCount,
            unrecoverableCancelledCmvIsPartial,
          },
          operatingExpensesByCategory: (Array.isArray(exp.categories) ? exp.categories : [])
            .filter((c: any) => c.dreGroup !== 'inventory_purchase')
            .map((c: any) => ({
              categoryId: String(c.categoryId ?? 'uncategorized'),
              categoryName: String(c.categoryName ?? 'Sem categoria'),
              dreGroup: (c.dreGroup ?? 'operating_expense') as any,
              amountCents: Number(c.totalCents ?? 0),
            })),
        };
      }
    }

    const orders: any[] = [];
    let ordOffset = 0;
    const ORD_PAGE = 500;
    while (true) {
      const ordQuery: any = this.db
        .from('orders')
        .select(`
          id, subtotal_cents, delivery_fee_cents, discount_cents, merchant_funded_discount_cents,
          platform_funded_discount_cents, platform_commission_cents, platform_fee_cents,
          payment_processing_fee_cents, platform_logistics_cost_cents, platform_adjustments_cents,
          external_provider, external_order_id, source, total_cents, operational_status, payment_status, created_at
        `)
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('created_at', range.rangeStartUtc.toISOString())
        .lt('created_at', range.rangeEndExclusiveUtc.toISOString());

      const pagedRes =
        typeof ordQuery.range === 'function'
          ? await ordQuery.order('created_at', { ascending: true }).order('id', { ascending: true }).range(ordOffset, ordOffset + ORD_PAGE - 1)
          : await ordQuery;

      if (pagedRes.error) {
        throw new InternalServerErrorException('Não foi possível consultar pedidos para o DRE');
      }
      const chunk = pagedRes.data ?? [];
      orders.push(...chunk);
      if (typeof ordQuery.range !== 'function' || chunk.length < ORD_PAGE) {
        break;
      }
      ordOffset += ORD_PAGE;
    }

    const orderIdsAll = orders.map((o: any) => String(o.id));
    const projByOrderId = new Map<string, any>();
    if (orderIdsAll.length > 0) {
      for (let i = 0; i < orderIdsAll.length; i += 200) {
        const batchIds = orderIdsAll.slice(i, i + 200);
        const { data: projs, error: projsError } = await this.db
          .from('order_financial_projections')
          .select(
            'order_id,financial_state,announced_price_cents,effective_gross_sale_cents,merchant_discounts_cents,marketplace_subsidies_cents,commission_cents,payment_fees_cents,logistics_costs_cents,calculated_receivable_cents',
          )
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .in('order_id', batchIds);
        if (projsError) {
          throw new InternalServerErrorException(
            `Não foi possível consultar projeções financeiras para o DRE: ${projsError.message}`,
          );
        }
        for (const p of projs ?? []) {
          if (p?.order_id) {
            projByOrderId.set(String(p.order_id), p);
          }
        }
      }
    }

    let grossRevenueCents = 0;
    let discountsCents = 0;
    let canceledOrdersCents = 0;
    let refundedOrdersCents = 0;
    let marketplaceFeesCents = 0;
    let orderPaymentProcessingFeesCents = 0;
    let logisticsCostsCents = 0;
    let marketplaceSubsidiesCents = 0;
    let knownFinancialCount = 0;
    const eligibleOrders: { id: string; totalCents: number; hasCanonicalFees: boolean }[] = [];
    const canceledOrderIds: string[] = [];

    for (const order of orders ?? []) {
      const proj = projByOrderId.get(String(order.id));
      const orderGross =
        proj &&
          proj.financial_state === 'known' &&
          proj.effective_gross_sale_cents !== null &&
          proj.effective_gross_sale_cents !== undefined
          ? Number(proj.effective_gross_sale_cents)
          : (order.subtotal_cents ?? 0) + (order.delivery_fee_cents ?? 0);
      const orderDiscount =
        proj && proj.merchant_discounts_cents !== null && proj.merchant_discounts_cents !== undefined
          ? Number(proj.merchant_discounts_cents)
          : (order as any).merchant_funded_discount_cents !== null &&
            (order as any).merchant_funded_discount_cents !== undefined
            ? Number((order as any).merchant_funded_discount_cents)
            : (order.discount_cents ?? 0);
      grossRevenueCents += orderGross;
      discountsCents += orderDiscount;

      if (order.operational_status === 'canceled') {
        // Pedido cancelado deduz exatamente sua receita líquida restante no período
        canceledOrdersCents += Math.max(0, orderGross - orderDiscount);
        canceledOrderIds.push(order.id);
      } else if (order.payment_status === 'refunded') {
        refundedOrdersCents += Math.max(0, orderGross - orderDiscount);
      } else {
        const hasCanonicalProj = Boolean(proj);
        eligibleOrders.push({
          id: order.id,
          totalCents: order.total_cents ?? 0,
          hasCanonicalFees: Boolean(hasCanonicalProj && proj.payment_fees_cents !== null && proj.payment_fees_cents !== undefined),
        });
        const isMkt = Boolean((order as any).external_provider);
        const comm =
          hasCanonicalProj && proj.commission_cents !== null && proj.commission_cents !== undefined
            ? Math.abs(Number(proj.commission_cents))
            : Math.abs(
              Number((order as any).platform_commission_cents ?? (order as any).platform_fee_cents ?? 0),
            );
        const payFee =
          hasCanonicalProj && proj.payment_fees_cents !== null && proj.payment_fees_cents !== undefined
            ? Math.abs(Number(proj.payment_fees_cents))
            : Math.abs(Number((order as any).payment_processing_fee_cents ?? 0));
        const logi =
          hasCanonicalProj && proj.logistics_costs_cents !== null && proj.logistics_costs_cents !== undefined
            ? Math.abs(Number(proj.logistics_costs_cents))
            : Math.abs(Number((order as any).platform_logistics_cost_cents ?? 0));
        const subs =
          hasCanonicalProj && proj.marketplace_subsidies_cents !== null && proj.marketplace_subsidies_cents !== undefined
            ? Math.abs(Number(proj.marketplace_subsidies_cents))
            : Math.abs(Number((order as any).platform_funded_discount_cents ?? 0));
        marketplaceFeesCents += comm;
        orderPaymentProcessingFeesCents += payFee;
        logisticsCostsCents += logi;
        marketplaceSubsidiesCents += subs;
        if (
          hasCanonicalProj
            ? proj.financial_state === 'known'
            : !isMkt || (order as any).platform_commission_cents !== null || Number((order as any).platform_fee_cents ?? 0) > 0
        ) {
          knownFinancialCount += 1;
        }
      }
    }

    const deductionsTotalCents = discountsCents + canceledOrdersCents + refundedOrdersCents;
    const netRevenueCents = grossRevenueCents - deductionsTotalCents;

    // Tarifas reais de gateway Pix (payment_charges) sem duplicar taxas já vindas da projeção canônica
    let gatewayFeesCents = orderPaymentProcessingFeesCents;
    let unrecoverableCancelledCmvCents = 0;
    const ordersNeedingGatewayFees = eligibleOrders.filter((o) => !o.hasCanonicalFees).map((o) => o.id);
    if (ordersNeedingGatewayFees.length > 0) {
      const { data: gatewayCharges } = await this.db
        .from('payment_charges')
        .select('order_id,gateway_fee_cents')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('order_id', ordersNeedingGatewayFees)
        .in('status', ['confirmed', 'partially_refunded', 'refunded']);

      for (const ch of gatewayCharges ?? []) {
        if (ch.gateway_fee_cents !== null && ch.gateway_fee_cents !== undefined) {
          gatewayFeesCents += Math.abs(Number(ch.gateway_fee_cents));
        }
      }
    }
    let unrecoverableCancelledCmvPartialCount = 0;
    let unrecoverableCancelledCmvUnknownCount = 0;
    if (canceledOrderIds.length > 0) {
      const canceledIdSet = new Set(canceledOrderIds);
      const { data: canceledCons } = await this.db
        .from('order_inventory_consumptions')
        .select('order_id, total_cost_cents, cost_coverage')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('status', 'consumed')
        .in('order_id', canceledOrderIds);
      for (const c of canceledCons ?? []) {
        const cov = (c as any).cost_coverage as string | undefined;
        const knownPortion = !cov || cov === 'legacy' || cov === 'complete' || cov === 'partial';
        if (knownPortion && c.order_id && canceledIdSet.has(c.order_id)) {
          unrecoverableCancelledCmvCents += Number(c.total_cost_cents ?? 0);
        }
        if (cov === 'partial') unrecoverableCancelledCmvPartialCount += 1;
        if (cov === 'unavailable') unrecoverableCancelledCmvUnknownCount += 1;
      }
    }

    // CMV via snapshots históricos persistidos em order_inventory_consumptions
    let cmvCents = 0;
    let costedOrdersCount = 0;
    let partialOrdersCount = 0;
    let uncostedOrdersCount = 0;
    let uncostedRevenueCents = 0;

    if (eligibleOrders.length > 0) {
      const eligibleIds = eligibleOrders.map((o) => o.id);
      const { data: consumptions, error: consError } = await this.db
        .from('order_inventory_consumptions')
        .select('order_id, status, total_cost_cents, cost_coverage')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('status', 'consumed')
        .in('order_id', eligibleIds);

      if (consError) {
        throw new InternalServerErrorException('Não foi possível consultar snapshots de CMV');
      }

      const costByOrder = new Map<string, number>();
      const partialOrderIds = new Set<string>();
      for (const c of consumptions ?? []) {
        const cov = (c as any).cost_coverage as string | undefined;
        if (!cov || cov === 'legacy' || cov === 'complete') {
          costByOrder.set(c.order_id, Number(c.total_cost_cents ?? 0));
        } else if (cov === 'partial') {
          partialOrderIds.add(c.order_id);
        }
      }

      for (const order of eligibleOrders) {
        const snapshotCost = costByOrder.get(order.id);
        if (snapshotCost !== undefined) {
          cmvCents += snapshotCost;
          costedOrdersCount += 1;
        } else {
          // Pedido sem ficha técnica / snapshot completo: não inventa valor zero e registra receita não coberta
          if (partialOrderIds.has(order.id)) partialOrdersCount += 1;
          uncostedOrdersCount += 1;
          uncostedRevenueCents += order.totalCents;
        }
      }
    }

    const eligibleOrdersCount = eligibleOrders.length;
    const coveragePercent =
      eligibleOrdersCount > 0
        ? Math.round((costedOrdersCount / eligibleOrdersCount) * 10000) / 100
        : 100;

    // Outras receitas manuais por competência
    const { data: manualRecs } = await this.db
      .from('finance_manual_receivables')
      .select('amount_cents, status')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .neq('status', 'canceled')
      .gte('competence_date', range.startDateStr)
      .lte('competence_date', range.endDateStr);

    const otherRevenueCents = (manualRecs ?? []).reduce(
      (sum: number, r: any) => sum + (r.amount_cents ?? 0),
      0,
    );

    // Despesas operacionais por competência (excluindo compras de estoque para evitar dupla contagem com CMV)
    const { data: payables, error: payablesError } = await this.db
      .from('finance_payables')
      .select(`
        amount_cents, status, category_id,
        finance_categories!inner(id, name, dre_group)
      `)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .neq('status', 'canceled')
      .gte('competence_date', range.startDateStr)
      .lte('competence_date', range.endDateStr);

    if (payablesError) {
      throw new InternalServerErrorException('Não foi possível consultar despesas para o DRE');
    }

    let operatingExpensesCents = 0;
    let inventoryPurchasesExcludedCents = 0;
    const categoryTotals = new Map<string, DreCategoryLine>();

    for (const p of payables ?? []) {
      const cat = (p as any).finance_categories;
      const dreGroup = (cat?.dre_group ?? 'operating_expense') as FinanceDreGroup;
      if (dreGroup === 'inventory_purchase' || dreGroup === 'non_operating') {
        if (dreGroup === 'inventory_purchase') {
          inventoryPurchasesExcludedCents += p.amount_cents ?? 0;
        }
        continue;
      }

      operatingExpensesCents += p.amount_cents ?? 0;
      const existingLine = categoryTotals.get(p.category_id);
      if (existingLine) {
        existingLine.amountCents += p.amount_cents ?? 0;
      } else {
        categoryTotals.set(p.category_id, {
          categoryId: p.category_id,
          categoryName: cat?.name ?? 'Outras despesas',
          dreGroup,
          amountCents: p.amount_cents ?? 0,
        });
      }
    }

    // MVP-27A: reconhecer no DRE (competência) os vales abatidos nos acertos e os acertos quitados 100% por vale
    // (evitando dupla contagem: o finance_payable do acerto já contém apenas o saldo líquido a pagar).
    const { data: empSettlements, error: empSettlementsErr } = await this.db
      .from('employee_settlements')
      .select('gross_earnings_cents, deductions_cents, applied_advances_cents, net_payable_cents, payable_id, status')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .neq('status', 'canceled')
      .gte('competence_date', range.startDateStr)
      .lte('competence_date', range.endDateStr);

    if (empSettlementsErr) {
      throw new InternalServerErrorException('Não foi possível consolidar acertos de funcionários no DRE');
    }

    let employeeOffsetExpenseCents = 0;
    for (const s of empSettlements ?? []) {
      const appliedAdvances = Number((s as any).applied_advances_cents ?? 0);
      const netPayable = Number((s as any).net_payable_cents ?? 0);
      const hasPayable = Boolean((s as any).payable_id);
      if (hasPayable) {
        employeeOffsetExpenseCents += appliedAdvances;
      } else {
        // Sem payable (ex.: vale cobriu 100% do líquido) -> reconhece custo líquido + vale abatido
        employeeOffsetExpenseCents += netPayable + appliedAdvances;
      }
    }

    if (employeeOffsetExpenseCents > 0) {
      operatingExpensesCents += employeeOffsetExpenseCents;
      const { data: salaryCat } = await this.db
        .from('finance_categories')
        .select('id, name, dre_group')
        .eq('tenant_id', tenantId)
        .eq('code', 'salaries')
        .maybeSingle();

      const salCatId = salaryCat?.id ?? 'salaries';
      const existingSalaryLine = categoryTotals.get(salCatId);
      if (existingSalaryLine) {
        existingSalaryLine.amountCents += employeeOffsetExpenseCents;
      } else {
        categoryTotals.set(salCatId, {
          categoryId: salCatId,
          categoryName: salaryCat?.name ?? 'Salários',
          dreGroup: (salaryCat?.dre_group ?? 'operating_expense') as FinanceDreGroup,
          amountCents: employeeOffsetExpenseCents,
        });
      }
    }

    const grossProfitCents = netRevenueCents - cmvCents;
    const contributionMarginCents =
      grossProfitCents +
      marketplaceSubsidiesCents -
      marketplaceFeesCents -
      gatewayFeesCents -
      logisticsCostsCents -
      unrecoverableCancelledCmvCents;
    const operatingResultCents =
      contributionMarginCents + otherRevenueCents - operatingExpensesCents;

    const grossMarginPercent =
      netRevenueCents > 0
        ? Math.round((grossProfitCents / netRevenueCents) * 10000) / 100
        : 0;
    const contributionMarginPercent =
      netRevenueCents > 0
        ? Math.round((contributionMarginCents / netRevenueCents) * 10000) / 100
        : 0;
    const operatingMarginPercent =
      netRevenueCents > 0
        ? Math.round((operatingResultCents / netRevenueCents) * 10000) / 100
        : 0;
    const financialCoveragePercent =
      eligibleOrdersCount > 0
        ? Math.round((knownFinancialCount / eligibleOrdersCount) * 10000) / 100
        : 100;

    return {
      timezone,
      periodStart: range.startDateStr,
      periodEnd: range.endDateStr,
      accountingPolicy:
        'Competência baseada na data de criação dos pedidos (receita), data de consumo em order_inventory_consumptions (CMV snapshot), fatos de marketplace/gateway sem dupla dedução e data de competência das despesas. Compras de insumos são excluídas das despesas operacionais.',
      disclaimer:
        'Demonstrativo gerencial operacional (Margem Bruta, Margem de Contribuição e Resultado Operacional). Não substitui escrituração contábil oficial nem chama margem de contribuição de lucro líquido.',
      dre: {
        grossRevenueCents,
        discountsCents,
        canceledOrdersCents,
        refundedOrdersCents,
        deductionsTotalCents,
        netRevenueCents,
        otherRevenueCents,
        cmvCents,
        grossProfitCents,
        operatingExpensesCents,
        operatingResultCents,
        grossMarginPercent,
        operatingMarginPercent,
        inventoryPurchasesExcludedCents,
        marketplaceFeesCents,
        gatewayFeesCents,
        logisticsCostsCents,
        marketplaceSubsidiesCents,
        unrecoverableCancelledCmvCents,
        contributionMarginCents,
        contributionMarginPercent,
        financialCoveragePercent,
        financialIsPartial: knownFinancialCount < eligibleOrdersCount,
      },
      cmvCoverage: {
        eligibleOrdersCount,
        costedOrdersCount,
        partialOrdersCount,
        uncostedOrdersCount,
        uncostedRevenueCents,
        coveragePercent,
        isPartial: uncostedOrdersCount > 0 || partialOrdersCount > 0,
        unrecoverableCancelledCmvPartialCount,
        unrecoverableCancelledCmvUnknownCount,
        unrecoverableCancelledCmvIsPartial:
          unrecoverableCancelledCmvPartialCount > 0 || unrecoverableCancelledCmvUnknownCount > 0,
      },
      operatingExpensesByCategory: Array.from(categoryTotals.values()).sort(
        (a, b) => b.amountCents - a.amountCents,
      ),
    };
  }

  // ===========================================================================
  // FLUXO DE CAIXA (REALIZADO E PREVISTO)
  // ===========================================================================

  async getCashFlow(
    tenantId: string,
    storeId: string,
    query: FinancePeriodQuery,
    now = new Date(),
    options?: { canViewEmployeeComp?: boolean },
  ): Promise<CashFlowResponse> {
    const canViewEmployeeComp = options?.canViewEmployeeComp === true;
    const timezone = await this.getStoreTimezone(tenantId, storeId);
    const range = resolveFinanceDateRange(
      query.period,
      timezone,
      query.startDate,
      query.endDate,
      now,
    );

    const [
      { data: paymentEvents, error: peErr },
      { data: recSettlements, error: rsErr },
      { data: paySettlements, error: psErr },
      { data: pendingOrders, error: poErr },
      { data: openManualRecs, error: omrErr },
      { data: openPayables, error: opErr },
      { data: cashMovements, error: cmErr },
    ] = await Promise.all([
      this.db
        .from('payment_events')
        .select('id, order_id, action, method, amount_cents, created_at, orders!inner(order_number)')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('action', ['confirm', 'refund'])
        .gte('created_at', range.rangeStartUtc.toISOString())
        .lt('created_at', range.rangeEndExclusiveUtc.toISOString()),
      this.db
        .from('finance_receivable_settlements')
        .select('id, receivable_id, amount_cents, payment_method, settled_at, finance_manual_receivables!inner(description)')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('settled_at', range.rangeStartUtc.toISOString())
        .lt('settled_at', range.rangeEndExclusiveUtc.toISOString()),
      this.db
        .from('finance_payable_settlements')
        .select('id, payable_id, amount_cents, payment_method, settled_at, finance_payables!inner(supplier_name, description, employee_settlement_id, employee_advance_id)')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('settled_at', range.rangeStartUtc.toISOString())
        .lt('settled_at', range.rangeEndExclusiveUtc.toISOString()),
      this.db
        .from('orders')
        .select('id, order_number, payment_method, total_cents, amount_to_collect_cents, external_payment_status, collection_responsibility, external_payment_type, created_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('payment_status', 'pending')
        .neq('operational_status', 'canceled')
        .gte('created_at', range.rangeStartUtc.toISOString())
        .lt('created_at', range.rangeEndExclusiveUtc.toISOString()),
      this.db
        .from('finance_manual_receivables')
        .select('id, description, payment_method, amount_cents, received_amount_cents, due_date, status')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('status', ['open', 'partially_received'])
        .gte('due_date', range.startDateStr)
        .lte('due_date', range.endDateStr),
      this.db
        .from('finance_payables')
        .select('id, supplier_name, description, payment_method, amount_cents, paid_amount_cents, due_date, status, employee_settlement_id, employee_advance_id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('status', ['open', 'partially_paid'])
        .gte('due_date', range.startDateStr)
        .lte('due_date', range.endDateStr),
      this.db
        .from('cash_movements')
        .select('type, amount_cents')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('created_at', range.rangeStartUtc.toISOString())
        .lt('created_at', range.rangeEndExclusiveUtc.toISOString()),
    ]);

    if (peErr || rsErr || psErr || poErr || omrErr || opErr || cmErr) {
      throw new InternalServerErrorException('Não foi possível consolidar o fluxo de caixa');
    }

    const entries: CashFlowEntry[] = [];
    let realizedInflowsCents = 0;
    let realizedOutflowsCents = 0;
    let expectedInflowsCents = 0;
    let expectedOutflowsCents = 0;

    for (const ev of paymentEvents ?? []) {
      const orderNum = (ev as any).orders?.order_number ?? '';
      const dateStr = formatDateInTimezone(new Date(ev.created_at), timezone);
      if (ev.action === 'confirm') {
        realizedInflowsCents += ev.amount_cents;
        entries.push({
          id: ev.id,
          date: dateStr,
          kind: 'realized_inflow',
          source: 'order_payment',
          description: `Recebimento Pedido #${orderNum}`,
          method: ev.method,
          amountCents: ev.amount_cents,
          status: 'paid',
        });
      } else if (ev.action === 'refund') {
        realizedOutflowsCents += ev.amount_cents;
        entries.push({
          id: ev.id,
          date: dateStr,
          kind: 'realized_outflow',
          source: 'order_refund',
          description: `Estorno Pedido #${orderNum}`,
          method: ev.method,
          amountCents: ev.amount_cents,
          status: 'refunded',
        });
      }
    }

    for (const rs of recSettlements ?? []) {
      realizedInflowsCents += rs.amount_cents;
      entries.push({
        id: rs.id,
        date: formatDateInTimezone(new Date(rs.settled_at), timezone),
        kind: 'realized_inflow',
        source: 'manual_receivable',
        description: `Recebimento: ${(rs as any).finance_manual_receivables?.description ?? 'Avulso'}`,
        method: rs.payment_method,
        amountCents: rs.amount_cents,
        status: 'received',
      });
    }

    for (const ps of paySettlements ?? []) {
      realizedOutflowsCents += ps.amount_cents;
      const pInfo = (ps as any).finance_payables;
      const isEmployeePayable = Boolean(pInfo?.employee_settlement_id || pInfo?.employee_advance_id);
      entries.push({
        id: ps.id,
        date: formatDateInTimezone(new Date(ps.settled_at), timezone),
        kind: 'realized_outflow',
        source: 'payable',
        description:
          isEmployeePayable && !canViewEmployeeComp
            ? 'Pagamento: Folha / Acerto de equipe'
            : `Pagamento: ${pInfo?.supplier_name ?? ''} — ${pInfo?.description ?? ''}`,
        method: ps.payment_method,
        amountCents: ps.amount_cents,
        status: 'paid',
      });
    }

    for (const po of pendingOrders ?? []) {
      if (
        (po as any).external_payment_status === 'unknown' ||
        (po as any).collection_responsibility === 'unknown' ||
        (po as any).collection_responsibility === 'marketplace' ||
        (po as any).external_payment_type === 'platform_online'
      ) {
        continue;
      }
      const collectibleCents =
        (po as any).collection_responsibility === 'merchant' &&
          (po as any).amount_to_collect_cents !== null &&
          (po as any).amount_to_collect_cents !== undefined
          ? Number((po as any).amount_to_collect_cents)
          : po.total_cents;
      expectedInflowsCents += collectibleCents;
      entries.push({
        id: po.id,
        date: formatDateInTimezone(new Date(po.created_at), timezone),
        kind: 'expected_inflow',
        source: 'pending_order',
        description: `Pedido pendente #${po.order_number}`,
        method: po.payment_method,
        amountCents: collectibleCents,
        status: 'pending',
      });
    }

    for (const mr of openManualRecs ?? []) {
      const rem = Math.max(0, mr.amount_cents - mr.received_amount_cents);
      if (rem <= 0) continue;
      expectedInflowsCents += rem;
      entries.push({
        id: mr.id,
        date: mr.due_date,
        kind: 'expected_inflow',
        source: 'manual_receivable',
        description: `Previsto receber: ${mr.description}`,
        method: mr.payment_method,
        amountCents: rem,
        status: mr.status,
      });
    }

    for (const op of openPayables ?? []) {
      const rem = Math.max(0, op.amount_cents - op.paid_amount_cents);
      if (rem <= 0) continue;
      expectedOutflowsCents += rem;
      const isEmployeePayable = Boolean((op as any).employee_settlement_id || (op as any).employee_advance_id);
      entries.push({
        id: op.id,
        date: op.due_date,
        kind: 'expected_outflow',
        source: 'payable',
        description:
          isEmployeePayable && !canViewEmployeeComp
            ? 'Previsto pagar: Folha / Acerto de equipe'
            : `Previsto pagar: ${op.supplier_name} — ${op.description}`,
        method: op.payment_method ?? 'other',
        amountCents: rem,
        status: op.status,
      });
    }

    let internalCashSuppliesCents = 0;
    let internalCashBleedsCents = 0;
    for (const cm of cashMovements ?? []) {
      if (cm.type === 'supply') internalCashSuppliesCents += cm.amount_cents;
      if (cm.type === 'bleed') internalCashBleedsCents += cm.amount_cents;
    }

    const realizedNetCents = realizedInflowsCents - realizedOutflowsCents;
    const estimatedPeriodBalanceCents =
      realizedNetCents + expectedInflowsCents - expectedOutflowsCents;

    entries.sort((a, b) => (a.date < b.date ? 1 : -1));

    return {
      timezone,
      periodStart: range.startDateStr,
      periodEnd: range.endDateStr,
      disclaimer:
        'Saldo operacional estimado com base nas liquidações e títulos registrados no sistema. Não representa saldo bancário real.',
      summary: {
        realizedInflowsCents,
        realizedOutflowsCents,
        realizedNetCents,
        expectedInflowsCents,
        expectedOutflowsCents,
        estimatedPeriodBalanceCents,
        internalCashSuppliesCents,
        internalCashBleedsCents,
      },
      entries,
    };
  }

  // ===========================================================================
  // VISÃO GERAL FINANCEIRA (/finance)
  // ===========================================================================

  async getOverview(
    tenantId: string,
    storeId: string,
    query: FinancePeriodQuery,
    now = new Date(),
    options?: { canViewEmployeeComp?: boolean },
  ): Promise<FinanceOverviewResponse> {
    const timezone = await this.getStoreTimezone(tenantId, storeId);
    const range = resolveFinanceDateRange(
      query.period,
      timezone,
      query.startDate,
      query.endDate,
      now,
    );

    const [dreResult, cashFlowResult, payablesResult, receivablesResult] = await Promise.all([
      this.getDre(tenantId, storeId, query, now),
      this.getCashFlow(tenantId, storeId, query, now, options),
      this.listPayables(tenantId, storeId, { status: 'all', limit: 100, offset: 0 }, options),
      this.listReceivables(
        tenantId,
        storeId,
        {
          period: query.period,
          startDate: query.startDate,
          endDate: query.endDate,
          source: 'all',
          method: 'all',
          status: 'all',
          limit: 100,
          offset: 0,
        },
        now,
      ),
    ]);

    const trendMap = new Map<string, FinanceTrendPoint>();
    for (const date of range.days) {
      const [, mm = '01', dd = '01'] = date.split('-');
      trendMap.set(date, {
        date,
        label: `${dd}/${mm}`,
        recognizedRevenueCents: 0,
        receivedCents: 0,
        expensesPaidCents: 0,
      });
    }

    // Receita reconhecida por dia (pedidos não cancelados/estornados no período)
    for (const rec of receivablesResult.items) {
      if (rec.status !== 'canceled' && rec.status !== 'refunded') {
        const pt = trendMap.get(rec.competenceDate);
        if (pt) pt.recognizedRevenueCents += rec.originalAmountCents;
      }
    }

    for (const entry of cashFlowResult.entries) {
      const pt = trendMap.get(entry.date);
      if (!pt) continue;
      if (entry.kind === 'realized_inflow') pt.receivedCents += entry.amountCents;
      if (entry.kind === 'realized_outflow') pt.expensesPaidCents += entry.amountCents;
    }

    return {
      timezone,
      periodStart: range.startDateStr,
      periodEnd: range.endDateStr,
      kpis: {
        recognizedRevenueCents: dreResult.dre.netRevenueCents,
        receivedCents: cashFlowResult.summary.realizedInflowsCents,
        pendingReceivablesCents: receivablesResult.overview.pendingTotalCents,
        openPayablesCents: payablesResult.overview.openTotalCents,
        paidExpensesCents: cashFlowResult.summary.realizedOutflowsCents,
        cmvCents: dreResult.dre.cmvCents,
        grossProfitCents: dreResult.dre.grossProfitCents,
        estimatedOperatingResultCents: dreResult.dre.operatingResultCents,
        grossMarginPercent: dreResult.dre.grossMarginPercent,
        operatingMarginPercent: dreResult.dre.operatingMarginPercent,
        overduePayablesCount: payablesResult.overview.overdueCount,
        overduePayablesCents: payablesResult.overview.overdueTotalCents,
        cmvCoveragePercent: dreResult.cmvCoverage.coveragePercent,
        cmvIsPartial: dreResult.cmvCoverage.isPartial,
        unrecoverableCancelledCmvCents: dreResult.dre.unrecoverableCancelledCmvCents ?? 0,
        unrecoverableCancelledCmvIsPartial: Boolean(
          dreResult.cmvCoverage.unrecoverableCancelledCmvIsPartial,
        ),
      },
      trend: Array.from(trendMap.values()),
    };
  }
}


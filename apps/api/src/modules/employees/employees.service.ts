import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  ApproveSettlementInput,
  CancelEmployeeItemInput,
  CreateCompensationRuleInput,
  CreateEmployeeAdvanceInput,
  CreateEmployeeEntryInput,
  CreateEmployeeInput,
  EmployeeAdvance,
  EmployeeCompensationRule,
  EmployeeEntry,
  EmployeeOverviewStats,
  EmployeeSettlement,
  EmployeeSummary,
  ListEmployeeAdvancesQuery,
  ListEmployeeEntriesQuery,
  ListEmployeesQuery,
  ListSettlementsQuery,
  PayEmployeeAdvanceInput,
  PaySettlementInput,
  PreviewSettlementInput,
  UpdateEmployeeInput,
} from '@saas/contracts';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

function hashPayload(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function mapEmployeeRpcError(error: { message?: string; code?: string }): never {
  const msg = error.message ?? 'Erro inesperado no módulo de funcionários';
  if (msg.includes('idempotency_key_mismatch')) {
    throw new BadRequestException('Chave de idempotência já utilizada com dados divergentes');
  }
  if (msg.includes('idempotency_key_required')) {
    throw new BadRequestException('Chave de idempotência obrigatória');
  }
  if (msg.includes('employee_not_found')) {
    throw new NotFoundException('Funcionário não encontrado');
  }
  if (msg.includes('employee_not_in_store')) {
    throw new BadRequestException('Este funcionário não está vinculado à loja selecionada');
  }
  if (msg.includes('advance_not_found')) {
    throw new NotFoundException('Vale ou adiantamento não encontrado');
  }
  if (msg.includes('settlement_not_found')) {
    throw new NotFoundException('Acerto não encontrado');
  }
  if (msg.includes('settlement_entry_unavailable_or_already_settled')) {
    throw new ConflictException('Um ou mais lançamentos selecionados já foram fechados ou cancelados');
  }
  if (msg.includes('advance_not_eligible_for_offset')) {
    throw new ConflictException('O vale precisa estar pago antes de ser abatido no acerto');
  }
  if (msg.includes('advance_offset_exceeds_available_balance')) {
    throw new BadRequestException('O valor a abater é maior que o saldo disponível do vale');
  }
  if (msg.includes('settlement_net_amount_negative')) {
    throw new BadRequestException('Os descontos e vales não podem ultrapassar o valor bruto do acerto');
  }
  if (msg.includes('settlement_already_canceled') || msg.includes('settlement_canceled')) {
    throw new ConflictException('Este acerto já foi cancelado');
  }
  if (msg.includes('cannot_cancel_paid_settlement')) {
    throw new ConflictException('Não é possível cancelar um acerto que já possui pagamento registrado');
  }
  if (msg.includes('settlement_has_no_payable_balance')) {
    throw new ConflictException('Este acerto não possui saldo restante a pagar');
  }
  if (msg.includes('settlement_exceeds_remaining_balance')) {
    throw new BadRequestException('O valor informado é maior que o saldo restante do acerto');
  }
  if (msg.includes('payable_already_paid')) {
    throw new ConflictException('Este título já foi totalmente pago');
  }
  if (msg.includes('payable_canceled')) {
    throw new ConflictException('Este título financeiro está cancelado');
  }
  if (msg.includes('cancel_reason_required')) {
    throw new BadRequestException('Informe um motivo válido para o cancelamento');
  }
  if (msg.includes('employee_entries_unique_daily_uidx') || error.code === '23505') {
    throw new ConflictException('Já existe um registro de diária ativo para este funcionário nesta data');
  }
  throw new InternalServerErrorException('Falha ao processar operação de funcionários');
}

@Injectable()
export class EmployeesService {
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async ensureEmployeeInStore(tenantId: string, storeId: string, employeeId: string): Promise<any> {
    const { data: emp, error } = await this.db
      .from('employees')
      .select('id, full_name, role_title, employment_type, status, phone, email, cpf_last4, hired_at, terminated_at, linked_user_id, notes, created_at, updated_at')
      .eq('tenant_id', tenantId)
      .eq('id', employeeId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar funcionário');
    }
    if (!emp) {
      throw new NotFoundException('Funcionário não encontrado');
    }

    const { data: link } = await this.db
      .from('employee_stores')
      .select('store_id')
      .eq('tenant_id', tenantId)
      .eq('employee_id', employeeId)
      .eq('store_id', storeId)
      .eq('active', true)
      .maybeSingle();

    if (!link) {
      throw new NotFoundException('Funcionário não vinculado à loja ativa');
    }
    return emp;
  }

  private mapRule(row: any): EmployeeCompensationRule {
    return {
      id: row.id,
      employeeId: row.employee_id,
      storeId: row.store_id ?? null,
      ruleType: row.rule_type,
      amountCents: Number(row.amount_cents ?? 0),
      rateBps: Number(row.rate_bps ?? 0),
      validFrom: row.valid_from,
      validTo: row.valid_to ?? null,
      active: Boolean(row.active),
      notes: row.notes ?? null,
      createdAt: row.created_at,
    };
  }

  private mapEntry(row: any, employeeName?: string): EmployeeEntry {
    return {
      id: row.id,
      employeeId: row.employee_id,
      employeeName: employeeName ?? row.employees?.full_name,
      storeId: row.store_id,
      entryType: row.entry_type,
      direction: row.direction,
      competenceDate: row.competence_date,
      referenceStart: row.reference_start ?? null,
      referenceEnd: row.reference_end ?? null,
      quantity: Number(row.quantity ?? 1),
      unitAmountCents: Number(row.unit_amount_cents ?? 0),
      totalAmountCents: Number(row.total_amount_cents ?? 0),
      status: row.status,
      settlementId: row.settlement_id ?? null,
      description: row.description,
      notes: row.notes ?? null,
      createdByUserId: row.created_by_user_id ?? null,
      createdAt: row.created_at,
    };
  }

  private mapAdvance(row: any, employeeName?: string): EmployeeAdvance {
    const amountCents = Number(row.amount_cents ?? 0);
    const appliedAmountCents = Number(row.applied_amount_cents ?? 0);
    return {
      id: row.id,
      employeeId: row.employee_id,
      employeeName: employeeName ?? row.employees?.full_name,
      storeId: row.store_id,
      advanceType: row.advance_type,
      amountCents,
      appliedAmountCents,
      availableAmountCents: Math.max(0, amountCents - appliedAmountCents),
      competenceDate: row.competence_date,
      dueDate: row.due_date,
      paymentMethod: row.payment_method ?? null,
      status: row.status,
      payableId: row.payable_id ?? null,
      description: row.description,
      notes: row.notes ?? null,
      createdAt: row.created_at,
    };
  }

  private mapSettlement(row: any, employeeName?: string): EmployeeSettlement {
    const netPayableCents = Number(row.net_payable_cents ?? 0);
    const paidAmountCents = Number(row.paid_amount_cents ?? 0);
    return {
      id: row.id,
      employeeId: row.employee_id,
      employeeName: employeeName ?? row.employees?.full_name,
      storeId: row.store_id,
      periodType: row.period_type,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      competenceDate: row.competence_date,
      dueDate: row.due_date,
      grossEarningsCents: Number(row.gross_earnings_cents ?? 0),
      deductionsCents: Number(row.deductions_cents ?? 0),
      appliedAdvancesCents: Number(row.applied_advances_cents ?? 0),
      netPayableCents,
      paidAmountCents,
      remainingCents: Math.max(0, netPayableCents - paidAmountCents),
      status: row.status,
      payableId: row.payable_id ?? null,
      notes: row.notes ?? null,
      approvedAt: row.approved_at ?? null,
      canceledAt: row.canceled_at ?? null,
      cancelReason: row.cancel_reason ?? null,
      createdAt: row.created_at,
    };
  }

  // ===========================================================================
  // VISÃO GERAL / KPIs
  // ===========================================================================

  async getOverview(
    tenantId: string,
    storeId: string,
    canViewCompensation: boolean,
  ): Promise<EmployeeOverviewStats> {
    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;

    const { data: links, error: linksErr } = await this.db
      .from('employee_stores')
      .select('employee_id, employees!inner(status)')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('active', true);

    if (linksErr) {
      throw new InternalServerErrorException('Não foi possível consultar resumo de funcionários');
    }

    let activeEmployeesCount = 0;
    let onLeaveCount = 0;
    for (const row of links ?? []) {
      const status = (row as any).employees?.status;
      if (status === 'active') activeEmployeesCount += 1;
      else if (status === 'on_leave') onLeaveCount += 1;
    }

    const { count: dailyCount } = await this.db
      .from('employee_entries')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('entry_type', 'daily_work')
      .neq('status', 'canceled')
      .gte('competence_date', monthStart);

    const stats: EmployeeOverviewStats = {
      activeEmployeesCount,
      onLeaveCount,
      dailyEntriesThisMonthCount: dailyCount ?? 0,
      canViewCompensation,
    };

    if (!canViewCompensation) {
      return stats;
    }

    const [{ data: settlements }, { data: advances }, { data: pendingEntries }] = await Promise.all([
      this.db
        .from('employee_settlements')
        .select('net_payable_cents, paid_amount_cents, status')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('status', ['approved', 'partially_paid']),
      this.db
        .from('employee_advances')
        .select('amount_cents, applied_amount_cents, status')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('status', ['paid', 'partially_applied']),
      this.db
        .from('employee_entries')
        .select('direction, total_amount_cents')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('status', 'approved')
        .is('settlement_id', null),
    ]);

    const upcomingPayablesCents = (settlements ?? []).reduce(
      (sum: number, s: any) => sum + Math.max(0, Number(s.net_payable_cents) - Number(s.paid_amount_cents)),
      0,
    );
    const openAdvancesCents = (advances ?? []).reduce(
      (sum: number, a: any) => sum + Math.max(0, Number(a.amount_cents) - Number(a.applied_amount_cents)),
      0,
    );
    const pendingSettlementsAmountCents = (pendingEntries ?? []).reduce(
      (sum: number, e: any) => sum + (e.direction === 'debit' ? -Number(e.total_amount_cents) : Number(e.total_amount_cents)),
      0,
    );

    stats.pendingSettlementsCount = (settlements ?? []).length;
    stats.pendingSettlementsAmountCents = Math.max(0, pendingSettlementsAmountCents);
    stats.openAdvancesCents = openAdvancesCents;
    stats.upcomingPayablesCents = upcomingPayablesCents;

    return stats;
  }

  // ===========================================================================
  // CADASTRO DE FUNCIONÁRIOS
  // ===========================================================================

  async listEmployees(
    tenantId: string,
    storeId: string,
    query: ListEmployeesQuery,
    canViewCompensation: boolean,
  ): Promise<{ items: EmployeeSummary[]; total: number }> {
    const { data: storeLinks, error: linkErr } = await this.db
      .from('employee_stores')
      .select('employee_id')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('active', true);

    if (linkErr) {
      throw new InternalServerErrorException('Não foi possível listar funcionários');
    }

    const empIds = (storeLinks ?? []).map((r: any) => r.employee_id as string);
    if (empIds.length === 0) {
      return { items: [], total: 0 };
    }

    let req = this.db
      .from('employees')
      .select('id, full_name, role_title, employment_type, status, phone, email, cpf_last4, hired_at, terminated_at, linked_user_id, notes, created_at, updated_at', { count: 'exact' })
      .eq('tenant_id', tenantId)
      .in('id', empIds)
      .order('full_name', { ascending: true })
      .range(query.offset, query.offset + query.limit - 1);

    if (query.status !== 'all') {
      req = req.eq('status', query.status);
    }
    if (query.employmentType !== 'all') {
      req = req.eq('employment_type', query.employmentType);
    }
    if (query.search) {
      const safe = query.search.replace(/[%_,]/g, '');
      req = req.or(`full_name.ilike.%${safe}%,role_title.ilike.%${safe}%`);
    }

    const { data: rows, count, error } = await req;
    if (error) {
      throw new InternalServerErrorException('Não foi possível listar funcionários');
    }

    const ids = (rows ?? []).map((r: any) => r.id as string);
    if (ids.length === 0) {
      return { items: [], total: count ?? 0 };
    }

    const [{ data: allLinks }, { data: driverMemberships }] = await Promise.all([
      this.db
        .from('employee_stores')
        .select('employee_id, store_id, is_primary, active, stores!inner(name)')
        .eq('tenant_id', tenantId)
        .eq('active', true)
        .in('employee_id', ids),
      this.db
        .from('tenant_memberships')
        .select('user_id')
        .eq('tenant_id', tenantId)
        .eq('role', 'driver'),
    ]);

    const driverUserIds = new Set((driverMemberships ?? []).map((m: any) => m.user_id as string));

    const linksByEmp = new Map<string, { storeId: string; storeName: string; isPrimary: boolean }[]>();
    for (const l of allLinks ?? []) {
      const list = linksByEmp.get(l.employee_id) ?? [];
      list.push({
        storeId: l.store_id,
        storeName: (l as any).stores?.name ?? '',
        isPrimary: Boolean(l.is_primary),
      });
      linksByEmp.set(l.employee_id, list);
    }

    const rulesByEmp = new Map<string, EmployeeCompensationRule>();
    const pendingByEmp = new Map<string, { count: number; cents: number }>();
    const advByEmp = new Map<string, number>();

    if (canViewCompensation) {
      const [{ data: rules }, { data: pending }, { data: advs }] = await Promise.all([
        this.db
          .from('employee_compensation_rules')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('active', true)
          .in('employee_id', ids)
          .order('valid_from', { ascending: false }),
        this.db
          .from('employee_entries')
          .select('employee_id, direction, total_amount_cents')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('status', 'approved')
          .is('settlement_id', null)
          .in('employee_id', ids),
        this.db
          .from('employee_advances')
          .select('employee_id, amount_cents, applied_amount_cents')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .in('status', ['paid', 'partially_applied'])
          .in('employee_id', ids),
      ]);

      for (const r of rules ?? []) {
        if (!rulesByEmp.has(r.employee_id)) {
          rulesByEmp.set(r.employee_id, this.mapRule(r));
        }
      }
      for (const p of pending ?? []) {
        const cur = pendingByEmp.get(p.employee_id) ?? { count: 0, cents: 0 };
        cur.count += 1;
        cur.cents += p.direction === 'debit' ? -Number(p.total_amount_cents) : Number(p.total_amount_cents);
        pendingByEmp.set(p.employee_id, cur);
      }
      for (const a of advs ?? []) {
        const avail = Math.max(0, Number(a.amount_cents) - Number(a.applied_amount_cents));
        advByEmp.set(a.employee_id, (advByEmp.get(a.employee_id) ?? 0) + avail);
      }
    }

    const items: EmployeeSummary[] = (rows ?? []).map((row: any) => {
      const base: EmployeeSummary = {
        id: row.id,
        fullName: row.full_name,
        roleTitle: row.role_title,
        employmentType: row.employment_type,
        status: row.status,
        phone: row.phone ?? null,
        email: row.email ?? null,
        cpfLast4: row.cpf_last4 ?? null,
        hiredAt: row.hired_at,
        terminatedAt: row.terminated_at ?? null,
        linkedUserId: row.linked_user_id ?? null,
        stores: linksByEmp.get(row.id) ?? [],
        notes: row.notes ?? null,
        hasDriverProfileWarning: Boolean(row.linked_user_id && driverUserIds.has(row.linked_user_id)),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
      if (canViewCompensation) {
        const pend = pendingByEmp.get(row.id) ?? { count: 0, cents: 0 };
        base.currentRule = rulesByEmp.get(row.id) ?? null;
        base.pendingEntriesCount = pend.count;
        base.pendingAmountCents = Math.max(0, pend.cents);
        base.openAdvancesCents = advByEmp.get(row.id) ?? 0;
      }
      return base;
    });

    return { items, total: count ?? items.length };
  }

  async createEmployee(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreateEmployeeInput,
    canManageCompensation: boolean,
  ): Promise<EmployeeSummary> {
    const storeIds = Array.from(new Set(input.storeIds));
    const { data: validStores, error: storeErr } = await this.db
      .from('stores')
      .select('id, name')
      .eq('tenant_id', tenantId)
      .in('id', storeIds);

    if (storeErr || !validStores || validStores.length !== storeIds.length) {
      throw new BadRequestException('Uma ou mais lojas selecionadas são inválidas para esta empresa');
    }

    const { data: emp, error } = await this.db
      .from('employees')
      .insert({
        tenant_id: tenantId,
        full_name: input.fullName.trim(),
        role_title: input.roleTitle.trim(),
        employment_type: input.employmentType,
        status: 'active',
        phone: input.phone?.trim() || null,
        email: input.email?.trim() || null,
        cpf_last4: input.cpfLast4?.trim() || null,
        hired_at: input.hiredAt,
        linked_user_id: input.linkedUserId ?? null,
        notes: input.notes?.trim() || null,
        created_by_user_id: actorId,
      })
      .select('*')
      .single();

    if (error) {
      throw new InternalServerErrorException('Não foi possível cadastrar o funcionário');
    }

    const primaryStoreId = input.primaryStoreId && storeIds.includes(input.primaryStoreId)
      ? input.primaryStoreId
      : storeIds[0];

    await this.db.from('employee_stores').insert(
      storeIds.map((sid) => ({
        tenant_id: tenantId,
        employee_id: emp.id,
        store_id: sid,
        is_primary: sid === primaryStoreId,
        active: true,
      })),
    );

    let createdRule: EmployeeCompensationRule | null = null;
    if (input.initialRule && canManageCompensation) {
      const { data: ruleRow, error: ruleErr } = await this.db
        .from('employee_compensation_rules')
        .insert({
          tenant_id: tenantId,
          employee_id: emp.id,
          store_id: null,
          rule_type: input.initialRule.ruleType,
          amount_cents: input.initialRule.amountCents,
          rate_bps: input.initialRule.rateBps,
          valid_from: input.initialRule.validFrom,
          active: true,
          notes: input.initialRule.notes?.trim() || null,
          created_by_user_id: actorId,
        })
        .select('*')
        .single();

      if (!ruleErr && ruleRow) {
        createdRule = this.mapRule(ruleRow);
      }
    }

    await this.db.from('employee_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      entity_type: 'employee',
      entity_id: emp.id,
      action: 'create',
      actor_user_id: actorId,
      payload_json: {
        full_name: emp.full_name,
        role_title: emp.role_title,
        employment_type: emp.employment_type,
        store_ids: storeIds,
      },
    });

    return {
      id: emp.id,
      fullName: emp.full_name,
      roleTitle: emp.role_title,
      employmentType: emp.employment_type,
      status: emp.status,
      phone: emp.phone ?? null,
      email: emp.email ?? null,
      cpfLast4: emp.cpf_last4 ?? null,
      hiredAt: emp.hired_at,
      terminatedAt: emp.terminated_at ?? null,
      linkedUserId: emp.linked_user_id ?? null,
      stores: validStores.map((s: any) => ({
        storeId: s.id,
        storeName: s.name,
        isPrimary: s.id === primaryStoreId,
      })),
      notes: emp.notes ?? null,
      createdAt: emp.created_at,
      updatedAt: emp.updated_at,
      ...(canManageCompensation ? { currentRule: createdRule, pendingEntriesCount: 0, pendingAmountCents: 0, openAdvancesCents: 0 } : {}),
    };
  }

  async getEmployeeDetail(
    tenantId: string,
    storeId: string,
    employeeId: string,
    canViewCompensation: boolean,
  ) {
    const emp = await this.ensureEmployeeInStore(tenantId, storeId, employeeId);

    const { data: links } = await this.db
      .from('employee_stores')
      .select('store_id, is_primary, stores!inner(name)')
      .eq('tenant_id', tenantId)
      .eq('employee_id', employeeId)
      .eq('active', true);

    let hasDriverProfileWarning = false;
    if (emp.linked_user_id) {
      const { data: drv } = await this.db
        .from('tenant_memberships')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('user_id', emp.linked_user_id)
        .eq('role', 'driver')
        .maybeSingle();
      hasDriverProfileWarning = Boolean(drv);
    }

    const base: EmployeeSummary = {
      id: emp.id,
      fullName: emp.full_name,
      roleTitle: emp.role_title,
      employmentType: emp.employment_type,
      status: emp.status,
      phone: emp.phone ?? null,
      email: emp.email ?? null,
      cpfLast4: emp.cpf_last4 ?? null,
      hiredAt: emp.hired_at,
      terminatedAt: emp.terminated_at ?? null,
      linkedUserId: emp.linked_user_id ?? null,
      stores: (links ?? []).map((l: any) => ({
        storeId: l.store_id,
        storeName: l.stores?.name ?? '',
        isPrimary: Boolean(l.is_primary),
      })),
      notes: emp.notes ?? null,
      hasDriverProfileWarning,
      createdAt: emp.created_at,
      updatedAt: emp.updated_at,
    };

    if (!canViewCompensation) {
      return { employee: base, canViewCompensation: false, rules: [], entries: [], advances: [], settlements: [] };
    }

    const [{ data: rules }, { data: entries }, { data: advances }, { data: settlements }] = await Promise.all([
      this.db
        .from('employee_compensation_rules')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('employee_id', employeeId)
        .order('valid_from', { ascending: false }),
      this.db
        .from('employee_entries')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('employee_id', employeeId)
        .order('competence_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(100),
      this.db
        .from('employee_advances')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('employee_id', employeeId)
        .order('created_at', { ascending: false })
        .limit(50),
      this.db
        .from('employee_settlements')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('employee_id', employeeId)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);

    base.currentRule = rules && rules[0] ? this.mapRule(rules[0]) : null;
    return {
      employee: base,
      canViewCompensation: true,
      rules: (rules ?? []).map((r: any) => this.mapRule(r)),
      entries: (entries ?? []).map((e: any) => this.mapEntry(e, emp.full_name)),
      advances: (advances ?? []).map((a: any) => this.mapAdvance(a, emp.full_name)),
      settlements: (settlements ?? []).map((s: any) => this.mapSettlement(s, emp.full_name)),
    };
  }

  async updateEmployee(
    tenantId: string,
    storeId: string,
    employeeId: string,
    actorId: string,
    input: UpdateEmployeeInput,
  ) {
    await this.ensureEmployeeInStore(tenantId, storeId, employeeId);

    const patch: Record<string, unknown> = {};
    if (input.fullName !== undefined) patch.full_name = input.fullName.trim();
    if (input.roleTitle !== undefined) patch.role_title = input.roleTitle.trim();
    if (input.employmentType !== undefined) patch.employment_type = input.employmentType;
    if (input.status !== undefined) patch.status = input.status;
    if (input.phone !== undefined) patch.phone = input.phone?.trim() || null;
    if (input.email !== undefined) patch.email = input.email?.trim() || null;
    if (input.cpfLast4 !== undefined) patch.cpf_last4 = input.cpfLast4?.trim() || null;
    if (input.hiredAt !== undefined) patch.hired_at = input.hiredAt;
    if (input.terminatedAt !== undefined) patch.terminated_at = input.terminatedAt;
    if (input.linkedUserId !== undefined) patch.linked_user_id = input.linkedUserId;
    if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;

    if (Object.keys(patch).length > 0) {
      const { error } = await this.db
        .from('employees')
        .update(patch)
        .eq('tenant_id', tenantId)
        .eq('id', employeeId);
      if (error) {
        throw new InternalServerErrorException('Não foi possível atualizar funcionário');
      }
    }

    if (input.storeIds) {
      const uniqueIds = Array.from(new Set(input.storeIds));
      const { data: validStores } = await this.db
        .from('stores')
        .select('id')
        .eq('tenant_id', tenantId)
        .in('id', uniqueIds);
      if (!validStores || validStores.length !== uniqueIds.length) {
        throw new BadRequestException('Uma ou mais lojas inválidas');
      }
      const primaryStoreId = input.primaryStoreId && uniqueIds.includes(input.primaryStoreId)
        ? input.primaryStoreId
        : uniqueIds[0];

      await this.db
        .from('employee_stores')
        .update({ active: false, is_primary: false })
        .eq('tenant_id', tenantId)
        .eq('employee_id', employeeId);

      for (const sid of uniqueIds) {
        await this.db
          .from('employee_stores')
          .upsert(
            {
              tenant_id: tenantId,
              employee_id: employeeId,
              store_id: sid,
              is_primary: sid === primaryStoreId,
              active: true,
            },
            { onConflict: 'tenant_id,employee_id,store_id' },
          );
      }
    }

    await this.db.from('employee_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      entity_type: 'employee',
      entity_id: employeeId,
      action: 'update',
      actor_user_id: actorId,
      payload_json: patch,
    });

    return { ok: true, id: employeeId };
  }

  // ===========================================================================
  // REGRAS REMUNERATÓRIAS
  // ===========================================================================

  async createCompensationRule(
    tenantId: string,
    storeId: string,
    employeeId: string,
    actorId: string,
    input: CreateCompensationRuleInput,
  ): Promise<EmployeeCompensationRule> {
    await this.ensureEmployeeInStore(tenantId, storeId, employeeId);

    const { data, error } = await this.db
      .from('employee_compensation_rules')
      .insert({
        tenant_id: tenantId,
        employee_id: employeeId,
        store_id: input.storeId ?? null,
        rule_type: input.ruleType,
        amount_cents: input.amountCents,
        rate_bps: input.rateBps,
        valid_from: input.validFrom,
        valid_to: input.validTo ?? null,
        active: true,
        notes: input.notes?.trim() || null,
        created_by_user_id: actorId,
      })
      .select('*')
      .single();

    if (error) {
      throw new InternalServerErrorException('Não foi possível salvar a regra de remuneração');
    }

    await this.db.from('employee_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      entity_type: 'compensation_rule',
      entity_id: data.id,
      action: 'create',
      actor_user_id: actorId,
      payload_json: {
        employee_id: employeeId,
        rule_type: input.ruleType,
        amount_cents: input.amountCents,
        rate_bps: input.rateBps,
        valid_from: input.validFrom,
      },
    });

    return this.mapRule(data);
  }

  // ===========================================================================
  // LANÇAMENTOS (DIÁRIAS, COMISSÕES, BONIFICAÇÕES, ETC.)
  // ===========================================================================

  async listEntries(tenantId: string, storeId: string, query: ListEmployeeEntriesQuery) {
    let req = this.db
      .from('employee_entries')
      .select('*, employees!inner(full_name)', { count: 'exact' })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('competence_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(query.offset, query.offset + query.limit - 1);

    if (query.employeeId) req = req.eq('employee_id', query.employeeId);
    if (query.status !== 'all') req = req.eq('status', query.status);
    if (query.entryType !== 'all') req = req.eq('entry_type', query.entryType);
    if (query.startDate) req = req.gte('competence_date', query.startDate);
    if (query.endDate) req = req.lte('competence_date', query.endDate);

    const { data, count, error } = await req;
    if (error) {
      throw new InternalServerErrorException('Não foi possível listar lançamentos');
    }
    return {
      items: (data ?? []).map((r: any) => this.mapEntry(r)),
      total: count ?? 0,
    };
  }

  async createEntry(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreateEmployeeEntryInput,
  ): Promise<EmployeeEntry> {
    const emp = await this.ensureEmployeeInStore(tenantId, storeId, input.employeeId);
    const direction = input.direction ?? (input.entryType === 'deduction' ? 'debit' : 'credit');
    const totalAmountCents = Math.round(input.quantity * input.unitAmountCents);
    if (totalAmountCents <= 0) {
      throw new BadRequestException('O valor total do lançamento deve ser maior que zero');
    }

    const requestHash = hashPayload({
      employeeId: input.employeeId,
      entryType: input.entryType,
      direction,
      competenceDate: input.competenceDate,
      quantity: input.quantity,
      unitAmountCents: input.unitAmountCents,
      description: input.description.trim(),
    });

    const { data: existing } = await this.db
      .from('employee_entries')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('idempotency_key', input.idempotencyKey)
      .maybeSingle();

    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new BadRequestException('Chave de idempotência já utilizada com dados divergentes');
      }
      return this.mapEntry(existing, emp.full_name);
    }

    const { data, error } = await this.db
      .from('employee_entries')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        employee_id: input.employeeId,
        entry_type: input.entryType,
        direction,
        competence_date: input.competenceDate,
        reference_start: input.referenceStart ?? null,
        reference_end: input.referenceEnd ?? null,
        quantity: input.quantity,
        unit_amount_cents: input.unitAmountCents,
        total_amount_cents: totalAmountCents,
        status: 'approved',
        description: input.description.trim(),
        notes: input.notes?.trim() || null,
        created_by_user_id: actorId,
        idempotency_key: input.idempotencyKey,
        request_hash: requestHash,
      })
      .select('*')
      .single();

    if (error) {
      mapEmployeeRpcError(error);
    }

    await this.db.from('employee_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      entity_type: 'entry',
      entity_id: data.id,
      action: 'create',
      actor_user_id: actorId,
      payload_json: {
        employee_id: input.employeeId,
        entry_type: input.entryType,
        direction,
        total_amount_cents: totalAmountCents,
      },
    });

    return this.mapEntry(data, emp.full_name);
  }

  async cancelEntry(
    tenantId: string,
    storeId: string,
    entryId: string,
    actorId: string,
    input: CancelEmployeeItemInput,
  ) {
    const { data: entry, error } = await this.db
      .from('employee_entries')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', entryId)
      .maybeSingle();

    if (error || !entry) {
      throw new NotFoundException('Lançamento não encontrado');
    }
    if (entry.status === 'settled' || entry.settlement_id) {
      throw new ConflictException('Não é possível cancelar um lançamento já fechado em acerto');
    }
    if (entry.status === 'canceled') {
      return { ok: true, id: entryId, status: 'canceled' };
    }

    const { error: updErr } = await this.db
      .from('employee_entries')
      .update({
        status: 'canceled',
        canceled_by_user_id: actorId,
        canceled_at: new Date().toISOString(),
        cancel_reason: input.reason.trim(),
      })
      .eq('id', entryId);

    if (updErr) {
      throw new InternalServerErrorException('Não foi possível cancelar lançamento');
    }

    await this.db.from('employee_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      entity_type: 'entry',
      entity_id: entryId,
      action: 'cancel',
      actor_user_id: actorId,
      payload_json: { reason: input.reason.trim() },
    });

    return { ok: true, id: entryId, status: 'canceled' };
  }

  // ===========================================================================
  // VALES E ADIANTAMENTOS
  // ===========================================================================

  async listAdvances(tenantId: string, storeId: string, query: ListEmployeeAdvancesQuery) {
    let req = this.db
      .from('employee_advances')
      .select('*, employees!inner(full_name)', { count: 'exact' })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .range(query.offset, query.offset + query.limit - 1);

    if (query.employeeId) req = req.eq('employee_id', query.employeeId);
    if (query.status !== 'all') req = req.eq('status', query.status);

    const { data, count, error } = await req;
    if (error) {
      throw new InternalServerErrorException('Não foi possível listar vales e adiantamentos');
    }
    return {
      items: (data ?? []).map((r: any) => this.mapAdvance(r)),
      total: count ?? 0,
    };
  }

  async createAdvance(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreateEmployeeAdvanceInput,
  ) {
    const requestHash = hashPayload({
      employeeId: input.employeeId,
      advanceType: input.advanceType,
      amountCents: input.amountCents,
      competenceDate: input.competenceDate,
      dueDate: input.dueDate,
      description: input.description.trim(),
    });

    const { data, error } = await this.db.rpc('create_employee_advance_payable', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_employee_id: input.employeeId,
      p_advance_type: input.advanceType,
      p_amount_cents: input.amountCents,
      p_competence_date: input.competenceDate,
      p_due_date: input.dueDate,
      p_payment_method: input.paymentMethod ?? null,
      p_description: input.description.trim(),
      p_notes: input.notes?.trim() ?? null,
      p_actor_id: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
  }

  async payAdvance(
    tenantId: string,
    storeId: string,
    advanceId: string,
    actorId: string,
    input: PayEmployeeAdvanceInput,
  ) {
    const { data: adv, error: fetchErr } = await this.db
      .from('employee_advances')
      .select('id, payable_id, status, amount_cents')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', advanceId)
      .maybeSingle();

    if (fetchErr || !adv) {
      throw new NotFoundException('Vale ou adiantamento não encontrado');
    }
    if (adv.status === 'canceled') {
      throw new ConflictException('Este vale foi cancelado');
    }
    if (!adv.payable_id) {
      throw new ConflictException('Título financeiro do vale não encontrado');
    }

    const requestHash = hashPayload({
      payableId: adv.payable_id,
      amountCents: input.amountCents,
      paymentMethod: input.paymentMethod,
      proofReference: input.proofReference ?? null,
    });

    const { data, error } = await this.db.rpc('settle_finance_payable', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_payable_id: adv.payable_id,
      p_amount_cents: input.amountCents,
      p_payment_method: input.paymentMethod,
      p_settled_at: input.settledAt ?? new Date().toISOString(),
      p_proof_reference: input.proofReference?.trim() ?? null,
      p_notes: input.notes?.trim() ?? null,
      p_actor_id: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
  }

  // ===========================================================================
  // ACERTOS / FECHAMENTOS
  // ===========================================================================

  async previewSettlement(
    tenantId: string,
    storeId: string,
    input: PreviewSettlementInput,
  ) {
    const emp = await this.ensureEmployeeInStore(tenantId, storeId, input.employeeId);

    const [{ data: entries }, { data: advances }] = await Promise.all([
      this.db
        .from('employee_entries')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('employee_id', input.employeeId)
        .eq('status', 'approved')
        .is('settlement_id', null)
        .gte('competence_date', input.periodStart)
        .lte('competence_date', input.periodEnd)
        .order('competence_date', { ascending: true }),
      this.db
        .from('employee_advances')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('employee_id', input.employeeId)
        .in('status', ['paid', 'partially_applied'])
        .order('competence_date', { ascending: true }),
    ]);

    const mappedEntries = (entries ?? []).map((e: any) => this.mapEntry(e, emp.full_name));
    const mappedAdvances = (advances ?? [])
      .map((a: any) => this.mapAdvance(a, emp.full_name))
      .filter((a: EmployeeAdvance) => a.availableAmountCents > 0);

    const grossEarningsCents = mappedEntries
      .filter((e: EmployeeEntry) => e.direction === 'credit')
      .reduce((sum: number, e: EmployeeEntry) => sum + e.totalAmountCents, 0);
    const deductionsCents = mappedEntries
      .filter((e: EmployeeEntry) => e.direction === 'debit')
      .reduce((sum: number, e: EmployeeEntry) => sum + e.totalAmountCents, 0);
    const availableAdvancesCents = mappedAdvances.reduce(
      (sum: number, a: EmployeeAdvance) => sum + a.availableAmountCents,
      0,
    );

    return {
      employee: {
        id: emp.id,
        fullName: emp.full_name,
        roleTitle: emp.role_title,
      },
      periodType: input.periodType,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      entries: mappedEntries,
      eligibleAdvances: mappedAdvances,
      totals: {
        grossEarningsCents,
        deductionsCents,
        availableAdvancesCents,
        suggestedNetCents: Math.max(0, grossEarningsCents - deductionsCents),
      },
    };
  }

  async listSettlements(tenantId: string, storeId: string, query: ListSettlementsQuery) {
    let req = this.db
      .from('employee_settlements')
      .select('*, employees!inner(full_name)', { count: 'exact' })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .range(query.offset, query.offset + query.limit - 1);

    if (query.employeeId) req = req.eq('employee_id', query.employeeId);
    if (query.status !== 'all') req = req.eq('status', query.status);
    if (query.periodType !== 'all') req = req.eq('period_type', query.periodType);

    const { data, count, error } = await req;
    if (error) {
      throw new InternalServerErrorException('Não foi possível listar acertos');
    }
    return {
      items: (data ?? []).map((s: any) => this.mapSettlement(s)),
      total: count ?? 0,
    };
  }

  async approveSettlement(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: ApproveSettlementInput,
  ) {
    const requestHash = hashPayload({
      employeeId: input.employeeId,
      periodType: input.periodType,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      competenceDate: input.competenceDate,
      dueDate: input.dueDate,
      entryIds: [...input.entryIds].sort(),
      advanceOffsets: [...input.advanceOffsets].sort((a, b) => a.advanceId.localeCompare(b.advanceId)),
    });

    const { data, error } = await this.db.rpc('approve_employee_settlement', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_employee_id: input.employeeId,
      p_period_type: input.periodType,
      p_period_start: input.periodStart,
      p_period_end: input.periodEnd,
      p_competence_date: input.competenceDate,
      p_due_date: input.dueDate,
      p_entry_ids: input.entryIds,
      p_advance_offsets: input.advanceOffsets,
      p_notes: input.notes?.trim() ?? null,
      p_actor_id: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
  }

  async paySettlement(
    tenantId: string,
    storeId: string,
    settlementId: string,
    actorId: string,
    input: PaySettlementInput,
  ) {
    const requestHash = hashPayload({
      settlementId,
      amountCents: input.amountCents,
      paymentMethod: input.paymentMethod,
      proofReference: input.proofReference ?? null,
    });

    const { data, error } = await this.db.rpc('record_employee_settlement_payment', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_settlement_id: settlementId,
      p_amount_cents: input.amountCents,
      p_payment_method: input.paymentMethod,
      p_settled_at: input.settledAt ?? new Date().toISOString(),
      p_proof_reference: input.proofReference?.trim() ?? null,
      p_notes: input.notes?.trim() ?? null,
      p_actor_id: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
  }

  async cancelSettlement(
    tenantId: string,
    storeId: string,
    settlementId: string,
    actorId: string,
    input: CancelEmployeeItemInput,
  ) {
    const { data, error } = await this.db.rpc('cancel_employee_settlement', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_settlement_id: settlementId,
      p_reason: input.reason.trim(),
      p_actor_id: actorId,
    });

    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
  }
}

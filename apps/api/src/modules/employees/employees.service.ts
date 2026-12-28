import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  ApproveSettlementInput,
  CancelEmployeeItemInput,
  CreateCompensationRuleInput,
  CreateEmployeeAdvanceInput,
  CreateEmployeeEntryInput,
  CreateEmployeeInput,
  EmployeeAccessCandidateInvitation,
  EmployeeAccessCandidateUser,
  EmployeeAccessInfo,
  EmployeeAccessOptions,
  EmployeeAccessResult,
  EmployeeAccessStatus,
  EmployeeAdvance,
  EmployeeCompensationRule,
  EmployeeEntry,
  EmployeeOverviewStats,
  EmployeeSettlement,
  EmployeeSummary,
  InviteEmployeeAccessInput,
  LinkEmployeeAccessInput,
  ListEmployeeAdvancesQuery,
  ListEmployeeEntriesQuery,
  ListEmployeesQuery,
  ListSettlementsQuery,
  OffboardEmployeeInput,
  PayEmployeeAdvanceInput,
  PaySettlementInput,
  PreviewSettlementInput,
  RoleCode,
  TEAM_ASSIGNABLE_ROLES,
  TEAM_ROLE_LABELS,
  TeamInvitationStatus,
  UpdateEmployeeAccessInput,
  UpdateEmployeeInput,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { TeamService } from '../team/team.service.js';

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
  if (msg.includes('invalid_employee_stores') || msg.includes('employee_stores_required')) {
    throw new BadRequestException('Uma ou mais lojas selecionadas são inválidas para esta empresa');
  }
  if (msg.includes('linked_user_not_tenant_member')) {
    throw new BadRequestException('O usuário vinculado precisa ser um membro ativo desta empresa');
  }
  if (msg.includes('employee_linked_user_already_assigned') || msg.includes('employees_tenant_linked_user_uidx')) {
    throw new ConflictException('Este usuário já está vinculado a outro funcionário desta empresa');
  }
  if (msg.includes('employee_linked_invitation_already_assigned') || msg.includes('employees_tenant_linked_invitation_uidx')) {
    throw new ConflictException('Este convite já está vinculado a outro funcionário desta empresa');
  }
  if (msg.includes('employee_already_linked_to_user')) {
    throw new ConflictException('Este funcionário já possui uma conta de acesso vinculada');
  }
  if (msg.includes('employee_has_pending_invitation')) {
    throw new ConflictException(
      'Este funcionário já possui um convite pendente. Cancele ou desvincule o convite atual antes de criar outro ou vincular uma conta.',
    );
  }
  if (msg.includes('employee_has_accepted_invitation')) {
    throw new ConflictException(
      'O convite vinculado a este funcionário já foi aceito com conflito de vínculo. Revise e desvincule antes de vincular outra conta.',
    );
  }
  if (msg.includes('forbidden_owner')) {
    throw new ForbiddenException('Apenas proprietários podem alterar, cancelar ou revogar o acesso de outro proprietário');
  }
  if (msg.includes('last_owner')) {
    throw new BadRequestException('Não é possível rebaixar ou revogar o último proprietário ativo da empresa');
  }
  if (msg.includes('forbidden_manage_access')) {
    throw new ForbiddenException('Você não tem permissão para gerenciar acessos ao sistema');
  }
  if (msg.includes('concurrent_access_change') || error.code === '40001') {
    throw new ConflictException('O vínculo de acesso foi alterado por outra operação simultânea. Atualize a página e tente novamente.');
  }
  if (msg.includes('terminated_at_required')) {
    throw new BadRequestException('Informe a data de desligamento');
  }
  if (msg.includes('linked_user_identity_isolated')) {
    throw new ForbiddenException('Esta conta não pode ser vinculada como funcionário operacional');
  }
  if (msg.includes('employee_invitation_tenant_mismatch')) {
    throw new BadRequestException('O convite informado não pertence a esta empresa');
  }
  if (msg.includes('invitation_not_found')) {
    throw new NotFoundException('Convite não encontrado');
  }
  if (msg.includes('invitation_not_pending')) {
    throw new ConflictException('Este convite não está mais pendente ou já expirou');
  }
  if (msg.includes('terminated_before_hired')) {
    throw new BadRequestException('A data de desligamento não pode ser anterior à data de admissão');
  }
  if (msg.includes('entry_not_found')) {
    throw new NotFoundException('Lançamento não encontrado');
  }
  if (msg.includes('cannot_cancel_settled_entry')) {
    throw new ConflictException('Não é possível cancelar um lançamento já fechado em acerto');
  }
  if (msg.includes('cannot_cancel_applied_advance') || msg.includes('cannot_cancel_paid_advance')) {
    throw new ConflictException('Não é possível cancelar um vale que já foi pago ou abatido');
  }
  if (msg.includes('advance_not_deductible')) {
    throw new BadRequestException('Este vale foi marcado como não descontável e não pode ser abatido do acerto');
  }
  if (msg.includes('settlement_entry_outside_period')) {
    throw new BadRequestException('Todos os lançamentos selecionados devem pertencer ao período informado');
  }
  if (msg.includes('settlement_period_overlaps_existing')) {
    throw new ConflictException('Já existe um acerto ativo com período sobreposto para este funcionário e periodicidade');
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
  if (msg.includes('employee_entries_unique_monthly_uidx')) {
    throw new ConflictException('Já existe um lançamento de salário mensal ativo para este funcionário nesta competência');
  }
  if (msg.includes('employee_entries_unique_daily_uidx') || error.code === '23505') {
    throw new ConflictException('Já existe um registro de diária ativo para este funcionário nesta data');
  }
  throw new InternalServerErrorException('Falha ao processar operação de funcionários');
}

@Injectable()
export class EmployeesService {
  constructor(
    private readonly supabase: SupabaseService,
    @Optional()
    @Inject(TeamService)
    private readonly teamService?: TeamService,
    @Optional()
    @Inject(EntitlementsService)
    private readonly entitlementsService?: EntitlementsService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async ensureEmployeeInStore(tenantId: string, storeId: string, employeeId: string): Promise<any> {
    const { data: emp, error } = await this.db
      .from('employees')
      .select('id, full_name, role_title, employment_type, status, phone, email, cpf_last4, hired_at, terminated_at, linked_user_id, linked_invitation_id, notes, created_at, updated_at')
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

  private resolveActiveRule(
    rules: EmployeeCompensationRule[],
    storeId: string,
    referenceDate = new Date().toISOString().slice(0, 10),
  ): EmployeeCompensationRule | null {
    const eligible = rules.filter(
      (r) =>
        r.active &&
        r.validFrom <= referenceDate &&
        (!r.validTo || r.validTo >= referenceDate) &&
        (!r.storeId || r.storeId === storeId),
    );
    if (eligible.length === 0) return null;
    eligible.sort((a, b) => {
      const aStoreSpec = a.storeId === storeId ? 1 : 0;
      const bStoreSpec = b.storeId === storeId ? 1 : 0;
      if (aStoreSpec !== bStoreSpec) return bStoreSpec - aStoreSpec;
      return a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : 0;
    });
    return eligible[0];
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
      deductible: row.deductible !== false,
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

  private computeInvitationEffectiveStatus(rawStatus: string, expiresAt: string, nowMs = Date.now()): TeamInvitationStatus {
    if (rawStatus === 'pending' && new Date(expiresAt).getTime() <= nowMs) {
      return 'expired';
    }
    return rawStatus as TeamInvitationStatus;
  }

  private async buildAccessInfoMap(
    tenantId: string,
    rows: Array<{ id: string; linked_user_id?: string | null; linked_invitation_id?: string | null }>,
  ): Promise<Map<string, EmployeeAccessInfo>> {
    const userIds = new Set<string>(rows.map((r) => r.linked_user_id).filter((id): id is string => Boolean(id)));
    const invIds = Array.from(new Set(rows.map((r) => r.linked_invitation_id).filter((id): id is string => Boolean(id))));

    const membershipByUser = new Map<string, any>();
    const storeIdsByUser = new Map<string, string[]>();
    const invitationById = new Map<string, any>();
    const storeMap = new Map<string, string>();

    if (userIds.size > 0 || invIds.length > 0) {
      const { data: stores, error: storesErr } = await this.db
        .from('stores')
        .select('id, name')
        .eq('tenant_id', tenantId)
        .eq('status', 'active');
      if (storesErr) {
        throw new InternalServerErrorException('Não foi possível consultar as lojas para verificar o acesso ao sistema.');
      }
      for (const s of stores ?? []) {
        storeMap.set(s.id, s.name);
      }
      const activeStoreIds = Array.from(storeMap.keys());

      if (invIds.length > 0) {
        const { data: invs, error: invsErr } = await this.db
          .from('team_invitations')
          .select('id, email, store_ids, status, expires_at, accepted_by, roles!inner(code, name)')
          .eq('tenant_id', tenantId)
          .in('id', invIds);
        if (invsErr) {
          throw new InternalServerErrorException('Não foi possível consultar os convites vinculados aos funcionários.');
        }
        for (const inv of invs ?? []) {
          invitationById.set(inv.id, inv);
          // Caso o convite tenha sido aceito com conflito de vínculo, também buscamos o membership real de accepted_by
          if (inv.status === 'accepted' && inv.accepted_by) {
            userIds.add(inv.accepted_by);
          }
        }
      }

      const allUserIds = Array.from(userIds);
      if (allUserIds.length > 0) {
        const [{ data: mems, error: memsErr }, storeMemsRes] = await Promise.all([
          this.db
            .from('tenant_memberships')
            .select('user_id, status, profiles(full_name, email), roles!inner(code, name)')
            .eq('tenant_id', tenantId)
            .in('user_id', allUserIds),
          activeStoreIds.length > 0
            ? this.db
                .from('store_memberships')
                .select('user_id, store_id, status')
                .in('store_id', activeStoreIds)
                .in('user_id', allUserIds)
                .eq('status', 'active')
            : Promise.resolve({ data: [], error: null }),
        ]);
        if (memsErr) {
          throw new InternalServerErrorException('Não foi possível consultar os vínculos de acesso ao sistema.');
        }
        if (storeMemsRes.error) {
          throw new InternalServerErrorException('Não foi possível consultar as lojas autorizadas dos usuários.');
        }
        for (const m of mems ?? []) {
          membershipByUser.set(m.user_id, m);
        }
        for (const sm of storeMemsRes.data ?? []) {
          const list = storeIdsByUser.get(sm.user_id) ?? [];
          if (!list.includes(sm.store_id)) list.push(sm.store_id);
          storeIdsByUser.set(sm.user_id, list);
        }
      }
    }

    const nowMs = Date.now();
    const map = new Map<string, EmployeeAccessInfo>();
    for (const row of rows) {
      const mem = row.linked_user_id ? membershipByUser.get(row.linked_user_id) : null;
      const inv = row.linked_invitation_id ? invitationById.get(row.linked_invitation_id) : null;

      if (mem) {
        const roleCode = (mem.roles?.code ?? null) as RoleCode | null;
        const roleName = (mem.roles?.name ?? (roleCode ? TEAM_ROLE_LABELS[roleCode] : null)) as string | null;
        const membershipStatus = mem.status as 'active' | 'invited' | 'revoked';
        const authStoreIds = membershipStatus === 'active'
          ? (storeIdsByUser.get(row.linked_user_id!) ?? []).filter((id) => storeMap.has(id))
          : [];
        const status: EmployeeAccessStatus =
          membershipStatus === 'active'
            ? 'active'
            : membershipStatus === 'revoked'
              ? 'blocked'
              : 'none';

        map.set(row.id, {
          status,
          linkedUserId: row.linked_user_id ?? null,
          email: mem.profiles?.email ?? null,
          fullName: mem.profiles?.full_name ?? null,
          roleCode,
          roleName,
          membershipStatus,
          storeIds: authStoreIds,
          stores: authStoreIds.map((id) => ({ id, name: storeMap.get(id) ?? '' })),
          invitationId: null,
          invitationStatus: null,
          invitationExpiresAt: null,
          isOwner: roleCode === 'owner',
          hasDriverProfile: roleCode === 'driver' && membershipStatus === 'active',
          hasLinkConflict: false,
          linkConflictMessage: null,
        });
        continue;
      }

      if (inv) {
        const invStatus = this.computeInvitationEffectiveStatus(inv.status, inv.expires_at, nowMs);
        const roleCode = (inv.roles?.code ?? null) as RoleCode | null;
        const roleName = (inv.roles?.name ?? (roleCode ? TEAM_ROLE_LABELS[roleCode] : null)) as string | null;
        const invStoreIds: string[] = Array.isArray(inv.store_ids)
          ? inv.store_ids.filter((id: string) => storeMap.has(id))
          : [];

        // Convite foi aceito, mas não promoveu linked_user_id por conflito: nunca exibir "Sem acesso"!
        if (invStatus === 'accepted' && inv.accepted_by) {
          const accMem = membershipByUser.get(inv.accepted_by);
          const accMemStatus = (accMem?.status ?? null) as 'active' | 'invited' | 'revoked' | null;
          const accRoleCode = (accMem?.roles?.code ?? roleCode) as RoleCode | null;
          const accRoleName = (accMem?.roles?.name ?? roleName) as string | null;
          const accStoreIds = accMemStatus === 'active'
            ? (storeIdsByUser.get(inv.accepted_by) ?? []).filter((id) => storeMap.has(id))
            : [];
          map.set(row.id, {
            status: accMemStatus === 'active' ? 'active' : accMemStatus === 'revoked' ? 'blocked' : 'none',
            linkedUserId: null,
            email: accMem?.profiles?.email ?? inv.email ?? null,
            fullName: accMem?.profiles?.full_name ?? null,
            roleCode: accRoleCode,
            roleName: accRoleName,
            membershipStatus: accMemStatus,
            storeIds: accStoreIds,
            stores: accStoreIds.map((id) => ({ id, name: storeMap.get(id) ?? '' })),
            invitationId: inv.id,
            invitationStatus: invStatus,
            invitationExpiresAt: inv.expires_at ?? null,
            isOwner: accRoleCode === 'owner',
            hasDriverProfile: accRoleCode === 'driver' && accMemStatus === 'active',
            hasLinkConflict: true,
            linkConflictMessage:
              'O convite foi aceito e concedeu acesso ao sistema, mas o vínculo automático entrou em conflito com outro cadastro. Revise manualmente em Equipe e acessos.',
          });
          continue;
        }

        map.set(row.id, {
          status: invStatus === 'pending' ? 'invite_pending' : 'none',
          linkedUserId: null,
          email: inv.email ?? null,
          fullName: null,
          roleCode,
          roleName,
          membershipStatus: null,
          storeIds: invStoreIds,
          stores: invStoreIds.map((id) => ({ id, name: storeMap.get(id) ?? '' })),
          invitationId: inv.id,
          invitationStatus: invStatus,
          invitationExpiresAt: inv.expires_at ?? null,
          isOwner: roleCode === 'owner',
          hasDriverProfile: roleCode === 'driver' && invStatus === 'pending',
          hasLinkConflict: false,
          linkConflictMessage: null,
        });
        continue;
      }

      map.set(row.id, {
        status: 'none',
        linkedUserId: row.linked_user_id ?? null,
        email: null,
        fullName: null,
        roleCode: null,
        roleName: null,
        membershipStatus: null,
        storeIds: [],
        stores: [],
        invitationId: null,
        invitationStatus: null,
        invitationExpiresAt: null,
        isOwner: false,
        hasDriverProfile: false,
        hasLinkConflict: false,
        linkConflictMessage: null,
      });
    }
    return map;
  }

  private assertCanManageAccess(actorRole: RoleCode | undefined): void {
    if (!actorRole || !hasPermission(actorRole, Permissions.TENANT_MEMBERS_MANAGE)) {
      throw new ForbiddenException('Você não tem permissão para gerenciar acessos ao sistema.');
    }
  }

  private requireTeamService(): TeamService {
    if (!this.teamService) {
      throw new InternalServerErrorException('Serviço de equipe e convites indisponível.');
    }
    return this.teamService;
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
    let rows: any[] = [];
    let totalCount = 0;

    if (query.accessStatus && query.accessStatus !== 'all') {
      // Paginação e total server-side no PostgreSQL considerando accessStatus sobre TODO o conjunto filtrado (P1)
      const { data: pageData, error: pageErr } = await this.db.rpc('list_employee_ids_filtered', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_status: query.status,
        p_employment_type: query.employmentType,
        p_access_status: query.accessStatus,
        p_search: query.search ?? null,
        p_limit: query.limit,
        p_offset: query.offset,
      });
      if (pageErr) {
        throw new InternalServerErrorException('Não foi possível listar funcionários por status de acesso');
      }
      const pageIds: string[] = Array.isArray((pageData as any)?.ids) ? (pageData as any).ids : [];
      totalCount = Number((pageData as any)?.total ?? 0);
      if (pageIds.length === 0) {
        return { items: [], total: totalCount };
      }
      const { data: fetchedRows, error: fetchErr } = await this.db
        .from('employees')
        .select('id, full_name, role_title, employment_type, status, phone, email, cpf_last4, hired_at, terminated_at, linked_user_id, linked_invitation_id, notes, created_at, updated_at')
        .eq('tenant_id', tenantId)
        .in('id', pageIds)
        .order('full_name', { ascending: true })
        .order('id', { ascending: true });
      if (fetchErr) {
        throw new InternalServerErrorException('Não foi possível carregar os funcionários filtrados');
      }
      rows = fetchedRows ?? [];
    } else {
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
        .select('id, full_name, role_title, employment_type, status, phone, email, cpf_last4, hired_at, terminated_at, linked_user_id, linked_invitation_id, notes, created_at, updated_at', { count: 'exact' })
        .eq('tenant_id', tenantId)
        .in('id', empIds)
        .order('full_name', { ascending: true })
        .order('id', { ascending: true })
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

      const { data: fetchedRows, count, error } = await req;
      if (error) {
        throw new InternalServerErrorException('Não foi possível listar funcionários');
      }
      rows = fetchedRows ?? [];
      totalCount = count ?? rows.length;
    }

    const ids = rows.map((r: any) => r.id as string);
    if (ids.length === 0) {
      return { items: [], total: totalCount };
    }

    const [linksRes, driverRes, accessMap] = await Promise.all([
      this.db
        .from('employee_stores')
        .select('employee_id, store_id, is_primary, active, stores!inner(name)')
        .eq('tenant_id', tenantId)
        .eq('active', true)
        .in('employee_id', ids),
      this.db
        .from('tenant_memberships')
        .select('user_id, roles!inner(code)')
        .eq('tenant_id', tenantId)
        .eq('status', 'active')
        .eq('roles.code', 'driver'),
      this.buildAccessInfoMap(tenantId, rows),
    ]);
    if (linksRes.error || driverRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar os vínculos dos funcionários');
    }
    const allLinks = linksRes.data;
    const driverMemberships = driverRes.data;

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

      const rulesGrouped = new Map<string, EmployeeCompensationRule[]>();
      for (const r of rules ?? []) {
        const list = rulesGrouped.get(r.employee_id) ?? [];
        list.push(this.mapRule(r));
        rulesGrouped.set(r.employee_id, list);
      }
      for (const [eid, list] of rulesGrouped.entries()) {
        const resolved = this.resolveActiveRule(list, storeId);
        if (resolved) rulesByEmp.set(eid, resolved);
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
      const access = accessMap.get(row.id);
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
        linkedInvitationId: row.linked_invitation_id ?? null,
        access,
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

    return {
      items,
      total: totalCount,
    };
  }

  async createEmployee(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreateEmployeeInput,
    canManageCompensation: boolean,
    actorRole?: RoleCode,
  ): Promise<EmployeeSummary & { accessResult: EmployeeAccessResult }> {
    const requestedAccess = input.access;
    if (requestedAccess || (input.linkedUserId !== undefined && input.linkedUserId !== null)) {
      this.assertCanManageAccess(actorRole);
    }

    // Pré-validações antes de inserir o funcionário para evitar criação parcial previsível
    if (requestedAccess?.mode === 'invite') {
      if (actorRole !== 'owner' && requestedAccess.roleCode === 'owner') {
        throw new ForbiddenException('Apenas proprietários podem convidar outro proprietário.');
      }
      if (this.entitlementsService) {
        await this.entitlementsService.assertWithinLimit(tenantId, 'users');
      }
      const normalizedEmail = requestedAccess.email.trim().toLowerCase();
      const [{ data: existingMembers }, { data: pendingInvites }] = await Promise.all([
        this.db
          .from('tenant_memberships')
          .select('id, status, profiles!inner(email)')
          .eq('tenant_id', tenantId),
        this.db
          .from('team_invitations')
          .select('id, expires_at')
          .eq('tenant_id', tenantId)
          .eq('email', normalizedEmail)
          .eq('status', 'pending'),
      ]);
      const alreadyActive = (existingMembers ?? []).some(
        (m: any) =>
          m.status === 'active' &&
          String(m.profiles?.email ?? '').trim().toLowerCase() === normalizedEmail,
      );
      if (alreadyActive) {
        throw new ConflictException(
          'Este e-mail já pertence a um usuário ativo da equipe. Use a opção "Vincular a uma conta existente".',
        );
      }
      const hasActiveInvite = (pendingInvites ?? []).some(
        (inv: any) => new Date(inv.expires_at).getTime() > Date.now(),
      );
      if (hasActiveInvite) {
        throw new ConflictException(
          'Já existe um convite pendente para este e-mail. Vincule ao convite existente ou gerencie em Equipe e acessos.',
        );
      }
    }

    const initialLinkedUserId =
      requestedAccess?.mode === 'link_user'
        ? requestedAccess.userId
        : (input.linkedUserId ?? null);

    const effectiveEmail =
      input.email?.trim() || (requestedAccess?.mode === 'invite' ? requestedAccess.email.trim().toLowerCase() : null);

    const { data, error } = await this.db.rpc('create_employee_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_full_name: input.fullName.trim(),
      p_role_title: input.roleTitle.trim(),
      p_employment_type: input.employmentType,
      p_phone: input.phone?.trim() || null,
      p_email: effectiveEmail,
      p_cpf_last4: input.cpfLast4?.trim() || null,
      p_hired_at: input.hiredAt,
      p_linked_user_id: initialLinkedUserId,
      p_store_ids: Array.from(new Set(input.storeIds)),
      p_primary_store_id: input.primaryStoreId ?? null,
      p_notes: input.notes?.trim() || null,
      p_initial_rule: input.initialRule && canManageCompensation ? input.initialRule : null,
      p_actor_id: actorId,
    });

    if (error) {
      mapEmployeeRpcError(error);
    }

    const emp = (data as any).employee;
    const storeIds: string[] = (data as any).store_ids ?? [];
    const primaryStoreId: string = (data as any).primary_store_id ?? storeIds[0];

    let accessResult: EmployeeAccessResult = initialLinkedUserId
      ? { status: 'linked', linkedUserId: initialLinkedUserId }
      : { status: 'not_requested' };
    let linkedInvitationId: string | null = null;

    if (requestedAccess?.mode === 'invite') {
      try {
        const team = this.requireTeamService();
        // Vincula o convite ao funcionário ANTES do envio SMTP (zero janela sem vínculo!).
        const createdInv = await team.createInvitation(
          tenantId,
          actorId,
          actorRole!,
          {
            email: requestedAccess.email.trim().toLowerCase(),
            roleCode: requestedAccess.roleCode,
            storeIds: requestedAccess.storeIds,
          },
          {
            beforeSend: async (invId) => {
              const { error: linkErr } = await this.db.rpc('link_employee_access_atomic', {
                p_tenant_id: tenantId,
                p_store_id: storeId,
                p_employee_id: emp.id,
                p_mode: 'invitation',
                p_target_id: invId,
                p_actor_id: actorId,
              });
              if (linkErr) {
                mapEmployeeRpcError(linkErr);
              }
            },
            onRollback: async (invId) => {
              await this.db.rpc('link_employee_access_atomic', {
                p_tenant_id: tenantId,
                p_store_id: storeId,
                p_employee_id: emp.id,
                p_mode: 'unlink_invitation',
                p_target_id: invId,
                p_actor_id: actorId,
              });
            },
          },
        );
        linkedInvitationId = createdInv.invitation.id;
        accessResult = {
          status: 'invite_sent',
          invitationId: createdInv.invitation.id,
          message: `Convite enviado para ${requestedAccess.email.trim().toLowerCase()}.`,
        };
      } catch (err: any) {
        accessResult = {
          status: 'invite_failed',
          message:
            err?.message ||
            'Funcionário cadastrado, mas não foi possível enviar o convite agora. Você pode tentar novamente na aba Acesso ao sistema.',
        };
      }
    } else if (requestedAccess?.mode === 'link_invitation') {
      const { error: linkErr } = await this.db.rpc('link_employee_access_atomic', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_employee_id: emp.id,
        p_mode: 'invitation',
        p_target_id: requestedAccess.invitationId,
        p_actor_id: actorId,
      });
      if (linkErr) {
        accessResult = {
          status: 'link_failed',
          message: 'Funcionário cadastrado, mas não foi possível vincular o convite selecionado. Tente novamente na ficha do funcionário.',
        };
      } else {
        linkedInvitationId = requestedAccess.invitationId;
        accessResult = { status: 'linked', invitationId: requestedAccess.invitationId };
      }
    }

    const [{ data: validStores }, accessMap] = await Promise.all([
      this.db
        .from('stores')
        .select('id, name')
        .eq('tenant_id', tenantId)
        .in('id', storeIds),
      this.buildAccessInfoMap(tenantId, [
        { id: emp.id, linked_user_id: emp.linked_user_id ?? null, linked_invitation_id: linkedInvitationId },
      ]),
    ]);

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
      linkedInvitationId,
      access: accessMap.get(emp.id),
      accessResult,
      stores: (validStores ?? []).map((s: any) => ({
        storeId: s.id,
        storeName: s.name,
        isPrimary: s.id === primaryStoreId,
      })),
      notes: emp.notes ?? null,
      createdAt: emp.created_at,
      updatedAt: emp.updated_at,
      ...(canManageCompensation
        ? {
            currentRule: (data as any).initial_rule ? this.mapRule((data as any).initial_rule) : null,
            pendingEntriesCount: 0,
            pendingAmountCents: 0,
            openAdvancesCents: 0,
          }
        : {}),
    };
  }

  async getEmployeeDetail(
    tenantId: string,
    storeId: string,
    employeeId: string,
    canViewCompensation: boolean,
  ) {
    const emp = await this.ensureEmployeeInStore(tenantId, storeId, employeeId);

    const [{ data: links }, accessMap] = await Promise.all([
      this.db
        .from('employee_stores')
        .select('store_id, is_primary, stores!inner(name)')
        .eq('tenant_id', tenantId)
        .eq('employee_id', employeeId)
        .eq('active', true),
      this.buildAccessInfoMap(tenantId, [emp]),
    ]);

    let hasDriverProfileWarning = false;
    if (emp.linked_user_id) {
      const { data: drv } = await this.db
        .from('tenant_memberships')
        .select('id, roles!inner(code)')
        .eq('tenant_id', tenantId)
        .eq('user_id', emp.linked_user_id)
        .eq('status', 'active')
        .eq('roles.code', 'driver')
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
      linkedInvitationId: emp.linked_invitation_id ?? null,
      access: accessMap.get(emp.id),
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

    const mappedRules = (rules ?? []).map((r: any) => this.mapRule(r));
    base.currentRule = this.resolveActiveRule(mappedRules, storeId);
    return {
      employee: base,
      canViewCompensation: true,
      rules: mappedRules,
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
    actorRole?: RoleCode,
  ) {
    if (input.linkedUserId !== undefined) {
      this.assertCanManageAccess(actorRole);
    }

    const patch: Record<string, unknown> = {};
    if (input.fullName !== undefined) patch.fullName = input.fullName.trim();
    if (input.roleTitle !== undefined) patch.roleTitle = input.roleTitle.trim();
    if (input.employmentType !== undefined) patch.employmentType = input.employmentType;
    if (input.status !== undefined) patch.status = input.status;
    if (input.phone !== undefined) patch.phone = input.phone?.trim() || null;
    if (input.email !== undefined) patch.email = input.email?.trim() || null;
    if (input.cpfLast4 !== undefined) patch.cpfLast4 = input.cpfLast4?.trim() || null;
    if (input.hiredAt !== undefined) patch.hiredAt = input.hiredAt;
    if (input.terminatedAt !== undefined) patch.terminatedAt = input.terminatedAt ?? null;
    if (input.linkedUserId !== undefined) patch.linkedUserId = input.linkedUserId ?? null;
    if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;

    const { data, error } = await this.db.rpc('update_employee_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_employee_id: employeeId,
      p_patch: patch,
      p_store_ids: input.storeIds ? Array.from(new Set(input.storeIds)) : null,
      p_primary_store_id: input.primaryStoreId ?? null,
      p_actor_id: actorId,
    });

    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
  }

  // ===========================================================================
  // INTEGRAÇÃO DE ACESSO AO SISTEMA (MVP-27A.1)
  // ===========================================================================

  async getAccessOptions(
    tenantId: string,
    actorRole: RoleCode,
    referenceEmail?: string | null,
    excludeEmployeeId?: string | null,
  ): Promise<EmployeeAccessOptions> {
    this.assertCanManageAccess(actorRole);

    const [{ data: memberships }, { data: invitations }, { data: linkedEmps }, { data: stores }, { data: roles }] =
      await Promise.all([
        this.db
          .from('tenant_memberships')
          .select('user_id, status, profiles!inner(full_name, email), roles!inner(code, name)')
          .eq('tenant_id', tenantId)
          .eq('status', 'active')
          .order('created_at', { ascending: true }),
        this.db
          .from('team_invitations')
          .select('id, email, store_ids, status, expires_at, roles!inner(code, name)')
          .eq('tenant_id', tenantId)
          .eq('status', 'pending')
          .order('created_at', { ascending: false }),
        this.db
          .from('employees')
          .select('id, linked_user_id, linked_invitation_id')
          .eq('tenant_id', tenantId),
        this.db
          .from('stores')
          .select('id, name')
          .eq('tenant_id', tenantId)
          .eq('status', 'active')
          .order('name', { ascending: true }),
        this.db
          .from('roles')
          .select('code, name')
          .in('code', [...TEAM_ASSIGNABLE_ROLES]),
      ]);

    const takenUserIds = new Set<string>();
    const takenInvIds = new Set<string>();
    for (const e of linkedEmps ?? []) {
      if (excludeEmployeeId && e.id === excludeEmployeeId) continue;
      if (e.linked_user_id) takenUserIds.add(e.linked_user_id);
      if (e.linked_invitation_id) takenInvIds.add(e.linked_invitation_id);
    }

    const activeStoreList = (stores ?? []).map((s: any) => ({ id: s.id as string, name: s.name as string }));
    const activeStoreIds = activeStoreList.map((s) => s.id);
    const storeIdsByUser = new Map<string, string[]>();
    if (activeStoreIds.length > 0) {
      const { data: smData } = await this.db
        .from('store_memberships')
        .select('user_id, store_id')
        .in('store_id', activeStoreIds)
        .eq('status', 'active');
      for (const sm of smData ?? []) {
        const list = storeIdsByUser.get(sm.user_id) ?? [];
        if (!list.includes(sm.store_id)) list.push(sm.store_id);
        storeIdsByUser.set(sm.user_id, list);
      }
    }

    const normRefEmail = (referenceEmail ?? '').trim().toLowerCase();
    const nowMs = Date.now();

    const members: EmployeeAccessCandidateUser[] = (memberships ?? [])
      .filter((m: any) => !takenUserIds.has(m.user_id))
      .map((m: any) => {
        const email = String(m.profiles?.email ?? '').trim().toLowerCase();
        const roleCode = m.roles.code as RoleCode;
        return {
          userId: m.user_id,
          fullName: m.profiles?.full_name || email,
          email: m.profiles?.email || '',
          roleCode,
          roleName: m.roles.name || TEAM_ROLE_LABELS[roleCode] || roleCode,
          storeIds: storeIdsByUser.get(m.user_id) ?? [],
          emailMatch: Boolean(normRefEmail && email === normRefEmail),
        };
      })
      .sort((a, b) => Number(b.emailMatch) - Number(a.emailMatch));

    const eligibleInvitations: EmployeeAccessCandidateInvitation[] = (invitations ?? [])
      .filter(
        (inv: any) =>
          !takenInvIds.has(inv.id) &&
          new Date(inv.expires_at).getTime() > nowMs,
      )
      .map((inv: any) => {
        const email = String(inv.email ?? '').trim().toLowerCase();
        const roleCode = inv.roles.code as RoleCode;
        return {
          invitationId: inv.id,
          email: inv.email,
          roleCode,
          roleName: inv.roles.name || TEAM_ROLE_LABELS[roleCode] || roleCode,
          storeIds: Array.isArray(inv.store_ids) ? inv.store_ids : [],
          expiresAt: inv.expires_at,
          emailMatch: Boolean(normRefEmail && email === normRefEmail),
        };
      })
      .sort((a, b) => Number(b.emailMatch) - Number(a.emailMatch));

    const assignableRoles = (roles ?? [])
      .map((r: any) => ({
        code: r.code as RoleCode,
        name: r.name || TEAM_ROLE_LABELS[r.code as RoleCode] || r.code,
      }))
      .filter((r) => (actorRole === 'owner' ? true : r.code !== 'owner'));

    return {
      canManageAccess: true,
      members,
      invitations: eligibleInvitations,
      roles: assignableRoles,
      stores: activeStoreList,
    };
  }

  async inviteEmployeeAccess(
    tenantId: string,
    storeId: string,
    employeeId: string,
    actorId: string,
    actorRole: RoleCode,
    input: InviteEmployeeAccessInput,
  ) {
    this.assertCanManageAccess(actorRole);
    const emp = await this.ensureEmployeeInStore(tenantId, storeId, employeeId);
    if (emp.linked_user_id) {
      throw new ConflictException('Este funcionário já possui uma conta de acesso vinculada.');
    }

    const team = this.requireTeamService();
    if (emp.linked_invitation_id) {
      const { data: prevInv, error: prevErr } = await this.db
        .from('team_invitations')
        .select('id, status, expires_at')
        .eq('tenant_id', tenantId)
        .eq('id', emp.linked_invitation_id)
        .maybeSingle();
      if (prevErr) {
        throw new InternalServerErrorException('Não foi possível consultar o convite atual do funcionário.');
      }

      const prevIsPendingActive =
        prevInv && prevInv.status === 'pending' && new Date(prevInv.expires_at).getTime() > Date.now();
      if (prevInv?.status === 'accepted') {
        throw new ConflictException(
          'O convite vinculado a este funcionário já foi aceito. Atualize a página para revisar o acesso.',
        );
      }
      if (prevIsPendingActive && !input.replacePendingInvitation) {
        throw new ConflictException(
          'Já existe um convite pendente para este funcionário. Confirme a substituição ou cancele o convite atual antes de enviar outro.',
        );
      }
      if (prevInv && prevInv.status === 'pending') {
        // Condicional (.eq('status', 'pending')): falha caso o convite tenha acabado de ser aceito!
        await team.revokeInvitation(tenantId, actorId, actorRole, prevInv.id);
      }
      const { error: unlinkErr } = await this.db.rpc('link_employee_access_atomic', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_employee_id: employeeId,
        p_mode: 'unlink_invitation',
        p_target_id: emp.linked_invitation_id,
        p_actor_id: actorId,
      });
      if (unlinkErr) {
        mapEmployeeRpcError(unlinkErr);
      }
    }

    const normalizedEmail = input.email.trim().toLowerCase();
    // Vincula o convite ao funcionário ANTES do envio SMTP (zero janela sem vínculo!).
    const created = await team.createInvitation(
      tenantId,
      actorId,
      actorRole,
      {
        email: normalizedEmail,
        roleCode: input.roleCode,
        storeIds: input.storeIds,
      },
      {
        beforeSend: async (invId) => {
          const { error: linkErr } = await this.db.rpc('link_employee_access_atomic', {
            p_tenant_id: tenantId,
            p_store_id: storeId,
            p_employee_id: employeeId,
            p_mode: 'invitation',
            p_target_id: invId,
            p_actor_id: actorId,
          });
          if (linkErr) {
            mapEmployeeRpcError(linkErr);
          }
        },
        onRollback: async (invId) => {
          await this.db.rpc('link_employee_access_atomic', {
            p_tenant_id: tenantId,
            p_store_id: storeId,
            p_employee_id: employeeId,
            p_mode: 'unlink_invitation',
            p_target_id: invId,
            p_actor_id: actorId,
          });
        },
      },
    );

    if (!emp.email) {
      await this.db
        .from('employees')
        .update({ email: normalizedEmail })
        .eq('tenant_id', tenantId)
        .eq('id', employeeId);
    }

    return {
      ok: true,
      invitation: created.invitation,
    };
  }

  async revokeEmployeeInvitation(
    tenantId: string,
    storeId: string,
    employeeId: string,
    actorId: string,
    actorRole: RoleCode,
  ) {
    this.assertCanManageAccess(actorRole);
    const emp = await this.ensureEmployeeInStore(tenantId, storeId, employeeId);
    if (!emp.linked_invitation_id) {
      return { ok: true, status: 'none' };
    }

    const team = this.requireTeamService();
    const { data: inv, error: invErr } = await this.db
      .from('team_invitations')
      .select('id, status')
      .eq('tenant_id', tenantId)
      .eq('id', emp.linked_invitation_id)
      .maybeSingle();
    if (invErr) {
      throw new InternalServerErrorException('Não foi possível consultar o convite vinculado.');
    }

    if (inv?.status === 'accepted') {
      throw new ConflictException(
        'Este convite já foi aceito pelo colaborador. Atualize a página para revogar o acesso ativo se desejar.',
      );
    }

    let invStatus = inv?.status ?? 'revoked';
    if (inv && inv.status === 'pending') {
      const revoked = await team.revokeInvitation(tenantId, actorId, actorRole, inv.id);
      invStatus = revoked.status;
    }

    const { error } = await this.db.rpc('link_employee_access_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_employee_id: employeeId,
      p_mode: 'unlink_invitation',
      p_target_id: emp.linked_invitation_id,
      p_actor_id: actorId,
    });
    if (error) {
      mapEmployeeRpcError(error);
    }

    return { ok: true, status: invStatus };
  }

  async linkEmployeeAccess(
    tenantId: string,
    storeId: string,
    employeeId: string,
    actorId: string,
    actorRole: RoleCode,
    input: LinkEmployeeAccessInput,
  ) {
    this.assertCanManageAccess(actorRole);
    const isUserLink = 'userId' in input;
    const { data, error } = await this.db.rpc('link_employee_access_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_employee_id: employeeId,
      p_mode: isUserLink ? 'user' : 'invitation',
      p_target_id: isUserLink ? input.userId : input.invitationId,
      p_actor_id: actorId,
    });
    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
  }

  async unlinkEmployeeAccess(
    tenantId: string,
    storeId: string,
    employeeId: string,
    actorId: string,
    actorRole: RoleCode,
  ) {
    this.assertCanManageAccess(actorRole);
    const emp = await this.ensureEmployeeInStore(tenantId, storeId, employeeId);
    const mode = emp.linked_user_id ? 'unlink_user' : 'unlink_invitation';
    const targetId = emp.linked_user_id ? null : (emp.linked_invitation_id ?? null);
    const { data, error } = await this.db.rpc('link_employee_access_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_employee_id: employeeId,
      p_mode: mode,
      p_target_id: targetId,
      p_actor_id: actorId,
    });
    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
  }

  async updateEmployeeAccess(
    tenantId: string,
    storeId: string,
    employeeId: string,
    actorId: string,
    actorRole: RoleCode,
    input: UpdateEmployeeAccessInput,
  ) {
    this.assertCanManageAccess(actorRole);
    const emp = await this.ensureEmployeeInStore(tenantId, storeId, employeeId);
    if (!emp.linked_user_id) {
      throw new BadRequestException('Este funcionário ainda não possui uma conta de usuário vinculada.');
    }

    const team = this.requireTeamService();
    const updated = await team.updateMember(tenantId, actorId, actorRole, emp.linked_user_id, input);

    await this.db.from('employee_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      entity_type: 'employee_access',
      entity_id: employeeId,
      action: input.status === 'revoked' ? 'revoke_access' : 'update_access',
      actor_user_id: actorId,
      payload_json: {
        linked_user_id: emp.linked_user_id,
        role_code: updated.roleCode,
        status: updated.status,
        store_count: Array.isArray(updated.storeIds) ? updated.storeIds.length : 0,
      },
    });

    return updated;
  }

  async revokeEmployeeAccess(
    tenantId: string,
    storeId: string,
    employeeId: string,
    actorId: string,
    actorRole: RoleCode,
  ) {
    this.assertCanManageAccess(actorRole);
    // Executa 100% atomicamente no PostgreSQL (proteção contra aceite concorrente e último proprietário)
    const { data, error } = await this.db.rpc('revoke_employee_access_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_employee_id: employeeId,
      p_actor_id: actorId,
      p_actor_role_code: actorRole,
    });
    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
  }

  async offboardEmployee(
    tenantId: string,
    storeId: string,
    employeeId: string,
    actorId: string,
    actorRole: RoleCode,
    input: OffboardEmployeeInput,
  ) {
    if (input.revokeAccess) {
      // Valida permissão de acesso no backend antes mesmo de chamar a RPC;
      // a RPC revalida atomicamente se houver vínculo/convite ativo.
      const emp = await this.ensureEmployeeInStore(tenantId, storeId, employeeId);
      const accessMap = await this.buildAccessInfoMap(tenantId, [emp]);
      const info = accessMap.get(emp.id);
      if (info && (info.status === 'active' || info.status === 'invite_pending')) {
        this.assertCanManageAccess(actorRole);
      }
    }

    // Validação + revogação/cancelamento + desligamento + auditoria em UMA ÚNICA TRANSAÇÃO atômica e idempotente (P0)
    const { data, error } = await this.db.rpc('offboard_employee_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_employee_id: employeeId,
      p_terminated_at: input.terminatedAt,
      p_notes: input.notes?.trim() || null,
      p_revoke_access: Boolean(input.revokeAccess),
      p_actor_id: actorId,
      p_actor_role_code: actorRole,
    });

    if (error) {
      mapEmployeeRpcError(error);
    }

    return data;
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
      referenceStart: input.referenceStart ?? null,
      referenceEnd: input.referenceEnd ?? null,
      quantity: input.quantity,
      unitAmountCents: input.unitAmountCents,
      description: input.description.trim(),
      notes: input.notes?.trim() ?? null,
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
    const { data, error } = await this.db.rpc('cancel_employee_entry', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_entry_id: entryId,
      p_reason: input.reason.trim(),
      p_actor_id: actorId,
    });

    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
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
    const deductible = input.deductible !== false;
    const requestHash = hashPayload({
      employeeId: input.employeeId,
      advanceType: input.advanceType,
      deductible,
      amountCents: input.amountCents,
      competenceDate: input.competenceDate,
      dueDate: input.dueDate,
      paymentMethod: input.paymentMethod ?? null,
      description: input.description.trim(),
      notes: input.notes?.trim() ?? null,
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
      p_deductible: deductible,
    });

    if (error) {
      mapEmployeeRpcError(error);
    }
    return data;
  }

  async cancelAdvance(
    tenantId: string,
    storeId: string,
    advanceId: string,
    actorId: string,
    input: CancelEmployeeItemInput,
  ) {
    const { data, error } = await this.db.rpc('cancel_employee_advance', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_advance_id: advanceId,
      p_reason: input.reason.trim(),
      p_actor_id: actorId,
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
      settledAt: input.settledAt ?? null,
      proofReference: input.proofReference?.trim() ?? null,
      notes: input.notes?.trim() ?? null,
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
      .filter((a: EmployeeAdvance) => a.deductible && a.availableAmountCents > 0);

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
      notes: input.notes?.trim() ?? null,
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
      settledAt: input.settledAt ?? null,
      proofReference: input.proofReference?.trim() ?? null,
      notes: input.notes?.trim() ?? null,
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

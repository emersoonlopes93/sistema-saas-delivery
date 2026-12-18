import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  DRIVER_PRESENCE_TTL_SECONDS,
  closeDriverShiftSchema,
  createDriverMemberSchema,
  deactivateDriverSchema,
  openDriverShiftSchema,
  resolveDriverEarningSchema,
  updateDriverMemberSchema,
  upsertStorePaySettingsSchema,
  type DriverEarningItemDto,
  type DriverPayMode,
  type DriverPayRuleDto,
  type DriverPayShiftDto,
  type DriverPresenceStatus,
  type DriverVehicleType,
  type ManagedDriverItem,
  type ManagedDriversListResponse,
  type RoleCode,
  type StoreRemunerationOverviewResponse,
} from '@saas/contracts';
import { Permissions, hasPermission } from '@saas/permissions';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { TeamService } from '../team/team.service.js';

const ACTIVE_RUN_STATES = ['offered', 'accepted', 'picked_up', 'en_route', 'at_destination', 'exception'];
const ACCRUED_DISCLAIMER =
  'Valores apurados ou estimados operacionalmente — não representam pagamento efetuado nem lançamento financeiro.';

function mapRuleFromRow(
  row: Record<string, any> | null | undefined,
  source: DriverPayRuleDto['source'],
  enabled: boolean,
): DriverPayRuleDto {
  if (!row || !enabled) {
    return {
      enabled: false,
      source: 'unconfigured',
      payMode: 'none',
      dailyRateCents: 0,
      fixedAmountCents: 0,
      percentageBps: 0,
      rateTable: [],
    };
  }
  const tiers = Array.isArray(row.rate_table)
    ? row.rate_table.map((t: any) => ({
        upToKm: t?.upToKm === null || t?.upToKm === undefined ? null : Number(t.upToKm),
        amountCents: Number(t?.amountCents ?? 0),
      }))
    : [];
  return {
    enabled: true,
    source,
    payMode: (row.pay_mode as DriverPayMode) || 'none',
    dailyRateCents: Number(row.daily_rate_cents ?? 0),
    fixedAmountCents: Number(row.fixed_amount_cents ?? 0),
    percentageBps: Number(row.percentage_bps ?? 0),
    rateTable: tiers,
  };
}

@Injectable()
export class DriverManagementService {
  private readonly logger = new Logger(DriverManagementService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    @Optional() @Inject(TeamService) private readonly teamService?: TeamService,
  ) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  private parse<T>(schema: z.ZodType<T>, raw: unknown, message: string): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const flat = parsed.error.flatten();
      throw new BadRequestException({ message, errors: flat.fieldErrors, formErrors: flat.formErrors });
    }
    return parsed.data;
  }

  private async audit(
    tenantId: string,
    userId: string,
    action: string,
    entityType: string,
    entityId: string,
    newValues: Record<string, unknown>,
  ) {
    const { error } = await this.db.from('audit_logs').insert({
      tenant_id: tenantId,
      user_id: userId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      old_values: null,
      new_values: newValues,
    });
    if (error) this.logger.error(`auditoria ${action} falhou: ${error.code}`);
  }

  async listManagedDrivers(
    tenantId: string,
    storeId: string,
    query?: { storeFilter?: string; status?: string; q?: string },
  ): Promise<ManagedDriversListResponse> {
    const sinceIso = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    const [
      membersRes,
      storesRes,
      profilesOpRes,
      settingsRes,
      overridesRes,
      sessionsRes,
      runsRes,
      shiftsRes,
      earningsRes,
      invitationsRes,
    ] = await Promise.all([
      this.db
        .from('tenant_memberships')
        .select('user_id,status,profiles!inner(id,full_name,email),roles!inner(code)')
        .eq('tenant_id', tenantId),
      this.db
        .from('stores')
        .select('id,name,status')
        .eq('tenant_id', tenantId)
        .eq('status', 'active')
        .order('name', { ascending: true }),
      this.db
        .from('driver_operational_profiles')
        .select('user_id,display_name,phone,vehicle_type,operational_active,notes')
        .eq('tenant_id', tenantId),
      this.db
        .from('delivery_store_pay_settings')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .maybeSingle(),
      this.db
        .from('driver_store_pay_overrides')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db
        .from('driver_operational_sessions')
        .select('driver_id,status,last_heartbeat_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .neq('status', 'ended'),
      this.db
        .from('order_delivery_runs')
        .select('driver_id,state,order_id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('state', ACTIVE_RUN_STATES),
      this.db
        .from('driver_pay_shifts')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('opened_at', sinceIso)
        .order('opened_at', { ascending: false }),
      this.db
        .from('driver_delivery_earnings')
        .select('driver_id,status,amount_cents,completed_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('completed_at', sinceIso),
      this.db
        .from('team_invitations')
        .select('id,email,store_ids,status,expires_at,created_at,roles!inner(code)')
        .eq('tenant_id', tenantId)
        .eq('status', 'pending')
        .order('created_at', { ascending: false }),
    ]);

    if (
      membersRes.error ||
      storesRes.error ||
      profilesOpRes.error ||
      settingsRes.error ||
      overridesRes.error ||
      sessionsRes.error ||
      runsRes.error ||
      shiftsRes.error ||
      earningsRes.error ||
      invitationsRes.error
    ) {
      throw new InternalServerErrorException('Não foi possível carregar os entregadores.');
    }

    const activeStores = (storesRes.data || []) as Array<{ id: string; name: string }>;
    const storeIdsAll = activeStores.map((s) => s.id);
    const storeNameMap = new Map(activeStores.map((s) => [s.id, s.name]));

    let storeMemberships: Array<{ store_id: string; user_id: string }> = [];
    if (storeIdsAll.length) {
      const { data: smData, error: smErr } = await this.db
        .from('store_memberships')
        .select('store_id,user_id,status')
        .in('store_id', storeIdsAll)
        .eq('status', 'active');
      if (smErr) throw new InternalServerErrorException('Erro ao carregar vínculos por unidade.');
      storeMemberships = (smData || []) as any[];
    }

    const storesByUser = new Map<string, string[]>();
    for (const sm of storeMemberships) {
      const list = storesByUser.get(sm.user_id) || [];
      if (!list.includes(sm.store_id)) list.push(sm.store_id);
      storesByUser.set(sm.user_id, list);
    }

    const opByUser = new Map<string, any>((profilesOpRes.data || []).map((p: any) => [String(p.user_id), p]));
    const overrideByUser = new Map<string, any>((overridesRes.data || []).map((o: any) => [String(o.driver_id), o]));
    const sessionByUser = new Map<string, any>((sessionsRes.data || []).map((s: any) => [String(s.driver_id), s]));

    const storeDefaultRule = mapRuleFromRow(
      settingsRes.data,
      'store_default',
      Boolean(settingsRes.data?.enabled),
    );

    const now = Date.now();
    const driverMembers = (membersRes.data || []).filter((m: any) => m.roles?.code === 'driver');
    const runs = (runsRes.data || []) as any[];
    const shifts = (shiftsRes.data || []) as any[];
    const earnings = (earningsRes.data || []) as any[];

    let items: ManagedDriverItem[] = driverMembers.map((m: any) => {
      const userId = String(m.user_id);
      const op = opByUser.get(userId);
      const boundIds = m.status === 'active' ? (storesByUser.get(userId) || []) : [];
      const ov = overrideByUser.get(userId);
      const effectiveRule = ov?.override_enabled
        ? mapRuleFromRow(ov, 'driver_override', true)
        : storeDefaultRule;

      const session = sessionByUser.get(userId);
      const ownRuns = runs.filter((r) => String(r.driver_id) === userId);
      const inRoute = ownRuns.filter((r) => r.state === 'en_route' || r.state === 'at_destination').length;
      const fresh = session
        ? now - new Date(String(session.last_heartbeat_at)).getTime() <= DRIVER_PRESENCE_TTL_SECONDS * 1000
        : false;
      let presence: DriverPresenceStatus = 'offline';
      if (session?.status === 'paused') presence = 'paused';
      else if (session?.status === 'online') presence = !fresh ? 'no_signal' : inRoute > 0 ? 'on_route' : 'available';

      const openShiftRow = shifts.find((s) => String(s.driver_id) === userId && s.status === 'open');
      const ownEarnings = earnings.filter((e) => String(e.driver_id) === userId);
      const ownClosedShifts = shifts.filter((s) => String(s.driver_id) === userId && s.status === 'closed');

      return {
        userId,
        fullName: (op?.display_name as string | null) || String(m.profiles?.full_name || 'Entregador'),
        email: String(m.profiles?.email || ''),
        phone: (op?.phone as string | null) ?? null,
        vehicleType: ((op?.vehicle_type as DriverVehicleType) || 'motorcycle'),
        membershipStatus: String(m.status),
        operationalActive: op ? Boolean(op.operational_active) : m.status === 'active',
        storeIds: boundIds,
        stores: boundIds.map((id) => ({ storeId: id, storeName: storeNameMap.get(id) || '' })),
        presence,
        activeRuns: ownRuns.length,
        openShift: openShiftRow ? this.mapShiftRow(openShiftRow) : null,
        effectiveRule,
        payOverride: ov
          ? {
              configured: true,
              overrideEnabled: Boolean(ov.override_enabled),
              payMode: (ov.pay_mode as DriverPayMode) || 'none',
              dailyRateCents: Number(ov.daily_rate_cents ?? 0),
              fixedAmountCents: Number(ov.fixed_amount_cents ?? 0),
              percentageBps: Number(ov.percentage_bps ?? 0),
              rateTable: Array.isArray(ov.rate_table) ? ov.rate_table : [],
            }
          : null,
        periodSummary: {
          deliveredCount: ownEarnings.length,
          confirmedCents: ownEarnings.reduce((acc, e) => acc + Number(e.amount_cents ?? 0), 0),
          dailyConsolidatedCents: ownClosedShifts.reduce(
            (acc, s) => acc + Number(s.daily_consolidated_cents ?? 0),
            0,
          ),
          pendingCount: ownEarnings.filter((e) => e.status === 'pending_resolution').length,
        },
        notes: (op?.notes as string | null) ?? null,
      };
    });

    const storeFilter = query?.storeFilter || 'current';
    if (storeFilter === 'current') {
      items = items.filter((d) => d.storeIds.includes(storeId) || d.membershipStatus !== 'active');
    }
    if (query?.status === 'active') {
      items = items.filter((d) => d.membershipStatus === 'active' && d.operationalActive);
    } else if (query?.status === 'inactive') {
      items = items.filter((d) => d.membershipStatus !== 'active' || !d.operationalActive);
    }
    if (query?.q?.trim()) {
      const needle = query.q.trim().toLowerCase();
      items = items.filter(
        (d) =>
          d.fullName.toLowerCase().includes(needle) ||
          d.email.toLowerCase().includes(needle) ||
          (d.phone || '').toLowerCase().includes(needle),
      );
    }

    const pendingDriverInvites = (invitationsRes.data || []).filter(
      (i: any) => i.roles?.code === 'driver' && new Date(String(i.expires_at)).getTime() > now,
    );
    const invIds = pendingDriverInvites.map((i: any) => String(i.id));
    const invMetaMap = new Map<string, any>();
    if (invIds.length) {
      const { data: metaRows } = await this.db
        .from('driver_invitation_profiles')
        .select('invitation_id,display_name,phone,vehicle_type')
        .in('invitation_id', invIds);
      for (const mr of metaRows || []) invMetaMap.set(String(mr.invitation_id), mr);
    }

    return {
      drivers: items,
      pendingInvitations: pendingDriverInvites.map((i: any) => {
        const meta = invMetaMap.get(String(i.id));
        return {
          id: String(i.id),
          email: String(i.email),
          displayName: (meta?.display_name as string | null) ?? null,
          phone: (meta?.phone as string | null) ?? null,
          vehicleType: ((meta?.vehicle_type as DriverVehicleType) || 'motorcycle'),
          storeIds: Array.isArray(i.store_ids) ? i.store_ids : [],
          expiresAt: String(i.expires_at),
          createdAt: String(i.created_at),
        };
      }),
      stores: activeStores.map((s) => ({ id: s.id, name: s.name })),
      storeDefaultRule,
      serverTime: new Date(now).toISOString(),
    };
  }

  async createOrInviteDriver(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    actorRole: RoleCode,
    rawInput: unknown,
  ) {
    const input = this.parse(createDriverMemberSchema, rawInput, 'Dados de cadastro do entregador inválidos.');
    const canManageTenantMembers = hasPermission(actorRole, Permissions.TENANT_MEMBERS_MANAGE);
    const uniqueStoreIds = Array.from(new Set(input.storeIds));

    if (!canManageTenantMembers && (uniqueStoreIds.length !== 1 || uniqueStoreIds[0] !== storeId)) {
      throw new ForbiddenException('Sem permissão para vincular entregadores a outras unidades da empresa.');
    }

    const { data: validStores, error: storeErr } = await this.db
      .from('stores')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('status', 'active')
      .in('id', uniqueStoreIds);
    if (storeErr || !validStores || validStores.length !== uniqueStoreIds.length) {
      throw new BadRequestException('Uma ou mais unidades selecionadas não são válidas.');
    }

    const email = input.email.trim().toLowerCase();
    const { data: existingMembers, error: memErr } = await this.db
      .from('tenant_memberships')
      .select('user_id,status,profiles!inner(email),roles!inner(code)')
      .eq('tenant_id', tenantId);
    if (memErr) throw new InternalServerErrorException('Erro ao validar entregadores existentes.');

    const existing = (existingMembers || []).find(
      (m: any) => String(m.profiles?.email || '').trim().toLowerCase() === email,
    );

    if (existing) {
      const existingRole = String((existing as any).roles?.code || '');
      if (existingRole !== 'driver') {
        throw new ConflictException(
          'Este e-mail já possui vínculo administrativo nesta empresa. Gerencie vínculos multirrole em Equipe e acessos.',
        );
      }
      const userId = String(existing.user_id);
      if (existing.status !== 'active') {
        if (!canManageTenantMembers) {
          throw new ForbiddenException('Apenas administradores podem reativar um vínculo revogado.');
        }
        if (!this.teamService) throw new InternalServerErrorException('Serviço de equipe indisponível.');
        await this.teamService.updateMember(tenantId, actorUserId, actorRole, userId, {
          roleCode: 'driver',
          storeIds: uniqueStoreIds,
          status: 'active',
        });
      } else if (canManageTenantMembers) {
        const { data: curStores } = await this.db
          .from('store_memberships')
          .select('store_id')
          .eq('user_id', userId)
          .eq('status', 'active');
        const mergedStores = Array.from(
          new Set([...(curStores || []).map((s: any) => String(s.store_id)), ...uniqueStoreIds]),
        );
        await this.teamService?.updateMember(tenantId, actorUserId, actorRole, userId, {
          roleCode: 'driver',
          storeIds: mergedStores,
          status: 'active',
        });
      } else {
        await this.db
          .from('store_memberships')
          .upsert({ store_id: storeId, user_id: userId, status: 'active' }, { onConflict: 'store_id,user_id' });
      }

      await this.upsertDriverOperationalProfile(tenantId, userId, actorUserId, {
        displayName: input.fullName,
        phone: input.phone ?? null,
        vehicleType: input.vehicleType,
        operationalActive: true,
        notes: input.notes ?? null,
      });

      if (input.payOverride) {
        await this.upsertDriverPayOverride(tenantId, storeId, userId, actorUserId, input.payOverride);
      }

      await this.audit(tenantId, actorUserId, 'DRIVER_PROFILE_LINKED', 'driver_operational_profiles', userId, {
        storeIds: uniqueStoreIds,
      });
      return { mode: 'linked_existing' as const, userId };
    }

    if (!this.teamService) {
      throw new InternalServerErrorException('Serviço de convites indisponível.');
    }

    // Reutiliza o fluxo canônico de convites e identidade Supabase Auth com papel estrito `driver`.
    const inviteRes = await this.teamService.createInvitation(tenantId, actorUserId, actorRole, {
      email,
      roleCode: 'driver',
      storeIds: uniqueStoreIds,
    });

    const invId = String(inviteRes.invitation.id);
    const { error: metaErr } = await this.db.from('driver_invitation_profiles').upsert({
      invitation_id: invId,
      tenant_id: tenantId,
      display_name: input.fullName,
      phone: input.phone ?? null,
      vehicle_type: input.vehicleType,
      notes: input.notes ?? null,
      store_pay_override: input.payOverride ? { storeId, ...input.payOverride } : null,
    });
    if (metaErr) {
      this.logger.warn(`Falha ao anexar metadados do convite ${invId}: ${metaErr.code}`);
    }

    await this.audit(tenantId, actorUserId, 'DRIVER_INVITED', 'team_invitations', invId, {
      storeIds: uniqueStoreIds,
      vehicleType: input.vehicleType,
    });

    return {
      mode: 'invited' as const,
      invitationId: invId,
      email: inviteRes.invitation.email,
      expiresAt: inviteRes.invitation.expiresAt,
    };
  }

  async updateManagedDriver(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    actorRole: RoleCode,
    targetUserId: string,
    rawInput: unknown,
  ) {
    const input = this.parse(updateDriverMemberSchema, rawInput, 'Dados inválidos para atualizar entregador.');
    const target = await this.assertTargetIsDriver(tenantId, targetUserId);

    if (input.storeIds) {
      const canManageTenantMembers = hasPermission(actorRole, Permissions.TENANT_MEMBERS_MANAGE);
      if (!canManageTenantMembers) {
        throw new ForbiddenException('Sem permissão para alterar vínculo de outras unidades.');
      }
      if (!this.teamService) throw new InternalServerErrorException('Serviço de equipe indisponível.');
      await this.teamService.updateMember(tenantId, actorUserId, actorRole, targetUserId, {
        roleCode: 'driver',
        storeIds: Array.from(new Set(input.storeIds)),
        status: target.status === 'active' ? 'active' : 'suspended',
      });
    }

    await this.upsertDriverOperationalProfile(tenantId, targetUserId, actorUserId, {
      displayName: input.fullName,
      phone: input.phone,
      vehicleType: input.vehicleType,
      operationalActive: input.operationalActive,
      notes: input.notes,
    });

    if (input.operationalActive === false) {
      await this.endOpenDriverSessionsAndLocations(tenantId, targetUserId, 'deactivated');
    }

    if (input.payOverride) {
      await this.upsertDriverPayOverride(tenantId, storeId, targetUserId, actorUserId, input.payOverride);
    }

    await this.audit(tenantId, actorUserId, 'DRIVER_PROFILE_UPDATED', 'driver_operational_profiles', targetUserId, {
      operationalActive: input.operationalActive,
      vehicleType: input.vehicleType,
    });

    return { ok: true, userId: targetUserId };
  }

  async deactivateManagedDriver(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    actorRole: RoleCode,
    targetUserId: string,
    rawInput: unknown,
  ) {
    const input = this.parse(deactivateDriverSchema, rawInput, 'Dados de desativação inválidos.');
    await this.assertTargetIsDriver(tenantId, targetUserId);

    if (input.mode === 'revoke' && !hasPermission(actorRole, Permissions.TENANT_MEMBERS_MANAGE)) {
      throw new ForbiddenException('Apenas administradores podem revogar o vínculo na empresa.');
    }

    const { data: activeRuns, error: runsErr } = await this.db
      .from('order_delivery_runs')
      .select('order_id,store_id,state')
      .eq('tenant_id', tenantId)
      .eq('driver_id', targetUserId)
      .in('state', ACTIVE_RUN_STATES);
    if (runsErr) throw new InternalServerErrorException('Não foi possível verificar corridas ativas.');

    const scopedRuns =
      input.mode === 'revoke' ? (activeRuns || []) : (activeRuns || []).filter((r: any) => r.store_id === storeId);
    if (scopedRuns.length > 0 && !input.confirmActiveRuns) {
      throw new ConflictException({
        message: `Este entregador possui ${scopedRuns.length} corrida(s) ativa(s). Confirme para desativar e manter o tratamento na fila do gestor.`,
        reason: 'active_runs_present',
        activeRunsCount: scopedRuns.length,
      });
    }

    await this.upsertDriverOperationalProfile(tenantId, targetUserId, actorUserId, {
      operationalActive: false,
      notes: input.reason ?? undefined,
    });
    await this.endOpenDriverSessionsAndLocations(tenantId, targetUserId, 'deactivated');

    if (input.mode === 'revoke' && this.teamService) {
      const { data: smRows } = await this.db
        .from('store_memberships')
        .select('store_id')
        .eq('user_id', targetUserId)
        .eq('status', 'active');
      const existingStores = (smRows || []).map((s: any) => String(s.store_id));
      await this.teamService.updateMember(tenantId, actorUserId, actorRole, targetUserId, {
        roleCode: 'driver',
        storeIds: existingStores.length ? existingStores : [storeId],
        status: 'revoked',
      });
    }

    await this.audit(tenantId, actorUserId, 'DRIVER_DEACTIVATED', 'driver_operational_profiles', targetUserId, {
      mode: input.mode,
      activeRunsCount: scopedRuns.length,
      reason: input.reason ?? null,
    });

    return { ok: true, userId: targetUserId, activeRunsCount: scopedRuns.length };
  }

  // ---------------------------------------------------------------------------
  // Remuneração, turnos e ganhos
  // ---------------------------------------------------------------------------
  async getRemunerationOverview(tenantId: string, storeId: string): Promise<StoreRemunerationOverviewResponse> {
    const sinceIso = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    const [settingsRes, shiftsRes, earningsRes, membersRes, profilesOpRes] = await Promise.all([
      this.db
        .from('delivery_store_pay_settings')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .maybeSingle(),
      this.db
        .from('driver_pay_shifts')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('opened_at', sinceIso)
        .order('opened_at', { ascending: false })
        .limit(80),
      this.db
        .from('driver_delivery_earnings')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .gte('completed_at', sinceIso)
        .order('completed_at', { ascending: false })
        .limit(120),
      this.db
        .from('tenant_memberships')
        .select('user_id,profiles!inner(full_name,email)')
        .eq('tenant_id', tenantId),
      this.db
        .from('driver_operational_profiles')
        .select('user_id,display_name')
        .eq('tenant_id', tenantId),
    ]);

    if (settingsRes.error || shiftsRes.error || earningsRes.error || membersRes.error || profilesOpRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar os dados de remuneração.');
    }

    const opNames = new Map<string, string>(
      (profilesOpRes.data || [])
        .filter((p: any) => p.display_name)
        .map((p: any) => [String(p.user_id), String(p.display_name)]),
    );
    const driverNameMap = new Map<string, string>();
    for (const m of membersRes.data || []) {
      const uid = String(m.user_id);
      driverNameMap.set(uid, opNames.get(uid) || String((m as any).profiles?.full_name || 'Entregador'));
    }

    const earningsRows = (earningsRes.data || []) as any[];
    const orderIds = Array.from(new Set(earningsRows.map((e) => String(e.order_id))));
    const orderNumbers = new Map<string, number>();
    if (orderIds.length) {
      const { data: ordersData } = await this.db
        .from('orders')
        .select('id,order_number')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('id', orderIds);
      for (const o of ordersData || []) orderNumbers.set(String(o.id), Number(o.order_number));
    }

    const shifts = (shiftsRes.data || []).map((s: any) =>
      this.mapShiftRow(s, driverNameMap.get(String(s.driver_id)) || 'Entregador'),
    );
    const openShifts = shifts.filter((s) => s.status === 'open');
    const recentShifts = shifts.slice(0, 30);

    const earnings: DriverEarningItemDto[] = earningsRows.map((e) => ({
      id: String(e.id),
      orderId: String(e.order_id),
      orderNumber: orderNumbers.get(String(e.order_id)) ?? null,
      driverId: String(e.driver_id),
      driverName: driverNameMap.get(String(e.driver_id)) || 'Entregador',
      assignmentVersion: Number(e.assignment_version),
      shiftId: (e.shift_id as string | null) ?? null,
      status: e.status,
      pendingReason: (e.pending_reason as DriverEarningItemDto['pendingReason']) ?? null,
      payMode: e.pay_mode,
      normalDeliveryFeeCents: e.normal_delivery_fee_cents !== null ? Number(e.normal_delivery_fee_cents) : null,
      roadDistanceMeters: e.road_distance_meters !== null ? Number(e.road_distance_meters) : null,
      amountCents: Number(e.amount_cents ?? 0),
      completedAt: String(e.completed_at),
      resolutionNote: (e.resolution_note as string | null) ?? null,
    }));

    const confirmedDeliveriesCents = earnings.reduce((acc, e) => acc + e.amountCents, 0);
    const dailyConsolidatedCents = shifts
      .filter((s) => s.status === 'closed')
      .reduce((acc, s) => acc + s.dailyConsolidatedCents, 0);

    return {
      storeDefaultRule: mapRuleFromRow(settingsRes.data, 'store_default', Boolean(settingsRes.data?.enabled)),
      openShifts,
      recentShifts,
      earnings,
      totals: {
        confirmedDeliveriesCents,
        dailyConsolidatedCents,
        totalAccruedCents: confirmedDeliveriesCents + dailyConsolidatedCents,
        pendingCount: earnings.filter((e) => e.status === 'pending_resolution').length,
      },
      disclaimer: ACCRUED_DISCLAIMER,
      serverTime: new Date().toISOString(),
    };
  }

  async upsertStorePaySettings(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    rawInput: unknown,
  ) {
    const input = this.parse(upsertStorePaySettingsSchema, rawInput, 'Regra de remuneração inválida.');
    const { data, error } = await this.db
      .from('delivery_store_pay_settings')
      .upsert(
        {
          tenant_id: tenantId,
          store_id: storeId,
          enabled: input.enabled,
          pay_mode: input.enabled ? input.payMode : 'none',
          daily_rate_cents: input.dailyRateCents,
          fixed_amount_cents: input.fixedAmountCents,
          percentage_bps: input.percentageBps,
          rate_table: input.payMode === 'distance_table' ? input.rateTable : [],
          updated_by: actorUserId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id,store_id' },
      )
      .select('*')
      .single();
    if (error || !data) {
      throw new InternalServerErrorException('Não foi possível salvar a regra padrão da unidade.');
    }

    await this.audit(tenantId, actorUserId, 'DELIVERY_PAY_SETTINGS_UPDATED', 'delivery_store_pay_settings', storeId, {
      enabled: data.enabled,
      payMode: data.pay_mode,
      dailyRateCents: data.daily_rate_cents,
    });

    return mapRuleFromRow(data, 'store_default', Boolean(data.enabled));
  }

  async openPayShift(tenantId: string, storeId: string, actorUserId: string, rawInput: unknown) {
    const input = this.parse(openDriverShiftSchema, rawInput, 'Dados inválidos para abertura de turno.');
    const { data, error } = await this.db.rpc('driver_pay_shift_open', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_driver_id: input.driverId,
      p_actor_id: actorUserId,
      p_notes: input.notes ?? null,
    });
    if (error || !data) throw new InternalServerErrorException('Não foi possível abrir o turno.');
    const r = data as Record<string, any>;
    if (!r.ok) {
      if (r.reason === 'shift_already_open') {
        throw new ConflictException('Este entregador já possui um turno remunerado em aberto nesta unidade.');
      }
      if (r.reason === 'driver_not_authorized') {
        throw new BadRequestException('Entregador inativo ou sem vínculo nesta unidade.');
      }
      throw new BadRequestException('Não foi possível abrir o turno.');
    }
    await this.audit(tenantId, actorUserId, 'DRIVER_PAY_SHIFT_OPENED', 'driver_pay_shifts', String(r.shiftId), {
      driverId: input.driverId,
      dailyRateCents: r.dailyRateCents,
    });
    return r;
  }

  async closePayShift(
    tenantId: string,
    storeId: string,
    shiftId: string,
    actorUserId: string,
    rawInput: unknown,
  ) {
    const input = this.parse(closeDriverShiftSchema, rawInput ?? {}, 'Dados inválidos para encerrar turno.');
    const { data, error } = await this.db.rpc('driver_pay_shift_close', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_shift_id: shiftId,
      p_actor_id: actorUserId,
      p_notes: input.notes ?? null,
    });
    if (error || !data) throw new InternalServerErrorException('Não foi possível encerrar o turno.');
    const r = data as Record<string, any>;
    if (!r.ok) throw new NotFoundException('Turno não encontrado nesta unidade.');
    if (!r.replayed) {
      await this.audit(tenantId, actorUserId, 'DRIVER_PAY_SHIFT_CLOSED', 'driver_pay_shifts', shiftId, {
        dailyConsolidatedCents: r.dailyConsolidatedCents,
      });
    }
    return r;
  }

  async resolvePendingEarning(
    tenantId: string,
    storeId: string,
    earningId: string,
    actorUserId: string,
    rawInput: unknown,
  ) {
    const input = this.parse(resolveDriverEarningSchema, rawInput, 'Dados inválidos para resolução da pendência.');
    const { data, error } = await this.db.rpc('resolve_driver_earning_pending', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_earning_id: earningId,
      p_actor_id: actorUserId,
      p_amount_cents: input.amountCents ?? null,
      p_road_distance_meters: input.roadDistanceMeters ?? null,
      p_normal_fee_cents: input.normalFeeCents ?? null,
      p_note: input.note,
    });
    if (error || !data) throw new InternalServerErrorException('Não foi possível resolver a pendência.');
    const r = data as Record<string, any>;
    if (!r.ok) {
      if (r.reason === 'not_found') throw new NotFoundException('Lançamento não encontrado nesta unidade.');
      if (r.reason === 'reason_required') throw new BadRequestException('Informe uma justificativa válida.');
      throw new BadRequestException('Informe valor, distância viária ou taxa normal válida para concluir o cálculo.');
    }
    await this.audit(tenantId, actorUserId, 'DRIVER_EARNING_RESOLVED', 'driver_delivery_earnings', earningId, {
      amountCents: r.amountCents,
      status: r.status,
      note: input.note,
    });
    return r;
  }

  // ---------------------------------------------------------------------------
  // Helpers privados
  // ---------------------------------------------------------------------------
  private mapShiftRow(s: Record<string, any>, driverName?: string): DriverPayShiftDto {
    return {
      id: String(s.id),
      driverId: String(s.driver_id),
      ...(driverName ? { driverName } : {}),
      status: s.status,
      competenceDate: String(s.competence_date),
      dailyRateCents: Number(s.daily_rate_cents ?? 0),
      dailyConsolidatedCents: Number(s.daily_consolidated_cents ?? 0),
      openedAt: String(s.opened_at),
      closedAt: (s.closed_at as string | null) ?? null,
      notes: (s.notes as string | null) ?? null,
    };
  }

  private async assertTargetIsDriver(tenantId: string, targetUserId: string) {
    const { data, error } = await this.db
      .from('tenant_memberships')
      .select('user_id,status,roles!inner(code)')
      .eq('tenant_id', tenantId)
      .eq('user_id', targetUserId)
      .maybeSingle();
    if (error) throw new InternalServerErrorException('Erro ao validar entregador.');
    if (!data) throw new NotFoundException('Entregador não encontrado nesta empresa.');
    if ((data as any).roles?.code !== 'driver') {
      throw new ConflictException('Este usuário possui outro papel administrativo e deve ser gerenciado em Equipe.');
    }
    return data as { user_id: string; status: string };
  }

  private async upsertDriverOperationalProfile(
    tenantId: string,
    userId: string,
    actorUserId: string,
    patch: {
      displayName?: string;
      phone?: string | null;
      vehicleType?: DriverVehicleType;
      operationalActive?: boolean;
      notes?: string | null;
    },
  ) {
    const { data: existing } = await this.db
      .from('driver_operational_profiles')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('user_id', userId)
      .maybeSingle();

    const row = {
      tenant_id: tenantId,
      user_id: userId,
      display_name: patch.displayName !== undefined ? patch.displayName : (existing?.display_name ?? null),
      phone: patch.phone !== undefined ? patch.phone : (existing?.phone ?? null),
      vehicle_type: patch.vehicleType ?? existing?.vehicle_type ?? 'motorcycle',
      operational_active:
        patch.operationalActive !== undefined
          ? patch.operationalActive
          : (existing?.operational_active ?? true),
      notes: patch.notes !== undefined ? patch.notes : (existing?.notes ?? null),
      updated_by: actorUserId,
      updated_at: new Date().toISOString(),
    };
    const { error } = await this.db
      .from('driver_operational_profiles')
      .upsert(row, { onConflict: 'tenant_id,user_id' });
    if (error) {
      throw new InternalServerErrorException('Não foi possível salvar o perfil do entregador.');
    }
  }

  private async upsertDriverPayOverride(
    tenantId: string,
    storeId: string,
    driverId: string,
    actorUserId: string,
    ov: {
      overrideEnabled: boolean;
      payMode: DriverPayMode;
      dailyRateCents: number;
      fixedAmountCents: number;
      percentageBps: number;
      rateTable: Array<{ upToKm: number | null; amountCents: number }>;
    },
  ) {
    const { error } = await this.db
      .from('driver_store_pay_overrides')
      .upsert(
        {
          tenant_id: tenantId,
          store_id: storeId,
          driver_id: driverId,
          override_enabled: ov.overrideEnabled,
          pay_mode: ov.overrideEnabled ? ov.payMode : 'none',
          daily_rate_cents: ov.dailyRateCents,
          fixed_amount_cents: ov.fixedAmountCents,
          percentage_bps: ov.percentageBps,
          rate_table: ov.payMode === 'distance_table' ? ov.rateTable : [],
          updated_by: actorUserId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id,store_id,driver_id' },
      );
    if (error) {
      throw new InternalServerErrorException('Não foi possível salvar a remuneração personalizada.');
    }
  }

  private async endOpenDriverSessionsAndLocations(tenantId: string, driverId: string, reason: string) {
    await Promise.all([
      this.db
        .from('driver_operational_sessions')
        .update({ status: 'ended', ended_at: new Date().toISOString(), end_reason: reason, gps_consent_at: null })
        .eq('tenant_id', tenantId)
        .eq('driver_id', driverId)
        .neq('status', 'ended'),
      this.db
        .from('driver_last_locations')
        .delete()
        .eq('tenant_id', tenantId)
        .eq('driver_id', driverId),
    ]);
  }
}

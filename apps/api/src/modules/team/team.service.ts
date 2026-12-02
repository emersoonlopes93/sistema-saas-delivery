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
import * as crypto from 'node:crypto';
import type { z } from 'zod';
import {
  acceptTeamInvitationSchema,
  createTeamInvitationSchema,
  maskSensitive,
  TEAM_ASSIGNABLE_ROLES,
  TEAM_ROLE_LABELS,
  updateTeamMemberSchema,
  type RoleCode,
  type TeamInvitationStatus,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { TeamMailerService } from './team-mailer.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';

const INVITE_TTL_DAYS = 7;

export interface TeamMailerPort {
  buildAcceptUrl(rawToken: string): string;
  sendInvitationEmail(payload: {
    to: string;
    tenantName: string;
    roleName: string;
    acceptUrl: string;
    expiresAt: string;
  }): Promise<void>;
}

function hashInviteToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function computeInvitationStatus(
  rawStatus: string,
  expiresAt: string,
  nowMs: number = Date.now(),
): TeamInvitationStatus {
  if (rawStatus === 'pending' && new Date(expiresAt).getTime() <= nowMs) {
    return 'expired';
  }
  return rawStatus as TeamInvitationStatus;
}

@Injectable()
export class TeamService {
  private readonly logger = new Logger(TeamService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    @Optional()
    @Inject(TeamMailerService)
    private readonly mailer?: TeamMailerPort,
    @Optional()
    @Inject(EntitlementsService)
    private readonly entitlementsService?: EntitlementsService,
  ) {}

  private parseOrThrow<T>(schema: z.ZodType<T>, raw: unknown, message: string): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const flattened = parsed.error.flatten();
      throw new BadRequestException({
        message,
        errors: flattened.fieldErrors,
        formErrors: flattened.formErrors,
      });
    }
    return parsed.data;
  }

  private async recordAudit(
    tenantId: string,
    userId: string,
    action: string,
    entityType: string,
    entityId: string,
    oldValues: Record<string, unknown> | null,
    newValues: Record<string, unknown> | null,
  ): Promise<boolean> {
    const admin = this.supabaseService.getAdminClient();
    const { error } = await admin.from('audit_logs').insert({
      tenant_id: tenantId,
      user_id: userId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      old_values: oldValues,
      new_values: newValues,
    });
    if (error) {
      this.logger.error(`Falha ao registrar auditoria ${action} (${tenantId}): ${error.code}`);
      return false;
    }
    return true;
  }

  async listTeam(tenantId: string) {
    const admin = this.supabaseService.getAdminClient();

    const [{ data: memberships, error: memErr }, { data: stores, error: storeErr }, { data: roles, error: roleErr }, { data: invitations, error: invErr }] =
      await Promise.all([
        admin
          .from('tenant_memberships')
          .select('id, user_id, status, created_at, profiles!inner(id, full_name, email), roles!inner(id, code, name)')
          .eq('tenant_id', tenantId)
          .order('created_at', { ascending: true }),
        admin
          .from('stores')
          .select('id, name, slug, status')
          .eq('tenant_id', tenantId)
          .eq('status', 'active')
          .order('name', { ascending: true }),
        admin
          .from('roles')
          .select('id, code, name')
          .in('code', [...TEAM_ASSIGNABLE_ROLES]),
        admin
          .from('team_invitations')
          .select('id, email, store_ids, status, expires_at, accepted_at, revoked_at, created_at, roles!inner(code, name)')
          .eq('tenant_id', tenantId)
          .order('created_at', { ascending: false }),
      ]);

    if (memErr || storeErr || roleErr || invErr) {
      throw new InternalServerErrorException('Não foi possível carregar os dados da equipe.');
    }

    const activeStoreList = stores || [];
    const activeStoreIds = activeStoreList.map((s: any) => s.id as string);
    let storeMemberships: any[] = [];
    if (activeStoreIds.length > 0) {
      const { data: smData, error: smErr } = await admin
        .from('store_memberships')
        .select('store_id, user_id, status')
        .in('store_id', activeStoreIds)
        .eq('status', 'active');
      if (smErr) {
        throw new InternalServerErrorException('Não foi possível consultar vínculos por loja.');
      }
      storeMemberships = smData || [];
    }

    const storeMap = new Map(activeStoreList.map((s: any) => [s.id as string, s.name as string]));
    const storesByUser = new Map<string, string[]>();
    for (const row of storeMemberships) {
      const existing = storesByUser.get(row.user_id) || [];
      if (!existing.includes(row.store_id)) existing.push(row.store_id);
      storesByUser.set(row.user_id, existing);
    }

    const nowMs = Date.now();
    return {
      members: (memberships || []).map((m: any) => {
        const authorizedIds =
          m.status === 'active'
            ? (storesByUser.get(m.user_id) || []).filter((id) => storeMap.has(id))
            : [];
        return {
          membershipId: m.id,
          userId: m.user_id,
          fullName: m.profiles?.full_name || '',
          email: m.profiles?.email || '',
          roleCode: m.roles.code as RoleCode,
          roleName: m.roles.name as string,
          status: m.status,
          storeIds: authorizedIds,
          stores: authorizedIds.map((id) => ({ id, name: storeMap.get(id) || '' })),
          createdAt: m.created_at,
        };
      }),
      invitations: (invitations || []).map((inv: any) => {
        const storeIds: string[] = Array.isArray(inv.store_ids) ? inv.store_ids : [];
        return {
          id: inv.id,
          email: inv.email,
          roleCode: inv.roles.code as RoleCode,
          roleName: inv.roles.name as string,
          storeIds,
          stores: storeIds
            .filter((id) => storeMap.has(id))
            .map((id) => ({ id, name: storeMap.get(id) || '' })),
          status: computeInvitationStatus(inv.status, inv.expires_at, nowMs),
          expiresAt: inv.expires_at,
          acceptedAt: inv.accepted_at,
          revokedAt: inv.revoked_at,
          createdAt: inv.created_at,
        };
      }),
      stores: activeStoreList.map((s: any) => ({ id: s.id, name: s.name, slug: s.slug })),
      roles: (roles || []).map((r: any) => ({
        code: r.code as RoleCode,
        name: r.name || TEAM_ROLE_LABELS[r.code as RoleCode] || r.code,
      })),
    };
  }

  async createInvitation(
    tenantId: string,
    actorUserId: string,
    actorRole: RoleCode,
    rawInput: unknown,
  ) {
    const input = this.parseOrThrow(
      createTeamInvitationSchema,
      rawInput,
      'Dados de convite inválidos',
    );
    const normalizedEmail = input.email.trim().toLowerCase();

    if (actorRole !== 'owner' && input.roleCode === 'owner') {
      throw new ForbiddenException('Apenas proprietários podem convidar outro proprietário.');
    }

    if (this.entitlementsService) {
      await this.entitlementsService.assertWithinLimit(tenantId, 'users');
    }

    const admin = this.supabaseService.getAdminClient();
    const uniqueStoreIds = Array.from(new Set(input.storeIds));

    if (uniqueStoreIds.length > 0) {
      const { data: validStores, error: storeErr } = await admin
        .from('stores')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('status', 'active')
        .in('id', uniqueStoreIds);
      if (storeErr || !validStores || validStores.length !== uniqueStoreIds.length) {
        throw new BadRequestException('Uma ou mais lojas selecionadas não pertencem à empresa.');
      }
    }

    const { data: roleRow, error: roleErr } = await admin
      .from('roles')
      .select('id, code, name')
      .eq('code', input.roleCode)
      .single();
    if (roleErr || !roleRow) {
      throw new BadRequestException('Função selecionada é inválida.');
    }

    const { data: existingMembers, error: existingMemErr } = await admin
      .from('tenant_memberships')
      .select('id, status, profiles!inner(email)')
      .eq('tenant_id', tenantId);
    if (existingMemErr) {
      throw new InternalServerErrorException('Erro ao validar membros existentes.');
    }
    const alreadyActive = (existingMembers || []).some(
      (m: any) =>
        m.status === 'active' &&
        String(m.profiles?.email || '').trim().toLowerCase() === normalizedEmail,
    );
    if (alreadyActive) {
      throw new ConflictException('Este usuário já pertence à equipe ativa desta empresa.');
    }

    const { data: pendingInvites, error: pendingErr } = await admin
      .from('team_invitations')
      .select('id, expires_at')
      .eq('tenant_id', tenantId)
      .eq('email', normalizedEmail)
      .eq('status', 'pending');
    if (pendingErr) {
      throw new InternalServerErrorException('Erro ao verificar convites pendentes.');
    }

    const nowMs = Date.now();
    for (const existing of pendingInvites || []) {
      if (new Date(existing.expires_at).getTime() > nowMs) {
        throw new ConflictException('Já existe um convite pendente para este e-mail.');
      }
      await admin
        .from('team_invitations')
        .update({ status: 'expired' })
        .eq('id', existing.id)
        .eq('tenant_id', tenantId);
    }

    const { data: tenantRow } = await admin
      .from('tenants')
      .select('name')
      .eq('id', tenantId)
      .single();

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashInviteToken(rawToken);
    const expiresAt = new Date(nowMs + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();

    const { data: created, error: insertErr } = await admin
      .from('team_invitations')
      .insert({
        tenant_id: tenantId,
        email: normalizedEmail,
        role_id: roleRow.id,
        store_ids: uniqueStoreIds,
        token_hash: tokenHash,
        status: 'pending',
        invited_by: actorUserId,
        expires_at: expiresAt,
      })
      .select('id, email, store_ids, status, expires_at, created_at')
      .single();

    if (insertErr || !created) {
      if (insertErr?.code === '23505') {
        throw new ConflictException('Já existe um convite pendente para este e-mail.');
      }
      throw new InternalServerErrorException('Não foi possível criar o convite.');
    }

    if (!this.mailer) {
      await admin.from('team_invitations').delete().eq('id', created.id).eq('tenant_id', tenantId);
      throw new InternalServerErrorException('Serviço de e-mail indisponível.');
    }

    try {
      await this.mailer.sendInvitationEmail({
        to: normalizedEmail,
        tenantName: tenantRow?.name || 'Empresa',
        roleName: roleRow.name || TEAM_ROLE_LABELS[input.roleCode],
        acceptUrl: this.mailer.buildAcceptUrl(rawToken),
        expiresAt,
      });
    } catch (mailError) {
      await admin.from('team_invitations').delete().eq('id', created.id).eq('tenant_id', tenantId);
      throw mailError;
    }

    await this.recordAudit(tenantId, actorUserId, 'TEAM_INVITATION_CREATED', 'team_invitations', created.id, null, {
      email: maskSensitive(normalizedEmail),
      roleCode: input.roleCode,
      storeCount: uniqueStoreIds.length,
    });

    return {
      invitation: {
        id: created.id,
        email: created.email,
        roleCode: input.roleCode,
        roleName: roleRow.name || TEAM_ROLE_LABELS[input.roleCode],
        storeIds: created.store_ids,
        status: 'pending' as TeamInvitationStatus,
        expiresAt: created.expires_at,
        createdAt: created.created_at,
      },
    };
  }

  async revokeInvitation(
    tenantId: string,
    actorUserId: string,
    actorRole: RoleCode,
    invitationId: string,
  ) {
    const admin = this.supabaseService.getAdminClient();
    const { data: existing, error } = await admin
      .from('team_invitations')
      .select('id, status, expires_at, roles!inner(code)')
      .eq('id', invitationId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Erro ao consultar convite.');
    }
    if (!existing) {
      throw new NotFoundException('Convite não encontrado.');
    }
    const targetRole = (existing as any).roles?.code as RoleCode;
    if (actorRole !== 'owner' && targetRole === 'owner') {
      throw new ForbiddenException('Apenas proprietários podem cancelar convites de proprietário.');
    }
    if (existing.status !== 'pending') {
      throw new ConflictException('Apenas convites pendentes podem ser cancelados.');
    }

    const nextStatus =
      new Date(existing.expires_at).getTime() <= Date.now() ? 'expired' : 'revoked';
    const { error: updateErr } = await admin
      .from('team_invitations')
      .update({
        status: nextStatus,
        ...(nextStatus === 'revoked' ? { revoked_at: new Date().toISOString() } : {}),
      })
      .eq('id', invitationId)
      .eq('tenant_id', tenantId);

    if (updateErr) {
      throw new InternalServerErrorException('Não foi possível cancelar o convite.');
    }

    await this.recordAudit(tenantId, actorUserId, 'TEAM_INVITATION_REVOKED', 'team_invitations', invitationId, { status: 'pending' }, { status: nextStatus });

    return { id: invitationId, status: nextStatus };
  }

  async updateMember(
    tenantId: string,
    actorUserId: string,
    actorRole: RoleCode,
    targetUserId: string,
    rawInput: unknown,
  ) {
    const input = this.parseOrThrow(
      updateTeamMemberSchema,
      rawInput,
      'Dados de atualização do membro inválidos',
    );
    const uniqueStoreIds = Array.from(new Set(input.storeIds));

    if (actorRole !== 'owner' && input.roleCode === 'owner') {
      throw new ForbiddenException('Apenas proprietários podem atribuir a função de proprietário.');
    }

    const admin = this.supabaseService.getAdminClient();
    const { data, error } = await admin.rpc('update_team_member_access', {
      p_tenant_id: tenantId,
      p_actor_user_id: actorUserId,
      p_actor_role_code: actorRole,
      p_target_user_id: targetUserId,
      p_new_role_code: input.roleCode,
      p_store_ids: uniqueStoreIds,
      p_new_status: input.status,
    });

    if (error || !data) {
      this.logger.error(`Erro ao atualizar membro ${targetUserId}: ${error?.code ?? 'empty'}`);
      throw new InternalServerErrorException('Não foi possível atualizar as permissões do membro.');
    }

    const result = data as Record<string, any>;
    if (!result.updated) {
      switch (result.reason) {
        case 'not_found':
          throw new NotFoundException('Membro não encontrado nesta empresa.');
        case 'forbidden_owner':
          throw new ForbiddenException('Apenas proprietários podem alterar ou revogar outro proprietário.');
        case 'last_owner':
          throw new BadRequestException('Não é possível rebaixar ou revogar o último proprietário ativo da empresa.');
        case 'invalid_store':
          throw new BadRequestException('Uma ou mais lojas selecionadas não pertencem à empresa.');
        case 'stores_required':
          throw new BadRequestException('Selecione ao menos uma loja autorizada para esta função.');
        default:
          throw new BadRequestException('Dados inválidos para atualizar membro.');
      }
    }

    await this.recordAudit(
      tenantId,
      actorUserId,
      input.status === 'revoked' ? 'TEAM_MEMBER_REVOKED' : 'TEAM_MEMBER_UPDATED',
      'tenant_memberships',
      result.membershipId,
      { roleCode: result.previousRoleCode, status: result.previousStatus },
      {
        roleCode: result.roleCode,
        status: result.status,
        storeCount: Array.isArray(result.storeIds) ? result.storeIds.length : 0,
      },
    );

    return {
      membershipId: result.membershipId,
      userId: result.userId,
      roleCode: result.roleCode,
      status: result.status,
      storeIds: result.storeIds,
    };
  }

  async previewInvitation(rawToken: string) {
    const parsed = acceptTeamInvitationSchema.safeParse({ token: rawToken });
    if (!parsed.success) {
      throw new BadRequestException('Token de convite inválido.');
    }

    const admin = this.supabaseService.getAdminClient();
    const tokenHash = hashInviteToken(parsed.data.token);

    const { data: inv, error } = await admin
      .from('team_invitations')
      .select('id, status, expires_at, tenants!inner(name, status), roles!inner(code, name)')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar o convite.');
    }
    if (!inv) {
      throw new NotFoundException('Convite não encontrado.');
    }

    const effectiveStatus = computeInvitationStatus(inv.status, inv.expires_at);
    const tenant = (inv as any).tenants;
    const role = (inv as any).roles;

    return {
      valid: effectiveStatus === 'pending' && tenant?.status === 'active',
      status: effectiveStatus,
      tenantName: tenant?.name || '',
      roleCode: role?.code as RoleCode,
      roleName: role?.name || '',
      expiresAt: inv.expires_at,
    };
  }

  async acceptInvitation(
    userId: string,
    userEmail: string | undefined,
    userFullName: string | undefined,
    rawInput: unknown,
  ) {
    const input = this.parseOrThrow(
      acceptTeamInvitationSchema,
      rawInput,
      'Token de convite inválido',
    );
    if (!userEmail) {
      throw new ForbiddenException('Usuário autenticado sem e-mail verificado.');
    }

    const admin = this.supabaseService.getAdminClient();
    const tokenHash = hashInviteToken(input.token);

    const { data, error } = await admin.rpc('accept_team_invitation', {
      p_token_hash: tokenHash,
      p_user_id: userId,
      p_user_email: userEmail,
      p_user_full_name: userFullName || null,
    });

    if (error || !data) {
      this.logger.error(`Erro ao aceitar convite (${userId}): ${error?.code ?? 'empty'}`);
      throw new InternalServerErrorException('Não foi possível processar a aceitação do convite.');
    }

    const result = data as Record<string, any>;
    if (!result.accepted) {
      switch (result.reason) {
        case 'not_found':
          throw new NotFoundException('Convite não encontrado.');
        case 'expired':
          throw new BadRequestException('Este convite expirou. Solicite um novo convite.');
        case 'revoked':
          throw new ConflictException('Este convite foi cancelado pelo administrador.');
        case 'already_used':
          throw new ConflictException('Este convite já foi utilizado.');
        case 'email_mismatch':
          throw new ForbiddenException('Este convite foi enviado para outro endereço de e-mail.');
        case 'stores_required':
          throw new BadRequestException('Nenhuma loja ativa está autorizada neste convite.');
        case 'consumer_identity_isolated':
        case 'platform_identity_isolated':
          throw new ForbiddenException('Esta conta não pode aceitar convites operacionais.');
        default:
          throw new BadRequestException('Não foi possível aceitar este convite.');
      }
    }

    await this.recordAudit(
      result.tenantId,
      userId,
      'TEAM_INVITATION_ACCEPTED',
      'team_invitations',
      result.invitationId,
      { status: 'pending' },
      { status: 'accepted', roleCode: result.roleCode },
    );

    return {
      tenantId: result.tenantId,
      roleCode: result.roleCode,
      storeIds: result.storeIds,
    };
  }
}


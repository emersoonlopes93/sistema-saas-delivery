import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import {
  acceptPlatformInviteSchema,
  invitePlatformUserSchema,
  PLATFORM_ROLE_PERMISSIONS,
  updatePlatformUserSchema,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { PlatformAuditService } from './platform-audit.service.js';

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

@Injectable()
export class PlatformStaffService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly audit: PlatformAuditService,
  ) { }

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  async getMe(platformUser: PlatformAuthenticatedUser) {
    const { count: activeGrants } = await this.db
      .from('support_access_grants')
      .select('id', { count: 'exact', head: true })
      .eq('requested_by_platform_user_id', platformUser.platformUserId)
      .eq('status', 'approved')
      .gt('expires_at', new Date().toISOString())
      .is('revoked_at', null);

    return {
      ...platformUser,
      permissions: PLATFORM_ROLE_PERMISSIONS[platformUser.role],
      activeSupportGrantsCount: activeGrants ?? 0,
    };
  }

  async listStaff() {
    const [{ data: users, error: usersErr }, { data: invitations, error: invErr }] =
      await Promise.all([
        this.db
          .from('platform_users')
          .select(
            'id, user_id, email, full_name, role, status, mfa_enforced, session_revoked_after, last_login_at, created_at, updated_at',
          )
          .order('created_at', { ascending: true }),
        this.db
          .from('platform_user_invitations')
          .select('id, email, full_name, role, status, expires_at, accepted_at, revoked_at, created_at')
          .order('created_at', { ascending: false })
          .limit(50),
      ]);

    if (usersErr || invErr) {
      throw new InternalServerErrorException('Não foi possível listar a equipe da plataforma.');
    }

    return {
      members: users ?? [],
      invitations: invitations ?? [],
    };
  }

  async inviteStaff(actor: PlatformAuthenticatedUser, rawBody: unknown, correlationId?: string) {
    const parsed = invitePlatformUserSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados de convite inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const { data: existingMember } = await this.db
      .from('platform_users')
      .select('id, status')
      .ilike('email', email)
      .maybeSingle();

    if (existingMember && existingMember.status === 'active') {
      throw new ConflictException('Este usuário já faz parte da equipe ativa da plataforma.');
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 3_600_000).toISOString();

    const { data: invite, error } = await this.db
      .from('platform_user_invitations')
      .insert({
        email,
        full_name: parsed.data.fullName,
        role: parsed.data.role,
        token_hash: tokenHash,
        status: 'pending',
        invited_by_platform_user_id: actor.platformUserId,
        expires_at: expiresAt,
      })
      .select('id, email, full_name, role, status, expires_at, created_at')
      .single();

    if (error || !invite) {
      if (error?.code === '23505') {
        throw new ConflictException('Já existe um convite pendente para este e-mail.');
      }
      throw new InternalServerErrorException('Falha ao criar convite administrativo.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'PLATFORM_STAFF_INVITED',
      entityType: 'platform_user_invitations',
      entityId: invite.id,
      correlationId,
      afterState: { email, role: invite.role, expiresAt },
    });

    const baseUrl = process.env.PLATFORM_ADMIN_URL || 'http://localhost:3003';
    return {
      invitation: invite,
      acceptUrl: `${baseUrl.replace(/\/$/, '')}/invite?token=${rawToken}`,
    };
  }

  async acceptInvite(userId: string, userEmail: string | undefined, rawBody: unknown) {
    const parsed = acceptPlatformInviteSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException('Token de convite inválido.');
    }

    const normalizedUserEmail = (userEmail ?? '').trim().toLowerCase();
    if (!normalizedUserEmail) {
      throw new ForbiddenException('Conta autenticada sem e-mail verificado.');
    }

    const tokenHash = hashToken(parsed.data.token);
    const { data: invite, error } = await this.db
      .from('platform_user_invitations')
      .select('*')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (error || !invite) {
      throw new NotFoundException('Convite administrativo não encontrado.');
    }
    if (invite.status !== 'pending') {
      throw new ConflictException('Este convite já foi utilizado ou cancelado.');
    }
    if (Date.parse(invite.expires_at) <= Date.now()) {
      await this.db
        .from('platform_user_invitations')
        .update({ status: 'expired' })
        .eq('id', invite.id);
      throw new ConflictException('Convite administrativo expirado.');
    }
    if (String(invite.email).trim().toLowerCase() !== normalizedUserEmail) {
      throw new ForbiddenException('Este convite foi emitido para outro endereço de e-mail.');
    }

    const { data: member, error: upsertErr } = await this.db
      .from('platform_users')
      .upsert(
        {
          user_id: userId,
          email: normalizedUserEmail,
          full_name: invite.full_name,
          role: invite.role,
          status: 'active',
          mfa_enforced: true,
          created_by_platform_user_id: invite.invited_by_platform_user_id,
        },
        { onConflict: 'user_id' },
      )
      .select('*')
      .single();

    if (upsertErr || !member) {
      throw new InternalServerErrorException('Falha ao ativar usuário administrativo.');
    }

    await this.db
      .from('platform_user_invitations')
      .update({ status: 'accepted', accepted_at: new Date().toISOString() })
      .eq('id', invite.id);

    await this.audit.record({
      actorPlatformUserId: member.id,
      actorUserId: userId,
      actorRole: member.role,
      action: 'PLATFORM_STAFF_INVITE_ACCEPTED',
      entityType: 'platform_users',
      entityId: member.id,
      afterState: { role: member.role, status: member.status },
    });

    return member;
  }

  async updateStaff(
    actor: PlatformAuthenticatedUser,
    targetId: string,
    rawBody: unknown,
    correlationId?: string,
  ) {
    const parsed = updatePlatformUserSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados de atualização inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { data: target, error: fetchErr } = await this.db
      .from('platform_users')
      .select('*')
      .eq('id', targetId)
      .maybeSingle();

    if (fetchErr || !target) {
      throw new NotFoundException('Funcionário da plataforma não encontrado.');
    }

    const nextRole = parsed.data.role ?? target.role;
    const nextStatus = parsed.data.status ?? target.status;

    // Impede remoção/rebaixamento do último platform_owner ativo
    if (
      target.role === 'platform_owner'
      && target.status === 'active'
      && (nextRole !== 'platform_owner' || nextStatus !== 'active')
    ) {
      const { count } = await this.db
        .from('platform_users')
        .select('id', { count: 'exact', head: true })
        .eq('role', 'platform_owner')
        .eq('status', 'active')
        .neq('id', target.id);
      if ((count ?? 0) === 0) {
        throw new ConflictException(
          'Não é permitido remover ou desativar o único platform_owner ativo.',
        );
      }
    }

    const nextMfaEnforced =
      parsed.data.mfaEnforced !== undefined ? parsed.data.mfaEnforced : Boolean(target.mfa_enforced);

    const shouldRevokeSessions =
      parsed.data.revokeSessions
      || nextStatus !== 'active'
      || nextRole !== target.role
      || nextMfaEnforced !== Boolean(target.mfa_enforced);

    const patch: Record<string, unknown> = {
      role: nextRole,
      status: nextStatus,
      ...(parsed.data.mfaEnforced !== undefined ? { mfa_enforced: parsed.data.mfaEnforced } : {}),
      ...(shouldRevokeSessions ? { session_revoked_after: new Date().toISOString() } : {}),
    };

    const { data: updated, error: updErr } = await this.db
      .from('platform_users')
      .update(patch)
      .eq('id', targetId)
      .select('*')
      .single();

    if (updErr || !updated) {
      throw new InternalServerErrorException('Não foi possível atualizar o usuário administrativo.');
    }

    if (shouldRevokeSessions) {
      try {
        const authAdmin = (this.db as any).auth?.admin;
        if (authAdmin && typeof authAdmin.signOut === 'function') {
          await authAdmin.signOut(target.user_id);
        }
      } catch {
        // Fallback já garantido por `session_revoked_after` no PlatformAuthGuard
      }
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'PLATFORM_STAFF_PERMISSIONS_UPDATED',
      entityType: 'platform_users',
      entityId: updated.id,
      correlationId,
      reason: parsed.data.reason,
      beforeState: { role: target.role, status: target.status, mfaEnforced: target.mfa_enforced },
      afterState: {
        role: updated.role,
        status: updated.status,
        mfaEnforced: updated.mfa_enforced,
        sessionsRevoked: shouldRevokeSessions,
      },
    });

    return updated;
  }

  async revokeInvitation(actor: PlatformAuthenticatedUser, invitationId: string, correlationId?: string) {
    const { data: invite, error } = await this.db
      .from('platform_user_invitations')
      .update({ status: 'revoked', revoked_at: new Date().toISOString() })
      .eq('id', invitationId)
      .eq('status', 'pending')
      .select('id, email, role, status')
      .maybeSingle();

    if (error || !invite) {
      throw new NotFoundException('Convite pendente não encontrado.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'PLATFORM_STAFF_INVITE_REVOKED',
      entityType: 'platform_user_invitations',
      entityId: invite.id,
      correlationId,
      afterState: invite,
    });

    return invite;
  }
}

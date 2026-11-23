import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import { isPlatformRole, type PlatformRole } from '@saas/contracts';
import { SupabaseService } from '../supabase/supabase.service.js';

export interface PlatformAuthenticatedUser {
  platformUserId: string;
  userId: string;
  email: string;
  fullName: string;
  role: PlatformRole;
  mfaEnforced: boolean;
  aal: 'aal1' | 'aal2' | 'unknown';
  isMfaVerified: boolean;
}

function decodeVerifiedJwtClaims(token: string): { aal?: string; iat?: number } {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return {};
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as Record<string, unknown>;
    return {
      aal: typeof parsed.aal === 'string' ? parsed.aal : undefined,
      iat: typeof parsed.iat === 'number' ? parsed.iat : undefined,
    };
  } catch {
    return {};
  }
}

@Injectable()
export class PlatformAuthGuard implements CanActivate {
  constructor(private readonly supabaseService: SupabaseService) { }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers?.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Token administrativo ausente ou inválido');
    }

    const token = authHeader.split(' ')[1];
    if (!token) {
      throw new UnauthorizedException('Token administrativo não fornecido');
    }

    const user = await this.supabaseService.validateUserToken(token);
    if (!user) {
      throw new UnauthorizedException('Sessão administrativa expirada ou inválida');
    }

    const admin = this.supabaseService.getAdminClient();
    const { data: platformUser, error } = await admin
      .from('platform_users')
      .select('id, user_id, email, full_name, role, status, mfa_enforced, session_revoked_after')
      .eq('user_id', user.id)
      .maybeSingle();

    if (error || !platformUser || platformUser.status !== 'active') {
      throw new ForbiddenException(
        'Acesso negado: usuário não pertence à equipe ativa da plataforma (Control Plane)',
      );
    }

    if (!isPlatformRole(String(platformUser.role))) {
      throw new ForbiddenException('Papel administrativo de plataforma inválido');
    }

    const claims = decodeVerifiedJwtClaims(token);

    if (platformUser.session_revoked_after) {
      const revokedMs = Date.parse(String(platformUser.session_revoked_after));
      if (
        Number.isNaN(revokedMs)
        || typeof claims.iat !== 'number'
        || claims.iat * 1000 < revokedMs
      ) {
        throw new UnauthorizedException(
          'Sessão administrativa revogada ou sem carimbo de emissão confiável. Autentique-se novamente.',
        );
      }
    }

    let aal: 'aal1' | 'aal2' | 'unknown' =
      claims.aal === 'aal2' ? 'aal2' : claims.aal === 'aal1' ? 'aal1' : 'unknown';

    const userClient = this.supabaseService.getClientForUser(token);
    const mfaApi = (userClient as any)?.auth?.mfa;
    if (mfaApi && typeof mfaApi.getAuthenticatorAssuranceLevel === 'function') {
      try {
        // The per-request Supabase client has no stored session. Supply the validated
        // bearer JWT explicitly so GoTrue can check its current MFA assurance.
        const { data: aalData, error: aalErr } = await mfaApi.getAuthenticatorAssuranceLevel(token);
        if (aalErr) {
          aal = 'unknown';
        } else if (aalData?.currentLevel === 'aal2') {
          aal = aal === 'aal1' ? 'unknown' : 'aal2';
        } else if (aalData?.currentLevel === 'aal1') {
          aal = 'aal1';
        } else {
          aal = 'unknown';
        }
      } catch {
        aal = 'unknown';
      }
    }

    const headerCorrelation = request.headers?.['x-correlation-id'];
    request.correlationId =
      typeof headerCorrelation === 'string' && headerCorrelation.trim().length > 0
        ? headerCorrelation.trim().slice(0, 120)
        : crypto.randomUUID();

    request.user = {
      id: user.id,
      email: user.email,
      accessToken: token,
      userMetadata: (user as any).user_metadata,
    };

    request.platformUser = {
      platformUserId: platformUser.id,
      userId: platformUser.user_id,
      email: platformUser.email,
      fullName: platformUser.full_name,
      role: platformUser.role as PlatformRole,
      mfaEnforced: Boolean(platformUser.mfa_enforced),
      aal,
      isMfaVerified: aal === 'aal2',
    } satisfies PlatformAuthenticatedUser;

    return true;
  }
}

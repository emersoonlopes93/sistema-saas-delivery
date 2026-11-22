import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  hasPlatformPermission,
  hasVerifiedMfaAal2,
  requiresPrivilegedMfa,
  type PlatformPermission,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from './platform-auth.guard.js';

export const PLATFORM_PERMISSIONS_KEY = 'platform_required_permissions';
export const PLATFORM_MFA_KEY = 'platform_requires_mfa';

export const RequirePlatformPermissions = (...permissions: PlatformPermission[]) =>
  SetMetadata(PLATFORM_PERMISSIONS_KEY, permissions);

export const RequirePrivilegedMfa = (required = true) =>
  SetMetadata(PLATFORM_MFA_KEY, required);

/**
 * Permite relaxar MFA apenas em ações NÃO privilegiadas e estritamente em desenvolvimento/teste local.
 * Em produção/staging (ou para operações privilegiadas em qualquer ambiente) é sempre impossível dispensar AAL2.
 */
export function isNonPrivilegedMfaBypassAllowedLocalOnly(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.PLATFORM_MFA_REQUIRED !== 'false') return false;
  if (env.NODE_ENV === 'production' || env.APP_ENV === 'production' || env.APP_ENV === 'staging') {
    return false;
  }
  const isLocalNodeEnv = env.NODE_ENV === 'development' || env.NODE_ENV === 'test';
  const isAllowedAppEnv =
    !env.APP_ENV || env.APP_ENV === 'development' || env.APP_ENV === 'local' || env.APP_ENV === 'test';
  return isLocalNodeEnv && isAllowedAppEnv;
}

@Injectable()
export class PlatformPermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) { }

  canActivate(context: ExecutionContext): boolean {
    const requiredPermissions =
      this.reflector.getAllAndOverride<PlatformPermission[]>(PLATFORM_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    const explicitMfa = this.reflector.getAllAndOverride<boolean | undefined>(PLATFORM_MFA_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest();
    const platformUser = request.platformUser as PlatformAuthenticatedUser | undefined;

    if (!platformUser || !platformUser.role) {
      throw new ForbiddenException('Identidade administrativa da plataforma ausente');
    }

    // Negação por padrão: todas as rotas exigem permissões explícitas
    if (requiredPermissions.length === 0 && explicitMfa === undefined) {
      throw new ForbiddenException('Rota administrativa sem política de permissão declarada');
    }

    const hasAll = requiredPermissions.every((perm) =>
      hasPlatformPermission(platformUser.role, perm),
    );

    if (!hasAll) {
      throw new ForbiddenException(
        `Permissão de Control Plane insuficiente. Requer: ${requiredPermissions.join(', ')}`,
      );
    }

    const isPrivilegedOperation =
      requiresPrivilegedMfa(requiredPermissions) || explicitMfa === true;
    const allowLocalNonPrivilegedBypass = isNonPrivilegedMfaBypassAllowedLocalOnly(process.env);
    const isPersonalMfaRequired =
      !isPrivilegedOperation
      && !allowLocalNonPrivilegedBypass
      && Boolean(platformUser.mfaEnforced)
      && explicitMfa !== false;
    const needsMfa = isPrivilegedOperation || isPersonalMfaRequired;

    if (needsMfa && !hasVerifiedMfaAal2(platformUser.aal)) {
      throw new ForbiddenException({
        code: 'MFA_REQUIRED',
        message: isPrivilegedOperation
          ? 'Operação administrativa privilegiada exige autenticação MFA (AAL2) verificada.'
          : 'Seu perfil exige autenticação MFA (AAL2) verificada para esta operação.',
      });
    }

    return true;
  }
}

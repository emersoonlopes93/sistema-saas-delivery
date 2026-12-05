import { measureSync } from '../observability/server-timing.js';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasPermission, PermissionCode } from '@saas/permissions';

export const PERMISSIONS_KEY = 'required_permissions';
export const RequirePermissions = (...permissions: PermissionCode[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    return measureSync('guard.permissions', () => {
      const requiredPermissions = this.reflector.getAllAndOverride<PermissionCode[]>(
        PERMISSIONS_KEY,
        [context.getHandler(), context.getClass()]
      );

      if (!requiredPermissions || requiredPermissions.length === 0) {
        return true;
      }

      const request = context.switchToHttp().getRequest();
      const tenant = request.tenant;

      if (!tenant || !tenant.role) {
        throw new ForbiddenException('Perfil/Papel não identificado no contexto do Tenant');
      }

      const hasAll = requiredPermissions.every((perm) =>
        hasPermission(tenant.role, perm)
      );

      if (!hasAll) {
        throw new ForbiddenException(
          `Permissão insuficiente. Requer: ${requiredPermissions.join(', ')}`
        );
      }

      return true;
    });
  }
}

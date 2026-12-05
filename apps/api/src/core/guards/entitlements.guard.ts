import { measure } from '../observability/server-timing.js';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  ServiceUnavailableException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ModuleKey } from '@saas/contracts';
import { SupabaseService } from '../supabase/supabase.service.js';
import { EntitlementsService } from './entitlements.service.js';

export const MODULE_KEY = 'required_module';
export const RequireModule = (...moduleKeys: ModuleKey[]) =>
  SetMetadata(MODULE_KEY, moduleKeys.length === 1 ? moduleKeys[0] : moduleKeys);

@Injectable()
export class EntitlementsGuard implements CanActivate {
  private readonly entitlementsService: EntitlementsService;

  constructor(
    private readonly reflector: Reflector,
    supabaseService: SupabaseService,
  ) {
    this.entitlementsService = new EntitlementsService(supabaseService);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    return measure('guard.entitlements', async () => {
      const rawRequired = this.reflector.getAllAndOverride<ModuleKey | ModuleKey[]>(
        MODULE_KEY,
        [context.getHandler(), context.getClass()],
      );

      const requiredModules: ModuleKey[] = Array.isArray(rawRequired)
        ? rawRequired
        : rawRequired
          ? [rawRequired]
          : [];

      if (requiredModules.length === 0) {
        return true;
      }

      const request = context.switchToHttp().getRequest();
      const tenant = request.tenant;

      if (!tenant) {
        throw new ForbiddenException('Contexto de Tenant ausente para validação de módulo');
      }

      const res = await this.entitlementsService.checkTenantModules(tenant.id, requiredModules);
      if (!res.ok) {
        if (res.reason === 'transient_error') {
          throw new ServiceUnavailableException(res.message);
        }
        throw new ForbiddenException(res.message);
      }

      return true;
    });
  }
}

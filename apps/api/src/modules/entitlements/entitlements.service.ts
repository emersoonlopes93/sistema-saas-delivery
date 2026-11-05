import { Injectable } from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { EntitlementStatus } from '@saas/contracts';

@Injectable()
export class EntitlementsService {
  constructor(private readonly supabaseService: SupabaseService) {}

  async getEntitlements(tenantId: string): Promise<EntitlementStatus> {
    const admin = this.supabaseService.getAdminClient();

    const { data: sub } = await admin
      .from('subscriptions')
      .select(`
        id,
        status,
        plans!inner(
          code,
          plan_entitlements!inner(
            modules!inner(key)
          )
        )
      `)
      .eq('tenant_id', tenantId)
      .eq('status', 'active')
      .maybeSingle();

    if (!sub) {
      return {
        tenantId,
        planCode: 'starter',
        activeModules: ['core_saas'],
      };
    }

    const plan = (sub as any).plans;
    const moduleKeys = (plan?.plan_entitlements || []).map(
      (pe: any) => pe.modules?.key
    );

    return {
      tenantId,
      planCode: plan?.code || 'starter',
      activeModules: moduleKeys,
    };
  }
}

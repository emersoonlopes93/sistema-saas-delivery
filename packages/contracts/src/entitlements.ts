import { z } from 'zod';

export const moduleKeyEnum = z.enum([
  'core_saas',
  'catalog',
  'orders',
  'storefront',
  'pos',
  'kds',
  'tables',
  'cash_control',
  'delivery_fleet',
  'inventory',
  'finance',
  'crm_loyalty',
  'integrations',
  'ai_agents',
]);

export type ModuleKey = z.infer<typeof moduleKeyEnum>;

export const planCodeEnum = z.enum(['starter', 'pro', 'enterprise']);
export type PlanCode = z.infer<typeof planCodeEnum>;

export const entitlementStatusSchema = z.object({
  tenantId: z.string().uuid(),
  planCode: planCodeEnum,
  activeModules: z.array(moduleKeyEnum),
});

export type EntitlementStatus = z.infer<typeof entitlementStatusSchema>;

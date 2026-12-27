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
  'employees',
]);

export type ModuleKey = z.infer<typeof moduleKeyEnum>;

export const ALL_MODULE_KEYS: readonly ModuleKey[] = moduleKeyEnum.options;

export const MODULE_CATALOG_LABELS: Record<ModuleKey, string> = {
  core_saas: 'Base da plataforma',
  catalog: 'Cardápio',
  orders: 'Pedidos',
  storefront: 'Loja online',
  pos: 'PDV',
  kds: 'Cozinha (KDS)',
  tables: 'Mesas',
  cash_control: 'Controle de caixa',
  delivery_fleet: 'Entregadores e frota',
  inventory: 'Estoque',
  finance: 'Financeiro',
  crm_loyalty: 'CRM e fidelidade',
  integrations: 'Integrações',
  ai_agents: 'Agentes de IA',
  employees: 'Funcionários (opt-in)',
};

export const planCodeEnum = z.enum(['starter', 'pro', 'enterprise']);
export type PlanCode = z.infer<typeof planCodeEnum>;

export const planLimitsSchema = z.object({
  stores: z.number().int().min(0).nullable().optional(),
  users: z.number().int().min(0).nullable().optional(),
  ordersPerMonth: z.number().int().min(0).nullable().optional(),
}).catchall(z.number().int().min(0).nullable());
export type PlanLimits = z.infer<typeof planLimitsSchema>;

export const entitlementStatusSchema = z.object({
  tenantId: z.string().uuid(),
  planCode: z.string().min(1).max(60),
  planName: z.string().min(1).max(120).optional(),
  planVersionId: z.string().uuid().nullable().optional(),
  planVersion: z.number().int().min(1).optional(),
  subscriptionStatus: z.enum(['trialing', 'active', 'past_due', 'grace', 'suspended', 'canceled']).optional(),
  accessLevel: z.enum(['full', 'grace', 'restricted', 'blocked']).optional(),
  activeModules: z.array(moduleKeyEnum),
  limits: z.record(z.string().min(1).max(60), z.number().int().min(0).nullable()).optional(),
  usage: z.object({
    stores: z.number().int().min(0),
    users: z.number().int().min(0),
    ordersCurrentMonth: z.number().int().min(0).optional(),
  }).optional(),
  trialEndsAt: z.string().nullable().optional(),
  graceEndsAt: z.string().nullable().optional(),
  currentPeriodEnd: z.string().nullable().optional(),
});

export type EntitlementStatus = z.infer<typeof entitlementStatusSchema>;

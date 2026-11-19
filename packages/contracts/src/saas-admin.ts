import { z } from 'zod';

/**
 * MVP-13A — Control Plane (SaaS Admin): RBAC administrativo próprio.
 *
 * Totalmente separado do RBAC de tenant (`@saas/permissions`). Permissões de plataforma
 * usam o prefixo `platform:` e NUNCA coincidem com permissões de tenant. O papel legado
 * `super_admin` (RoleCode de tenant) NÃO concede acesso ao Control Plane.
 */

export const platformRoleEnum = z.enum([
  'platform_owner',
  'saas_admin',
  'finance',
  'support',
  'operations',
  'auditor',
]);
export type PlatformRole = z.infer<typeof platformRoleEnum>;

export const PlatformPermissions = {
  TENANTS_VIEW: 'platform:tenants:view',
  TENANTS_MANAGE: 'platform:tenants:manage',
  STORES_VIEW: 'platform:stores:view',
  PLANS_VIEW: 'platform:plans:view',
  PLANS_MANAGE: 'platform:plans:manage',
  SUBSCRIPTIONS_VIEW: 'platform:subscriptions:view',
  SUBSCRIPTIONS_MANAGE: 'platform:subscriptions:manage',
  BILLING_VIEW: 'platform:billing:view',
  BILLING_MANAGE: 'platform:billing:manage',
  COMMISSIONS_VIEW: 'platform:commissions:view',
  COMMISSIONS_MANAGE: 'platform:commissions:manage',
  REVENUE_VIEW: 'platform:revenue:view',
  PAYMENT_PROVIDERS_MANAGE: 'platform:payment_providers:manage',
  FEATURE_FLAGS_MANAGE: 'platform:feature_flags:manage',
  SUPPORT_TICKETS_VIEW: 'platform:support_tickets:view',
  SUPPORT_TICKETS_MANAGE: 'platform:support_tickets:manage',
  SUPPORT_ACCESS_REQUEST: 'platform:support_access:request',
  SUPPORT_ACCESS_APPROVE: 'platform:support_access:approve',
  AUDIT_VIEW: 'platform:audit:view',
  PLATFORM_USERS_MANAGE: 'platform:users:manage',
} as const;
export type PlatformPermission = (typeof PlatformPermissions)[keyof typeof PlatformPermissions];

const P = PlatformPermissions;

export const PLATFORM_ROLE_PERMISSIONS: Record<PlatformRole, readonly PlatformPermission[]> = {
  platform_owner: Object.values(P),
  saas_admin: [
    P.TENANTS_VIEW, P.TENANTS_MANAGE, P.STORES_VIEW,
    P.PLANS_VIEW, P.PLANS_MANAGE, P.SUBSCRIPTIONS_VIEW, P.SUBSCRIPTIONS_MANAGE,
    P.BILLING_VIEW, P.PAYMENT_PROVIDERS_MANAGE, P.FEATURE_FLAGS_MANAGE,
    P.SUPPORT_TICKETS_VIEW, P.SUPPORT_TICKETS_MANAGE, P.AUDIT_VIEW,
  ],
  finance: [
    P.TENANTS_VIEW, P.PLANS_VIEW, P.SUBSCRIPTIONS_VIEW,
    P.BILLING_VIEW, P.BILLING_MANAGE, P.COMMISSIONS_VIEW, P.COMMISSIONS_MANAGE, P.REVENUE_VIEW, P.AUDIT_VIEW,
  ],
  support: [
    P.TENANTS_VIEW, P.STORES_VIEW,
    P.SUPPORT_TICKETS_VIEW, P.SUPPORT_TICKETS_MANAGE, P.SUPPORT_ACCESS_REQUEST,
  ],
  operations: [
    P.TENANTS_VIEW, P.STORES_VIEW, P.FEATURE_FLAGS_MANAGE, P.SUPPORT_TICKETS_VIEW,
  ],
  auditor: [
    P.TENANTS_VIEW, P.STORES_VIEW, P.PLANS_VIEW, P.SUBSCRIPTIONS_VIEW,
    P.BILLING_VIEW, P.COMMISSIONS_VIEW, P.REVENUE_VIEW, P.SUPPORT_TICKETS_VIEW, P.AUDIT_VIEW,
  ],
};

export function hasPlatformPermission(role: PlatformRole, permission: PlatformPermission): boolean {
  return PLATFORM_ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function isPlatformPermission(value: string): value is PlatformPermission {
  return (Object.values(PlatformPermissions) as string[]).includes(value);
}

/** Papéis de tenant jamais mapeiam para papéis de plataforma (e vice-versa). */
export function isPlatformRole(value: string): value is PlatformRole {
  return platformRoleEnum.safeParse(value).success;
}

/** Alteração de regras/tarifas de comissão exige `platform:commissions:manage`. */
export function canManageCommissionRules(role: PlatformRole): boolean {
  return hasPlatformPermission(role, PlatformPermissions.COMMISSIONS_MANAGE);
}

/* -------------------------------------------------------------------------- */
/* Suporte seguro: acesso temporário, aprovado e auditável a um tenant         */
/* -------------------------------------------------------------------------- */

/** Limite de duração PROPOSTO para concessões de suporte (parâmetro de segurança, ajustável). */
export const PROPOSED_MAX_SUPPORT_GRANT_MINUTES = 240;

export const supportAccessGrantSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().uuid(),
  storeId: z.string().uuid().nullable(),
  requestedByPlatformUserId: z.string().min(1),
  approvedByPlatformUserId: z.string().min(1).nullable(),
  /** Somente leitura nesta fundação; escrita exigiria nova decisão (ADR). */
  scope: z.literal('read_only'),
  reason: z.string().trim().min(10).max(500),
  ticketId: z.string().min(1).nullable(),
  approvedAt: z.string().datetime({ offset: true }).nullable(),
  expiresAt: z.string().datetime({ offset: true }),
  revokedAt: z.string().datetime({ offset: true }).nullable(),
}).strict();
export type SupportAccessGrant = z.infer<typeof supportAccessGrantSchema>;

export function isSupportGrantActive(grant: SupportAccessGrant, now: Date): boolean {
  if (!grant.approvedAt || !grant.approvedByPlatformUserId || grant.revokedAt) return false;
  if (grant.approvedByPlatformUserId === grant.requestedByPlatformUserId) return false;
  const approvedAt = Date.parse(grant.approvedAt);
  const expiresAt = Date.parse(grant.expiresAt);
  if (expiresAt - approvedAt > PROPOSED_MAX_SUPPORT_GRANT_MINUTES * 60_000) return false;
  return now.getTime() >= approvedAt && now.getTime() < expiresAt;
}

/** Aprovação exige permissão própria e segregação: quem solicita não aprova. */
export function canApproveSupportAccess(input: {
  approverRole: PlatformRole;
  approverUserId: string;
  requesterUserId: string;
}): boolean {
  return input.approverUserId !== input.requesterUserId
    && hasPlatformPermission(input.approverRole, PlatformPermissions.SUPPORT_ACCESS_APPROVE);
}

/* -------------------------------------------------------------------------- */
/* Tickets de suporte (origem: Ajuda e Suporte no merchant-web)                */
/* -------------------------------------------------------------------------- */

export const supportTicketStatusEnum = z.enum(['open', 'in_progress', 'waiting_customer', 'resolved', 'closed']);
export const supportTicketPriorityEnum = z.enum(['low', 'normal', 'high', 'urgent']);
export const supportTicketCategoryEnum = z.enum(['billing', 'payments', 'integrations', 'orders', 'account', 'other']);

/** tenantId/storeId vêm do contexto autenticado — nunca do corpo da requisição. */
export const createSupportTicketInputSchema = z.object({
  subject: z.string().trim().min(5).max(160),
  description: z.string().trim().min(10).max(4000),
  category: supportTicketCategoryEnum,
  priority: supportTicketPriorityEnum.default('normal'),
}).strict();
export type CreateSupportTicketInput = z.infer<typeof createSupportTicketInputSchema>;

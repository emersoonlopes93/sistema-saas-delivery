import { z } from 'zod';
import {
  addOnSchema,
  billingModelEnum,
  eligibleRevenueRuleV2Schema,
  revenueTierSchema,
  usageOverageRuleSchema,
} from './monetization.js';
import { moduleKeyEnum } from './entitlements.js';

/**
 * MVP-13A + MVP-15 — Control Plane (SaaS Admin): RBAC administrativo próprio,
 * equipe da plataforma, planos, billing, suporte seguro e auditoria.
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

export const PLATFORM_ROLE_LABELS: Record<PlatformRole, string> = {
  platform_owner: 'Proprietário da Plataforma',
  saas_admin: 'Administrador SaaS',
  finance: 'Financeiro SaaS',
  support: 'Suporte ao Cliente',
  operations: 'Operações',
  auditor: 'Auditor (Somente Leitura)',
};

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
  INTEGRATIONS_FINANCIAL_MANAGE: 'platform:integrations_financial:manage',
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
    P.BILLING_VIEW, P.PAYMENT_PROVIDERS_MANAGE, P.INTEGRATIONS_FINANCIAL_MANAGE, P.FEATURE_FLAGS_MANAGE,
    P.SUPPORT_TICKETS_VIEW, P.SUPPORT_TICKETS_MANAGE, P.AUDIT_VIEW,
  ],
  finance: [
    P.TENANTS_VIEW, P.PLANS_VIEW, P.SUBSCRIPTIONS_VIEW,
    P.BILLING_VIEW, P.BILLING_MANAGE, P.COMMISSIONS_VIEW, P.COMMISSIONS_MANAGE, P.REVENUE_VIEW, P.INTEGRATIONS_FINANCIAL_MANAGE, P.AUDIT_VIEW,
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
/* MFA administrativo obrigatório para operações privilegiadas                */
/* -------------------------------------------------------------------------- */

export const PRIVILEGED_PLATFORM_PERMISSIONS: ReadonlySet<PlatformPermission> = new Set([
  P.PLATFORM_USERS_MANAGE,
  P.PLANS_MANAGE,
  P.SUBSCRIPTIONS_MANAGE,
  P.BILLING_MANAGE,
  P.COMMISSIONS_MANAGE,
  P.PAYMENT_PROVIDERS_MANAGE,
  P.INTEGRATIONS_FINANCIAL_MANAGE,
  P.FEATURE_FLAGS_MANAGE,
  P.SUPPORT_ACCESS_APPROVE,
  P.TENANTS_MANAGE,
]);

export function requiresPrivilegedMfa(permissions: readonly PlatformPermission[]): boolean {
  return permissions.some((perm) => PRIVILEGED_PLATFORM_PERMISSIONS.has(perm));
}

export function hasVerifiedMfaAal2(aal: string | null | undefined): boolean {
  return aal === 'aal2';
}

/* -------------------------------------------------------------------------- */
/* Gestão da Equipe Interna da Plataforma                                     */
/* -------------------------------------------------------------------------- */

export const invitePlatformUserSchema = z.object({
  email: z.string().trim().email('E-mail inválido').max(200),
  fullName: z.string().trim().min(2).max(160),
  role: platformRoleEnum,
}).strict();
export type InvitePlatformUserInput = z.infer<typeof invitePlatformUserSchema>;

export const updatePlatformUserSchema = z.object({
  role: platformRoleEnum.optional(),
  status: z.enum(['active', 'inactive', 'revoked']).optional(),
  mfaEnforced: z.boolean().optional(),
  reason: z.string().trim().min(5).max(500),
  revokeSessions: z.boolean().default(true),
}).strict();
export type UpdatePlatformUserInput = z.infer<typeof updatePlatformUserSchema>;

export const acceptPlatformInviteSchema = z.object({
  token: z.string().trim().min(16).max(200),
}).strict();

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

export const requestSupportAccessSchema = z.object({
  tenantId: z.string().uuid(),
  storeId: z.string().uuid().nullable().optional(),
  ticketId: z.string().uuid().nullable().optional(),
  reason: z.string().trim().min(10, 'Justificativa deve ter ao menos 10 caracteres').max(500),
  durationMinutes: z.number().int().min(5).max(PROPOSED_MAX_SUPPORT_GRANT_MINUTES).default(60),
}).strict();
export type RequestSupportAccessInput = z.infer<typeof requestSupportAccessSchema>;

export const decideSupportAccessSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  durationMinutes: z.number().int().min(5).max(PROPOSED_MAX_SUPPORT_GRANT_MINUTES).optional(),
  rejectionReason: z.string().trim().min(5).max(500).optional(),
}).strict().superRefine((val, ctx) => {
  if (val.decision === 'reject' && !val.rejectionReason) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rejectionReason'], message: 'Rejeição exige justificativa' });
  }
});

/* -------------------------------------------------------------------------- */
/* Tickets de suporte e anexos privados                                       */
/* -------------------------------------------------------------------------- */

export const supportTicketStatusEnum = z.enum(['open', 'in_progress', 'waiting_customer', 'resolved', 'closed']);
export type SupportTicketStatus = z.infer<typeof supportTicketStatusEnum>;

export const supportTicketPriorityEnum = z.enum(['low', 'normal', 'high', 'urgent']);
export type SupportTicketPriority = z.infer<typeof supportTicketPriorityEnum>;

export const supportTicketCategoryEnum = z.enum(['billing', 'payments', 'integrations', 'orders', 'account', 'other']);
export type SupportTicketCategory = z.infer<typeof supportTicketCategoryEnum>;

export const SUPPORT_ATTACHMENT_ALLOWED_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/plain',
] as const;
export const SUPPORT_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB

/** tenantId/storeId vêm do contexto autenticado — nunca do corpo da requisição. */
export const createSupportTicketInputSchema = z.object({
  subject: z.string().trim().min(5).max(160),
  description: z.string().trim().min(10).max(4000),
  category: supportTicketCategoryEnum,
  priority: supportTicketPriorityEnum.default('normal'),
}).strict();
export type CreateSupportTicketInput = z.infer<typeof createSupportTicketInputSchema>;

export const createSupportTicketMessageInputSchema = z.object({
  body: z.string().trim().min(1).max(4000),
}).strict();

export const platformSupportReplyInputSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  visibility: z.enum(['public', 'internal_note']).default('public'),
  nextStatus: supportTicketStatusEnum.optional(),
}).strict();

export const platformSupportUpdateSchema = z.object({
  status: supportTicketStatusEnum.optional(),
  priority: supportTicketPriorityEnum.optional(),
  assignedPlatformUserId: z.string().uuid().nullable().optional(),
  reason: z.string().trim().min(3).max(500).optional(),
}).strict();

export const reopenSupportTicketInputSchema = z.object({
  reason: z.string().trim().min(5).max(1000),
}).strict();

export const uploadSupportAttachmentSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  contentType: z.enum(SUPPORT_ATTACHMENT_ALLOWED_MIME_TYPES),
  contentBase64: z.string().min(4).max(7_500_000),
  messageId: z.string().uuid().optional(),
}).strict();

/* -------------------------------------------------------------------------- */
/* Gestão de Planos, Assinaturas, Billing e Regras Pix no Control Plane       */
/* -------------------------------------------------------------------------- */

export const createPlatformPlanSchema = z.object({
  code: z.string().trim().min(2).max(60).regex(/^[a-z0-9][a-z0-9_-]*$/, 'Código deve usar letras minúsculas, números, _ ou -'),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional(),
  model: billingModelEnum,
  billingCycle: z.enum(['monthly', 'yearly']).default('monthly'),
  baseFeeCents: z.number().int().min(0).max(100_000_000_000).default(0),
  tiers: z.array(revenueTierSchema).max(50).default([]),
  addOns: z.array(addOnSchema).max(50).default([]),
  usageRules: z.array(usageOverageRuleSchema).max(20).default([]),
  moduleKeys: z.array(moduleKeyEnum).min(1).default(['core_saas']),
  limits: z.record(z.string().min(1).max(60), z.number().int().min(0).nullable()).default({}),
  eligibleRevenueRule: eligibleRevenueRuleV2Schema.optional(),
  trialDays: z.number().int().min(0).max(365).nullable().default(null),
  graceDays: z.number().int().min(0).max(90).nullable().default(7),
  isPublic: z.boolean().default(true),
  effectiveFrom: z.string().datetime({ offset: true }).optional(),
  activateImmediately: z.boolean().default(true),
  activationMode: z.enum(['draft', 'scheduled', 'active']).optional(),
  changeReason: z.string().trim().min(3).max(400).default('Criação inicial do plano'),
}).strict();

export const createPlatformPlanVersionSchema = z.object({
  model: billingModelEnum,
  billingCycle: z.enum(['monthly', 'yearly']).default('monthly'),
  baseFeeCents: z.number().int().min(0).max(100_000_000_000).default(0),
  tiers: z.array(revenueTierSchema).max(50).default([]),
  addOns: z.array(addOnSchema).max(50).default([]),
  usageRules: z.array(usageOverageRuleSchema).max(20).default([]),
  moduleKeys: z.array(moduleKeyEnum).min(1),
  limits: z.record(z.string().min(1).max(60), z.number().int().min(0).nullable()).default({}),
  eligibleRevenueRule: eligibleRevenueRuleV2Schema.optional(),
  trialDays: z.number().int().min(0).max(365).nullable().default(null),
  graceDays: z.number().int().min(0).max(90).nullable().default(7),
  isPublic: z.boolean().default(true),
  effectiveFrom: z.string().datetime({ offset: true }),
  activationMode: z.enum(['draft', 'scheduled', 'active']).default('draft'),
  changeReason: z.string().trim().min(5).max(400),
}).strict();

export const manageTenantSubscriptionSchema = z.object({
  action: z.enum([
    'change_plan',
    'set_addons',
    'start_trial',
    'enter_grace',
    'mark_past_due',
    'suspend',
    'reactivate',
    'cancel',
    'apply_scheduled_change',
  ]),
  planId: z.string().uuid().optional(),
  planVersionId: z.string().uuid().optional(),
  effectiveMode: z.enum(['immediate', 'period_end', 'auto']).default('auto'),
  activeAddOnCodes: z.array(z.string().min(1).max(60)).optional(),
  trialDays: z.number().int().min(1).max(365).optional(),
  graceDays: z.number().int().min(1).max(90).optional(),
  reason: z.string().trim().min(5).max(500),
}).strict();

export interface TenantBillingOverview {
  subscription: {
    id: string;
    status: string;
    accessLevel: string;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    trialEndsAt: string | null;
    graceEndsAt: string | null;
    scheduledChangeEffectiveAt: string | null;
    plan: { name: string } | null;
    planVersion: { version: number; moduleKeys: string[] } | null;
    activeAddOns: { code: string; name: string; monthlyFeeCents: number }[];
    limits: Record<string, number | null>;
    usage: { stores: number | null; users: number | null; ordersCurrentMonth: number | null };
  } | null;
  currentCompetence: {
    competence: string;
    timezone: string;
    totalSalesCents: number | null;
    eligibleRevenueCents: number | null;
    includedOrderCount: number | null;
    salesByOrigin: Record<string, number>;
    eligibleByOrigin: Record<string, number>;
    exclusions?: Record<string, { count: number; amountCents: number }>;
    selectedTier: import('./monetization.js').RevenueTier | null;
    estimatedTotalCents: number | null;
    estimatedLines: import('./monetization.js').PlatformRevenueLine[];
    reconciliationRequired: boolean;
  };
  invoices: {
    id: string;
    invoice_number: string;
    competence: string;
    revision: number;
    total_cents: number;
    status: string;
    due_date: string | null;
    paid_at: string | null;
    payment_instructions?: string | null;
    saas_invoice_lines: { id: string; code: string; line_category: string; amount_cents: number }[];
  }[];
}

export const generateSaasBillingSchema = z.object({
  tenantId: z.string().uuid(),
  competence: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Competência deve ser YYYY-MM'),
  recalculate: z.boolean().default(false),
  replaceVoidedInvoiceId: z.string().uuid().optional(),
  reason: z.string().trim().min(3).max(500).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  discountCents: z.number().int().min(0).max(100_000_000_000).default(0),
  adjustmentCents: z.number().int().min(-100_000_000_000).max(100_000_000_000).default(0),
}).strict();

export const historicalBillingSnapshotSchema = z.object({
  subscriptionId: z.string().uuid(),
  planVersionId: z.string().uuid(),
  addOnCodes: z.array(z.string().trim().min(1).max(60)).max(50).refine((codes) => new Set(codes).size === codes.length),
  stores: z.number().int().min(0).max(10_000_000).optional(),
  users: z.number().int().min(0).max(10_000_000).optional(),
  wholePeriodVerified: z.literal(true),
}).strict();

const billingDecisionEvidence = {
  reason: z.string().trim().min(5).max(500),
  evidenceRef: z.string().trim().min(3).max(160),
};
export const resolveBillingReconciliationSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('retry'), ...billingDecisionEvidence }).strict(),
  z.object({ action: z.literal('waive'), ...billingDecisionEvidence }).strict(),
  z.object({ action: z.literal('attest'), ...billingDecisionEvidence, snapshot: historicalBillingSnapshotSchema }).strict(),
]);
export const approveSaasRefundCreditSchema = z.object({
  refundEventId: z.string().uuid(),
  creditCents: z.number().int().positive().max(100_000_000_000),
  ...billingDecisionEvidence,
}).strict();

export const reviewSaasInvoiceSchema = z.object({
  action: z.enum(['issue', 'mark_pending_payment', 'mark_paid', 'mark_overdue', 'void', 'close_zero_balance', 'set_payment_instructions']),
  reason: z.string().trim().min(5).max(500),
  manualEvidenceRef: z.string().trim().min(3).max(160).optional(),
  manualReceivedCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  paymentInstructions: z.string().trim().min(5).max(1000).optional(),
}).strict().superRefine((val, ctx) => {
  if (val.action === 'set_payment_instructions' && !val.paymentInstructions) {
    ctx.addIssue({ code: 'custom', path: ['paymentInstructions'], message: 'Informe as instruções aprovadas para esta fatura.' });
  }
  if (val.action === 'mark_paid' && val.manualReceivedCents === undefined) {
    ctx.addIssue({ code: 'custom', path: ['manualReceivedCents'], message: 'Informe em centavos o valor recebido.' });
  }
  if (val.action === 'mark_paid' && (!val.manualEvidenceRef || val.manualEvidenceRef.trim().length < 3)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['manualEvidenceRef'],
      message: 'Baixa manual (mark_paid) exige referência explícita de comprovante ou protocolo manual.',
    });
  }
});

export const createCommissionRuleVersionSchema = z.object({
  ruleCode: z.string().trim().min(2).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/),
  scope: z.enum(['global', 'plan', 'tenant']),
  planCode: z.string().trim().min(1).max(60).nullable().default(null),
  tenantId: z.string().uuid().nullable().default(null),
  ruleType: z.enum(['fixed', 'percentage', 'hybrid', 'tiered']),
  fixedCents: z.number().int().min(0).max(100_000_000).default(20),
  bps: z.number().int().min(0).max(10000).default(0),
  isActive: z.boolean().default(true),
  effectiveFrom: z.string().datetime({ offset: true }),
  reason: z.string().trim().min(5).max(400),
}).strict().superRefine((val, ctx) => {
  if (val.scope === 'global' && (val.planCode !== null || val.tenantId !== null)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Regra global não deve ter planCode ou tenantId' });
  }
  if (val.scope === 'plan' && !val.planCode) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['planCode'], message: 'Regra por plano exige planCode' });
  }
  if (val.scope === 'tenant' && !val.tenantId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tenantId'], message: 'Regra por tenant exige tenantId' });
  }
});

export const updatePlatformSettingsSchema = z.object({
  platformName: z.string().trim().min(2).max(120).optional(),
  defaultTimezone: z.string().trim().min(3).max(80).optional(),
  supportSlaHoursUrgent: z.number().int().min(1).max(168).optional(),
  supportSlaHoursHigh: z.number().int().min(1).max(168).optional(),
  supportSlaHoursNormal: z.number().int().min(1).max(336).optional(),
  supportSlaHoursLow: z.number().int().min(1).max(720).optional(),
  printAgentApiBaseUrl: z.string().trim().url().max(500).refine((value) => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  }, 'A URL da API do agente precisa usar HTTPS e não pode conter credenciais, parâmetros ou fragmentos').optional(),
  defaultEligibleRevenueRule: eligibleRevenueRuleV2Schema.optional(),
  reason: z.string().trim().min(5).max(500),
}).strict();

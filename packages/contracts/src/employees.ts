import { z } from 'zod';
import { financePaymentMethodSchema, type FinancePaymentMethod } from './finance.js';
import type { RoleCode } from './memberships.js';
import { teamAssignableRoleEnum, type TeamInvitationStatus } from './team.js';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const isoDateSchema = z.string().regex(isoDateRegex, 'Data deve estar no formato YYYY-MM-DD');

// ============================================================================
// ENUMS
// ============================================================================

export const EMPLOYMENT_TYPES = ['monthly', 'daily', 'hourly', 'commission', 'mixed'] as const;
export const employmentTypeSchema = z.enum(EMPLOYMENT_TYPES);
export type EmploymentType = z.infer<typeof employmentTypeSchema>;

export const EMPLOYEE_STATUSES = ['active', 'inactive', 'on_leave'] as const;
export const employeeStatusSchema = z.enum(EMPLOYEE_STATUSES);
export type EmployeeStatus = z.infer<typeof employeeStatusSchema>;

export const COMPENSATION_RULE_TYPES = [
  'monthly_salary',
  'daily_rate',
  'hourly_rate',
  'commission_pct',
  'fixed_bonus',
] as const;
export const compensationRuleTypeSchema = z.enum(COMPENSATION_RULE_TYPES);
export type CompensationRuleType = z.infer<typeof compensationRuleTypeSchema>;

export const EMPLOYEE_ENTRY_TYPES = [
  'daily_work',
  'hourly_work',
  'monthly_salary',
  'commission',
  'bonus',
  'reimbursement',
  'benefit',
  'adjustment',
  'deduction',
] as const;
export const employeeEntryTypeSchema = z.enum(EMPLOYEE_ENTRY_TYPES);
export type EmployeeEntryType = z.infer<typeof employeeEntryTypeSchema>;

export const EMPLOYEE_ENTRY_DIRECTIONS = ['credit', 'debit'] as const;
export const employeeEntryDirectionSchema = z.enum(EMPLOYEE_ENTRY_DIRECTIONS);
export type EmployeeEntryDirection = z.infer<typeof employeeEntryDirectionSchema>;

export const EMPLOYEE_ENTRY_STATUSES = ['draft', 'approved', 'settled', 'canceled'] as const;
export const employeeEntryStatusSchema = z.enum(EMPLOYEE_ENTRY_STATUSES);
export type EmployeeEntryStatus = z.infer<typeof employeeEntryStatusSchema>;

export const EMPLOYEE_ADVANCE_TYPES = [
  'advance',
  'benefit_advance',
  'reimbursement_advance',
] as const;
export const employeeAdvanceTypeSchema = z.enum(EMPLOYEE_ADVANCE_TYPES);
export type EmployeeAdvanceType = z.infer<typeof employeeAdvanceTypeSchema>;

export const EMPLOYEE_ADVANCE_STATUSES = [
  'pending_payment',
  'paid',
  'partially_applied',
  'applied',
  'canceled',
] as const;
export const employeeAdvanceStatusSchema = z.enum(EMPLOYEE_ADVANCE_STATUSES);
export type EmployeeAdvanceStatus = z.infer<typeof employeeAdvanceStatusSchema>;

export const EMPLOYEE_SETTLEMENT_PERIOD_TYPES = [
  'daily',
  'weekly',
  'biweekly',
  'monthly',
] as const;
export const employeeSettlementPeriodTypeSchema = z.enum(EMPLOYEE_SETTLEMENT_PERIOD_TYPES);
export type EmployeeSettlementPeriodType = z.infer<typeof employeeSettlementPeriodTypeSchema>;

export const EMPLOYEE_SETTLEMENT_STATUSES = [
  'draft',
  'approved',
  'partially_paid',
  'paid',
  'canceled',
] as const;
export const employeeSettlementStatusSchema = z.enum(EMPLOYEE_SETTLEMENT_STATUSES);
export type EmployeeSettlementStatus = z.infer<typeof employeeSettlementStatusSchema>;

// ============================================================================
// SCHEMAS — FUNCIONÁRIOS
// ============================================================================

export const initialCompensationRuleSchema = z.object({
  ruleType: compensationRuleTypeSchema,
  amountCents: z.number().int().min(0).max(1000000000).default(0),
  rateBps: z.number().int().min(0).max(10000).default(0),
  validFrom: isoDateSchema,
  notes: z.string().trim().max(300).nullable().optional(),
}).refine(
  (d) => (d.ruleType === 'commission_pct' ? d.rateBps > 0 : d.amountCents > 0),
  { message: 'Informe um valor maior que zero (ou percentual maior que 0% para comissão)' },
);

export const EMPLOYEE_ACCESS_STATUSES = ['none', 'invite_pending', 'active', 'blocked'] as const;
export const employeeAccessStatusSchema = z.enum(EMPLOYEE_ACCESS_STATUSES);
export type EmployeeAccessStatus = z.infer<typeof employeeAccessStatusSchema>;

export const employeeAccessRequestSchema = z
  .discriminatedUnion('mode', [
    z.object({
      mode: z.literal('invite'),
      email: z.string().trim().email('Informe um e-mail válido para o convite').max(255),
      roleCode: teamAssignableRoleEnum,
      storeIds: z.array(z.string().uuid()).max(100),
    }),
    z.object({
      mode: z.literal('link_user'),
      userId: z.string().uuid('Selecione um usuário válido da equipe'),
    }),
    z.object({
      mode: z.literal('link_invitation'),
      invitationId: z.string().uuid('Selecione um convite pendente válido'),
    }),
  ])
  .superRefine((data, ctx) => {
    if (
      data.mode === 'invite' &&
      !['owner', 'admin'].includes(data.roleCode) &&
      data.storeIds.length === 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['storeIds'],
        message: 'Selecione ao menos uma loja autorizada para esta função',
      });
    }
  });
export type EmployeeAccessRequest = z.infer<typeof employeeAccessRequestSchema>;

export const inviteEmployeeAccessSchema = z
  .object({
    email: z.string().trim().email('Informe um e-mail válido para o convite').max(255),
    roleCode: teamAssignableRoleEnum,
    storeIds: z.array(z.string().uuid()).max(100),
    replacePendingInvitation: z.boolean().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!['owner', 'admin'].includes(data.roleCode) && data.storeIds.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['storeIds'],
        message: 'Selecione ao menos uma loja autorizada para esta função',
      });
    }
  });
export type InviteEmployeeAccessInput = z.infer<typeof inviteEmployeeAccessSchema>;

export const linkEmployeeAccessSchema = z.union([
  z.object({ userId: z.string().uuid('Selecione um usuário válido da equipe') }).strict(),
  z.object({ invitationId: z.string().uuid('Selecione um convite pendente válido') }).strict(),
]);
export type LinkEmployeeAccessInput = z.infer<typeof linkEmployeeAccessSchema>;

export const updateEmployeeAccessSchema = z
  .object({
    roleCode: teamAssignableRoleEnum,
    storeIds: z.array(z.string().uuid()).max(100),
    status: z.enum(['active', 'revoked']),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.status === 'active' &&
      !['owner', 'admin'].includes(data.roleCode) &&
      data.storeIds.length === 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['storeIds'],
        message: 'Selecione ao menos uma loja autorizada para manter o acesso ativo',
      });
    }
  });
export type UpdateEmployeeAccessInput = z.infer<typeof updateEmployeeAccessSchema>;

export const offboardEmployeeSchema = z
  .object({
    terminatedAt: isoDateSchema,
    notes: z.string().trim().max(500).nullable().optional(),
    revokeAccess: z.boolean().default(true),
  })
  .strict();
export type OffboardEmployeeInput = z.infer<typeof offboardEmployeeSchema>;

export const createEmployeeSchema = z.object({
  fullName: z.string().trim().min(2, 'Nome deve ter pelo menos 2 caracteres').max(140),
  roleTitle: z.string().trim().min(2, 'Cargo ou função obrigatório').max(100),
  employmentType: employmentTypeSchema.default('monthly'),
  phone: z.string().trim().max(30).nullable().optional(),
  email: z.string().trim().email('E-mail inválido').max(160).nullable().optional().or(z.literal('')),
  cpfLast4: z.string().trim().regex(/^\d{4}$/, 'Informe apenas os 4 últimos dígitos do CPF').nullable().optional().or(z.literal('')),
  hiredAt: isoDateSchema,
  linkedUserId: z.string().uuid().nullable().optional(),
  storeIds: z.array(z.string().uuid()).min(1, 'Selecione pelo menos uma loja'),
  primaryStoreId: z.string().uuid().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  initialRule: initialCompensationRuleSchema.optional(),
  access: employeeAccessRequestSchema.optional(),
});
export type CreateEmployeeInput = z.infer<typeof createEmployeeSchema>;

export const updateEmployeeSchema = z.object({
  fullName: z.string().trim().min(2).max(140).optional(),
  roleTitle: z.string().trim().min(2).max(100).optional(),
  employmentType: employmentTypeSchema.optional(),
  status: employeeStatusSchema.optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  email: z.string().trim().email('E-mail inválido').max(160).nullable().optional().or(z.literal('')),
  cpfLast4: z.string().trim().regex(/^\d{4}$/).nullable().optional().or(z.literal('')),
  hiredAt: isoDateSchema.optional(),
  terminatedAt: isoDateSchema.nullable().optional(),
  linkedUserId: z.string().uuid().nullable().optional(),
  storeIds: z.array(z.string().uuid()).min(1).optional(),
  primaryStoreId: z.string().uuid().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});
export type UpdateEmployeeInput = z.infer<typeof updateEmployeeSchema>;

export const listEmployeesQuerySchema = z.object({
  status: z.enum(['all', 'active', 'inactive', 'on_leave']).default('all'),
  employmentType: z.enum(['all', 'monthly', 'daily', 'hourly', 'commission', 'mixed']).default('all'),
  accessStatus: z.enum(['all', 'none', 'invite_pending', 'active', 'blocked']).default('all'),
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListEmployeesQuery = z.infer<typeof listEmployeesQuerySchema>;

// ============================================================================
// SCHEMAS — REGRAS REMUNERATÓRIAS
// ============================================================================

export const createCompensationRuleSchema = z.object({
  ruleType: compensationRuleTypeSchema,
  storeId: z.string().uuid().nullable().optional(),
  amountCents: z.number().int().min(0).max(1000000000).default(0),
  rateBps: z.number().int().min(0).max(10000).default(0),
  validFrom: isoDateSchema,
  validTo: isoDateSchema.nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
}).refine(
  (d) => !d.validTo || d.validFrom <= d.validTo,
  { message: 'A data final deve ser igual ou posterior à data inicial' },
).refine(
  (d) => (d.ruleType === 'commission_pct' ? d.rateBps > 0 : d.amountCents > 0),
  { message: 'Informe um valor positivo (ou percentual maior que zero para comissão)' },
);
export type CreateCompensationRuleInput = z.infer<typeof createCompensationRuleSchema>;

// ============================================================================
// SCHEMAS — LANÇAMENTOS (DIÁRIAS, COMISSÕES, BONIFICAÇÕES, ETC.)
// ============================================================================

export const createEmployeeEntrySchema = z.object({
  employeeId: z.string().uuid(),
  entryType: employeeEntryTypeSchema,
  direction: employeeEntryDirectionSchema.optional(),
  competenceDate: isoDateSchema,
  referenceStart: isoDateSchema.optional(),
  referenceEnd: isoDateSchema.optional(),
  quantity: z.number().positive().max(1000).default(1),
  unitAmountCents: z.number().int().min(1, 'Valor deve ser maior que zero').max(1000000000),
  description: z.string().trim().min(2, 'Descrição obrigatória').max(300),
  notes: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().uuid(),
}).refine(
  (d) => !(d.referenceStart && d.referenceEnd && d.referenceStart > d.referenceEnd),
  { message: 'Data inicial da referência não pode ser maior que a data final' },
);
export type CreateEmployeeEntryInput = z.infer<typeof createEmployeeEntrySchema>;

export const cancelEmployeeItemSchema = z.object({
  reason: z.string().trim().min(3, 'Informe o motivo com pelo menos 3 caracteres').max(500),
});
export type CancelEmployeeItemInput = z.infer<typeof cancelEmployeeItemSchema>;

export const listEmployeeEntriesQuerySchema = z.object({
  employeeId: z.string().uuid().optional(),
  status: z.enum(['all', 'draft', 'approved', 'settled', 'canceled']).default('all'),
  entryType: z.enum([
    'all',
    'daily_work',
    'hourly_work',
    'monthly_salary',
    'commission',
    'bonus',
    'reimbursement',
    'benefit',
    'adjustment',
    'deduction',
  ]).default('all'),
  startDate: isoDateSchema.optional(),
  endDate: isoDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListEmployeeEntriesQuery = z.infer<typeof listEmployeeEntriesQuerySchema>;

// ============================================================================
// SCHEMAS — VALES / ADIANTAMENTOS
// ============================================================================

export const createEmployeeAdvanceSchema = z.object({
  employeeId: z.string().uuid(),
  advanceType: employeeAdvanceTypeSchema.default('advance'),
  deductible: z.boolean().default(true),
  amountCents: z.number().int().min(1, 'Valor deve ser maior que zero').max(1000000000),
  competenceDate: isoDateSchema,
  dueDate: isoDateSchema,
  paymentMethod: financePaymentMethodSchema.nullable().optional(),
  description: z.string().trim().min(2, 'Descrição obrigatória').max(300),
  notes: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().uuid(),
});
export type CreateEmployeeAdvanceInput = z.infer<typeof createEmployeeAdvanceSchema>;

export const payEmployeeAdvanceSchema = z.object({
  amountCents: z.number().int().min(1).max(1000000000),
  paymentMethod: financePaymentMethodSchema,
  settledAt: z.string().datetime().optional(),
  proofReference: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  idempotencyKey: z.string().uuid(),
});
export type PayEmployeeAdvanceInput = z.infer<typeof payEmployeeAdvanceSchema>;

export const listEmployeeAdvancesQuerySchema = z.object({
  employeeId: z.string().uuid().optional(),
  status: z.enum(['all', 'pending_payment', 'paid', 'partially_applied', 'applied', 'canceled']).default('all'),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListEmployeeAdvancesQuery = z.infer<typeof listEmployeeAdvancesQuerySchema>;

// ============================================================================
// SCHEMAS — ACERTOS / FECHAMENTOS
// ============================================================================

export const previewSettlementSchema = z.object({
  employeeId: z.string().uuid(),
  periodType: employeeSettlementPeriodTypeSchema,
  periodStart: isoDateSchema,
  periodEnd: isoDateSchema,
}).refine(
  (d) => d.periodStart <= d.periodEnd,
  { message: 'Data inicial do período deve ser anterior ou igual à data final' },
);
export type PreviewSettlementInput = z.infer<typeof previewSettlementSchema>;

export const approveSettlementSchema = z.object({
  employeeId: z.string().uuid(),
  periodType: employeeSettlementPeriodTypeSchema,
  periodStart: isoDateSchema,
  periodEnd: isoDateSchema,
  competenceDate: isoDateSchema,
  dueDate: isoDateSchema,
  entryIds: z.array(z.string().uuid()).min(1, 'Selecione pelo menos um lançamento para fechar'),
  advanceOffsets: z.array(z.object({
    advanceId: z.string().uuid(),
    amountCents: z.number().int().min(1).max(1000000000),
  })).default([]),
  notes: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().uuid(),
}).refine(
  (d) => d.periodStart <= d.periodEnd,
  { message: 'Data inicial do período deve ser anterior ou igual à data final' },
);
export type ApproveSettlementInput = z.infer<typeof approveSettlementSchema>;

export const paySettlementSchema = z.object({
  amountCents: z.number().int().min(1, 'Valor deve ser maior que zero').max(1000000000),
  paymentMethod: financePaymentMethodSchema,
  settledAt: z.string().datetime().optional(),
  proofReference: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  idempotencyKey: z.string().uuid(),
});
export type PaySettlementInput = z.infer<typeof paySettlementSchema>;

export const listSettlementsQuerySchema = z.object({
  employeeId: z.string().uuid().optional(),
  status: z.enum(['all', 'draft', 'approved', 'partially_paid', 'paid', 'canceled']).default('all'),
  periodType: z.enum(['all', 'daily', 'weekly', 'biweekly', 'monthly']).default('all'),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListSettlementsQuery = z.infer<typeof listSettlementsQuerySchema>;

// ============================================================================
// INTERFACES DE RESPOSTA
// ============================================================================

export interface EmployeeStoreLink {
  storeId: string;
  storeName: string;
  isPrimary: boolean;
}

export interface EmployeeCompensationRule {
  id: string;
  employeeId: string;
  storeId: string | null;
  ruleType: CompensationRuleType;
  amountCents: number;
  rateBps: number;
  validFrom: string;
  validTo: string | null;
  active: boolean;
  notes: string | null;
  createdAt: string;
}

export interface EmployeeAccessStoreRef {
  id: string;
  name: string;
}

export interface EmployeeAccessInfo {
  status: EmployeeAccessStatus;
  linkedUserId: string | null;
  email: string | null;
  fullName: string | null;
  roleCode: RoleCode | null;
  roleName: string | null;
  membershipStatus: 'active' | 'invited' | 'revoked' | null;
  storeIds: string[];
  stores: EmployeeAccessStoreRef[];
  invitationId: string | null;
  invitationStatus: TeamInvitationStatus | null;
  invitationExpiresAt: string | null;
  isOwner: boolean;
  hasDriverProfile: boolean;
  hasLinkConflict?: boolean;
  linkConflictMessage?: string | null;
}

export interface EmployeeAccessResult {
  status: 'not_requested' | 'linked' | 'invite_sent' | 'invite_failed' | 'link_failed';
  message?: string;
  invitationId?: string;
  linkedUserId?: string;
}

export interface EmployeeAccessCandidateUser {
  userId: string;
  fullName: string;
  email: string;
  roleCode: RoleCode;
  roleName: string;
  storeIds: string[];
  emailMatch: boolean;
}

export interface EmployeeAccessCandidateInvitation {
  invitationId: string;
  email: string;
  roleCode: RoleCode;
  roleName: string;
  storeIds: string[];
  expiresAt: string;
  emailMatch: boolean;
}

export interface EmployeeAccessOptions {
  canManageAccess: boolean;
  members: EmployeeAccessCandidateUser[];
  invitations: EmployeeAccessCandidateInvitation[];
  roles: { code: RoleCode; name: string }[];
  stores: EmployeeAccessStoreRef[];
}

export interface EmployeeSummary {
  id: string;
  fullName: string;
  roleTitle: string;
  employmentType: EmploymentType;
  status: EmployeeStatus;
  phone: string | null;
  email: string | null;
  cpfLast4: string | null;
  hiredAt: string;
  terminatedAt: string | null;
  linkedUserId: string | null;
  linkedInvitationId?: string | null;
  access?: EmployeeAccessInfo;
  stores: EmployeeStoreLink[];
  notes: string | null;
  hasDriverProfileWarning?: boolean;
  createdAt: string;
  updatedAt: string;
  // Campos protegidos — omitidos quando usuário não tem employees:compensation_view
  currentRule?: EmployeeCompensationRule | null;
  pendingEntriesCount?: number;
  pendingAmountCents?: number;
  openAdvancesCents?: number;
}

export interface EmployeeEntry {
  id: string;
  employeeId: string;
  employeeName?: string;
  storeId: string;
  entryType: EmployeeEntryType;
  direction: EmployeeEntryDirection;
  competenceDate: string;
  referenceStart: string | null;
  referenceEnd: string | null;
  quantity: number;
  unitAmountCents: number;
  totalAmountCents: number;
  status: EmployeeEntryStatus;
  settlementId: string | null;
  description: string;
  notes: string | null;
  createdByUserId: string | null;
  createdAt: string;
}

export interface EmployeeAdvance {
  id: string;
  employeeId: string;
  employeeName?: string;
  storeId: string;
  advanceType: EmployeeAdvanceType;
  deductible: boolean;
  amountCents: number;
  appliedAmountCents: number;
  availableAmountCents: number;
  competenceDate: string;
  dueDate: string;
  paymentMethod: FinancePaymentMethod | null;
  status: EmployeeAdvanceStatus;
  payableId: string | null;
  description: string;
  notes: string | null;
  createdAt: string;
}

export interface EmployeeSettlement {
  id: string;
  employeeId: string;
  employeeName?: string;
  storeId: string;
  periodType: EmployeeSettlementPeriodType;
  periodStart: string;
  periodEnd: string;
  competenceDate: string;
  dueDate: string;
  grossEarningsCents: number;
  deductionsCents: number;
  appliedAdvancesCents: number;
  netPayableCents: number;
  paidAmountCents: number;
  remainingCents: number;
  status: EmployeeSettlementStatus;
  payableId: string | null;
  notes: string | null;
  approvedAt: string | null;
  canceledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
}

export interface EmployeeOverviewStats {
  activeEmployeesCount: number;
  onLeaveCount: number;
  dailyEntriesThisMonthCount: number;
  canViewCompensation: boolean;
  // Omitidos quando canViewCompensation = false
  pendingSettlementsCount?: number;
  pendingSettlementsAmountCents?: number;
  openAdvancesCents?: number;
  upcomingPayablesCents?: number;
}

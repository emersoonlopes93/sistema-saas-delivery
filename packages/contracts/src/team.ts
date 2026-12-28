import { z } from 'zod';
import type { RoleCode } from './memberships.js';

export const TEAM_ASSIGNABLE_ROLES = [
  'owner',
  'admin',
  'manager',
  'cashier',
  'attendant',
  'kitchen',
  'driver',
] as const;

export type TeamAssignableRole = (typeof TEAM_ASSIGNABLE_ROLES)[number];

export const TEAM_ROLE_LABELS: Record<RoleCode, string> = {
  super_admin: 'Super Administrador',
  owner: 'Proprietário',
  admin: 'Administrador',
  manager: 'Gerente',
  cashier: 'Operador de Caixa',
  attendant: 'Atendente',
  kitchen: 'Cozinha',
  driver: 'Entregador',
};

export const teamAssignableRoleEnum = z.enum(TEAM_ASSIGNABLE_ROLES);
export const teamInvitationStatusEnum = z.enum(['pending', 'accepted', 'revoked', 'expired']);
export type TeamInvitationStatus = z.infer<typeof teamInvitationStatusEnum>;

export const createTeamInvitationSchema = z
  .object({
    email: z.string().trim().email('Informe um e-mail válido').max(255),
    roleCode: teamAssignableRoleEnum,
    storeIds: z.array(z.string().uuid()).max(100),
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

export type CreateTeamInvitationInput = z.infer<typeof createTeamInvitationSchema>;

export const updateTeamMemberSchema = z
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

export type UpdateTeamMemberInput = z.infer<typeof updateTeamMemberSchema>;

export const acceptTeamInvitationSchema = z
  .object({
    token: z
      .string()
      .trim()
      .min(16, 'Token de convite inválido')
      .max(256, 'Token de convite inválido')
      .regex(/^[A-Za-z0-9_-]+$/, 'Formato de token inválido'),
  })
  .strict();

export type AcceptTeamInvitationInput = z.infer<typeof acceptTeamInvitationSchema>;

export const linkTeamEmployeeSchema = z
  .object({
    employeeId: z.string().uuid('Selecione um funcionário válido'),
  })
  .strict();

export type LinkTeamEmployeeInput = z.infer<typeof linkTeamEmployeeSchema>;

export const createEmployeeFromTeamMemberSchema = z
  .object({
    roleTitle: z.string().trim().min(2, 'Informe o cargo ou função').max(100),
    employmentType: z.enum(['monthly', 'daily', 'hourly', 'commission', 'mixed']).default('monthly'),
    hiredAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato YYYY-MM-DD'),
    phone: z.string().trim().max(30).nullable().optional(),
    cpfLast4: z
      .string()
      .trim()
      .regex(/^\d{4}$/, 'Informe apenas os 4 últimos dígitos do CPF')
      .nullable()
      .optional()
      .or(z.literal('')),
    storeIds: z.array(z.string().uuid()).min(1, 'Selecione pelo menos uma loja').optional(),
    primaryStoreId: z.string().uuid().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    initialRule: z
      .object({
        ruleType: z.enum(['monthly_salary', 'daily_rate', 'hourly_rate', 'commission_pct', 'fixed_bonus']),
        amountCents: z.number().int().min(0).max(1000000000).default(0),
        rateBps: z.number().int().min(0).max(10000).default(0),
        validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato YYYY-MM-DD'),
        notes: z.string().trim().max(300).nullable().optional(),
      })
      .refine((d) => (d.ruleType === 'commission_pct' ? d.rateBps > 0 : d.amountCents > 0), {
        message: 'Informe um valor maior que zero (ou percentual maior que 0% para comissão)',
      })
      .optional(),
  })
  .strict();

export type CreateEmployeeFromTeamMemberInput = z.infer<typeof createEmployeeFromTeamMemberSchema>;

export interface TeamLinkedEmployeeRef {
  id: string;
  fullName: string;
  roleTitle: string;
  status: 'active' | 'inactive' | 'on_leave';
  email: string | null;
  primaryStoreId: string | null;
  stores: { id: string; name: string; isPrimary: boolean }[];
}

export interface TeamSuggestedEmployeeRef {
  id: string;
  fullName: string;
  roleTitle: string;
  status: 'active' | 'inactive' | 'on_leave';
  email: string | null;
  primaryStoreId: string | null;
}

export interface TeamUnlinkedEmployeeRef {
  id: string;
  fullName: string;
  roleTitle: string;
  status: 'active' | 'inactive' | 'on_leave';
  email: string | null;
  primaryStoreId: string | null;
  storeIds: string[];
}

export function isTenantWideRole(roleCode: RoleCode): boolean {
  return roleCode === 'owner' || roleCode === 'admin';
}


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

export function isTenantWideRole(roleCode: RoleCode): boolean {
  return roleCode === 'owner' || roleCode === 'admin';
}


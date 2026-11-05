import { z } from 'zod';

export const roleCodeEnum = z.enum([
  'super_admin',
  'owner',
  'admin',
  'manager',
  'cashier',
  'attendant',
  'kitchen',
  'driver',
]);

export type RoleCode = z.infer<typeof roleCodeEnum>;

export const membershipStatusEnum = z.enum(['active', 'invited', 'revoked']);
export type MembershipStatus = z.infer<typeof membershipStatusEnum>;

export const tenantMembershipSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  userId: z.string().uuid(),
  roleCode: roleCodeEnum,
  status: membershipStatusEnum,
  createdAt: z.string(),
});

export type TenantMembership = z.infer<typeof tenantMembershipSchema>;

export const storeMembershipSchema = z.object({
  id: z.string().uuid(),
  storeId: z.string().uuid(),
  userId: z.string().uuid(),
  roleCode: roleCodeEnum,
  status: membershipStatusEnum,
  createdAt: z.string(),
});

export type StoreMembership = z.infer<typeof storeMembershipSchema>;

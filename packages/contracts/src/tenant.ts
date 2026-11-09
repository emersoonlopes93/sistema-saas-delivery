import { z } from 'zod';

export const tenantStatusEnum = z.enum(['active', 'suspended', 'canceled']);
export type TenantStatus = z.infer<typeof tenantStatusEnum>;

export const createTenantSchema = z.object({
  name: z.string().min(2, 'O nome da empresa deve ter pelo menos 2 caracteres'),
  slug: z
    .string()
    .min(2, 'O identificador deve ter pelo menos 2 caracteres')
    .regex(/^[a-z0-9-]+$/, 'O identificador deve conter apenas letras minúsculas, números e traços'),
  document: z.string().optional(),
});

export type CreateTenantInput = z.infer<typeof createTenantSchema>;

export const updateTenantInputSchema = z.object({
  name: z.string().trim().min(2, 'O nome da empresa deve ter pelo menos 2 caracteres').max(120, 'O nome deve ter no máximo 120 caracteres'),
  document: z
    .string()
    .trim()
    .transform(val => val === '' ? null : val)
    .nullable()
    .optional(),
  expectedUpdatedAt: z.string().optional(),
});

export type UpdateTenantInput = z.infer<typeof updateTenantInputSchema>;

export const tenantResponseSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  document: z.string().nullable().optional(),
  status: tenantStatusEnum,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type TenantResponse = z.infer<typeof tenantResponseSchema>;

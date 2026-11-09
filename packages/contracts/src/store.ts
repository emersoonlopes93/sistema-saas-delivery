import { z } from 'zod';

export const storeStatusEnum = z.enum(['active', 'inactive']);
export type StoreStatus = z.infer<typeof storeStatusEnum>;

export const addressSchema = z.object({
  street: z.string().min(1, 'Logradouro é obrigatório').optional(),
  number: z.string().min(1, 'Número é obrigatório').optional(),
  complement: z.string().optional(),
  neighborhood: z.string().min(1, 'Bairro é obrigatório').optional(),
  city: z.string().min(1, 'Cidade é obrigatória'),
  state: z.string().length(2, 'UF com 2 letras'),
  zipCode: z.string().min(8, 'CEP válido').optional(),
});

export type StoreAddress = z.infer<typeof addressSchema>;

export const storeSettingsSchema = z.object({
  currency: z.string().default('BRL'),
  timezone: z.string().default('America/Sao_Paulo'),
  allowDelivery: z.boolean().default(true),
  allowTakeout: z.boolean().default(true),
  allowDineIn: z.boolean().default(false),
  minOrderAmount: z.number().nonnegative().default(0),
  deliveryFeeType: z.enum(['fixed', 'by_neighborhood', 'by_distance']).default('fixed'),
  defaultDeliveryFee: z.number().nonnegative().default(5.0),
  defaultPrepTimeMinutes: z.number().int().positive().default(30),
});

export type StoreSettings = z.infer<typeof storeSettingsSchema>;

export const createStoreSchema = z.object({
  name: z.string().min(2, 'O nome da loja deve ter pelo menos 2 caracteres'),
  slug: z
    .string()
    .min(2, 'O slug da loja deve ter pelo menos 2 caracteres')
    .regex(/^[a-z0-9-]+$/, 'O slug deve conter apenas letras minúsculas, números e traços'),
  phone: z.string().min(8, 'Telefone de contato obrigatório'),
  document: z.string().optional(),
  address: addressSchema.optional(),
  settings: storeSettingsSchema.optional(),
});

export type CreateStoreInput = z.infer<typeof createStoreSchema>;

export const updateStoreInputSchema = z.object({
  name: z.string().trim().min(2, 'O nome da loja deve ter pelo menos 2 caracteres').max(120, 'O nome deve ter no máximo 120 caracteres'),
  phone: z.string().trim().min(8, 'Telefone de contato deve ter pelo menos 8 dígitos').max(20, 'Telefone inválido'),
  document: z
    .string()
    .trim()
    .transform(val => val === '' ? null : val)
    .nullable()
    .optional(),
  address: addressSchema.nullable().optional(),
  expectedUpdatedAt: z.string().optional(),
});

export type UpdateStoreInput = z.infer<typeof updateStoreInputSchema>;

export const storeResponseSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  phone: z.string().nullable().optional(),
  document: z.string().nullable().optional(),
  address: addressSchema.nullable().optional(),
  settings: storeSettingsSchema.nullable().optional(),
  status: storeStatusEnum,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type StoreResponse = z.infer<typeof storeResponseSchema>;

import { z } from 'zod';
import { BRAZILIAN_UFS, normalizeBrazilianPhone, normalizeCEP } from './br-validators.js';
import { expectedUpdatedAtSchema, optionalBrazilianDocumentSchema } from './tenant.js';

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
  latitude: z.number().finite().min(-90).max(90).optional(),
  longitude: z.number().finite().min(-180).max(180).optional(),
}).refine(
  (v) => (v.latitude === undefined) === (v.longitude === undefined),
  { message: 'Informe latitude e longitude juntas', path: ['latitude'] },
);

export type StoreAddress = z.infer<typeof addressSchema>;

export const storefrontShowcaseLayoutSchema = z.enum(['auto', 'carousel', 'grid', 'list']);
export type StorefrontShowcaseLayout = z.infer<typeof storefrontShowcaseLayoutSchema>;
export const storefrontPresentationSchema = z.object({
  showCover: z.boolean(),
  showcaseLayout: storefrontShowcaseLayoutSchema,
}).strict();
export type StorefrontPresentation = z.infer<typeof storefrontPresentationSchema>;

/** Only these allowlisted settings may be exposed to a public storefront. */
export function resolveStorefrontPresentation(value: unknown): StorefrontPresentation {
  const parsed = storefrontPresentationSchema.safeParse(value);
  return parsed.success ? parsed.data : { showCover: true, showcaseLayout: 'auto' };
}

export const storeSettingsSchema = z.object({
  currency: z.string().default('BRL'),
  timezone: z.string().default('America/Sao_Paulo'),
  allowDelivery: z.boolean().default(true),
  allowTakeout: z.boolean().default(true),
  allowDineIn: z.boolean().default(false),
  minOrderAmount: z.number().finite().min(0).max(1_000_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-7, 'Use no máximo duas casas decimais').default(0),
  deliveryFeeType: z.enum(['fixed', 'by_neighborhood', 'by_distance']).default('fixed'),
  defaultDeliveryFee: z.number().nonnegative().default(5.0),
  defaultPrepTimeMinutes: z.number().int().min(1).max(1440).default(30),
  storefrontPresentation: storefrontPresentationSchema.optional(),
});

export type StoreSettings = z.infer<typeof storeSettingsSchema>;

export const createStoreSchema = z.object({
  name: z.string().min(2, 'O nome da loja deve ter pelo menos 2 caracteres'),
  slug: z
    .string()
    .min(2, 'O slug da loja deve ter pelo menos 2 caracteres')
    .regex(/^[a-z0-9-]+$/, 'O slug deve conter apenas letras minúsculas, números e traços'),
  publicSlug: z.string().trim().toLowerCase().max(40).optional(),
  phone: z.string().min(8, 'Telefone de contato obrigatório'),
  document: z.string().optional(),
  address: addressSchema.optional(),
  settings: storeSettingsSchema.optional(),
});

export type CreateStoreInput = z.infer<typeof createStoreSchema>;

const optionalAddressText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} deve ter no máximo ${max} caracteres`)
    .nullable()
    .optional()
    .transform((value) => (value === '' ? null : value));

/**
 * Patch de endereço (semântica de JSON Merge Patch, RFC 7396):
 * - chave ausente -> preserva o valor atual da chave;
 * - chave null/'' -> remove a chave;
 * - valor válido  -> substitui a chave.
 * Nenhum valor é inventado pelo servidor (ex.: cidade ou UF padrão).
 */
export const addressPatchSchema = z
  .object({
    street: optionalAddressText(160, 'Logradouro'),
    number: optionalAddressText(20, 'Número'),
    complement: optionalAddressText(120, 'Complemento'),
    neighborhood: optionalAddressText(120, 'Bairro'),
    city: optionalAddressText(120, 'Cidade'),
    state: z
      .string()
      .trim()
      .toUpperCase()
      .nullable()
      .optional()
      .superRefine((value, ctx) => {
        if (value && !(BRAZILIAN_UFS as readonly string[]).includes(value)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'UF inválida' });
        }
      })
      .transform((value) => (value === '' ? null : value)),
    zipCode: z
      .string()
      .trim()
      .nullable()
      .optional()
      .superRefine((value, ctx) => {
        if (value && normalizeCEP(value) === null) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'CEP deve conter 8 dígitos' });
        }
      })
      .transform((value) => {
        if (value === undefined) return undefined;
        if (value === null || value === '') return null;
        return normalizeCEP(value);
      }),
  })
  .strict();

export type StoreAddressPatch = z.infer<typeof addressPatchSchema>;

/**
 * PATCH /stores/:id — atualização parcial estrita.
 * - `phone`: opcional; quando enviado, exige telefone BR com DDD (não pode ser limpo).
 * - `document`: opcional; null/'' limpa; valor exige CPF/CNPJ válido.
 * - `address`: opcional; null limpa o endereço inteiro; objeto aplica merge por chave.
 * - Campos desconhecidos são rejeitados com HTTP 400; settings aceita apenas os campos operacionais abaixo.
 */
export const updateStoreInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'O nome da loja deve ter pelo menos 2 caracteres')
      .max(120, 'O nome deve ter no máximo 120 caracteres')
      .optional(),
    phone: z
      .string()
      .trim()
      .optional()
      .superRefine((value, ctx) => {
        if (value !== undefined && normalizeBrazilianPhone(value) === null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Informe um telefone com DDD (10 ou 11 dígitos)',
          });
        }
      })
      .transform((value) => (value === undefined ? undefined : normalizeBrazilianPhone(value)!)),
    document: optionalBrazilianDocumentSchema,
    address: addressPatchSchema.nullable().optional(),
    settings: z.object({
      minOrderAmount: z.number().finite().min(0).max(1_000_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-7, 'Use no máximo duas casas decimais').optional(),
      defaultPrepTimeMinutes: z.number().int().min(1).max(1440).optional(),
      storefrontPresentation: storefrontPresentationSchema.optional(),
    }).strict().refine((s) => Object.keys(s).length > 0, 'Informe uma configuração').optional(),
    expectedUpdatedAt: expectedUpdatedAtSchema,
  })
  .strict()
  .refine(
    (input) =>
      input.name !== undefined ||
      input.phone !== undefined ||
      input.document !== undefined ||
      input.address !== undefined || input.settings !== undefined,
    { message: 'Informe ao menos um campo para atualizar', path: ['name'] }
  );

export type UpdateStoreInput = z.infer<typeof updateStoreInputSchema>;

export const storeResponseSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  publicSlug: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  document: z.string().nullable().optional(),
  address: addressSchema.nullable().optional(),
  settings: storeSettingsSchema.nullable().optional(),
  status: storeStatusEnum,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type StoreResponse = z.infer<typeof storeResponseSchema>;

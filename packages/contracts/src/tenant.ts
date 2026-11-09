import { z } from 'zod';
import { isValidBrazilianDocument, onlyDigits } from './br-validators.js';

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

/**
 * Timestamp de versão para concorrência otimista. Deve ser repassado exatamente
 * como recebido do servidor (`updated_at`, precisão de microssegundos do PostgreSQL).
 */
export const expectedUpdatedAtSchema = z
  .string({ required_error: 'expectedUpdatedAt é obrigatório para concorrência otimista' })
  .datetime({ offset: true, message: 'expectedUpdatedAt deve ser um timestamp ISO 8601 válido' });

/**
 * Documento (CPF/CNPJ) opcional em atualizações parciais:
 * - ausente  -> preserva o valor atual;
 * - null/''  -> limpa o documento;
 * - string   -> exige CPF ou CNPJ com dígitos verificadores válidos e normaliza para dígitos.
 */
export const optionalBrazilianDocumentSchema = z
  .string()
  .trim()
  .max(32, 'Documento inválido')
  .nullable()
  .optional()
  .superRefine((value, ctx) => {
    if (value && !isValidBrazilianDocument(value)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Informe um CPF ou CNPJ válido' });
    }
  })
  .transform((value) => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    return onlyDigits(value);
  });

/**
 * PATCH /tenants/current — atualização parcial estrita.
 * Campos desconhecidos (ex.: slug, status, id) são rejeitados com HTTP 400.
 */
export const updateTenantInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'O nome da empresa deve ter pelo menos 2 caracteres')
      .max(120, 'O nome deve ter no máximo 120 caracteres')
      .optional(),
    document: optionalBrazilianDocumentSchema,
    expectedUpdatedAt: expectedUpdatedAtSchema,
  })
  .strict()
  .refine((input) => input.name !== undefined || input.document !== undefined, {
    message: 'Informe ao menos um campo para atualizar',
    path: ['name'],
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

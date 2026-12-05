import { z } from 'zod';

const name = z.string().trim().min(2).max(120);
const slug = z.string().min(1).max(120).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const cents = z.number().int().min(0).max(100_000_000);
const position = z.number().int().min(0).max(1_000_000).default(0);
const expectedUpdatedAt = z.string().min(10).max(60).optional();
export const productSalesModeSchema = z.object({ mode: z.enum(['single','options']), priceCents: cents.nullable(), expectedUpdatedAt: z.string().datetime({ offset: true }), expectedVariantUpdatedAt: z.string().datetime({ offset: true }).nullable().optional() }).strict()
  .refine(value => value.mode !== 'single' || value.priceCents !== null, { message: 'Informe o preço único.' });
export const duplicateProductSchema = z.object({ requestId: z.string().uuid() }).strict();
export const categoryInputSchema = z.object({ name, slug, description: z.string().max(1000).nullable().optional(), position, active: z.boolean().default(true), expectedUpdatedAt }).strict();
export const productInputSchema = z.object({ id: z.string().uuid().optional(), name: name.max(120), category_id: z.string().uuid(), description: z.string().max(4000).nullable().optional(), internal_code: z.string().max(100).nullable().optional(), status: z.enum(['draft','active','inactive','archived']).default('draft').refine(s => s === 'draft', { message: 'Novo produto deve ser criado exclusivamente como rascunho (draft). Para ativá-lo, utilize a rota de publicação.' }), position }).strict();
export const updateProductInputSchema = z.object({ name: name.max(120), category_id: z.string().uuid(), description: z.string().max(4000).nullable().optional(), internal_code: z.string().max(100).nullable().optional(), status: z.enum(['draft','active','inactive','archived']).optional(), position: position.optional(), expectedUpdatedAt: z.string().optional() }).strict();
export const publishProductInputSchema = z.object({ expectedUpdatedAt: z.string().optional() }).strict().optional();
const variantFields = { name, sku: z.string().max(100).nullable().optional(), price_cents: cents, active: z.boolean().default(true), position };
export const createVariantInputSchema = z.object({ ...variantFields, id: z.string().uuid().optional() }).strict();
export const variantInputSchema = z.object({ ...variantFields, expectedUpdatedAt }).strict();
export const groupInputSchema = z.object({ name, description: z.string().max(1000).nullable().optional(), min_quantity: z.number().int().min(0), max_quantity: z.number().int().min(1).max(100), free_quantity: z.number().int().min(0), max_per_option: z.number().int().min(1), active: z.boolean().default(true), position, expectedUpdatedAt }).strict().refine(v => v.min_quantity <= v.max_quantity && v.free_quantity <= v.max_quantity && v.max_per_option <= v.max_quantity, { message: 'Limites do grupo são inconsistentes' });
export const optionInputSchema = z.object({ name, description: z.string().max(1000).nullable().optional(), price_cents: cents, max_quantity: z.number().int().min(1).max(100).nullable().optional(), active: z.boolean().default(true), position, expectedUpdatedAt }).strict();
export const storeVariantInputSchema = z.object({ available: z.boolean(), price_override_cents: cents.nullable().optional() }).strict();
export const pricingRequestSchema = z.object({ variantId: z.string().uuid(), selections: z.array(z.object({ optionId: z.string().uuid(), quantity: z.number().int().min(1).max(100) }).strict()).max(100) }).strict().refine(v => new Set(v.selections.map(s => s.optionId)).size === v.selections.length, { message: 'Opções duplicadas' });

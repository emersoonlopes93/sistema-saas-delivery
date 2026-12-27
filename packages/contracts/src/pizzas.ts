import { z } from 'zod';

const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);
export const pizzaPricingPolicySchema = z.enum(['highest', 'proportional']);
export type PizzaPricingPolicy = z.infer<typeof pizzaPricingPolicySchema>;
export const pizzaPartsSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export const pizzaModifierSelectionSchema = z.object({
  optionId: uuid, quantity: z.number().int().min(1).max(100),
}).strict();

/** Each slot is an equal commercial part. Repeated flavors are intentional. */
export const pizzaSelectionSchema = z.object({
  pizzaVersion: z.number().int().min(1).max(2_147_483_647),
  sizeId: uuid,
  parts: pizzaPartsSchema,
  flavorIds: z.array(uuid).min(1).max(4),
  selections: z.array(pizzaModifierSelectionSchema).max(50).default([]),
}).strict().superRefine((value, ctx) => {
  if (value.flavorIds.length !== value.parts) ctx.addIssue({ code: 'custom', path: ['flavorIds'], message: 'Complete todas as partes da pizza' });
  if (new Set(value.selections.map((s) => s.optionId)).size !== value.selections.length) ctx.addIssue({ code: 'custom', path: ['selections'], message: 'Complemento repetido' });
});
export type PizzaSelection = z.infer<typeof pizzaSelectionSchema>;

export const pizzaFlavorInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(2000).nullable().default(null),
  active: z.boolean().default(true),
  expectedUpdatedAt: z.string().datetime({offset:true}).optional(),
}).strict();

export const pizzaSizeInputSchema = z.object({
  id: uuid,
  variantId: uuid,
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).nullable().default(null),
  diameterCm: z.number().int().min(1).max(200).nullable().default(null),
  slices: z.number().int().min(1).max(100).nullable().default(null),
  divisions: z.array(pizzaPartsSchema).min(1).max(4),
  flavors: z.array(z.object({
    flavorId: uuid, priceCents: cents,
    recipeVariantId: uuid.nullable().default(null),
  }).strict()).min(1).max(100),
  // Existing modifier groups belong to this size's explicit catalog product.
  // This supports different group limits/prices by size without a second modifier engine.
  modifierProductId: uuid.nullable().default(null),
  modifierGroupIds: z.array(uuid).max(20).default([]),
}).strict().superRefine((size, ctx) => {
  if (new Set(size.divisions).size !== size.divisions.length) ctx.addIssue({ code: 'custom', path: ['divisions'], message: 'Divisão repetida' });
  if (new Set(size.flavors.map((f) => f.flavorId)).size !== size.flavors.length) ctx.addIssue({ code: 'custom', path: ['flavors'], message: 'Sabor repetido no tamanho' });
  if(new Set(size.modifierGroupIds).size!==size.modifierGroupIds.length||size.modifierProductId&&size.modifierGroupIds.length)ctx.addIssue({code:'custom',path:['modifierGroupIds'],message:'Escolha grupos próprios ou reutilize os de outro produto'});
});

export const pizzaDefinitionSchema = z.object({
  expectedRevision: z.number().int().min(0).max(2_147_483_646),
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().max(4000).nullable().optional(),
  categoryId: uuid.optional(),
  sizes: z.array(pizzaSizeInputSchema).min(1).max(20),
}).strict().superRefine((definition, ctx) => {
  for (const field of ['id', 'variantId'] as const) {
    if (new Set(definition.sizes.map((s) => s[field])).size !== definition.sizes.length) ctx.addIssue({ code: 'custom', path: ['sizes'], message: 'Tamanho ou variação repetido' });
  }
});
export type PizzaDefinitionInput = z.infer<typeof pizzaDefinitionSchema>;
export const pizzaCreateSchema = z.object({
  requestId: uuid.optional(),
  name: z.string().trim().min(2).max(120), categoryId: uuid,
  description: z.string().max(4000).nullable().default(null),
}).strict();
export const pizzaStoreSchema = z.object({
  expectedRevision: z.number().int().min(0).max(2_147_483_646),
  available: z.boolean(), pricingPolicy: pizzaPricingPolicySchema,
  unavailableSizeIds: z.array(uuid).max(20).default([]),
  unavailableFlavorIds: z.array(uuid).max(100).default([]),
  prices: z.array(z.object({ sizeId: uuid, flavorId: uuid, priceCents: cents }).strict()).max(2000).default([]),
}).strict().refine((v) => new Set(v.prices.map((p) => `${p.sizeId}:${p.flavorId}`)).size === v.prices.length, 'Preço de sabor repetido');
export type PizzaStoreInput = z.infer<typeof pizzaStoreSchema>;

export const checkoutPizzaItemSchema = z.object({
  itemKind: z.literal('pizza'), productId: uuid, variantId: uuid,
  quantity: z.number().int().min(1).max(50),
  notes: z.string().trim().max(300).optional(),
  pizza: pizzaSelectionSchema,
}).strict();

export interface PizzaFraction { flavorId: string; numerator: number; denominator: number }
const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b);

export function normalizePizzaFractions(parts: number, flavorIds: readonly string[]): PizzaFraction[] {
  if (![1, 2, 3, 4].includes(parts) || flavorIds.length !== parts || flavorIds.some((id) => !uuid.safeParse(id).success)) throw new Error('invalid_pizza_fractions');
  const counts = new Map<string, number>();
  for (const id of flavorIds) counts.set(id.toLowerCase(), (counts.get(id.toLowerCase()) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([flavorId, count]) => {
    const divisor = gcd(count, parts);
    return { flavorId, numerator: count / divisor, denominator: parts / divisor };
  });
}

/** Integer cents; one half-up rounding after summing the complete rational price. */
export function calculatePizzaBaseCents(policy: PizzaPricingPolicy, parts: number, flavorIds: readonly string[], prices: ReadonlyMap<string, number>): number {
  pizzaPricingPolicySchema.parse(policy);
  normalizePizzaFractions(parts, flavorIds);
  const values = flavorIds.map((id) => {
    const price = prices.get(id.toLowerCase());
    if (!cents.safeParse(price).success) throw new Error('pizza_flavor_price_unavailable');
    return BigInt(price!);
  });
  const result = policy === 'highest'
    ? values.reduce((max, value) => value > max ? value : max, 0n)
    : (values.reduce((sum, value) => sum + value, 0n) * 2n + BigInt(parts)) / (2n * BigInt(parts));
  return Number(result);
}

export interface PizzaSnapshot {
  pizzaVersion: number; pizzaProductId: string; pizzaName: string;
  sizeId: string; sizeName: string; variantId: string; parts: number;
  pricingPolicy: PizzaPricingPolicy;
  flavors: Array<PizzaFraction & { name: string; priceCents: number; recipeVariantId: string | null }>;
  modifiers: Array<{ optionId: string; optionName: string; groupId: string; groupName: string; quantity: number; unitPriceCents: number; chargedCents: number }>;
  baseCents: number; extrasCents: number; unitTotalCents: number;
}

export interface PizzaPublicSize {
  id: string;
  variantId: string;
  name: string;
  description?: string | null;
  diameterCm?: number | null;
  slices?: number | null;
  minPriceCents?: number;
  priceFrom?: boolean;
  divisions: number[];
  flavors: Array<{ id: string; name: string; description: string | null; priceCents: number }>;
  modifierGroups: Array<{
    id: string;
    name: string;
    description?: string | null;
    min: number;
    max: number;
    free: number;
    maxPerOption: number;
    options: Array<{ id: string; name: string; description?: string | null; priceCents: number; max: number | null }>;
  }>;
}

export interface PizzaPublicDetail {
  id: string; name: string; description: string | null; categoryId: string;
  variantId?: string;
  position?: number;
  imageUrl?: string | null;
  version: number; pricingPolicy: PizzaPricingPolicy; minPriceCents: number;
  priceFrom?: boolean;
  sizes: PizzaPublicSize[];
}

export function pizzaCompositionLines(snapshot: PizzaSnapshot): string[] {
  return [snapshot.sizeName, ...snapshot.flavors.map((f) => `${f.numerator}/${f.denominator} ${f.name}`), ...snapshot.modifiers.map((m) => `${m.quantity}x ${m.groupName}: ${m.optionName}`)];
}

/** Historical display never consults the current catalog. Invalid snapshots stay explicit. */
export function pizzaHistoricalDescription(raw: unknown): string {
  const parsed=z.object({sizeName:z.string().min(1),flavors:z.array(z.object({name:z.string().min(1),numerator:z.number().int().min(1).max(4),denominator:z.number().int().min(1).max(4)})).min(1).max(4)}).safeParse(raw);
  if(!parsed.success)return 'Composição de pizza indisponível — verificar pedido';
  return [parsed.data.sizeName,...parsed.data.flavors.map((f)=>`${f.numerator}/${f.denominator} ${f.name}`)].join(' · ');
}

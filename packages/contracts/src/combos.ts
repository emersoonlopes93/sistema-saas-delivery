import { z } from 'zod';
import { pizzaPartsSchema, pizzaSelectionSchema, type PizzaSnapshot } from './pizzas.js';

// MVP-17 — Combos, vitrines e etiquetas. Valores monetários em centavos inteiros.
const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);
const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/);

export const COMBO_PRICING_MODES = ['fixed', 'fixed_plus_surcharges', 'sum_discount_fixed', 'sum_discount_percent'] as const;
export const comboPricingModeSchema = z.enum(COMBO_PRICING_MODES);
export type ComboPricingMode = z.infer<typeof comboPricingModeSchema>;

export const commercialScheduleSchema = z
  .object({
    validFrom: z.string().datetime({ offset: true }).nullable().optional(),
    validUntil: z.string().datetime({ offset: true }).nullable().optional(),
    daysOfWeek: z.array(z.number().int().min(1).max(7)).min(1).max(7).nullable().optional(),
    timeStart: timeOfDay.nullable().optional(),
    timeEnd: timeOfDay.nullable().optional(),
  })
  .strict()
  .refine((v) => (v.timeStart == null) === (v.timeEnd == null), { message: 'Informe início e fim do horário' })
  .refine((v) => !v.timeStart || v.timeStart !== v.timeEnd, { message: 'Horário inicial e final devem ser diferentes' })
  .refine((v) => !v.validFrom || !v.validUntil || new Date(v.validUntil) > new Date(v.validFrom), { message: 'Fim da validade deve ser posterior ao início' })
  .refine((v) => !v.daysOfWeek || new Set(v.daysOfWeek).size === v.daysOfWeek.length, { message: 'Dias duplicados' });
export type CommercialSchedule = z.infer<typeof commercialScheduleSchema>;

export const comboDraftCreateSchema = z
  .object({
    requestId: uuid.optional(),
    name: z.string().trim().min(2).max(120),
    categoryId: uuid,
    description: z.string().max(4000).nullable().optional(),
    basePriceCents: cents,
    pricingMode: comboPricingModeSchema.default('fixed_plus_surcharges'),
    discountValue: cents.default(0),
  })
  .strict()
  .refine((v) => v.pricingMode !== 'sum_discount_percent' || v.discountValue <= 100, { message: 'Desconto percentual deve ser de 0 a 100' });

export const comboItemInputSchema = z
  .object({
    componentProductId: uuid,
    componentVariantId: uuid,
    componentKind: z.enum(['simple', 'pizza']).default('simple'),
    pizzaSizeId: uuid.nullable().optional(),
    pizzaMaxParts: pizzaPartsSchema.nullable().optional(),
    pizzaAllowedFlavorIds: z.array(uuid).max(100).nullable().optional(),
    quantity: z.number().int().min(1).max(30).default(1),
    surchargeCents: cents.default(0),
    maxPicks: z.number().int().min(1).max(30).nullable().optional(),
    isDefault: z.boolean().default(false),
    // Preços dos complementos do componente cobertos pelo combo (limites min/max continuam valendo).
    modifiersIncluded: z.boolean().default(false),
  })
  .strict()
  .superRefine((item, ctx) => {
    if (item.componentKind === 'pizza') {
      if (!item.pizzaSizeId) {
        ctx.addIssue({
          code: 'custom',
          path: ['pizzaSizeId'],
          message: 'Selecione o tamanho da pizza para este item do combo.',
        });
      }
      if (
        item.pizzaAllowedFlavorIds &&
        new Set(item.pizzaAllowedFlavorIds).size !== item.pizzaAllowedFlavorIds.length
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['pizzaAllowedFlavorIds'],
          message: 'Sabores permitidos não podem conter itens duplicados.',
        });
      }
    } else if (item.pizzaSizeId || item.pizzaMaxParts || item.pizzaAllowedFlavorIds?.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['componentKind'],
        message: 'Opções de pizza só são permitidas para componentes do tipo pizza.',
      });
    }
  });

export const comboGroupInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    kind: z.enum(['fixed', 'choice']),
    minQuantity: z.number().int().min(0).max(30).default(0),
    maxQuantity: z.number().int().min(1).max(30).default(1),
    items: z.array(comboItemInputSchema).min(1).max(50),
  })
  .strict()
  .refine((g) => g.minQuantity <= g.maxQuantity, { message: 'Mínimo não pode exceder o máximo do grupo' })
  .refine((g) => g.kind === 'fixed' || g.items.every((i) => i.quantity === 1), { message: 'Itens de escolha devem ter quantidade 1' })
  .refine((g) => new Set(g.items.map((i) => i.componentVariantId)).size === g.items.length, { message: 'Variante repetida no grupo' });

export const comboDefinitionInputSchema = z
  .object({
    expectedRevision: z.number().int().min(1),
    pricingMode: comboPricingModeSchema,
    discountValue: cents,
    groups: z.array(comboGroupInputSchema).min(1).max(20),
  })
  .strict()
  .refine((v) => v.pricingMode !== 'sum_discount_percent' || v.discountValue <= 100, { message: 'Desconto percentual deve ser de 0 a 100' })
  .refine((v) => v.pricingMode !== 'fixed' || v.groups.every((g) => g.items.every((i) => i.surchargeCents === 0)), { message: 'Preço fixo não admite acréscimos por escolha' });
export type ComboDefinitionInput = z.infer<typeof comboDefinitionInputSchema>;

export const comboMetadataUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    categoryId: uuid,
    description: z.string().max(4000).nullable().optional(),
    position: z.number().int().min(0).max(1_000_000).optional(),
    expectedUpdatedAt: z.string().min(10).max(60).optional(),
  })
  .strict();
export type ComboMetadataUpdate = z.infer<typeof comboMetadataUpdateSchema>;

export const comboStoreConfigSchema = z
  .object({
    available: z.boolean(),
    priceOverrideCents: cents.nullable().optional(),
  })
  .strict();
export type ComboStoreConfig = z.infer<typeof comboStoreConfigSchema>;

export const comboPublishSchema = z.object({ expectedRevision: z.number().int().min(1) }).strict();
export const comboStatusSchema = z.object({ status: z.enum(['published', 'paused', 'archived']) }).strict();
export const comboDuplicateSchema = z.object({ name: z.string().trim().min(2).max(120) }).strict();
export const comboBasePriceSchema = z.object({ basePriceCents: cents }).strict();

export const comboPickSchema = z
  .object({
    groupId: uuid,
    itemId: uuid,
    selections: z.array(z.object({ optionId: uuid, quantity: z.number().int().min(1).max(100) }).strict()).max(100).default([]),
    pizza: pizzaSelectionSchema.optional(),
  })
  .strict();
export const comboQuoteRequestSchema = z
  .object({
    comboVersion: z.number().int().min(1),
    picks: z.array(comboPickSchema).max(60).default([]),
  })
  .strict();
export type ComboQuoteRequest = z.infer<typeof comboQuoteRequestSchema>;
export const comboSelectionSchema = z
  .object({
    comboProductId: uuid,
    comboVersion: z.number().int().min(1),
    picks: z.array(comboPickSchema).max(60).default([]),
  })
  .strict();
export type ComboSelection = z.infer<typeof comboSelectionSchema>;

/** Item de checkout/carrinho de combo (aditivo: payloads legados sem `itemKind` continuam válidos). */
export const checkoutComboItemSchema = z
  .object({
    itemKind: z.literal('combo'),
    productId: uuid,
    variantId: uuid,
    quantity: z.number().int().min(1).max(50),
    combo: z.object({ comboVersion: z.number().int().min(1), picks: z.array(comboPickSchema).max(60) }).strict(),
  })
  .strict();

export interface ComboOrderComponentModifierView {
  groupId: string;
  groupName: string;
  optionId: string;
  optionName: string;
  quantity: number;
  unitPriceCents: number;
  chargedCents: number;
}

export interface ComboOrderComponentView {
  groupId: string;
  groupName: string;
  itemId: string;
  componentKind?: 'simple' | 'pizza';
  productId: string;
  productName: string;
  variantId: string;
  variantName: string;
  unitPriceCents: number;
  surchargeCents: number;
  modifiersIncluded: boolean;
  modifiers: ComboOrderComponentModifierView[];
  extrasCents: number;
  waivedCents: number;
  pizza?: PizzaSnapshot | null;
}

export interface ComboCompositionSnapshotView {
  comboVersion: number;
  pricingMode: string;
  savingsCents: number;
  components: ComboOrderComponentView[];
}

export function parseComboCompositionSnapshot(raw: unknown): ComboCompositionSnapshotView | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.components)) return null;
  const comboVersion = Number(obj.comboVersion ?? 0);
  if (!Number.isInteger(comboVersion) || comboVersion < 1) return null;
  const components: ComboOrderComponentView[] = [];
  for (const c of obj.components) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
    const comp = c as Record<string, unknown>;
    const rawMods = Array.isArray(comp.modifiers) ? comp.modifiers : [];
    const modifiers: ComboOrderComponentModifierView[] = [];
    for (const m of rawMods) {
      if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
      const mod = m as Record<string, unknown>;
      modifiers.push({
        groupId: String(mod.groupId ?? ''),
        groupName: String(mod.groupName ?? ''),
        optionId: String(mod.optionId ?? ''),
        optionName: String(mod.optionName ?? ''),
        quantity: Number(mod.quantity ?? 1),
        unitPriceCents: Number(mod.unitPriceCents ?? 0),
        chargedCents: Number(mod.chargedCents ?? 0),
      });
    }
    const rawPizza = comp.pizza && typeof comp.pizza === 'object' && !Array.isArray(comp.pizza)
      ? (comp.pizza as PizzaSnapshot)
      : null;
    components.push({
      groupId: String(comp.groupId ?? ''),
      groupName: String(comp.groupName ?? ''),
      itemId: String(comp.itemId ?? ''),
      ...(comp.componentKind === 'pizza' || rawPizza ? { componentKind: 'pizza' as const } : { componentKind: 'simple' as const }),
      productId: String(comp.productId ?? ''),
      productName: String(comp.productName ?? ''),
      variantId: String(comp.variantId ?? ''),
      variantName: String(comp.variantName ?? ''),
      unitPriceCents: Number(comp.unitPriceCents ?? 0),
      surchargeCents: Number(comp.surchargeCents ?? 0),
      modifiersIncluded: Boolean(comp.modifiersIncluded),
      modifiers,
      extrasCents: Number(comp.extrasCents ?? 0),
      waivedCents: Number(comp.waivedCents ?? 0),
      ...(rawPizza ? { pizza: rawPizza } : {}),
    });
  }
  return {
    comboVersion,
    pricingMode: String(obj.pricingMode ?? ''),
    savingsCents: Number(obj.savingsCents ?? 0),
    components,
  };
}

// -- Etiquetas e vitrines ----------------------------------------------------
export const labelInputSchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    tone: z.enum(['neutral', 'highlight', 'success', 'warning', 'info']).default('neutral'),
    active: z.boolean().default(true),
  })
  .strict();
export const productLabelsInputSchema = z.object({ labelIds: z.array(uuid).max(10) }).strict();

export const SHOWCASE_KINDS = ['manual', 'featured', 'recommended', 'custom', 'best_sellers', 'new_arrivals', 'combos', 'offers'] as const;
export const showcaseKindSchema = z.enum(SHOWCASE_KINDS);
export type ShowcaseKind = z.infer<typeof showcaseKindSchema>;

export const showcaseInputSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    kind: showcaseKindSchema,
    maxItems: z.number().int().min(1).max(50).default(12),
    sortMode: z.enum(['manual', 'name', 'price_asc', 'price_desc']).default('manual'),
    periodDays: z.number().int().min(1).max(365).default(30),
    minEvidence: z.number().int().min(1).max(1000).default(5),
    labelId: uuid.nullable().optional(),
    position: z.number().int().min(0).max(10000).default(0),
    productIds: z.array(uuid).max(50).default([]),
    schedule: commercialScheduleSchema.optional(),
    expectedRevision: z.number().int().min(1).optional(),
  })
  .strict()
  .refine((v) => new Set(v.productIds).size === v.productIds.length, { message: 'Produtos duplicados na vitrine' })
  .refine((v) => !['manual', 'featured', 'recommended', 'custom'].includes(v.kind) || v.productIds.length <= v.maxItems, { message: 'Mais produtos que o máximo da vitrine' });
export type ShowcaseInput = z.infer<typeof showcaseInputSchema>;
export const showcaseStatusSchema = z.object({ status: z.enum(['draft', 'active', 'paused', 'archived']), expectedRevision: z.number().int().min(1).optional() }).strict();
/** Aplicabilidade por loja da vitrine (escopo da unidade ativa). */
export const showcaseStoreApplicabilitySchema = z.object({ applies: z.boolean() }).strict();

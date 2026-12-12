import { z } from "zod";
import { InventoryUnitSchema } from "./inventory.js";

export const AdvancedRecipeComponentSchema = z
  .object({
    ingredientId: z.string().uuid().nullable().optional(),
    preparationId: z.string().uuid().nullable().optional(),
    quantity: z.number().finite().positive().max(1_000_000_000),
    unit: InventoryUnitSchema,
  })
  .strict()
  .refine(
    (c) => Boolean(c.ingredientId) !== Boolean(c.preparationId),
    "Selecione um insumo ou uma receita.",
  );
export const AdvancedRecipeComponentsSchema = z
  .array(AdvancedRecipeComponentSchema)
  .min(1)
  .max(60)
  .superRefine((items, ctx) => {
    const ids = items.map((i) =>
      i.ingredientId ? `i:${i.ingredientId}` : `r:${i.preparationId}`,
    );
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Não repita o mesmo componente.",
      });
  });
export const SavePreparationSchema = z
  .object({
    id: z.string().uuid().optional(),
    expectedVersion: z.number().int().positive().optional(),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).nullable().optional(),
    category: z.string().trim().max(80).nullable().optional(),
    instructions: z.string().trim().max(4000).nullable().optional(),
    yieldQuantity: z.number().finite().positive().max(1_000_000_000),
    yieldUnit: InventoryUnitSchema,
    active: z.boolean().default(true),
    components: AdvancedRecipeComponentsSchema,
  })
  .strict()
  .refine(
    (p) => !p.id || Boolean(p.expectedVersion),
    "Atualize a receita antes de editar.",
  );
export const SaveAdvancedSheetSchema = z
  .object({
    targetType: z.enum(["variant", "modifier_option"]),
    variantId: z.string().uuid().nullable().optional(),
    modifierOptionId: z.string().uuid().nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
    items: AdvancedRecipeComponentsSchema,
  })
  .strict()
  .refine(
    (p) =>
      p.targetType === "variant"
        ? Boolean(p.variantId) && !p.modifierOptionId
        : Boolean(p.modifierOptionId) && !p.variantId,
    "Selecione o destino da ficha.",
  );
export const QuoteRecipeSchema = z
  .object({ components: AdvancedRecipeComponentsSchema })
  .strict();
export type SavePreparationInput = z.infer<typeof SavePreparationSchema>;
export type SaveAdvancedSheetInput = z.infer<typeof SaveAdvancedSheetSchema>;
export type AdvancedRecipeComponent = z.infer<
  typeof AdvancedRecipeComponentSchema
>;
export type RecipeCostQuote = {
  knownCostCents: string;
  totalCostCents: number | null;
  coverage: "complete" | "partial" | "unavailable";
  components: Array<
    AdvancedRecipeComponent & {
      knownCostCents: string;
      totalCostCents: string | null;
      incomplete: boolean;
    }
  >;
};
export type PreparationRecord = {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  instructions: string | null;
  yieldQuantity: number;
  yieldUnit: z.infer<typeof InventoryUnitSchema>;
  active: boolean;
  revision: number;
  components: AdvancedRecipeComponent[];
  cost: RecipeCostQuote;
  usedBy: Array<{ kind: string; id: string; name: string }>;
};

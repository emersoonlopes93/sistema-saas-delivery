import { z } from 'zod';

export const INVENTORY_UNITS = ['g', 'kg', 'ml', 'l', 'unit'] as const;
export type InventoryUnit = (typeof INVENTORY_UNITS)[number];

export const INVENTORY_UNIT_FAMILIES = ['mass', 'volume', 'unit'] as const;
export type InventoryUnitFamily = (typeof INVENTORY_UNIT_FAMILIES)[number];

export const INVENTORY_MOVEMENT_TYPES = [
  'entry',
  'adjustment',
  'loss',
  'manual_out',
  'order_consumption',
  'order_reversal',
] as const;
export type InventoryMovementType = (typeof INVENTORY_MOVEMENT_TYPES)[number];

export const MANUAL_INVENTORY_MOVEMENT_TYPES = [
  'entry',
  'adjustment',
  'loss',
  'manual_out',
] as const;
export type ManualInventoryMovementType = (typeof MANUAL_INVENTORY_MOVEMENT_TYPES)[number];

export const RECIPE_TARGET_TYPES = ['variant', 'modifier_option'] as const;
export type RecipeTargetType = (typeof RECIPE_TARGET_TYPES)[number];

export const InventoryUnitSchema = z.enum(INVENTORY_UNITS);
export const InventoryUnitFamilySchema = z.enum(INVENTORY_UNIT_FAMILIES);
export const InventoryMovementTypeSchema = z.enum(INVENTORY_MOVEMENT_TYPES);
export const ManualInventoryMovementTypeSchema = z.enum(MANUAL_INVENTORY_MOVEMENT_TYPES);
export const RecipeTargetTypeSchema = z.enum(RECIPE_TARGET_TYPES);

const UNIT_FACTOR_MILLI: Record<InventoryUnit, number> = {
  g: 1_000,
  kg: 1_000_000,
  ml: 1_000,
  l: 1_000_000,
  unit: 1_000,
};

const UNIT_FAMILY_MAP: Record<InventoryUnit, InventoryUnitFamily> = {
  g: 'mass',
  kg: 'mass',
  ml: 'volume',
  l: 'volume',
  unit: 'unit',
};

export function getInventoryUnitFamily(unit: InventoryUnit): InventoryUnitFamily {
  return UNIT_FAMILY_MAP[unit];
}

export function getInventoryUnitFactorMilli(unit: InventoryUnit): number {
  return UNIT_FACTOR_MILLI[unit];
}

export function assertCompatibleInventoryUnits(
  unitA: InventoryUnit,
  unitB: InventoryUnit,
): void {
  if (UNIT_FAMILY_MAP[unitA] !== UNIT_FAMILY_MAP[unitB]) {
    throw new Error(
      `Unidades incompatíveis (${unitA} e ${unitB}): não é permitido converter entre massa, volume e unidade.`,
    );
  }
}

export function convertInventoryUnitToMilli(quantity: number, unit: InventoryUnit): number {
  if (!Number.isFinite(quantity)) {
    throw new Error('Quantidade inválida para conversão de estoque.');
  }
  const factor = UNIT_FACTOR_MILLI[unit];
  return Math.round(quantity * factor);
}

export function convertMilliToInventoryUnit(qtyMilli: number, unit: InventoryUnit): number {
  if (!Number.isFinite(qtyMilli)) {
    throw new Error('Saldo inválido para conversão de estoque.');
  }
  const factor = UNIT_FACTOR_MILLI[unit];
  return Number((qtyMilli / factor).toFixed(3));
}

export function convertBetweenInventoryUnits(
  quantity: number,
  fromUnit: InventoryUnit,
  toUnit: InventoryUnit,
): number {
  assertCompatibleInventoryUnits(fromUnit, toUnit);
  const milli = convertInventoryUnitToMilli(quantity, fromUnit);
  return convertMilliToInventoryUnit(milli, toUnit);
}

export function calculateRecipeItemCostCents(
  quantityMilli: number,
  ingredientUnit: InventoryUnit,
  ingredientUnitCostCents: number,
): number {
  if (quantityMilli <= 0 || ingredientUnitCostCents <= 0) {
    return 0;
  }
  const factor = UNIT_FACTOR_MILLI[ingredientUnit];
  return Math.round((quantityMilli * ingredientUnitCostCents) / factor);
}

export const CreateIngredientSchema = z.object({
  name: z.string().trim().min(1, 'Informe o nome do ingrediente').max(120),
  internalCode: z.string().trim().max(40).optional().nullable(),
  unit: InventoryUnitSchema,
  unitCostCents: z.number().int().min(0).max(100_000_000).default(0),
  minQty: z.number().min(0).max(1_000_000).default(0),
  active: z.boolean().default(true),
});
export type CreateIngredientInput = z.infer<typeof CreateIngredientSchema>;

export const UpdateIngredientSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  internalCode: z.string().trim().max(40).optional().nullable(),
  unit: InventoryUnitSchema.optional(),
  unitCostCents: z.number().int().min(0).max(100_000_000).optional(),
  minQty: z.number().min(0).max(1_000_000).optional(),
  active: z.boolean().optional(),
});
export type UpdateIngredientInput = z.infer<typeof UpdateIngredientSchema>;

export const RecordInventoryMovementSchema = z
  .object({
    ingredientId: z.string().uuid(),
    movementType: ManualInventoryMovementTypeSchema,
    quantity: z.number().refine((v) => Number.isFinite(v) && v !== 0, {
      message: 'A quantidade deve ser diferente de zero.',
    }),
    unit: InventoryUnitSchema.optional(),
    reason: z.string().trim().max(240).optional().nullable(),
    unitCostCents: z.number().int().min(0).max(100_000_000).optional().nullable(),
    totalCostCents: z.number().int().min(0).max(1_000_000_000).optional().nullable(),
    minQty: z.number().min(0).max(1_000_000).optional().nullable(),
    idempotencyKey: z.string().uuid().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.movementType === 'entry' && data.quantity <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['quantity'],
        message: 'Entrada de estoque exige quantidade positiva.',
      });
    }
    if ((data.movementType === 'loss' || data.movementType === 'manual_out') && data.quantity <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['quantity'],
        message: 'Informe uma quantidade positiva para registrar perda ou saída.',
      });
    }
    if (
      (data.movementType === 'adjustment' || data.movementType === 'loss') &&
      (!data.reason || data.reason.trim().length < 2)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: 'Informe o motivo para ajustes ou perdas de estoque.',
      });
    }
  });
export type RecordInventoryMovementInput = z.infer<typeof RecordInventoryMovementSchema>;

export const UpdateStoreInventorySettingsSchema = z.object({
  blockOnInsufficientStock: z.boolean(),
});
export type UpdateStoreInventorySettingsInput = z.infer<typeof UpdateStoreInventorySettingsSchema>;

export const UpdateStoreIngredientMinQtySchema = z.object({
  minQty: z.number().min(0).max(1_000_000),
});
export type UpdateStoreIngredientMinQtyInput = z.infer<typeof UpdateStoreIngredientMinQtySchema>;

export const RecipeItemInputSchema = z.object({
  ingredientId: z.string().uuid(),
  quantity: z.number().positive('A quantidade do ingrediente deve ser maior que zero.').max(1_000_000),
  unit: InventoryUnitSchema,
});
export type RecipeItemInput = z.infer<typeof RecipeItemInputSchema>;

export const UpsertRecipeSchema = z
  .object({
    targetType: RecipeTargetTypeSchema,
    variantId: z.string().uuid().optional().nullable(),
    modifierOptionId: z.string().uuid().optional().nullable(),
    notes: z.string().trim().max(300).optional().nullable(),
    items: z
      .array(RecipeItemInputSchema)
      .min(1, 'Adicione pelo menos um ingrediente na ficha técnica.')
      .max(60),
  })
  .superRefine((data, ctx) => {
    if (data.targetType === 'variant' && !data.variantId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['variantId'],
        message: 'Selecione a variação do produto.',
      });
    }
    if (data.targetType === 'modifier_option' && !data.modifierOptionId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['modifierOptionId'],
        message: 'Selecione a opção de adicional.',
      });
    }
    const seen = new Set<string>();
    for (const item of data.items) {
      if (seen.has(item.ingredientId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['items'],
          message: 'Não repita o mesmo ingrediente na mesma ficha técnica.',
        });
        break;
      }
      seen.add(item.ingredientId);
    }
  });
export type UpsertRecipeInput = z.infer<typeof UpsertRecipeSchema>;

export const ListInventoryMovementsQuerySchema = z.object({
  ingredientId: z.string().uuid().optional(),
  movementType: InventoryMovementTypeSchema.optional(),
  orderId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListInventoryMovementsQuery = z.infer<typeof ListInventoryMovementsQuerySchema>;

export const ListIngredientsQuerySchema = z.object({
  search: z.string().trim().max(80).optional(),
  activeOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
});
export type ListIngredientsQuery = z.infer<typeof ListIngredientsQuerySchema>;


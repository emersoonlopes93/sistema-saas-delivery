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
  'opening',
  'physical_count',
  'valuation_correction',
  'production_consumption',
  'production_output',
  'production_correction',
  'purchase_entry',
  'purchase_correction',
] as const;
export type InventoryMovementType = (typeof INVENTORY_MOVEMENT_TYPES)[number];

export const INVENTORY_COST_STATUSES = ['known', 'partial', 'unknown', 'not_applicable'] as const;
export type InventoryCostStatus = (typeof INVENTORY_COST_STATUSES)[number];

export const INVENTORY_PRESENTATION_KINDS = [
  'box',
  'package',
  'sack',
  'bucket',
  'bale',
  'bottle',
  'can',
  'jar',
  'other',
] as const;
export type InventoryPresentationKind = (typeof INVENTORY_PRESENTATION_KINDS)[number];

export const INVENTORY_COUNT_STATUSES = ['open', 'closed', 'canceled'] as const;
export type InventoryCountStatus = (typeof INVENTORY_COUNT_STATUSES)[number];

export const MAX_INVENTORY_QTY_MILLI = 1_000_000_000_000_000;
export const MAX_INVENTORY_COST_CENTS = 10_000_000_000_000;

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
  const raw = quantity * factor;
  const rounded = Math.round(raw);
  if (Math.abs(raw - rounded) > 1e-6) {
    throw new Error('A quantidade informada excede a precisão máxima de milésimos da unidade.');
  }
  if (Math.abs(rounded) > MAX_INVENTORY_QTY_MILLI) {
    throw new Error('A quantidade informada excede o limite representável.');
  }
  return rounded;
}

export function convertInventoryAmountExactMilli(amount: number, unit: InventoryUnit): number {
  const milli = convertInventoryUnitToMilli(amount, unit);
  if (milli <= 0) {
    throw new Error('A quantidade deve ser maior que zero após conversão.');
  }
  return milli;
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

export const PresentationInputSchema = z
  .object({
    name: z.string().trim().min(1, 'Informe o nome da apresentação').max(80),
    kind: z.enum(INVENTORY_PRESENTATION_KINDS).default('other'),
    contentAmount: z.number().finite().positive('A quantidade contida deve ser maior que zero.'),
    contentUnit: InventoryUnitSchema,
    packCount: z.number().finite().positive('A quantidade de embalagens internas deve ser maior que zero.').max(100_000).optional().nullable(),
    packUnitAmount: z.number().finite().positive('O conteúdo de cada embalagem interna deve ser maior que zero.').max(1_000_000).optional().nullable(),
    packUnit: InventoryUnitSchema.optional().nullable(),
  })
  .superRefine((data, ctx) => {
    const hasPackFields = data.packCount != null || data.packUnitAmount != null || data.packUnit != null;
    if (!hasPackFields) return;
    if (data.packCount == null || data.packUnitAmount == null || data.packUnit == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['packCount'],
        message: 'Informe quantidade de pacotes, conteúdo por pacote e unidade em conjunto.',
      });
      return;
    }
    if (UNIT_FAMILY_MAP[data.packUnit] !== UNIT_FAMILY_MAP[data.contentUnit]) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['packUnit'],
        message: 'A unidade do pacote interno deve pertencer à mesma família da apresentação.',
      });
      return;
    }
    const contentMilli = convertInventoryAmountExactMilli(data.contentAmount, data.contentUnit);
    const packMilli = Math.round(data.packCount * data.packUnitAmount * UNIT_FACTOR_MILLI[data.packUnit]);
    if (Math.abs(packMilli - contentMilli) > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['contentAmount'],
        message: 'O conteúdo total da apresentação deve equivaler exatamente ao produto das embalagens internas.',
      });
    }
  });
export type PresentationInput = z.infer<typeof PresentationInputSchema>;

export const UpsertPresentationSchema = PresentationInputSchema;
export type UpsertPresentationInput = z.infer<typeof UpsertPresentationSchema>;

export const OpeningStockPayloadSchema = z
  .object({
    quantity: z.number().finite().min(0, 'A quantidade inicial não pode ser negativa.').max(1_000_000_000),
    unit: InventoryUnitSchema.optional(),
    presentationId: z.string().uuid().optional().nullable(),
    presentationIndex: z.number().int().min(0).max(19).optional().nullable(),
    presentationQty: z.number().finite().positive().optional().nullable(),
    costKnown: z.boolean(),
    totalCostCents: z.number().int().min(0).max(MAX_INVENTORY_COST_CENTS).optional().nullable(),
    notes: z.string().trim().max(300).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.costKnown && data.quantity > 0 && (data.totalCostCents === null || data.totalCostCents === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['totalCostCents'],
        message: 'Informe o valor total inicial quando o custo for conhecido.',
      });
    }
    if (!data.costKnown && data.totalCostCents !== null && data.totalCostCents !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['totalCostCents'],
        message: 'Não informe valor quando o custo inicial for desconhecido.',
      });
    }
    if (data.quantity === 0 && data.totalCostCents != null && data.totalCostCents !== 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['totalCostCents'],
        message: 'Saldo inicial zero não pode ter custo diferente de zero.',
      });
    }
  });
export type OpeningStockPayload = z.infer<typeof OpeningStockPayloadSchema>;

export const OpenInventoryStockSchema = z
  .object({
    quantity: z.number().finite().min(0, 'A quantidade inicial não pode ser negativa.').max(1_000_000_000),
    unit: InventoryUnitSchema.optional(),
    presentationId: z.string().uuid().optional().nullable(),
    presentationQty: z.number().finite().positive().optional().nullable(),
    costKnown: z.boolean(),
    totalCostCents: z.number().int().min(0).max(MAX_INVENTORY_COST_CENTS).optional().nullable(),
    minQty: z.number().finite().min(0).max(1_000_000_000).optional().nullable(),
    notes: z.string().trim().max(300).optional().nullable(),
    idempotencyKey: z.string().uuid(),
  })
  .superRefine((data, ctx) => {
    if (data.costKnown && data.quantity > 0 && (data.totalCostCents === null || data.totalCostCents === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['totalCostCents'],
        message: 'Informe o valor total inicial quando o custo for conhecido.',
      });
    }
    if (!data.costKnown && data.totalCostCents !== null && data.totalCostCents !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['totalCostCents'],
        message: 'Não informe valor quando o custo inicial for desconhecido.',
      });
    }
    if ((data.presentationId && !data.presentationQty) || (!data.presentationId && data.presentationQty)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['presentationQty'],
        message: 'Informe a apresentação e a quantidade de embalagens em conjunto.',
      });
    }
  });
export type OpenInventoryStockInput = z.infer<typeof OpenInventoryStockSchema>;

export const CreateIngredientSchema = z.object({
  name: z.string().trim().min(1, 'Informe o nome do ingrediente').max(120),
  internalCode: z.string().trim().max(40).optional().nullable(),
  unit: InventoryUnitSchema,
  unitCostCents: z.number().int().min(0).max(100_000_000).optional(),
  minQty: z.number().finite().min(0).max(1_000_000_000).default(0),
  active: z.boolean().default(true),
  presentations: z.array(PresentationInputSchema).max(20).optional().default([]),
  opening: OpeningStockPayloadSchema.optional().nullable(),
  idempotencyKey: z.string().uuid().optional(),
});
export type CreateIngredientInput = z.infer<typeof CreateIngredientSchema>;

export const UpdateIngredientSchema = z.object({
  itemKind: z.enum(['raw', 'packaging']).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  internalCode: z.string().trim().max(40).optional().nullable(),
  unit: InventoryUnitSchema.optional(),
  minQty: z.number().finite().min(0).max(1_000_000_000).optional(),
  active: z.boolean().optional(),
});
export type UpdateIngredientInput = z.infer<typeof UpdateIngredientSchema>;

export const CorrectInventoryValuationSchema = z.object({
  totalValueCents: z.number().int().min(0).max(MAX_INVENTORY_COST_CENTS),
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(3, 'Informe o motivo da valorização.').max(240),
  idempotencyKey: z.string().uuid(),
});
export type CorrectInventoryValuationInput = z.infer<typeof CorrectInventoryValuationSchema>;

export const CreateInventoryCountSessionSchema = z.object({
  ingredientIds: z.array(z.string().uuid()).min(1, 'Selecione pelo menos um insumo.').max(500),
  name: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
  idempotencyKey: z.string().uuid(),
});
export type CreateInventoryCountSessionInput = z.infer<typeof CreateInventoryCountSessionSchema>;

export const RecordInventoryCountItemSchema = z.object({
  countedQuantity: z.number().finite().min(0, 'A contagem física não pode ser negativa.').max(1_000_000_000).nullable(),
  unit: InventoryUnitSchema.optional(),
  reason: z.string().trim().max(240).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});
export type RecordInventoryCountItemInput = z.infer<typeof RecordInventoryCountItemSchema>;

export const CloseInventoryCountSessionSchema = z.object({
  idempotencyKey: z.string().uuid(),
});
export type CloseInventoryCountSessionInput = z.infer<typeof CloseInventoryCountSessionSchema>;

export const CancelInventoryCountSessionSchema = z.object({
  reason: z.string().trim().max(240).optional().nullable(),
});
export type CancelInventoryCountSessionInput = z.infer<typeof CancelInventoryCountSessionSchema>;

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

export const UpdateStoreIngredientThresholdsSchema = z
  .object({
    minQty: z.number().finite().min(0, 'O estoque mínimo não pode ser negativo.').max(1_000_000_000),
    desiredQty: z
      .number()
      .finite()
      .positive('O estoque desejado deve ser maior que zero.')
      .max(1_000_000_000)
      .optional()
      .nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.desiredQty !== null && data.desiredQty !== undefined && data.desiredQty <= data.minQty) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['desiredQty'],
        message: 'O estoque desejado deve ser maior que o estoque mínimo.',
      });
    }
  });
export type UpdateStoreIngredientThresholdsInput = z.infer<typeof UpdateStoreIngredientThresholdsSchema>;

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


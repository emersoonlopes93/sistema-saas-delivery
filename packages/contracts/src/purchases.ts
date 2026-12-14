import { z } from 'zod';
import {
  FINANCE_PAYMENT_METHODS,
  type FinancePaymentMethod,
} from './finance.js';
import {
  INVENTORY_UNITS,
  InventoryUnitSchema,
  MAX_INVENTORY_COST_CENTS,
  type InventoryUnit,
  getInventoryUnitFactorMilli,
} from './inventory.js';

export const PURCHASE_STATUSES = ['draft', 'confirmed', 'corrected', 'canceled'] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];

export const PURCHASE_FINANCIAL_MODES = [
  'inventory_only',
  'payable_open',
  'payable_paid',
] as const;
export type PurchaseFinancialMode = (typeof PURCHASE_FINANCIAL_MODES)[number];

export const PURCHASE_PRICING_MODES = ['unit_price', 'line_total'] as const;
export type PurchasePricingMode = (typeof PURCHASE_PRICING_MODES)[number];

const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Informe uma data válida no formato YYYY-MM-DD.');

export const CreateSupplierSchema = z.object({
  tradeName: z.string().trim().min(1, 'Informe o nome comercial do fornecedor.').max(140),
  legalName: z.string().trim().max(180).optional().nullable(),
  taxId: z.string().trim().max(32).optional().nullable(),
  category: z.string().trim().max(80).optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  whatsapp: z.string().trim().max(40).optional().nullable(),
  email: z
    .string()
    .trim()
    .email('Informe um e-mail válido.')
    .max(160)
    .or(z.literal(''))
    .optional()
    .nullable()
    .transform((v) => (v === '' ? null : v)),
  address: z.string().trim().max(260).optional().nullable(),
  leadTimeDays: z.coerce.number().int().min(0).max(365).optional().nullable(),
  paymentTerms: z.string().trim().max(160).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  active: z.boolean().optional().default(true),
});
export type CreateSupplierInput = z.infer<typeof CreateSupplierSchema>;

export const UpdateSupplierSchema = CreateSupplierSchema.partial();
export type UpdateSupplierInput = z.infer<typeof UpdateSupplierSchema>;

export const ListSuppliersQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  category: z.string().trim().max(80).optional(),
  activeOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
});
export type ListSuppliersQuery = z.infer<typeof ListSuppliersQuerySchema>;

export const PurchaseItemInputSchema = z
  .object({
    ingredientId: z.string().uuid('Selecione um insumo válido.'),
    presentationId: z.string().uuid().optional().nullable(),
    quantity: z.number().finite().positive('A quantidade comprada deve ser maior que zero.').max(1_000_000_000),
    unit: InventoryUnitSchema.optional(),
    pricingMode: z.enum(PURCHASE_PRICING_MODES).default('line_total'),
    unitPriceCents: z.number().finite().min(0).max(MAX_INVENTORY_COST_CENTS).optional().nullable(),
    totalCents: z.number().int().min(0).max(MAX_INVENTORY_COST_CENTS).optional().nullable(),
    itemDiscountCents: z.number().int().min(0).max(MAX_INVENTORY_COST_CENTS).optional().default(0),
  })
  .superRefine((item, ctx) => {
    if (item.pricingMode === 'unit_price') {
      if (item.unitPriceCents === null || item.unitPriceCents === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['unitPriceCents'],
          message: 'Informe o preço unitário do item.',
        });
      }
      const gross = Math.round((item.unitPriceCents ?? 0) * item.quantity);
      if ((item.itemDiscountCents ?? 0) > gross) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['itemDiscountCents'],
          message: 'O desconto do item não pode superar seu valor bruto.',
        });
      }
    } else {
      if (item.totalCents === null || item.totalCents === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['totalCents'],
          message: 'Informe o valor total do item.',
        });
      }
      if ((item.itemDiscountCents ?? 0) > (item.totalCents ?? 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['itemDiscountCents'],
          message: 'O desconto do item não pode superar seu valor bruto.',
        });
      }
    }
  });
export type PurchaseItemInput = z.infer<typeof PurchaseItemInputSchema>;

export const SavePurchaseDraftSchema = z
  .object({
    purchaseId: z.string().uuid().optional().nullable(),
    expectedRevision: z.number().int().min(1).optional().nullable(),
    supplierId: z.string().uuid().optional().nullable(),
    supplierName: z.string().trim().max(140).optional().nullable(),
    purchaseDate: IsoDateSchema,
    documentRef: z.string().trim().max(80).optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
    generalDiscountCents: z.number().int().min(0).max(MAX_INVENTORY_COST_CENTS).optional().default(0),
    freightCents: z.number().int().min(0).max(MAX_INVENTORY_COST_CENTS).optional().default(0),
    otherExpensesCents: z.number().int().min(0).max(MAX_INVENTORY_COST_CENTS).optional().default(0),
    financialMode: z.enum(PURCHASE_FINANCIAL_MODES).optional().default('inventory_only'),
    dueDate: IsoDateSchema.optional().nullable(),
    paymentMethod: z.enum(FINANCE_PAYMENT_METHODS).optional().nullable(),
    paymentProofRef: z.string().trim().max(120).optional().nullable(),
    items: z
      .array(PurchaseItemInputSchema)
      .min(1, 'Adicione pelo menos um item à compra.')
      .max(200),
  })
  .superRefine((data, ctx) => {
    const netItemsTotal = data.items.reduce((acc, item) => {
      const gross =
        item.pricingMode === 'unit_price'
          ? Math.round((item.unitPriceCents ?? 0) * item.quantity)
          : (item.totalCents ?? 0);
      return acc + Math.max(0, gross - (item.itemDiscountCents ?? 0));
    }, 0);
    if ((data.generalDiscountCents ?? 0) > netItemsTotal) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['generalDiscountCents'],
        message: 'O desconto geral não pode superar o líquido dos itens.',
      });
    }
    const finalTotal =
      netItemsTotal -
      (data.generalDiscountCents ?? 0) +
      (data.freightCents ?? 0) +
      (data.otherExpensesCents ?? 0);
    if (data.financialMode !== 'inventory_only' && finalTotal <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['financialMode'],
        message: 'Compras com valor total zero devem ser registradas apenas no estoque.',
      });
    }
    if (data.financialMode === 'payable_open' && !data.dueDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dueDate'],
        message: 'Informe a data de vencimento para conta a pagar.',
      });
    }
    if (data.financialMode === 'payable_paid' && !data.paymentMethod) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['paymentMethod'],
        message: 'Informe a forma de pagamento para compra já quitada.',
      });
    }
  });
export type SavePurchaseDraftInput = z.infer<typeof SavePurchaseDraftSchema>;

export const ConfirmPurchaseSchema = z.object({
  idempotencyKey: z.string().uuid(),
  expectedRevision: z.number().int().min(1).optional().nullable(),
  payload: SavePurchaseDraftSchema.optional().nullable(),
});
export type ConfirmPurchaseInput = z.infer<typeof ConfirmPurchaseSchema>;

export const CancelPurchaseDraftSchema = z.object({
  reason: z.string().trim().max(240).optional().nullable(),
});
export type CancelPurchaseDraftInput = z.infer<typeof CancelPurchaseDraftSchema>;

export const CorrectPurchaseSchema = z.object({
  reason: z.string().trim().min(3, 'Informe o motivo da correção.').max(240),
  idempotencyKey: z.string().uuid(),
});
export type CorrectPurchaseInput = z.infer<typeof CorrectPurchaseSchema>;

export const ListPurchasesQuerySchema = z.object({
  status: z.enum(PURCHASE_STATUSES).optional(),
  supplierId: z.string().uuid().optional(),
  ingredientId: z.string().uuid().optional(),
  startDate: IsoDateSchema.optional(),
  endDate: IsoDateSchema.optional(),
  search: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListPurchasesQuery = z.infer<typeof ListPurchasesQuerySchema>;

export const PriceHistoryQuerySchema = z.object({
  ingredientId: z.string().uuid().optional(),
  supplierId: z.string().uuid().optional(),
  presentationId: z.string().uuid().optional(),
  startDate: IsoDateSchema.optional(),
  endDate: IsoDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(60),
});
export type PriceHistoryQuery = z.infer<typeof PriceHistoryQuerySchema>;

/**
 * Deterministic largest-remainder allocator matching PostgreSQL `inventory_allocate_amount`.
 * Equal weights apply when all weights are <= 0 (e.g. zero-subtotal purchase with freight).
 */
export function allocatePurchaseAmounts(weights: number[], totalAmount: number): number[] {
  const n = weights.length;
  if (n === 0) return [];
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    return new Array<number>(n).fill(0);
  }
  const amount = Math.trunc(totalAmount);
  const totalWeight = weights.reduce((acc, w) => acc + (w > 0 ? w : 0), 0);
  const result = new Array<number>(n).fill(0);
  const remainders = new Array<number>(n).fill(-1);
  let assigned = 0;

  if (totalWeight <= 0) {
    for (let i = 0; i < n; i += 1) {
      const exact = amount / n;
      const floored = Math.floor(exact);
      result[i] = floored;
      remainders[i] = exact - floored;
      assigned += floored;
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      const rawWeight = weights[i] ?? 0;
      const w = rawWeight > 0 ? rawWeight : 0;
      if (w > 0) {
        const exact = (amount * w) / totalWeight;
        const floored = Math.floor(exact);
        result[i] = floored;
        remainders[i] = exact - floored;
        assigned += floored;
      }
    }
  }

  const remaining = Math.max(0, amount - assigned);
  for (let k = 0; k < remaining; k += 1) {
    let bestIdx = -1;
    let bestRem = -2;
    for (let i = 0; i < n; i += 1) {
      const remVal = remainders[i] ?? -2;
      if (remVal > bestRem) {
        bestRem = remVal;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    result[bestIdx] = (result[bestIdx] ?? 0) + 1;
    remainders[bestIdx] = -2;
  }

  return result;
}

export interface PurchaseLineCostBreakdownInput {
  quantity: number;
  baseQtyMilli: number;
  referenceUnit: InventoryUnit;
  pricingMode: PurchasePricingMode;
  unitPriceCents?: number | null;
  totalCents?: number | null;
  itemDiscountCents?: number;
}

export interface PurchaseCostBreakdownResult {
  itemsSubtotalCents: number;
  itemDiscountsCents: number;
  netItemsTotalCents: number;
  generalDiscountCents: number;
  freightCents: number;
  otherExpensesCents: number;
  totalCostCents: number;
  lines: Array<{
    grossLineCents: number;
    itemDiscountCents: number;
    netSupplierCents: number;
    allocatedGeneralDiscountCents: number;
    allocatedFreightCents: number;
    allocatedOtherExpensesCents: number;
    allocatedTotalCostCents: number;
    effectiveUnitCostCents: number;
    effectiveInputUnitCostCents: number;
  }>;
}

export function calculatePurchaseCostBreakdown(params: {
  items: PurchaseLineCostBreakdownInput[];
  generalDiscountCents?: number;
  freightCents?: number;
  otherExpensesCents?: number;
}): PurchaseCostBreakdownResult {
  const generalDiscountCents = Math.max(0, Math.trunc(params.generalDiscountCents ?? 0));
  const freightCents = Math.max(0, Math.trunc(params.freightCents ?? 0));
  const otherExpensesCents = Math.max(0, Math.trunc(params.otherExpensesCents ?? 0));

  const grosses = params.items.map((it) =>
    it.pricingMode === 'unit_price'
      ? Math.round((it.unitPriceCents ?? 0) * it.quantity)
      : Math.max(0, Math.trunc(it.totalCents ?? 0)),
  );
  const itemDiscounts = params.items.map((it) => Math.max(0, Math.trunc(it.itemDiscountCents ?? 0)));
  const netSuppliers = grosses.map((g, idx) => Math.max(0, g - (itemDiscounts[idx] ?? 0)));

  const itemsSubtotalCents = grosses.reduce((a, b) => a + b, 0);
  const itemDiscountsCents = itemDiscounts.reduce((a, b) => a + b, 0);
  const netItemsTotalCents = netSuppliers.reduce((a, b) => a + b, 0);

  const allocGeneralDiscounts = allocatePurchaseAmounts(netSuppliers, generalDiscountCents);
  const allocFreights = allocatePurchaseAmounts(netSuppliers, freightCents);
  const allocOthers = allocatePurchaseAmounts(netSuppliers, otherExpensesCents);

  const lines = params.items.map((it, idx) => {
    const grossLineCents = grosses[idx] ?? 0;
    const itemDiscountCents = itemDiscounts[idx] ?? 0;
    const netSupplierCents = netSuppliers[idx] ?? 0;
    const allocatedGeneralDiscountCents = allocGeneralDiscounts[idx] ?? 0;
    const allocatedFreightCents = allocFreights[idx] ?? 0;
    const allocatedOtherExpensesCents = allocOthers[idx] ?? 0;
    const allocatedTotalCostCents =
      netSupplierCents -
      allocatedGeneralDiscountCents +
      allocatedFreightCents +
      allocatedOtherExpensesCents;
    const refFactorMilli = getInventoryUnitFactorMilli(it.referenceUnit);
    const effectiveUnitCostCents =
      it.baseQtyMilli > 0
        ? Number(((allocatedTotalCostCents * refFactorMilli) / it.baseQtyMilli).toFixed(6))
        : 0;
    const effectiveInputUnitCostCents =
      it.quantity > 0 ? Number((allocatedTotalCostCents / it.quantity).toFixed(6)) : 0;

    return {
      grossLineCents,
      itemDiscountCents,
      netSupplierCents,
      allocatedGeneralDiscountCents,
      allocatedFreightCents,
      allocatedOtherExpensesCents,
      allocatedTotalCostCents,
      effectiveUnitCostCents,
      effectiveInputUnitCostCents,
    };
  });

  const totalCostCents =
    netItemsTotalCents - generalDiscountCents + freightCents + otherExpensesCents;

  return {
    itemsSubtotalCents,
    itemDiscountsCents,
    netItemsTotalCents,
    generalDiscountCents,
    freightCents,
    otherExpensesCents,
    totalCostCents,
    lines,
  };
}

export interface SupplierSummary {
  id: string;
  tenantId: string;
  tradeName: string;
  legalName: string | null;
  taxId: string | null;
  category: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  address: string | null;
  leadTimeDays: number | null;
  paymentTerms: string | null;
  notes: string | null;
  active: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  storePurchaseCount?: number;
  storeLastPurchaseAt?: string | null;
  storeTotalSpentCents?: number;
}

export interface PurchaseItemDto {
  id: string;
  ingredientId: string;
  ingredientName: string;
  referenceUnit: InventoryUnit;
  presentationId: string | null;
  presentationSnapshot: Record<string, unknown> | null;
  inputQuantity: number;
  inputUnit: InventoryUnit;
  baseQtyMilli: number;
  pricingMode: PurchasePricingMode;
  enteredUnitPriceCents: number;
  grossLineCents: number;
  itemDiscountCents: number;
  netSupplierCents: number;
  allocatedGeneralDiscountCents: number;
  allocatedFreightCents: number;
  allocatedOtherExpensesCents: number;
  allocatedTotalCostCents: number;
  effectiveUnitCostCents: number;
  effectivePresentationCostCents: number | null;
  movementId: string | null;
  negativeAbsorbedQtyMilli: number;
  negativeAbsorbedValueCents: number;
  landedKnownQtyMilli: number;
  landedKnownValueCents: number;
}

export interface PurchaseDto {
  id: string;
  tenantId: string;
  storeId: string;
  supplierId: string | null;
  supplierName: string | null;
  supplierTaxId: string | null;
  supplierSnapshot: Record<string, unknown> | null;
  purchaseDate: string;
  documentRef: string | null;
  status: PurchaseStatus;
  revision: number;
  itemsSubtotalCents: number;
  itemDiscountsCents: number;
  generalDiscountCents: number;
  freightCents: number;
  otherExpensesCents: number;
  totalCostCents: number;
  notes: string | null;
  financialMode: PurchaseFinancialMode;
  payableId: string | null;
  payableStatus?: string | null;
  payablePaidCents?: number | null;
  dueDate: string | null;
  paymentMethod: FinancePaymentMethod | null;
  paymentProofRef: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  canceledAt: string | null;
  cancelReason: string | null;
  correctedAt: string | null;
  correctionReason: string | null;
  createdAt: string;
  updatedAt: string;
  items: PurchaseItemDto[];
}

export interface ReplenishmentItemDto {
  ingredientId: string;
  ingredientName: string;
  internalCode: string | null;
  itemKind: 'raw' | 'packaging' | 'prepared';
  referenceUnit: InventoryUnit;
  currentQtyMilli: number;
  currentQty: number;
  minQtyMilli: number;
  minQty: number;
  desiredQtyMilli: number | null;
  desiredQty: number | null;
  targetQtyMilli: number;
  targetQty: number;
  suggestedQtyMilli: number;
  suggestedQty: number;
  suggestionBasis: 'desired_stock' | 'estimated_double_min' | 'zero_without_target';
  isEstimatedSuggestion: boolean;
  needsAction: boolean;
  stockState: 'normal' | 'low' | 'zero' | 'negative';
  draftPurchaseQtyMilli: number;
  draftPurchaseCount: number;
  preferredPresentation: {
    id: string;
    name: string;
    kind: string;
    contentAmount: number;
    contentUnit: InventoryUnit;
    baseQtyMilli: number;
    recommendedPacks: number | null;
    recommendedPackBaseQtyMilli: number | null;
  } | null;
  presentations: Array<{
    id: string;
    name: string;
    kind: string;
    contentAmount: number;
    contentUnit: InventoryUnit;
    baseQtyMilli: number;
    active: boolean;
  }>;
  lastAcquisitionUnitCostCents: number | null;
  lastAcquisitionDate: string | null;
  habitualSupplierId: string | null;
  habitualSupplierName: string | null;
  estimatedReplenishmentCostCents: number | null;
  estimatedPackCostCents: number | null;
  costUnknown: boolean;
  actionType: 'purchase' | 'production';
  preparationId: string | null;
}

export const REPLENISHMENT_UNITS = INVENTORY_UNITS;

import { z } from 'zod';

/** Safe projection: never includes payloads, hashes, preview tokens or bank credentials. */
export interface MarketplaceStatementDetail {
  statement: { id: string; provider: string; statement_ref: string; document_revision: number;
    period_start: string | null; period_end: string | null; status: string };
  counts: { documentRows: number | null; distinctOrders: number; matchedOrders: number;
    unmatchedOrders: number; reviewEntries: number; effectiveEvents: number; historicalEntries: number };
  totals: Record<string, number>;
  receipts: { demonstratedCents: number | null; processedCents: number | null; confirmedCents: number | null };
  entries: Array<{ id: string; external_order_id: string; order_id: string | null; order_number: number | null;
    component_type: string; amount_cents: number; entry_revision: number; document_revision: number;
    is_effective: boolean; review_status: string; included_in_totals: boolean; source: string;
    entry_trust_level: string; financial_reconciliation_status: string | null; decision: string | null;
    recovery_state: string | null; recovery_attempts: number | null }>;
  total: number; limit: number; offset: number; bankEvidenceRequired: boolean;
}

export const FINANCE_PERIOD_PRESETS = [
  'today',
  '7d',
  '30d',
  'current_month',
  'previous_month',
  'custom',
] as const;

export const financePeriodPresetSchema = z.enum(FINANCE_PERIOD_PRESETS);
export type FinancePeriodPreset = z.infer<typeof financePeriodPresetSchema>;

export const FINANCE_CATEGORY_KINDS = ['expense', 'revenue'] as const;
export const financeCategoryKindSchema = z.enum(FINANCE_CATEGORY_KINDS);
export type FinanceCategoryKind = z.infer<typeof financeCategoryKindSchema>;

export const FINANCE_DRE_GROUPS = [
  'operating_expense',
  'deduction',
  'other_revenue',
  'inventory_purchase',
  'non_operating',
] as const;
export const financeDreGroupSchema = z.enum(FINANCE_DRE_GROUPS);
export type FinanceDreGroup = z.infer<typeof financeDreGroupSchema>;

export const FINANCE_PAYMENT_METHODS = [
  'cash',
  'pix',
  'card',
  'bank_transfer',
  'boleto',
  'other',
] as const;
export const financePaymentMethodSchema = z.enum(FINANCE_PAYMENT_METHODS);
export type FinancePaymentMethod = z.infer<typeof financePaymentMethodSchema>;

export const PAYABLE_STATUSES = [
  'open',
  'partially_paid',
  'paid',
  'canceled',
] as const;
export const payableStatusSchema = z.enum(PAYABLE_STATUSES);
export type PayableStatus = z.infer<typeof payableStatusSchema>;

export const MANUAL_RECEIVABLE_STATUSES = [
  'open',
  'partially_received',
  'received',
  'canceled',
] as const;
export const manualReceivableStatusSchema = z.enum(MANUAL_RECEIVABLE_STATUSES);
export type ManualReceivableStatus = z.infer<typeof manualReceivableStatusSchema>;

export const RECONCILIATION_STATUSES = [
  'pending',
  'reconciled',
  'divergent',
] as const;
export const reconciliationStatusSchema = z.enum(RECONCILIATION_STATUSES);
export type ReconciliationStatus = z.infer<typeof reconciliationStatusSchema>;

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const isoDateSchema = z.string().regex(isoDateRegex, 'Data deve estar no formato YYYY-MM-DD');

export const financePeriodQuerySchema = z.object({
  period: financePeriodPresetSchema.default('30d'),
  startDate: isoDateSchema.optional(),
  endDate: isoDateSchema.optional(),
  storeId: z.string().uuid().optional(),
}).refine(
  (data) => {
    if (data.period === 'custom') {
      return Boolean(data.startDate && data.endDate && data.startDate <= data.endDate);
    }
    return true;
  },
  { message: 'Período personalizado exige startDate e endDate válidos (startDate <= endDate)' },
);
export type FinancePeriodQuery = z.infer<typeof financePeriodQuerySchema>;

export const createFinanceCategorySchema = z.object({
  name: z.string().trim().min(2, 'Nome deve ter ao menos 2 caracteres').max(100),
  kind: financeCategoryKindSchema.default('expense'),
  dreGroup: financeDreGroupSchema.default('operating_expense'),
});
export type CreateFinanceCategoryInput = z.infer<typeof createFinanceCategorySchema>;

export const updateFinanceCategorySchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  dreGroup: financeDreGroupSchema.optional(),
  active: z.boolean().optional(),
});
export type UpdateFinanceCategoryInput = z.infer<typeof updateFinanceCategorySchema>;

export interface FinanceCategory {
  id: string;
  tenantId: string;
  code: string | null;
  name: string;
  kind: FinanceCategoryKind;
  dreGroup: FinanceDreGroup;
  active: boolean;
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
}

export const createPayableSchema = z.object({
  categoryId: z.string().uuid(),
  supplierName: z.string().trim().min(2, 'Fornecedor obrigatório').max(160),
  description: z.string().trim().min(2, 'Descrição obrigatória').max(300),
  amountCents: z.number().int().min(1, 'Valor deve ser maior que zero').max(1000000000),
  competenceDate: isoDateSchema,
  dueDate: isoDateSchema,
  paymentMethod: financePaymentMethodSchema.nullable().optional(),
  documentRef: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().uuid(),
});
export type CreatePayableInput = z.infer<typeof createPayableSchema>;

export const updatePayableSchema = z.object({
  categoryId: z.string().uuid().optional(),
  supplierName: z.string().trim().min(2).max(160).optional(),
  description: z.string().trim().min(2).max(300).optional(),
  competenceDate: isoDateSchema.optional(),
  dueDate: isoDateSchema.optional(),
  documentRef: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});
export type UpdatePayableInput = z.infer<typeof updatePayableSchema>;

export const settlePayableSchema = z.object({
  amountCents: z.number().int().min(1, 'Valor deve ser positivo').max(1000000000),
  paymentMethod: financePaymentMethodSchema,
  settledAt: z.string().datetime().optional(),
  proofReference: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  idempotencyKey: z.string().uuid(),
});
export type SettlePayableInput = z.infer<typeof settlePayableSchema>;

export const cancelFinanceItemSchema = z.object({
  reason: z.string().trim().min(3, 'Motivo deve ter pelo menos 3 caracteres').max(500),
});
export type CancelFinanceItemInput = z.infer<typeof cancelFinanceItemSchema>;

export const listPayablesQuerySchema = z.object({
  status: z.enum(['all', 'open', 'partially_paid', 'paid', 'canceled', 'overdue']).default('all'),
  categoryId: z.string().uuid().optional(),
  supplier: z.string().trim().max(100).optional(),
  dueStart: isoDateSchema.optional(),
  dueEnd: isoDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListPayablesQuery = z.infer<typeof listPayablesQuerySchema>;

export interface PayableSettlement {
  id: string;
  payableId: string;
  amountCents: number;
  paymentMethod: FinancePaymentMethod;
  settledAt: string;
  proofReference: string | null;
  notes: string | null;
  performedByUserId: string;
}

export interface PayableSummary {
  id: string;
  storeId: string;
  categoryId: string;
  categoryName: string;
  categoryDreGroup: FinanceDreGroup;
  supplierName: string;
  description: string;
  amountCents: number;
  paidAmountCents: number;
  remainingCents: number;
  competenceDate: string;
  dueDate: string;
  paidAt: string | null;
  paymentMethod: FinancePaymentMethod | null;
  status: PayableStatus;
  isOverdue: boolean;
  documentRef: string | null;
  notes: string | null;
  createdAt: string;
}

export interface PayableDetail extends PayableSummary {
  settlements: PayableSettlement[];
  cancelReason: string | null;
  canceledAt: string | null;
}

export interface PayablesListResponse {
  items: PayableSummary[];
  total: number;
  overview: {
    openTotalCents: number;
    overdueTotalCents: number;
    overdueCount: number;
    paidTotalCents: number;
  };
}

export const createManualReceivableSchema = z.object({
  customerId: z.string().uuid().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  description: z.string().trim().min(2, 'Descrição obrigatória').max(300),
  amountCents: z.number().int().min(1, 'Valor deve ser positivo').max(1000000000),
  competenceDate: isoDateSchema,
  dueDate: isoDateSchema,
  paymentMethod: z.enum(['cash', 'pix', 'card', 'bank_transfer', 'other']).default('pix'),
  documentRef: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().uuid(),
});
export type CreateManualReceivableInput = z.infer<typeof createManualReceivableSchema>;

export const settleManualReceivableSchema = z.object({
  amountCents: z.number().int().min(1, 'Valor deve ser positivo').max(1000000000),
  paymentMethod: z.enum(['cash', 'pix', 'card', 'bank_transfer', 'other']),
  settledAt: z.string().datetime().optional(),
  proofReference: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  idempotencyKey: z.string().uuid(),
});
export type SettleManualReceivableInput = z.infer<typeof settleManualReceivableSchema>;

export const listReceivablesQuerySchema = z.object({
  period: financePeriodPresetSchema.default('30d'),
  startDate: isoDateSchema.optional(),
  endDate: isoDateSchema.optional(),
  source: z.enum(['all', 'order', 'manual']).default('all'),
  method: z.enum(['all', 'cash', 'pix', 'card', 'bank_transfer', 'other']).default('all'),
  status: z
    .enum([
      'all',
      'pending',
      'paid',
      'canceled',
      'refund_pending',
      'refunded',
      'partially_received',
    ])
    .default('all'),
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListReceivablesQuery = z.infer<typeof listReceivablesQuerySchema>;

export interface ReceivableEventItem {
  id: string;
  action: string;
  method: string;
  amountCents: number;
  createdAt: string;
  proofReference: string | null;
  reason: string | null;
}

export interface ReceivableItem {
  id: string;
  source: 'order' | 'manual';
  orderId: string | null;
  orderNumber: number | null;
  description: string;
  customerId: string | null;
  customerName: string | null;
  paymentMethod: string;
  originalAmountCents: number;
  receivedAmountCents: number;
  pendingAmountCents: number;
  refundedAmountCents: number;
  status: string;
  externalPaymentStatus?: string | null;
  financialReconciliationStatus?: string | null;
  operationalStatus: string | null;
  competenceDate: string;
  dueDate: string | null;
  settledAt: string | null;
  createdAt: string;
  events: ReceivableEventItem[];
}

export interface ReceivablesListResponse {
  items: ReceivableItem[];
  total: number;
  timezone: string;
  periodStart: string;
  periodEnd: string;
  overview: {
    originalTotalCents: number;
    receivedTotalCents: number;
    pendingTotalCents: number;
    refundedTotalCents: number;
  };
}

export const listReconciliationQuerySchema = z.object({
  period: financePeriodPresetSchema.default('30d'),
  startDate: isoDateSchema.optional(),
  endDate: isoDateSchema.optional(),
  method: z.enum(['all', 'cash', 'pix', 'card']).default('all'),
  reconciliationStatus: z.enum(['all', 'pending', 'reconciled', 'divergent']).default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListReconciliationQuery = z.infer<typeof listReconciliationQuerySchema>;

export const reconcileOrderPaymentSchema = z.object({
  informedCents: z.number().int().min(0).max(1000000000),
  notes: z.string().trim().max(500).nullable().optional(),
  idempotencyKey: z.string().uuid(),
});
export type ReconcileOrderPaymentInput = z.infer<typeof reconcileOrderPaymentSchema>;

export interface ReconciliationItem {
  orderId: string;
  orderNumber: number;
  orderCreatedAt: string;
  customerName: string | null;
  method: 'cash' | 'pix' | 'card';
  paymentStatus: 'pending' | 'paid' | 'canceled' | 'refunded';
  externalPaymentStatus?: string | null;
  financialReconciliationStatus?: string | null;
  operationalStatus: string;
  expectedCents: number;
  informedCents: number | null;
  differenceCents: number | null;
  reconciliationStatus: ReconciliationStatus;
  reconciledAt: string | null;
  reconciledByUserId: string | null;
  notes: string | null;
  events: ReceivableEventItem[];
}

export interface ReconciliationResponse {
  items: ReconciliationItem[];
  total: number;
  timezone: string;
  periodStart: string;
  periodEnd: string;
  summary: {
    cashExpectedCents: number;
    pixExpectedCents: number;
    cardExpectedCents: number;
    totalExpectedCents: number;
    totalInformedCents: number;
    totalDifferenceCents: number;
    reconciledCount: number;
    divergentCount: number;
    pendingCount: number;
  };
}

export interface CashFlowEntry {
  id: string;
  date: string;
  kind: 'realized_inflow' | 'realized_outflow' | 'expected_inflow' | 'expected_outflow';
  source: 'order_payment' | 'order_refund' | 'manual_receivable' | 'payable' | 'pending_order';
  description: string;
  method: string;
  amountCents: number;
  status: string;
}

export interface CashFlowResponse {
  timezone: string;
  periodStart: string;
  periodEnd: string;
  disclaimer: string;
  summary: {
    realizedInflowsCents: number;
    realizedOutflowsCents: number;
    realizedNetCents: number;
    expectedInflowsCents: number;
    expectedOutflowsCents: number;
    estimatedPeriodBalanceCents: number;
    internalCashSuppliesCents: number;
    internalCashBleedsCents: number;
  };
  entries: CashFlowEntry[];
}

export interface DreCategoryLine {
  categoryId: string;
  categoryName: string;
  dreGroup: FinanceDreGroup;
  amountCents: number;
}

export interface DreResponse {
  timezone: string;
  periodStart: string;
  periodEnd: string;
  accountingPolicy: string;
  disclaimer: string;
  dre: {
    grossRevenueCents: number;
    discountsCents: number;
    canceledOrdersCents: number;
    refundedOrdersCents: number;
    deductionsTotalCents: number;
    netRevenueCents: number;
    otherRevenueCents: number;
    cmvCents: number;
    grossProfitCents: number;
    operatingExpensesCents: number;
    operatingResultCents: number;
    grossMarginPercent: number;
    operatingMarginPercent: number;
    inventoryPurchasesExcludedCents: number;
    marketplaceFeesCents?: number;
    gatewayFeesCents?: number;
    logisticsCostsCents?: number;
    marketplaceSubsidiesCents?: number;
    unrecoverableCancelledCmvCents?: number;
    contributionMarginCents?: number;
    contributionMarginPercent?: number;
    financialCoveragePercent?: number;
    financialIsPartial?: boolean;
  };
  cmvCoverage: {
    eligibleOrdersCount: number;
    costedOrdersCount: number;
    partialOrdersCount?: number;
    uncostedOrdersCount: number;
    uncostedRevenueCents: number;
    coveragePercent: number;
    isPartial: boolean;
    unrecoverableCancelledCmvPartialCount?: number;
    unrecoverableCancelledCmvUnknownCount?: number;
    unrecoverableCancelledCmvIsPartial?: boolean;
  };
  operatingExpensesByCategory: DreCategoryLine[];
}

export interface FinanceTrendPoint {
  date: string;
  label: string;
  recognizedRevenueCents: number;
  receivedCents: number;
  expensesPaidCents: number;
}

export interface FinanceOverviewResponse {
  timezone: string;
  periodStart: string;
  periodEnd: string;
  kpis: {
    recognizedRevenueCents: number;
    receivedCents: number;
    pendingReceivablesCents: number;
    openPayablesCents: number;
    paidExpensesCents: number;
    cmvCents: number;
    grossProfitCents: number;
    estimatedOperatingResultCents: number;
    grossMarginPercent: number;
    operatingMarginPercent: number;
    overduePayablesCount: number;
    overduePayablesCents: number;
    cmvCoveragePercent: number;
    cmvIsPartial: boolean;
    unrecoverableCancelledCmvCents?: number;
    unrecoverableCancelledCmvIsPartial?: boolean;
  };
  trend: FinanceTrendPoint[];
}


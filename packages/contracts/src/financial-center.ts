import { z } from 'zod';
import { financePeriodPresetSchema } from './finance.js';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const isoDateSchema = z.string().regex(isoDateRegex, 'Data deve estar no formato YYYY-MM-DD');

// ============================================================================
// 1. Contas, Caixas, Carteiras e Saldos Separados
// ============================================================================

export const FINANCIAL_ACCOUNT_TYPES = [
  'cash_register',
  'bank_account',
  'digital_wallet',
  'marketplace_receivable',
  'gateway_receivable',
  'acquirer_receivable',
  'in_transit',
  'courier_cash',
] as const;

export const financialAccountTypeSchema = z.enum(FINANCIAL_ACCOUNT_TYPES);
export type FinancialAccountType = z.infer<typeof financialAccountTypeSchema>;

export const FINANCIAL_ACCOUNT_SUBTYPES = [
  'checking',
  'savings',
  'payment',
  'cash_drawer',
  'marketplace',
  'gateway',
  'acquirer',
  'transit',
  'courier',
  'other',
] as const;

export const financialAccountSubtypeSchema = z.enum(FINANCIAL_ACCOUNT_SUBTYPES);
export type FinancialAccountSubtype = z.infer<typeof financialAccountSubtypeSchema>;

export const FINANCIAL_BALANCE_BUCKETS = [
  'available',
  'projected',
  'in_transit',
  'blocked',
] as const;

export const financialBalanceBucketSchema = z.enum(FINANCIAL_BALANCE_BUCKETS);
export type FinancialBalanceBucket = z.infer<typeof financialBalanceBucketSchema>;

export interface FinancialBalanceBreakdown {
  availableCents: number;
  projectedCents: number;
  inTransitCents: number;
  blockedCents: number;
  totalManagedCents: number;
}

export const createFinancialAccountSchema = z
  .object({
    name: z.string().trim().min(2, 'Nome da conta deve ter ao menos 2 caracteres').max(120),
    canonicalType: financialAccountTypeSchema,
    accountSubtype: financialAccountSubtypeSchema.optional(),
    bankCode: z.string().trim().max(20).optional().nullable(),
    branchMasked: z.string().trim().max(20).optional().nullable(),
    accountMasked: z.string().trim().min(2, 'Identificador da conta obrigatório').max(40),
    providerCode: z.string().trim().max(40).optional().nullable(),
    openingBalanceCents: z.number().int().min(-1_000_000_000).max(1_000_000_000).default(0),
    openingBalanceDate: isoDateSchema.optional().nullable(),
    openingBalanceNotes: z.string().trim().max(300).optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

export type CreateFinancialAccountInput = z.infer<typeof createFinancialAccountSchema>;

export const updateFinancialAccountSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    canonicalType: financialAccountTypeSchema.optional(),
    accountSubtype: financialAccountSubtypeSchema.optional(),
    bankCode: z.string().trim().max(20).optional().nullable(),
    branchMasked: z.string().trim().max(20).optional().nullable(),
    accountMasked: z.string().trim().min(2).max(40).optional(),
    providerCode: z.string().trim().max(40).optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
    active: z.boolean().optional(),
    archivedReason: z.string().trim().max(300).optional().nullable(),
  })
  .strict();

export type UpdateFinancialAccountInput = z.infer<typeof updateFinancialAccountSchema>;

export interface FinancialAccountDto {
  id: string;
  tenantId: string;
  storeId: string;
  name: string;
  canonicalType: FinancialAccountType;
  accountSubtype: FinancialAccountSubtype;
  legacyAccountType: 'checking' | 'savings' | 'payment' | 'other';
  bankCode: string | null;
  branchMasked: string | null;
  accountMasked: string;
  providerCode: string | null;
  active: boolean;
  archivedAt: string | null;
  archivedReason: string | null;
  openingBalanceCents: number;
  openingBalanceAuditedAt: string | null;
  openingBalanceNotes: string | null;
  notes: string | null;
  balances: FinancialBalanceBreakdown;
  lastMovementAt: string | null;
  lastReconciledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FinancialAccountsSummaryResponse {
  accounts: FinancialAccountDto[];
  totals: FinancialBalanceBreakdown;
  ledgerPostingEnabled: boolean;
  custodyNotice: string;
}

// ============================================================================
// 2. Ledger Financeiro Centralizado, Balanceado e Imutável
// ============================================================================

export const LEDGER_ENTRY_KINDS = [
  'opening_balance',
  'sale_revenue',
  'receivable_recognition',
  'settlement_liquidation',
  'internal_transfer',
  'expense_payment',
  'capital_inflow',
  'owner_withdrawal',
  'refund_reversal',
  'manual_adjustment',
  'courier_settlement',
  'customer_advance',
  'driver_payout',
] as const;

export const ledgerEntryKindSchema = z.enum(LEDGER_ENTRY_KINDS);
export type LedgerEntryKind = z.infer<typeof ledgerEntryKindSchema>;

export const createFinancialTransferSchema = z
  .object({
    fromAccountId: z.string().uuid('Conta de origem inválida'),
    toAccountId: z.string().uuid('Conta de destino inválida'),
    amountCents: z.number().int().positive('Valor deve ser maior que zero').max(1_000_000_000),
    effectiveDate: isoDateSchema,
    competenceDate: isoDateSchema.optional(),
    toBucket: financialBalanceBucketSchema.default('available'),
    reason: z.string().trim().min(3, 'Motivo obrigatório').max(500),
    reference: z.string().trim().max(160).optional().nullable(),
    idempotencyKey: z.string().uuid(),
  })
  .strict()
  .refine((v) => v.fromAccountId !== v.toAccountId, {
    message: 'Conta de origem e destino devem ser diferentes.',
    path: ['toAccountId'],
  });

export type CreateFinancialTransferInput = z.infer<typeof createFinancialTransferSchema>;

export const createFinancialManualMovementSchema = z
  .object({
    accountId: z.string().uuid('Conta inválida'),
    movementType: z.enum(['inflow', 'outflow', 'adjustment', 'capital_inflow', 'owner_withdrawal']),
    amountCents: z.number().int().positive('Valor deve ser maior que zero').max(1_000_000_000),
    signedAdjustmentCents: z.number().int().min(-1_000_000_000).max(1_000_000_000).optional(),
    balanceBucket: financialBalanceBucketSchema.default('available'),
    effectiveDate: isoDateSchema,
    competenceDate: isoDateSchema.optional(),
    categoryId: z.string().uuid().optional().nullable(),
    reason: z.string().trim().min(5, 'Justificativa obrigatória (mínimo 5 caracteres)').max(500),
    reference: z.string().trim().max(160).optional().nullable(),
    idempotencyKey: z.string().uuid(),
  })
  .strict();

export type CreateFinancialManualMovementInput = z.infer<typeof createFinancialManualMovementSchema>;

export const reverseLedgerTransactionSchema = z
  .object({
    reason: z.string().trim().min(5, 'Motivo do estorno obrigatório').max(500),
    effectiveDate: isoDateSchema.optional(),
    idempotencyKey: z.string().uuid(),
  })
  .strict();

export type ReverseLedgerTransactionInput = z.infer<typeof reverseLedgerTransactionSchema>;

export const reconcileFinancialAccountSchema = z
  .object({
    statementBalanceCents: z.number().int().min(-1_000_000_000).max(1_000_000_000),
    statementDate: isoDateSchema,
    notes: z.string().trim().max(500).optional().nullable(),
    createAdjustmentIfDivergent: z.boolean().default(false),
    allowNegativeBalance: z.boolean().default(false),
    idempotencyKey: z.string().uuid(),
  })
  .strict();

export type ReconcileFinancialAccountInput = z.infer<typeof reconcileFinancialAccountSchema>;

export interface FinanceLedgerEntryDto {
  id: string;
  transactionId: string;
  accountId: string;
  accountName: string | null;
  accountType: FinancialAccountType | null;
  entrySide: 'debit' | 'credit';
  signedDeltaCents: number;
  amountCents: number;
  balanceBucket: FinancialBalanceBucket;
  isRevenueImpact: boolean;
  isExpenseImpact: boolean;
  createdAt: string;
}

export interface FinanceLedgerTransactionDto {
  id: string;
  tenantId: string;
  storeId: string;
  entryKind: LedgerEntryKind;
  status: 'posted' | 'reversed';
  originDomain: string;
  originEntityId: string;
  fromAccountId: string | null;
  toAccountId: string | null;
  amountCents: number;
  currency: string;
  competenceDate: string;
  effectiveDate: string;
  reason: string;
  reference: string | null;
  reversalOfTransactionId: string | null;
  reversedByTransactionId: string | null;
  actorUserId: string | null;
  postedAt: string;
  entries: FinanceLedgerEntryDto[];
}

export interface FinanceAccountStatementResponse {
  account: FinancialAccountDto;
  items: FinanceLedgerTransactionDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface FinanceBackfillPreviewDto {
  ledgerPostingEnabled: boolean;
  generatedAt: string;
  cutoff?: {
    cutoffAt: string | null;
    cutoffTimezone: string;
    cutoffDate: string | null;
    openingConfirmedAt: string | null;
    openingEvidenceRef: string | null;
  };
  coverage?: {
    knownOrdersCount: number;
    estimatedOrdersCount: number;
    unavailableOrdersCount: number;
  };
  routingDiagnostics?: {
    liquidAccountsCount: number;
    routingRulesCount: number;
    ambiguousRulesCount: number;
    incompatibleRulesCount: number;
    missingDestinationOrdersCount: number;
    openIssuesCount: number;
  };
  counts: {
    eligiblePaidOrders: number;
    eligiblePayables: number;
    eligibleConfirmedSettlements: number;
    alreadyPostedOrigins: number;
    pendingBackfillOrigins: number;
    missingRoutingDestinations: number;
    ordersBeforeCutoff?: number;
    ordersTotalPaid?: number;
    partiallyPostedOrders?: number;
    reversedOrders?: number;
    eligibleCourierBatches?: number;
    eligibleDriverPayouts?: number;
    accountsCount?: number;
    routingRulesCount?: number;
  };
  totalsCents: {
    ordersNetRecognizedCents: number;
    payablesOutflowCents: number;
    confirmedSettlementsCents: number;
    ordersBeforeCutoffNetCents?: number;
    ordersTotalKnownNetCents?: number;
    courierBatchesCents?: number;
    driverPayoutsCents?: number;
  };
  byMovementType?: Array<{
    movementType: string;
    originDomain: string;
    eligibleCount: number;
    postedCount: number;
    reversedCount?: number;
    partialCount?: number;
    pendingCount: number;
    totalCents: number;
  }>;
  byAccount?: Array<{
    accountId: string;
    name: string;
    canonicalType: FinancialAccountType;
    providerCode: string | null;
    active: boolean;
    openingBalanceCents: number;
    availableCents: number;
    projectedCents: number;
    inTransitCents: number;
    blockedCents: number;
    simulatedDeltaCents?: number;
    projectedAfterBackfillCents?: number;
  }>;
  warnings: string[];
}

// ============================================================================
// 3. Regras Automáticas de Roteamento de Recebimentos e Pagamento Dividido
// ============================================================================

export const ROUTING_SALES_CHANNELS = [
  'storefront',
  'pos',
  '99food',
  'ifood',
  'manual',
  'other',
] as const;
export const routingSalesChannelSchema = z.enum(ROUTING_SALES_CHANNELS);
export type RoutingSalesChannel = z.infer<typeof routingSalesChannelSchema>;

export const COLLECTION_RESPONSIBILITIES = [
  'store',
  'courier',
  'gateway',
  'marketplace',
] as const;
export const collectionResponsibilitySchema = z.enum(COLLECTION_RESPONSIBILITIES);
export type CollectionResponsibility = z.infer<typeof collectionResponsibilitySchema>;

export const RECEIPT_MODALITIES = [
  'immediate',
  'deferred',
  'advance',
  'on_delivery',
  'settlement',
] as const;
export const receiptModalitySchema = z.enum(RECEIPT_MODALITIES);
export type ReceiptModality = z.infer<typeof receiptModalitySchema>;

export const upsertReceiptRoutingRuleSchema = z
  .object({
    id: z.string().uuid().optional(),
    name: z.string().trim().min(2).max(120),
    salesChannel: routingSalesChannelSchema.optional().nullable(),
    paymentMethod: z.string().trim().min(2).max(40),
    providerCode: z.string().trim().max(40).optional().nullable(),
    connectionId: z.string().uuid().optional().nullable(),
    collectionResponsibility: collectionResponsibilitySchema.optional().nullable(),
    receiptModality: receiptModalitySchema.optional().nullable(),
    destinationAccountId: z.string().uuid('Conta de destino inválida'),
    destinationBucket: financialBalanceBucketSchema.default('available'),
    priority: z.number().int().min(1).max(1000).default(100),
    active: z.boolean().default(true),
  })
  .strict();

export type UpsertReceiptRoutingRuleInput = z.infer<typeof upsertReceiptRoutingRuleSchema>;

export interface ReceiptRoutingRuleDto {
  id: string;
  tenantId: string;
  storeId: string;
  name: string;
  salesChannel: RoutingSalesChannel | null;
  paymentMethod: string;
  providerCode: string | null;
  connectionId: string | null;
  collectionResponsibility: CollectionResponsibility | null;
  receiptModality: ReceiptModality | null;
  destinationAccountId: string;
  destinationAccountName: string | null;
  destinationAccountType: FinancialAccountType | null;
  destinationBucket: FinancialBalanceBucket;
  priority: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FinanceRoutingIssueDto {
  id: string;
  tenantId: string;
  storeId: string;
  originDomain: string;
  originEntityId: string;
  salesChannel: string | null;
  paymentMethod: string | null;
  providerCode: string | null;
  collectionResponsibility: string | null;
  amountCents: number;
  reasonCode: string;
  reasonMessage: string;
  status: 'open' | 'resolved' | 'ignored';
  resolvedAccountId: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export const splitPaymentAllocationItemSchema = z
  .object({
    paymentMethod: z.enum(['cash', 'pix', 'card', 'bank_transfer', 'other']),
    providerCode: z.string().trim().max(40).optional().nullable(),
    amountCents: z.number().int().positive('Parcela deve ser maior que zero').max(1_000_000_000),
    collectionResponsibility: collectionResponsibilitySchema.default('store'),
    receiptModality: receiptModalitySchema.default('immediate'),
    isAdvancePayment: z.boolean().default(false),
    paymentTiming: z.enum(['pay_in_advance', 'pay_on_delivery', 'immediate_counter']).default('immediate_counter'),
    paymentConfirmed: z.boolean().default(false),
    paymentEvidenceRef: z.string().trim().max(200).optional().nullable(),
    courierConfirmed: z.boolean().default(false),
    externalReference: z.string().trim().max(160).optional().nullable(),
    destinationAccountId: z.string().uuid().optional().nullable(),
  })
  .strict()
  .refine((v) => !v.paymentConfirmed || Boolean(v.paymentEvidenceRef && v.paymentEvidenceRef.trim().length >= 2), {
    message: 'Evidência de confirmação de pagamento obrigatória para parcela confirmada.',
    path: ['paymentEvidenceRef'],
  });

export const upsertOrderPaymentAllocationsSchema = z
  .object({
    allocations: z.array(splitPaymentAllocationItemSchema).min(1).max(10),
    idempotencyKey: z.string().uuid(),
  })
  .strict();

export type UpsertOrderPaymentAllocationsInput = z.infer<typeof upsertOrderPaymentAllocationsSchema>;

// ============================================================================
// 4. Entregas Próprias, Pagamentos Antecipados e Prestação de Contas
// ============================================================================

export const courierDeliverySettlementSchema = z
  .object({
    driverUserId: z.string().uuid().optional().nullable(),
    driverName: z.string().trim().min(2).max(120),
    holdingIds: z.array(z.string().uuid()).min(1).max(200),
    receivedCents: z.number().int().min(0).max(1_000_000_000),
    destinationAccountId: z.string().uuid('Conta de destino inválida'),
    settledDate: isoDateSchema,
    notes: z.string().trim().max(500).optional().nullable(),
    idempotencyKey: z.string().uuid(),
  })
  .strict();

export type CourierDeliverySettlementInput = z.infer<typeof courierDeliverySettlementSchema>;

export const createDriverPayoutSchema = z
  .object({
    driverUserId: z.string().uuid().optional().nullable(),
    driverName: z.string().trim().min(2).max(120),
    deliveryRunCount: z.number().int().min(1).max(10_000).default(1),
    amountCents: z.number().int().positive('Valor deve ser positivo').max(1_000_000_000),
    sourceAccountId: z.string().uuid('Conta pagadora inválida'),
    paymentMethod: z.enum(['cash', 'pix', 'bank_transfer', 'other']),
    competenceDate: isoDateSchema,
    effectiveDate: isoDateSchema,
    notes: z.string().trim().max(500).optional().nullable(),
    idempotencyKey: z.string().uuid(),
  })
  .strict();

export type CreateDriverPayoutInput = z.infer<typeof createDriverPayoutSchema>;

export interface CourierCashHoldingDto {
  id: string;
  orderId: string;
  orderNumber: number | null;
  driverUserId: string | null;
  driverName: string;
  paymentMethod: string;
  expectedCents: number;
  collectedCents: number;
  status: 'with_courier' | 'partially_settled' | 'settled' | 'divergent' | 'canceled';
  paymentTiming: 'pay_in_advance' | 'pay_on_delivery' | 'immediate_counter';
  collectedAt: string | null;
  settledBatchId: string | null;
  createdAt: string;
}

// ============================================================================
// 5. Projeção Financeira Canônica por Pedido (MoneyFact + Proveniência)
// ============================================================================

export const MONEY_KNOWLEDGE_STATES = [
  'known',
  'estimated',
  'partial',
  'unavailable',
  'not_applicable',
] as const;

export const moneyKnowledgeStateSchema = z.enum(MONEY_KNOWLEDGE_STATES);
export type MoneyKnowledgeState = z.infer<typeof moneyKnowledgeStateSchema>;

export interface MoneyFactDto {
  amountCents: number | null;
  state: MoneyKnowledgeState;
  source: string | null;
  provenanceRef?: string | null;
  note?: string | null;
}

export interface OrderFinancialProjectionDto {
  id: string;
  orderId: string;
  orderNumber: number | null;
  salesChannel: string;
  deliveryMode: string;
  competenceDate: string;
  operationalStatus: string;
  paymentTiming: 'pay_in_advance' | 'pay_on_delivery' | 'immediate_counter' | 'marketplace_managed';
  primaryFinancialSource: string;
  hasApiFact: boolean;
  hasXlsxFact: boolean;
  revision: number;
  cmvState: MoneyKnowledgeState;
  financialState: MoneyKnowledgeState;
  facts: {
    announcedPrice: MoneyFactDto;
    effectiveGrossSale: MoneyFactDto;
    customerPaid: MoneyFactDto;
    merchantDiscounts: MoneyFactDto;
    marketplaceSubsidies: MoneyFactDto;
    commission: MoneyFactDto;
    paymentFees: MoneyFactDto;
    logisticsCosts: MoneyFactDto;
    otherAdjustments: MoneyFactDto;
    estimatedReceivable: MoneyFactDto;
    calculatedReceivable: MoneyFactDto;
    processedPayout: MoneyFactDto;
    confirmedBankReceipt: MoneyFactDto;
    historicalCmv: MoneyFactDto;
    contributionMargin: MoneyFactDto;
  };
  unrecoverableCancelledCmvCents: number | null;
  updatedAt: string;
}

// ============================================================================
// 6. Rentabilidade Multicanal e DRE Evoluído
// ============================================================================

export const profitabilityQuerySchema = z.object({
  period: financePeriodPresetSchema.default('30d'),
  startDate: isoDateSchema.optional(),
  endDate: isoDateSchema.optional(),
  channel: z.string().trim().max(40).optional(),
  deliveryMode: z.enum(['all', 'delivery', 'pickup']).default('all'),
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ProfitabilityQuery = z.infer<typeof profitabilityQuerySchema>;

export interface ProfitabilityCoverageDto {
  totalOrdersCount: number;
  knownCmvOrdersCount: number;
  partialCmvOrdersCount: number;
  unavailableCmvOrdersCount: number;
  cmvCoveragePercent: number;
  knownFinancialOrdersCount: number;
  estimatedFinancialOrdersCount: number;
  unavailableFinancialOrdersCount: number;
  financialCoveragePercent: number;
  isPartial: boolean;
}

export interface ChannelProfitabilityRow {
  channel: string;
  channelLabel: string;
  ordersCount: number;
  announcedPriceCents: number | null;
  effectiveGrossSaleCents: number;
  merchantDiscountsCents: number;
  marketplaceSubsidiesCents: number;
  commissionCents: number;
  paymentFeesCents: number;
  logisticsCostsCents: number;
  netReceivableCents: number;
  coveredEffectiveGrossCents?: number;
  uncoveredEffectiveGrossCents?: number;
  coveredNetReceivableCents?: number;
  confirmedBankReceiptCents: number;
  historicalCmvCents: number | null;
  contributionAfterCmvCents: number | null;
  contributionMarginPercent: number | null;
  cmvKnownOrdersCount: number;
  contributionCoveredOrdersCount?: number;
  cmvCoveragePercent: number;
  financialKnownOrdersCount: number;
}

export interface ProductProfitabilityRow {
  productId: string;
  productName: string;
  categoryId: string | null;
  categoryName: string | null;
  unitsSold: number;
  directOrdersCount: number;
  multiItemAllocatedOrdersCount: number;
  allocationMethodology: 'direct_single_item' | 'proportional_net_sale' | 'mixed_with_estimate';
  isEstimatedAllocation: boolean;
  effectiveGrossSaleCents: number;
  coveredEffectiveGrossCents?: number;
  uncoveredEffectiveGrossCents?: number;
  estimatedNetReceivableCents: number | null;
  coveredNetReceivableCents?: number | null;
  historicalCmvCents: number | null;
  postCmvContributionCents: number | null;
  contributionCoveredCount?: number;
  cmvCoveragePercent: number;
}

export interface DeliveryModeProfitabilityRow {
  deliveryMode: string;
  label: string;
  ordersCount: number;
  effectiveGrossSaleCents: number;
  netReceivableCents: number;
  coveredNetReceivableCents?: number;
  logisticsCostsCents: number;
  historicalCmvCents: number | null;
  contributionAfterCmvCents: number | null;
  hasContributionCoverage?: boolean;
}

export interface MultichannelProfitabilityResponse {
  timezone: string;
  periodStart: string;
  periodEnd: string;
  methodologyNote: string;
  marginTerminologyNotice: string;
  coverage: ProfitabilityCoverageDto;
  summary: {
    ordersCount: number;
    announcedPriceTotalCents: number | null;
    effectiveGrossSaleCents: number;
    coveredEffectiveGrossSaleCents?: number;
    uncoveredEffectiveGrossSaleCents?: number;
    netReceivableTotalCents: number;
    coveredNetReceivableTotalCents?: number;
    confirmedBankReceiptCents: number;
    marketplaceCommissionTotalCents: number;
    gatewayFeesTotalCents: number;
    logisticsCostsTotalCents: number;
    merchantDiscountsTotalCents: number;
    marketplaceSubsidiesTotalCents: number;
    historicalCmvTotalCents: number;
    partialCmvKnownSubtotalCents?: number;
    unrecoverableCancelledCmvCents: number;
    grossMarginBeforeChannelFeesCents: number;
    contributionMarginAfterCmvCents: number;
    contributionCoveredOrdersCount?: number;
    fixedOperatingExpensesCents: number;
    estimatedOperatingResultCents: number;
  };
  byChannel: ChannelProfitabilityRow[];
  byDeliveryMode: DeliveryModeProfitabilityRow[];
  byProduct: ProductProfitabilityRow[];
  orders: {
    items: OrderFinancialProjectionDto[];
    total: number;
    limit: number;
    offset: number;
  };
}

// ============================================================================
// 7. Auto-Autorização e Governança de Emergência 99Food Financeiro
// ============================================================================

export const FINANCIAL_AUTH_STATES = [
  'not_enabled',
  'verifying',
  'authorized',
  'rejected',
  'revoked',
  'blocked',
] as const;

export const financialAuthStateSchema = z.enum(FINANCIAL_AUTH_STATES);
export type FinancialAuthState = z.infer<typeof financialAuthStateSchema>;

export const selfAuthorizeNine9FoodFinancialSchema = z
  .object({
    acknowledgeTerms: z.literal(true, {
      errorMap: () => ({ message: 'Confirme a ativação da conciliação financeira para esta loja.' }),
    }),
  })
  .strict();

export type SelfAuthorizeNine9FoodFinancialInput = z.infer<typeof selfAuthorizeNine9FoodFinancialSchema>;

export const adminBlockNine9FoodFinancialSchema = z
  .object({
    reason: z.string().trim().min(5, 'Motivo do bloqueio de emergência obrigatório').max(500),
    block: z.boolean().default(true),
  })
  .strict();

export type AdminBlockNine9FoodFinancialInput = z.infer<typeof adminBlockNine9FoodFinancialSchema>;

export const updateNine9FoodAutoSyncConfigSchema = z
  .object({
    periodicIntervalMinutes: z.number().int().min(15).max(1440).default(120),
    lookbackDays: z.number().int().min(1).max(31).default(7),
    initialBackfillDays: z.number().int().min(1).max(90).default(30),
  })
  .strict();

export type UpdateNine9FoodAutoSyncConfigInput = z.infer<typeof updateNine9FoodAutoSyncConfigSchema>;

// ============================================================================
// 8. Helpers Puros de Cálculo Económico (Competência & Rentabilidade)
// ============================================================================

export interface OrderProfitabilityCalculationInput {
  announcedPriceCents: number | null;
  effectiveGrossSaleCents: number;
  netReceivableCents: number;
  historicalCmvCents: number | null;
  cmvKnown: boolean;
  logisticsUnreimbursedCents?: number;
  otherVariableCostsCents?: number;
}

export interface OrderProfitabilityCalculationResult {
  announcedPriceCents: number | null;
  effectiveGrossSaleCents: number;
  netReceivableCents: number;
  historicalCmvCents: number | null;
  contributionAfterCmvCents: number | null;
  contributionAfterVariableCostsCents: number | null;
  cmvState: MoneyKnowledgeState;
}

/**
 * Calcula a rentabilidade econômica por pedido a partir do recebível líquido efetivo
 * e do CMV histórico imutável — nunca usando o preço anunciado de marketplace
 * ou preço atual de catálogo como base falsa de margem.
 */
export function computeOrderProfitabilitySnapshot(
  input: OrderProfitabilityCalculationInput,
): OrderProfitabilityCalculationResult {
  const cmvKnown = input.cmvKnown && input.historicalCmvCents !== null;
  const historicalCmvCents = cmvKnown ? input.historicalCmvCents : null;
  const contributionAfterCmvCents =
    cmvKnown && historicalCmvCents !== null
      ? input.netReceivableCents - historicalCmvCents
      : null;
  const extraVariable =
    (input.logisticsUnreimbursedCents ?? 0) + (input.otherVariableCostsCents ?? 0);
  const contributionAfterVariableCostsCents =
    contributionAfterCmvCents !== null ? contributionAfterCmvCents - extraVariable : null;

  return {
    announcedPriceCents: input.announcedPriceCents,
    effectiveGrossSaleCents: input.effectiveGrossSaleCents,
    netReceivableCents: input.netReceivableCents,
    historicalCmvCents,
    contributionAfterCmvCents,
    contributionAfterVariableCostsCents,
    cmvState: cmvKnown ? 'known' : 'unavailable',
  };
}

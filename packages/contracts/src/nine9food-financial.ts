import { z } from 'zod';

export const NINE9FOOD_FINANCIAL_ORDER_TYPES = [1, 2, 3, 4, 5, 8, 9] as const;
export type Nine9FoodFinancialOrderType = (typeof NINE9FOOD_FINANCIAL_ORDER_TYPES)[number];

export const NINE9FOOD_FINANCIAL_ORDER_TYPE_LABELS: Record<Nine9FoodFinancialOrderType, string> = {
  1: 'Repasse de pedido (online)',
  2: 'Reembolso / estorno',
  3: 'Pagamento na entrega (POS/dinheiro)',
  4: 'Taxa mensal / serviço',
  5: 'Contestação / apelação do lojista',
  8: 'Ajuste de cancelamento',
  9: 'Cancelamento na entrega',
};

export const NINE9FOOD_FINANCIAL_SYNC_TRIGGER_SOURCES = [
  'manual',
  'order_activity',
  'scheduled',
] as const;
export const nine9FoodFinancialSyncTriggerSourceSchema = z.enum(
  NINE9FOOD_FINANCIAL_SYNC_TRIGGER_SOURCES,
);
export type Nine9FoodFinancialSyncTriggerSource = z.infer<
  typeof nine9FoodFinancialSyncTriggerSourceSchema
>;

export const NINE9FOOD_FINANCIAL_SYNC_STATUSES = [
  'pending',
  'processing',
  'completed',
  'failed',
  'dead_letter',
] as const;
export const nine9FoodFinancialSyncStatusSchema = z.enum(NINE9FOOD_FINANCIAL_SYNC_STATUSES);
export type Nine9FoodFinancialSyncStatus = z.infer<typeof nine9FoodFinancialSyncStatusSchema>;

export const NINE9FOOD_SETTLEMENT_PROVIDER_STATUSES = [
  'processed_unconfirmed',
  'reconciliation_discrepancy',
] as const;
export const nine9FoodSettlementProviderStatusSchema = z.enum(
  NINE9FOOD_SETTLEMENT_PROVIDER_STATUSES,
);
export type Nine9FoodSettlementProviderStatus = z.infer<
  typeof nine9FoodSettlementProviderStatusSchema
>;

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

export const nine9foodFinancialSyncRequestSchema = z
  .object({
    startDate: z.string().regex(isoDateRegex, 'Data inicial deve estar no formato YYYY-MM-DD.'),
    endDate: z.string().regex(isoDateRegex, 'Data final deve estar no formato YYYY-MM-DD.'),
    connectionId: z.string().uuid().optional(),
  })
  .refine((data) => data.startDate <= data.endDate, {
    message: 'startDate não pode ser maior que endDate.',
    path: ['endDate'],
  });

export type Nine9FoodFinancialSyncRequest = z.infer<typeof nine9foodFinancialSyncRequestSchema>;

export const nine9foodFinancialPreferenceRequestSchema = z.object({
  financialApiEnabled: z.boolean(),
  financialContractVersion: z.string().trim().min(1).max(64).optional().nullable(),
});

export type Nine9FoodFinancialPreferenceRequest = z.infer<
  typeof nine9foodFinancialPreferenceRequestSchema
>;

export const nine9foodFinancialListQuerySchema = z.object({
  startDate: z.string().regex(isoDateRegex).optional(),
  endDate: z.string().regex(isoDateRegex).optional(),
  orderType: z.coerce
    .number()
    .int()
    .refine((v): v is Nine9FoodFinancialOrderType =>
      (NINE9FOOD_FINANCIAL_ORDER_TYPES as readonly number[]).includes(v),
    )
    .optional(),
  linkedOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  unlinkedOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  discrepancyOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(10000).optional(),
});

export type Nine9FoodFinancialListQuery = z.infer<typeof nine9foodFinancialListQuerySchema>;

export interface Nine9FoodFinancialConnectionStatusDto {
  connectionId: string;
  externalStoreId: string | null;
  operationalStatus: string;
  operationalEnabled: boolean;
  financialApiEnabled: boolean;
  financialApiAuthorized: boolean;
  financialContractVersion: string | null;
  financialLastSyncAt: string | null;
  financialLastSuccessAt: string | null;
  financialLastError: string | null;
  financialLastErrorAt: string | null;
}

export interface Nine9FoodFinancialStatusResponse {
  featureEnabled: boolean;
  autoSyncEnabled: boolean;
  authorizationState: 'disabled' | 'authorization_required' | 'ready';
  applicationAuthorized: boolean;
  operationalStoreAuthorized: boolean;
  storeFinancialAuthorized: boolean;
  bankConfirmationPolicy: 'requires_bank_evidence_never_api_confirmed';
  connection: Nine9FoodFinancialConnectionStatusDto | null;
  activeRun: Nine9FoodFinancialSyncRunDto | null;
  latestRun: Nine9FoodFinancialSyncRunDto | null;
}

export interface Nine9FoodFinancialBillEntryDto {
  id: string;
  connectionId: string;
  externalStoreId: string;
  orderId: string | null;
  externalOrderId: string;
  orderType: Nine9FoodFinancialOrderType;
  orderTypeLabel: string;
  orderIndex: string | null;
  deliveryType: number | null;
  businessTs: string;
  businessAt: string | null;
  dayPaymentId: string;
  expectSettleDate: string | null;
  currency: string;
  orderAmountCents: number;
  settlementAmountCents: number;
  commissionAmountCents: number;
  shopActivityOutcomeCents: number;
  shopActivitySubsidyCents: number;
  revision: number;
  source: 'official_financial_api';
  syncedAt: string;
}

export interface Nine9FoodFinancialSettlementDto {
  id: string;
  connectionId: string;
  externalStoreId: string;
  weekPaymentId: string;
  shopId: string;
  withdrawAmountCents: number;
  withdrawDate: string;
  settleStartDate: string;
  settleEndDate: string;
  currency: string;
  liabilityParty: string;
  payeeCnpj: string | null;
  payerCnpj: string | null;
  cnpjWithdrawAmountCents: number | null;
  cercAmountCents: number | null;
  linkedBillEntryCount: number;
  linkedSettlementAmountCents: number;
  compositionDifferenceCents: number;
  hasCompositionDiscrepancy: boolean;
  providerStatus: Nine9FoodSettlementProviderStatus;
  discrepancyDetails: Record<string, unknown> | null;
  bankConfirmed: false;
  revision: number;
  dayPaymentIds: string[];
  syncedAt: string;
}

export interface Nine9FoodFinancialSettlementDetailDto {
  settlement: Nine9FoodFinancialSettlementDto;
  dayPaymentIds: string[];
  billEntries: Nine9FoodFinancialBillEntryDto[];
  bankEvidenceRequired: true;
}

export interface Nine9FoodFinancialSyncRunDto {
  id: string;
  connectionId: string;
  externalStoreId: string;
  triggerSource: Nine9FoodFinancialSyncTriggerSource;
  coalescingKey: string;
  startDate: string;
  endDate: string;
  status: Nine9FoodFinancialSyncStatus;
  attemptCount: number;
  maxAttempts: number;
  currentWindowIndex: number;
  currentEndpoint: string;
  currentPageNo: number;
  billEntriesReceived: number;
  billEntriesUpserted: number;
  settlementsReceived: number;
  settlementsUpserted: number;
  discrepanciesDetected: number;
  lateOrdersAssociated: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface Nine9FoodFinancialReconciliationResponse {
  featureEnabled: boolean;
  autoSyncEnabled: boolean;
  bankConfirmed: false;
  bankEvidenceRequired: true;
  summary: {
    billEntryCount: number;
    linkedOrderCount: number;
    unlinkedOrderCount: number;
    grossOrderAmountCents: number;
    apiSettlementNetCents: number;
    apiCommissionCents: number;
    settlementCount: number;
    processedByProviderCents: number;
    confirmedBankCents: 0;
    discrepancyCount: number;
  };
  settlements: Nine9FoodFinancialSettlementDto[];
  billEntries: Nine9FoodFinancialBillEntryDto[];
  totalBillEntries: number;
  limit: number;
  offset: number;
}


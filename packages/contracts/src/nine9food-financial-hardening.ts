import { z } from 'zod';

export const bankAccountTypeEnum = z.enum(['checking', 'savings', 'payment', 'other']);
export type BankAccountType = z.infer<typeof bankAccountTypeEnum>;

export const createNine9FoodBankAccountSchema = z
  .object({
    name: z.string().trim().min(2, 'Nome da conta deve ter ao menos 2 caracteres').max(120),
    bankCode: z.string().trim().max(20).optional().nullable(),
    branchMasked: z.string().trim().max(20).optional().nullable(),
    accountMasked: z.string().trim().min(2, 'Identificador da conta obrigatório').max(40),
    accountType: bankAccountTypeEnum.default('checking'),
  })
  .strict();
export type CreateNine9FoodBankAccountInput = z.infer<typeof createNine9FoodBankAccountSchema>;

export interface Nine9FoodBankAccountDto {
  id: string;
  tenantId: string;
  storeId: string;
  name: string;
  bankCode: string | null;
  branchMasked: string | null;
  accountMasked: string;
  accountType: BankAccountType;
  active: boolean;
  createdAt: string;
}

export const confirmNine9FoodSettlementBankSchema = z
  .object({
    bankAccountId: z.string().uuid('Conta bancária inválida'),
    confirmedAmountCents: z.number().int('Valor em centavos deve ser inteiro').min(-1_000_000_000).max(1_000_000_000),
    confirmedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data confirmada deve estar no formato YYYY-MM-DD'),
    bankReference: z.string().trim().min(3, 'Referência do extrato/TED/Pix deve ter ao menos 3 caracteres').max(160),
    notes: z.string().trim().max(500).optional().nullable(),
    idempotencyKey: z.string().uuid('Chave de idempotência UUID obrigatória').optional(),
  })
  .strict();
export type ConfirmNine9FoodSettlementBankInput = z.infer<typeof confirmNine9FoodSettlementBankSchema>;

export interface Nine9FoodFinancialSettlementConfirmationDto {
  id: string;
  settlementId: string;
  bankAccountId: string;
  bankAccountName: string;
  confirmedAmountCents: number;
  confirmedDate: string;
  currency: string;
  bankReference: string;
  notes: string | null;
  status: 'confirmed' | 'post_confirm_divergence';
  providerAmountAtConfirmCents: number;
  providerDateAtConfirm: string;
  divergenceDetails: Record<string, unknown> | null;
  confirmedAt: string;
}

export interface Nine9FoodFinancialBillRevisionDto {
  id: string;
  billEntryId: string;
  revision: number;
  previousSettlementAmountCents: number | null;
  newSettlementAmountCents: number;
  previousPayloadSha256: string | null;
  newPayloadSha256: string;
  previousSnapshot: Record<string, unknown> | null;
  nextSnapshot: Record<string, unknown> | null;
  syncRunId: string | null;
  recordedAt: string;
}

export interface Nine9FoodFinancialSettlementRevisionDto {
  id: string;
  settlementId: string;
  revision: number;
  previousWithdrawAmountCents: number | null;
  newWithdrawAmountCents: number;
  previousWithdrawDate: string | null;
  newWithdrawDate: string;
  previousCurrency: string | null;
  newCurrency: string;
  previousPayloadSha256: string | null;
  newPayloadSha256: string;
  previousSnapshot: Record<string, unknown> | null;
  nextSnapshot: Record<string, unknown>;
  syncRunId: string | null;
  recordedAt: string;
}

export const nine9FoodApiVsXlsxComparisonQuerySchema = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  connectionId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(50_000).optional(),
});
export type Nine9FoodApiVsXlsxComparisonQuery = z.infer<typeof nine9FoodApiVsXlsxComparisonQuerySchema>;

export type Nine9FoodComparisonStatus =
  | 'matched'
  | 'monetary_divergence'
  | 'api_only'
  | 'xlsx_only'
  | 'ambiguous_correlation';

export interface Nine9FoodApiVsXlsxComparisonItemDto {
  externalOrderId: string;
  orderId: string | null;
  comparisonStatus: Nine9FoodComparisonStatus;
  inApi: boolean;
  inXlsx: boolean;
  apiEventCount: number;
  xlsxEntryCount: number;
  hasApiRevision: boolean;
  maxApiRevision: number;
  maxDocRevision: number;
  apiGrossCents: number | null;
  apiCommissionBaseCents?: number | null;
  apiFeesCents?: number | null;
  apiCommissionCents: number;
  apiRefundCents?: number | null;
  apiAdjustmentCents?: number | null;
  apiNetCents: number;
  xlsxGrossCents: number | null;
  xlsxCommissionBaseCents?: number | null;
  xlsxFeesCents: number | null;
  xlsxRefundCents?: number | null;
  xlsxAdjustmentCents?: number | null;
  xlsxNetCents: number;
  netDeltaCents: number;
  feesDeltaCents?: number | null;
  commissionBaseDeltaCents?: number | null;
  missingComponents?: string[];
  ambiguityReason?: string | null;
  linkDiagnosis?: 'linked' | 'non_order_type5' | 'missing_internal_order' | 'xlsx_only' | null;
  eventAt: string | null;
}

export interface Nine9FoodApiVsXlsxComparisonResponse {
  storeTimezone: string;
  summary: {
    totalCount: number;
    matchedCount: number;
    monetaryDivergenceCount: number;
    apiOnlyCount: number;
    xlsxOnlyCount: number;
    ambiguousCorrelationCount?: number;
    unlinkedOrderCount: number;
    revisedApiOrdersCount: number;
    totalApiNetCents: number;
    totalXlsxNetCents: number;
    totalDeltaCents: number;
    xlsxStatementsCount: number;
    overlappingXlsxStatements?: boolean;
    incompleteXlsxPeriod: boolean;
  };
  items: Nine9FoodApiVsXlsxComparisonItemDto[];
  limit: number;
  offset: number;
}

export const adminAuthorizeNine9FoodFinancialSchema = z
  .object({
    contractVersion: z.string().trim().min(1, 'Versão do contrato obrigatória').max(40),
    externalEvidenceRef: z.string().trim().min(3, 'Referência de evidência obrigatória').max(200),
    reason: z.string().trim().min(5, 'Motivo obrigatório (mínimo 5 caracteres)').max(500),
    providerShopId: z.string().trim().max(80).optional().nullable(),
  })
  .strict();
export type AdminAuthorizeNine9FoodFinancialInput = z.infer<typeof adminAuthorizeNine9FoodFinancialSchema>;

export const adminRevokeNine9FoodFinancialSchema = z
  .object({
    reason: z.string().trim().min(5, 'Motivo da revogação obrigatório (mínimo 5 caracteres)').max(500),
  })
  .strict();
export type AdminRevokeNine9FoodFinancialInput = z.infer<typeof adminRevokeNine9FoodFinancialSchema>;

export interface PlatformNine9FoodFinancialConnectionDto {
  connectionId: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  storeId: string;
  storeName: string;
  storeSlug: string;
  environment: 'sandbox' | 'production';
  operationalStatus: string;
  operationalEnabled: boolean;
  externalStoreId: string | null;
  financialProviderShopId: string | null;
  authorizedEnvironment?: 'sandbox' | 'production' | null;
  authorizedExternalStoreId?: string | null;
  authorizedAppId?: string | null;
  financialApiEnabled: boolean;
  financialApiAuthorized: boolean;
  financialContractVersion: string | null;
  financialApiAuthorizedAt: string | null;
  financialApiAuthorizationEvidenceRef: string | null;
  financialApiRevokedAt: string | null;
  financialApiRevocationReason: string | null;
  financialLastSyncAt: string | null;
  financialLastSuccessAt: string | null;
  financialLastError: string | null;
  activeRunsCount: number;
}

export interface PlatformNine9FoodFinancialAuthorizationAuditDto {
  id: string;
  connectionId: string;
  tenantId: string;
  storeId: string;
  action: 'authorized' | 'revoked' | 'contract_updated' | 'auto_invalidated_identity_change';
  contractVersion: string;
  authorizedEnvironment?: 'sandbox' | 'production' | null;
  authorizedExternalStoreId?: string | null;
  authorizedAppId?: string | null;
  externalEvidenceRef: string;
  reason: string;
  actorPlatformUserId: string | null;
  correlationId: string | null;
  previousState: Record<string, unknown> | null;
  newState: Record<string, unknown>;
  createdAt: string;
}

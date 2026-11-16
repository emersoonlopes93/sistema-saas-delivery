import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  sanitizeCsvCell,
  validateStatementUploadFile,
  ValidatedStatementFile,
} from './statement-file-validator.js';
import {
  ParsedNinetyNineFoodRow,
  ParsedNinetyNineFoodWorkbook,
  parseNinetyNineFoodXlsx,
} from './99food-xlsx-parser.js';

const MIN_MONEY_CENTS = -100_000_000;
const MAX_MONEY_CENTS = 100_000_000;
const MAX_BATCHES_PER_STATEMENT = 1_000;
const IMPORT_SESSION_TTL_MS = 15 * 60 * 1000;

const FORBIDDEN_CLIENT_FINANCIAL_KEYS = [
  'source',
  'lines',
  'batches',
  'confirmedPayoutCents',
  'confirmed_payout_cents',
  'demonstratedPayoutCents',
  'demonstrated_payout_cents',
  'statementRef',
  'statement_ref',
  'batchRef',
  'batch_ref',
  'transferStatus',
  'transfer_status',
  'transferredAt',
  'transferred_at',
  'adapterKind',
  'tenantId',
  'tenant_id',
  'storeId',
  'store_id',
  'actorUserId',
  'actor_user_id',
] as const;

export interface VerifiedImportSession {
  sessionId: string;
  tenantId: string;
  storeId: string;
  provider: StatementProvider;
  actorUserId: string;
  fileSha256: string;
  payloadSha256: string;
  previewToken: string;
  expiresAtMs: number;
  consumed: boolean;
  frozenPayload: CanonicalStatementImportPayload;
}

export type StatementProvider = '99food' | 'ifood';
export type StatementAdapterKind =
  | '99food_xlsx'
  | '99food_csv'
  | 'canonical_statement_v1';

export type RecognizedStatementComponent =
  | 'commission'
  | 'logistics_cost'
  | 'payment_processing_fee'
  | 'service_fee'
  | 'merchant_item_discount'
  | 'platform_item_discount'
  | 'merchant_delivery_subsidy'
  | 'platform_delivery_subsidy'
  | 'adjustment'
  | 'demonstrated_payout'
  | 'confirmed_payout';

const NON_NEGATIVE_COMPONENTS = new Set<RecognizedStatementComponent>([
  'commission',
  'logistics_cost',
  'payment_processing_fee',
  'service_fee',
  'merchant_item_discount',
  'platform_item_discount',
  'merchant_delivery_subsidy',
  'platform_delivery_subsidy',
]);

const RECOGNIZED_COMPONENTS = new Set<string>([
  ...NON_NEGATIVE_COMPONENTS,
  'adjustment',
  'demonstrated_payout',
  'confirmed_payout',
]);

export interface NormalizedStatementBatchInput {
  batchRef: string;
  transferStatus: 'scheduled' | 'processing' | 'transferred' | 'failed' | 'reversed';
  netTransferCents: number;
  grossBatchCents?: number | null;
  adjustmentsCents?: number | null;
  scheduledAt?: string | null;
  transferredAt?: string | null;
  bankReferenceMasked?: string | null;
}

export interface NormalizedStatementLineInput {
  externalOrderId: string;
  componentType: string;
  amountCents: number | null;
  competenceAt?: string | null;
  batchRef?: string | null;
  notes?: string | null;
}

export interface CanonicalStatementImportPayload {
  adapterKind: 'canonical_statement_v1';
  provider: StatementProvider;
  statementRef: string;
  documentRevision?: number;
  periodStart?: string | null;
  periodEnd?: string | null;
  currency?: string;
  capturedAt?: string | null;
  batches?: NormalizedStatementBatchInput[];
  lines: NormalizedStatementLineInput[];
}

export interface StatementDivergence {
  orderId: string;
  orderNumber: number;
  externalOrderId: string;
  component: string;
  orderValueCents: number | null;
  statementValueCents: number;
  deltaCents: number;
}

export interface StatementPreviewResult {
  provider: StatementProvider;
  statementRef: string;
  documentRevision: number;
  fileSha256: string;
  alreadyImported: boolean;
  existingStatus: string | null;
  totalLines: number;
  recognizedLines: number;
  duplicateLines: Array<{ externalOrderId: string; componentType: string; lineIndex: number }>;
  unknownComponents: Array<{ lineIndex: number; externalOrderId: string; componentType: string }>;
  matchedOrders: Array<{ orderId: string; orderNumber: number; externalOrderId: string }>;
  unmatchedExternalOrderIds: string[];
  divergences: StatementDivergence[];
  unverifiedSettlementLines: Array<{
    lineIndex: number;
    externalOrderId: string;
    batchRef: string | null;
    reason: string;
  }>;
  validationErrors: string[];
  batchesCount: number;
  canConfirm: boolean;
}

export interface StatementConfirmResult {
  statementId: string;
  provider: StatementProvider;
  statementRef: string;
  documentRevision: number;
  status: 'reconciled' | 'partially_reconciled';
  idempotentHit: boolean;
  importedOrdersCount: number;
  skippedOrdersCount: number;
  unmatchedExternalOrderIds: string[];
  failedOrders: Array<{ externalOrderId: string; error: string }>;
  reconciledComponentsCount: number;
  divergencesCount: number;
  batchesProcessed: number;
}

@Injectable()
export class MarketplaceStatementsService {
  private readonly verifiedSessions = new Map<string, VerifiedImportSession>();
  private readonly inFlightConfirmations = new Set<string>();

  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private assertNoArbitraryClientFinancialBody(body: unknown): void {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Corpo da requisição inválido.');
    }
    const record = body as Record<string, unknown>;
    const found = FORBIDDEN_CLIENT_FINANCIAL_KEYS.filter((k) => k in record);
    if (found.length > 0) {
      throw new BadRequestException(
        `Dados financeiros arbitrários enviados pelo cliente (${found.join(', ')}) não são aceitos como evidência oficial. Envie o arquivo oficial para validação.`,
      );
    }
  }

  private assertProviderAvailableForImport(provider: unknown): void {
    if (provider === '99food') {
      throw new UnprocessableEntityException({
        code: 'OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED',
        message:
          'O importador oficial de extratos da 99Food (XLSX/CSV) está bloqueado aguardando amostra oficial sanitizada e dicionário de colunas.',
        provider: '99food',
      });
    }
  }

  private assertValidIsoDate(value: unknown, label: string): string | null {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string') {
      throw new BadRequestException(`${label}: data inválida.`);
    }
    const trimmed = value.trim();
    if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(trimmed)) {
      throw new BadRequestException(`${label}: formato de data ISO-8601 inválido.`);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isNaN(parsed)) {
      throw new BadRequestException(`${label}: data inexistente ou inválida.`);
    }
    return new Date(parsed).toISOString();
  }

  private assertSafeMoneyCents(value: unknown, label: string): number {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw new BadRequestException(`${label}: valor monetário deve ser inteiro em centavos.`);
    }
    if (value < MIN_MONEY_CENTS || value > MAX_MONEY_CENTS) {
      throw new BadRequestException(`${label}: valor fora dos limites seguros (${MIN_MONEY_CENTS}..${MAX_MONEY_CENTS}).`);
    }
    return value;
  }

  /**
   * Estágio 1: validação de arquivo para upload de extrato.
   * Quando o adapter específico da 99Food (ou qualquer rota 99Food sem amostra homologada) for acionado,
   * valida integralmente a segurança do arquivo e bloqueia o parsing com erro explícito (422).
   */
  validateUploadedStatementFile(
    provider: StatementProvider,
    adapterKind: StatementAdapterKind,
    file?: { buffer?: Buffer; originalname?: string; mimetype?: string; size?: number },
  ): {
    fileMeta: ValidatedStatementFile;
    parserReady: boolean;
    mode?: 'preview_only';
    blockedReason?: string;
  } {
    const fileMeta = validateStatementUploadFile(file);

    if (provider === '99food' && adapterKind === '99food_xlsx') {
      if (fileMeta.format !== 'xlsx') {
        throw new BadRequestException('O adapter 99food_xlsx aceita exclusivamente arquivos .xlsx.');
      }
      return {
        fileMeta,
        parserReady: true,
        mode: 'preview_only',
      };
    }

    if (
      provider === '99food' ||
      adapterKind === '99food_xlsx' ||
      adapterKind === '99food_csv'
    ) {
      throw new UnprocessableEntityException({
        code: 'OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED',
        message:
          'Arquivo validado com segurança, mas o parser solicitado (CSV ou genérico da 99Food) está bloqueado aguardando amostra oficial sanitizada.',
        provider,
        fileMeta,
      });
    }

    throw new UnprocessableEntityException({
      code: 'OFFICIAL_STATEMENT_PARSER_NOT_CONFIGURED',
      message: `Arquivo validado com segurança, mas não há parser oficial homologado para o provider '${provider}'.`,
      provider,
      fileMeta,
    });
  }

  compareNinetyNineFoodWorkbooks(
    previous: ParsedNinetyNineFoodWorkbook,
    current: ParsedNinetyNineFoodWorkbook,
  ): {
    alreadyKnownRows: ParsedNinetyNineFoodRow[];
    newRows: ParsedNinetyNineFoodRow[];
    newNetGainCents: number;
    newPaymentProcessingFeeCents: number;
    newLogisticsCostCents: number;
  } {
    const prevFingerprints = new Set(previous.rows.map((r) => r.rowFingerprintSha256));
    const alreadyKnownRows: ParsedNinetyNineFoodRow[] = [];
    const newRows: ParsedNinetyNineFoodRow[] = [];
    let newNetGainCents = 0;
    let newPaymentProcessingFeeCents = 0;
    let newLogisticsCostCents = 0;

    for (const row of current.rows) {
      if (prevFingerprints.has(row.rowFingerprintSha256)) {
        alreadyKnownRows.push(row);
      } else {
        newRows.push(row);
        newNetGainCents += row.orderGainCents;
        newPaymentProcessingFeeCents += row.paymentProcessingFeeCents;
        newLogisticsCostCents += row.logisticsCostCents;
      }
    }

    return {
      alreadyKnownRows,
      newRows,
      newNetGainCents,
      newPaymentProcessingFeeCents,
      newLogisticsCostCents,
    };
  }

  async previewNinetyNineFoodXlsxUpload(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    file?: { buffer?: Buffer; originalname?: string; mimetype?: string; size?: number },
  ) {
    const fileMeta = validateStatementUploadFile(file);
    if (fileMeta.format !== 'xlsx' || !file?.buffer) {
      throw new BadRequestException('Envie um arquivo .xlsx válido da 99Food.');
    }

    const parsed = parseNinetyNineFoodXlsx(file.buffer);
    const distinctExtIds = Array.from(
      new Set(parsed.rows.map((r) => r.externalDocumentId)),
    );

    const [{ data: matchingOrders }, { data: existingEntries }] = await Promise.all([
      distinctExtIds.length > 0
        ? this.db
            .from('orders')
            .select('id, external_order_id')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .eq('external_provider', '99food')
            .in('external_order_id', distinctExtIds)
        : Promise.resolve({ data: [] as any[] }),
      distinctExtIds.length > 0
        ? this.db
            .from('marketplace_settlement_entries')
            .select('external_order_id, component_type, amount_cents')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .eq('provider', '99food')
            .in('external_order_id', distinctExtIds)
        : Promise.resolve({ data: [] as any[] }),
    ]);

    const matchedExtSet = new Set(
      (matchingOrders ?? []).map((o: any) => String(o.external_order_id)),
    );
    const knownKeySet = new Set(
      (existingEntries ?? []).map(
        (e: any) => `${e.external_order_id}::${e.component_type}::${e.amount_cents}`,
      ),
    );

    let alreadyKnownRowsCount = 0;
    let newRowsCount = 0;
    for (const row of parsed.rows) {
      const comp = row.documentType === 'Reembolsos de pedido' ? 'adjustment' : 'demonstrated_payout';
      const key = `${row.externalDocumentId}::${comp}::${row.orderGainCents}`;
      if (knownKeySet.has(key)) {
        alreadyKnownRowsCount += 1;
      } else {
        newRowsCount += 1;
      }
    }

    return {
      adapterKind: '99food_xlsx' as const,
      provider: '99food' as const,
      trustLevel: 'user_uploaded_structurally_validated' as const,
      fileMeta,
      sheetsPresent: parsed.sheetsPresent,
      monthlyFeeSheetHasDataRows: parsed.monthlyFeeSheetHasDataRows,
      summary: parsed.summary,
      reconciliationPreview: {
        matchedOrdersCount: matchedExtSet.size,
        unmatchedOrdersCount: distinctExtIds.filter((id) => !matchedExtSet.has(id)).length,
        alreadyKnownRowsCount,
        newRowsCount,
        formulaDivergences: parsed.formulaDivergences.slice(0, 50),
      },
      bankSettlementVerified: false,
      pendingBankProofCents: parsed.summary.netDemonstratedGainCents,
      canConfirmPersistence: false,
      confirmBlockedReason:
        'Pré-visualização concluída. Persistência bloqueada: (1) o XLSX não contém comprovante bancário nem identificador oficial único de fatura/lote da 99Food; (2) requer persistência compartilhada de sessões (eventual migration #32) para operação multi-instância.',
      previewedByUserId: actorUserId,
    };
  }

  /**
   * Uso exclusivo de parsers oficiais autenticados no backend (ou suítes internas de teste)
   * após validação criptográfica do arquivo enviado. Nunca expor via JSON arbitrário do cliente.
   */
  async createVerifiedImportSession(params: {
    tenantId: string;
    storeId: string;
    actorUserId: string;
    fileSha256: string;
    payload: CanonicalStatementImportPayload;
    nowMs?: number;
  }): Promise<{
    importSessionId: string;
    previewToken: string;
    expiresAt: string;
    preview: StatementPreviewResult;
  }> {
    const normalized = this.normalizeAndValidateCanonical(params.payload);
    const frozenPayload: CanonicalStatementImportPayload = structuredClone(params.payload);
    const payloadSha256 = createHash('sha256')
      .update(JSON.stringify(frozenPayload))
      .digest('hex');

    const preview = await this.previewStatementImport(
      params.tenantId,
      params.storeId,
      frozenPayload,
    );
    const sessionId = randomUUID();
    const previewToken = randomBytes(32).toString('hex');
    const nowMs = params.nowMs ?? Date.now();
    const expiresAtMs = nowMs + IMPORT_SESSION_TTL_MS;

    this.verifiedSessions.set(sessionId, {
      sessionId,
      tenantId: params.tenantId,
      storeId: params.storeId,
      provider: normalized.provider,
      actorUserId: params.actorUserId,
      fileSha256: params.fileSha256,
      payloadSha256,
      previewToken,
      expiresAtMs,
      consumed: false,
      frozenPayload,
    });

    return {
      importSessionId: sessionId,
      previewToken,
      expiresAt: new Date(expiresAtMs).toISOString(),
      preview,
    };
  }

  private resolveVerifiedSession(
    sessionId: unknown,
    tenantId: string,
    storeId: string,
    actorUserId: string,
    expectedProvider?: unknown,
    previewToken?: unknown,
    requireToken = false,
  ): VerifiedImportSession {
    if (typeof sessionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
      throw new BadRequestException('importSessionId inválido ou ausente. Envie o arquivo oficial para iniciar uma sessão.');
    }
    const session = this.verifiedSessions.get(sessionId);
    if (!session) {
      throw new NotFoundException('Sessão de importação não encontrada ou expirada.');
    }
    if (
      session.tenantId !== tenantId ||
      session.storeId !== storeId ||
      session.actorUserId !== actorUserId
    ) {
      throw new ForbiddenException('Sessão de importação não pertence ao tenant, loja ou usuário atual.');
    }
    if (expectedProvider !== undefined && expectedProvider !== null && expectedProvider !== session.provider) {
      throw new BadRequestException('Provider divergente da sessão de importação validada.');
    }
    if (Date.now() > session.expiresAtMs) {
      this.verifiedSessions.delete(sessionId);
      throw new BadRequestException('Sessão de importação expirada. Reenvie o arquivo oficial.');
    }
    if (session.consumed) {
      throw new ConflictException('Sessão de importação já utilizada e encerrada.');
    }
    if (requireToken) {
      if (typeof previewToken !== 'string' || previewToken.length !== session.previewToken.length) {
        throw new ForbiddenException('Token de confirmação de pré-visualização inválido.');
      }
      const a = Buffer.from(previewToken, 'utf8');
      const b = Buffer.from(session.previewToken, 'utf8');
      if (!timingSafeEqual(a, b)) {
        throw new ForbiddenException('Token de confirmação de pré-visualização inválido.');
      }
    }
    const currentHash = createHash('sha256')
      .update(JSON.stringify(session.frozenPayload))
      .digest('hex');
    if (currentHash !== session.payloadSha256) {
      throw new ConflictException('Integridade da sessão de pré-visualização violada.');
    }
    return session;
  }

  async previewFromHttpRequest(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    body: unknown,
  ): Promise<StatementPreviewResult & { importSessionId: string; previewToken: string }> {
    const raw = (body ?? {}) as Record<string, unknown>;
    this.assertProviderAvailableForImport(raw.provider);
    this.assertNoArbitraryClientFinancialBody(raw);
    const session = this.resolveVerifiedSession(
      raw.importSessionId,
      tenantId,
      storeId,
      actorUserId,
      raw.provider,
    );
    const preview = await this.previewStatementImport(tenantId, storeId, session.frozenPayload);
    return {
      ...preview,
      importSessionId: session.sessionId,
      previewToken: session.previewToken,
    };
  }

  async confirmFromHttpRequest(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    body: unknown,
  ): Promise<StatementConfirmResult> {
    const raw = (body ?? {}) as Record<string, unknown>;
    this.assertProviderAvailableForImport(raw.provider);
    this.assertNoArbitraryClientFinancialBody(raw);
    if (raw.confirm !== true) {
      throw new BadRequestException('Confirmação explícita (confirm=true) é obrigatória.');
    }
    const session = this.resolveVerifiedSession(
      raw.importSessionId,
      tenantId,
      storeId,
      actorUserId,
      raw.provider,
      raw.previewToken,
      true,
    );
    session.consumed = true;
    return this.confirmStatementImport(tenantId, storeId, actorUserId, {
      ...session.frozenPayload,
      confirm: true,
    });
  }

  private normalizeAndValidateCanonical(raw: CanonicalStatementImportPayload): {
    provider: StatementProvider;
    statementRef: string;
    documentRevision: number;
    periodStart: string | null;
    periodEnd: string | null;
    currency: string;
    capturedAt: string;
    fileSha256: string;
    batches: NormalizedStatementBatchInput[];
    lines: NormalizedStatementLineInput[];
    validationErrors: string[];
    unknownComponents: Array<{ lineIndex: number; externalOrderId: string; componentType: string }>;
    duplicateLines: Array<{ externalOrderId: string; componentType: string; lineIndex: number }>;
  } {
    if (!raw || raw.adapterKind !== 'canonical_statement_v1') {
      throw new BadRequestException('Adapter de extrato inválido para pré-visualização/importação.');
    }
    if (raw.provider !== '99food' && raw.provider !== 'ifood') {
      throw new BadRequestException('Provider de marketplace inválido.');
    }
    const statementRef = String(raw.statementRef ?? '').trim();
    if (!statementRef) {
      throw new BadRequestException('Referência da fatura (statementRef) é obrigatória.');
    }
    const documentRevision = Number(raw.documentRevision ?? 1);
    if (!Number.isInteger(documentRevision) || documentRevision < 1) {
      throw new BadRequestException('Revisão documental inválida.');
    }
    const currency = String(raw.currency ?? 'BRL').trim().toUpperCase();
    if (currency.length !== 3) {
      throw new BadRequestException('Moeda inválida (esperado código ISO de 3 letras, ex: BRL).');
    }

    const rawLines = Array.isArray(raw.lines) ? raw.lines : [];
    const rawBatches = Array.isArray(raw.batches) ? raw.batches : [];
    if (rawLines.length === 0) {
      throw new BadRequestException('O extrato deve conter ao menos um lançamento.');
    }
    if (rawLines.length > 10_000) {
      throw new BadRequestException('Quantidade de lançamentos excede o limite de 10.000 linhas.');
    }
    if (rawBatches.length > MAX_BATCHES_PER_STATEMENT) {
      throw new BadRequestException(
        `Quantidade de lotes excede o limite de ${MAX_BATCHES_PER_STATEMENT}.`,
      );
    }

    const validationErrors: string[] = [];
    const unknownComponents: Array<{
      lineIndex: number;
      externalOrderId: string;
      componentType: string;
    }> = [];
    const duplicateLines: Array<{
      externalOrderId: string;
      componentType: string;
      lineIndex: number;
    }> = [];

    const seenLineKeys = new Set<string>();
    const sanitizedLines: NormalizedStatementLineInput[] = [];

    rawLines.forEach((line, idx) => {
      const extId = String(line?.externalOrderId ?? '').trim();
      const compType = String(line?.componentType ?? '').trim();
      if (!extId) {
        validationErrors.push(`Linha ${idx + 1}: identificador externo do pedido ausente.`);
        return;
      }
      if (!compType) {
        validationErrors.push(`Linha ${idx + 1}: tipo de componente financeiro ausente.`);
        return;
      }

      const lineKey = `${extId}::${compType}`;
      if (seenLineKeys.has(lineKey)) {
        duplicateLines.push({ externalOrderId: extId, componentType: compType, lineIndex: idx });
      } else {
        seenLineKeys.add(lineKey);
      }

      if (!RECOGNIZED_COMPONENTS.has(compType)) {
        unknownComponents.push({ lineIndex: idx, externalOrderId: extId, componentType: compType });
      }

      if (line.amountCents !== null && line.amountCents !== undefined) {
        if (
          typeof line.amountCents !== 'number' ||
          !Number.isInteger(line.amountCents) ||
          line.amountCents < MIN_MONEY_CENTS ||
          line.amountCents > MAX_MONEY_CENTS
        ) {
          validationErrors.push(
            `Linha ${idx + 1} (${extId}): valor monetário deve ser inteiro válido dentro dos limites seguros.`,
          );
          return;
        }
        if (
          NON_NEGATIVE_COMPONENTS.has(compType as RecognizedStatementComponent) &&
          line.amountCents < 0
        ) {
          validationErrors.push(
            `Linha ${idx + 1} (${extId}): componente ${compType} não aceita valor negativo (${line.amountCents}).`,
          );
          return;
        }
      }

      let competenceAtIso: string | null = null;
      if (line.competenceAt !== null && line.competenceAt !== undefined && line.competenceAt !== '') {
        try {
          competenceAtIso = this.assertValidIsoDate(line.competenceAt, `Linha ${idx + 1} (competenceAt)`);
        } catch (err: any) {
          validationErrors.push(err?.message ?? `Linha ${idx + 1}: competenceAt inválido.`);
          return;
        }
      }

      sanitizedLines.push({
        externalOrderId: extId,
        componentType: compType,
        amountCents: line.amountCents ?? null,
        competenceAt: competenceAtIso,
        batchRef: line.batchRef ? String(line.batchRef).trim() : null,
        notes: line.notes ? sanitizeCsvCell(String(line.notes).slice(0, 400)) : null,
      });
    });

    const seenBatchRefs = new Set<string>();
    const sanitizedBatches: NormalizedStatementBatchInput[] = rawBatches.map((b, idx) => {
      const batchRef = String(b?.batchRef ?? '').trim();
      if (!batchRef) {
        validationErrors.push(`Lote ${idx + 1}: batchRef obrigatório.`);
      } else if (seenBatchRefs.has(batchRef)) {
        validationErrors.push(`Lote ${batchRef}: batchRef duplicado no documento.`);
      } else {
        seenBatchRefs.add(batchRef);
      }
      if (
        !['scheduled', 'processing', 'transferred', 'failed', 'reversed'].includes(
          String(b?.transferStatus),
        )
      ) {
        validationErrors.push(`Lote ${batchRef || idx + 1}: transferStatus inválido.`);
      }
      if (
        typeof b?.netTransferCents !== 'number' ||
        !Number.isInteger(b.netTransferCents) ||
        b.netTransferCents < MIN_MONEY_CENTS ||
        b.netTransferCents > MAX_MONEY_CENTS
      ) {
        validationErrors.push(`Lote ${batchRef || idx + 1}: netTransferCents inválido ou fora dos limites.`);
      }
      if (b?.grossBatchCents !== null && b?.grossBatchCents !== undefined) {
        this.assertSafeMoneyCents(b.grossBatchCents, `Lote ${batchRef || idx + 1} (grossBatchCents)`);
      }
      if (b?.adjustmentsCents !== null && b?.adjustmentsCents !== undefined) {
        this.assertSafeMoneyCents(b.adjustmentsCents, `Lote ${batchRef || idx + 1} (adjustmentsCents)`);
      }
      let scheduledAtIso: string | null = null;
      let transferredAtIso: string | null = null;
      try {
        scheduledAtIso = this.assertValidIsoDate(b?.scheduledAt, `Lote ${batchRef || idx + 1} (scheduledAt)`);
        transferredAtIso = this.assertValidIsoDate(b?.transferredAt, `Lote ${batchRef || idx + 1} (transferredAt)`);
      } catch (err: any) {
        validationErrors.push(err?.message ?? `Lote ${batchRef || idx + 1}: data inválida.`);
      }
      if (b?.transferStatus === 'transferred' && !transferredAtIso) {
        validationErrors.push(
          `Lote ${batchRef || idx + 1}: lote marcado como 'transferred' exige transferredAt oficial válido.`,
        );
      }
      return {
        batchRef,
        transferStatus: b.transferStatus,
        netTransferCents: b.netTransferCents,
        grossBatchCents: b.grossBatchCents ?? null,
        adjustmentsCents: b.adjustmentsCents ?? null,
        scheduledAt: scheduledAtIso,
        transferredAt: transferredAtIso,
        bankReferenceMasked: b.bankReferenceMasked
          ? String(b.bankReferenceMasked).slice(0, 100)
          : null,
      };
    });

    const periodStartIso = this.assertValidIsoDate(raw.periodStart, 'periodStart');
    const periodEndIso = this.assertValidIsoDate(raw.periodEnd, 'periodEnd');
    const capturedAtIso =
      this.assertValidIsoDate(raw.capturedAt, 'capturedAt') ?? new Date().toISOString();

    const canonicalFingerprint = JSON.stringify({
      provider: raw.provider,
      statementRef,
      documentRevision,
      currency,
      batches: sanitizedBatches,
      lines: sanitizedLines,
    });
    const fileSha256 = createHash('sha256').update(canonicalFingerprint).digest('hex');

    return {
      provider: raw.provider,
      statementRef,
      documentRevision,
      periodStart: periodStartIso,
      periodEnd: periodEndIso,
      currency,
      capturedAt: capturedAtIso,
      fileSha256,
      batches: sanitizedBatches,
      lines: sanitizedLines,
      validationErrors,
      unknownComponents,
      duplicateLines,
    };
  }

  /**
   * Estágio 3: pré-visualização somente-leitura antes de qualquer persistência.
   */
  async previewStatementImport(
    tenantId: string,
    storeId: string,
    payload: CanonicalStatementImportPayload,
  ): Promise<StatementPreviewResult> {
    const normalized = this.normalizeAndValidateCanonical(payload);
    const uniqueExtOrderIds = Array.from(
      new Set(normalized.lines.map((l) => l.externalOrderId)),
    );

    const [{ data: existingStmt }, { data: matchingOrders }] = await Promise.all([
      this.db
        .from('marketplace_settlement_statements')
        .select('id, status')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('provider', normalized.provider)
        .eq('statement_ref', normalized.statementRef)
        .eq('document_revision', normalized.documentRevision)
        .maybeSingle(),
      uniqueExtOrderIds.length > 0
        ? this.db
            .from('orders')
            .select(
              'id, order_number, external_order_id, external_provider, platform_commission_cents, platform_logistics_cost_cents, merchant_item_discount_cents, merchant_delivery_subsidy_cents',
            )
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .eq('external_provider', normalized.provider)
            .in('external_order_id', uniqueExtOrderIds)
        : Promise.resolve({ data: [] as any[] }),
    ]);

    const orderByExtId = new Map<string, any>();
    for (const o of matchingOrders ?? []) {
      if (o.external_order_id) {
        orderByExtId.set(String(o.external_order_id), o);
      }
    }

    const matchedOrders = Array.from(orderByExtId.values()).map((o) => ({
      orderId: String(o.id),
      orderNumber: Number(o.order_number),
      externalOrderId: String(o.external_order_id),
    }));
    const unmatchedExternalOrderIds = uniqueExtOrderIds.filter((id) => !orderByExtId.has(id));

    const batchByRef = new Map<string, NormalizedStatementBatchInput>();
    for (const b of normalized.batches) {
      if (b.batchRef) batchByRef.set(b.batchRef, b);
    }

    const divergences: StatementDivergence[] = [];
    const unverifiedSettlementLines: StatementPreviewResult['unverifiedSettlementLines'] = [];
    let recognizedLines = 0;

    normalized.lines.forEach((line, idx) => {
      if (RECOGNIZED_COMPONENTS.has(line.componentType) && line.amountCents !== null) {
        recognizedLines += 1;
      }

      if (line.componentType === 'confirmed_payout') {
        const batch = line.batchRef ? batchByRef.get(line.batchRef) : undefined;
        if (!line.batchRef || !batch) {
          unverifiedSettlementLines.push({
            lineIndex: idx,
            externalOrderId: line.externalOrderId,
            batchRef: line.batchRef ?? null,
            reason: 'confirmed_payout sem lote bancário correspondente no documento.',
          });
        } else if (batch.transferStatus !== 'transferred' || !batch.transferredAt) {
          unverifiedSettlementLines.push({
            lineIndex: idx,
            externalOrderId: line.externalOrderId,
            batchRef: line.batchRef,
            reason: `Lote em estado '${batch.transferStatus}' ainda não comprova transferência bancária.`,
          });
        }
      }

      const ord = orderByExtId.get(line.externalOrderId);
      if (ord && line.amountCents !== null) {
        const orderColMap: Record<string, number | null | undefined> = {
          commission: ord.platform_commission_cents,
          logistics_cost: ord.platform_logistics_cost_cents,
          merchant_item_discount: ord.merchant_item_discount_cents,
          merchant_delivery_subsidy: ord.merchant_delivery_subsidy_cents,
        };
        if (line.componentType in orderColMap) {
          const existingVal = orderColMap[line.componentType] ?? null;
          if (existingVal !== null && existingVal !== line.amountCents) {
            divergences.push({
              orderId: String(ord.id),
              orderNumber: Number(ord.order_number),
              externalOrderId: line.externalOrderId,
              component: line.componentType,
              orderValueCents: existingVal,
              statementValueCents: line.amountCents,
              deltaCents: line.amountCents - existingVal,
            });
          }
        }
      }
    });

    const canConfirm =
      normalized.validationErrors.length === 0 &&
      normalized.unknownComponents.length === 0 &&
      normalized.duplicateLines.length === 0 &&
      unverifiedSettlementLines.length === 0;

    return {
      provider: normalized.provider,
      statementRef: normalized.statementRef,
      documentRevision: normalized.documentRevision,
      fileSha256: normalized.fileSha256,
      alreadyImported: Boolean(existingStmt),
      existingStatus: existingStmt?.status ?? null,
      totalLines: normalized.lines.length,
      recognizedLines,
      duplicateLines: normalized.duplicateLines,
      unknownComponents: normalized.unknownComponents,
      matchedOrders,
      unmatchedExternalOrderIds,
      divergences,
      unverifiedSettlementLines,
      validationErrors: normalized.validationErrors,
      batchesCount: normalized.batches.length,
      canConfirm,
    };
  }

  /**
   * Estágio 4 e 5: confirmação explícita e conciliação transacional idempotente por pedido,
   * sempre classificando `source = 'official_statement_import'` no backend.
   */
  async confirmStatementImport(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: CanonicalStatementImportPayload & { confirm: boolean },
  ): Promise<StatementConfirmResult> {
    if (input?.confirm !== true) {
      throw new BadRequestException('Confirmação explícita (confirm=true) é obrigatória.');
    }

    const preview = await this.previewStatementImport(tenantId, storeId, input);
    if (
      preview.validationErrors.length > 0 ||
      preview.duplicateLines.length > 0 ||
      preview.unknownComponents.length > 0 ||
      preview.unverifiedSettlementLines.length > 0
    ) {
      throw new BadRequestException({
        message: 'Extrato contém erros de validação, linhas duplicadas, componentes desconhecidos ou liquidação não comprovada.',
        validationErrors: preview.validationErrors,
        duplicateLines: preview.duplicateLines,
        unknownComponents: preview.unknownComponents,
        unverifiedSettlementLines: preview.unverifiedSettlementLines,
      });
    }

    const normalized = this.normalizeAndValidateCanonical(input);
    const lockKey = `${tenantId}:${storeId}:${normalized.provider}:${normalized.statementRef}:rev${normalized.documentRevision}`;
    if (this.inFlightConfirmations.has(lockKey)) {
      throw new ConflictException('Importação deste extrato já está em andamento. Aguarde a conclusão.');
    }
    this.inFlightConfirmations.add(lockKey);

    try {

    // Idempotência para documento já integralmente conciliado
    const { data: existingStmt } = await this.db
      .from('marketplace_settlement_statements')
      .select('id, status')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider', normalized.provider)
      .eq('statement_ref', normalized.statementRef)
      .eq('document_revision', normalized.documentRevision)
      .maybeSingle();

    if (existingStmt?.status === 'reconciled') {
      return {
        statementId: String(existingStmt.id),
        provider: normalized.provider,
        statementRef: normalized.statementRef,
        documentRevision: normalized.documentRevision,
        status: 'reconciled',
        idempotentHit: true,
        importedOrdersCount: 0,
        skippedOrdersCount: preview.matchedOrders.length,
        unmatchedExternalOrderIds: preview.unmatchedExternalOrderIds,
        failedOrders: [],
        reconciledComponentsCount: 0,
        divergencesCount: preview.divergences.length,
        batchesProcessed: 0,
      };
    }

    let statementId = existingStmt?.id ? String(existingStmt.id) : null;
    if (!statementId) {
      const { data: createdStmt, error: stmtErr } = await this.db
        .from('marketplace_settlement_statements')
        .insert({
          tenant_id: tenantId,
          store_id: storeId,
          provider: normalized.provider,
          statement_ref: normalized.statementRef,
          document_revision: normalized.documentRevision,
          source: 'official_statement_import',
          file_sha256: normalized.fileSha256,
          period_start: normalized.periodStart,
          period_end: normalized.periodEnd,
          currency: normalized.currency,
          status: 'imported',
          imported_by_user_id: actorUserId,
          captured_at: normalized.capturedAt,
        })
        .select('id')
        .single();

      if (stmtErr || !createdStmt) {
        throw new InternalServerErrorException(
          `Falha ao registrar fatura oficial: ${stmtErr?.message ?? 'erro_stmt'}`,
        );
      }
      statementId = String(createdStmt.id);
    }

    // Persiste lotes bancários (separados dos demonstrativos por pedido)
    const batchIdByRef = new Map<string, { id: string; batch: NormalizedStatementBatchInput }>();
    for (const batch of normalized.batches) {
      const { data: existingBatch } = await this.db
        .from('marketplace_payout_batches')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('provider', normalized.provider)
        .eq('batch_ref', batch.batchRef)
        .maybeSingle();

      if (existingBatch) {
        batchIdByRef.set(batch.batchRef, { id: String(existingBatch.id), batch });
      } else {
        const { data: createdBatch, error: batchErr } = await this.db
          .from('marketplace_payout_batches')
          .insert({
            tenant_id: tenantId,
            store_id: storeId,
            statement_id: statementId,
            provider: normalized.provider,
            batch_ref: batch.batchRef,
            statement_ref: normalized.statementRef,
            source: 'official_statement_import',
            gross_batch_cents: batch.grossBatchCents ?? null,
            adjustments_cents: batch.adjustmentsCents ?? null,
            net_transfer_cents: batch.netTransferCents,
            currency: normalized.currency,
            transfer_status: batch.transferStatus,
            scheduled_at: batch.scheduledAt ?? null,
            transferred_at: batch.transferredAt ?? null,
            bank_reference_masked: batch.bankReferenceMasked ?? null,
            captured_at: normalized.capturedAt,
            created_by_user_id: actorUserId,
          })
          .select('id')
          .single();

        if (batchErr || !createdBatch) {
          throw new InternalServerErrorException(
            `Falha ao registrar lote bancário ${batch.batchRef}: ${batchErr?.message ?? 'erro_batch'}`,
          );
        }
        batchIdByRef.set(batch.batchRef, { id: String(createdBatch.id), batch });
      }
    }

    // Agrupa lançamentos por pedido externo encontrado no escopo estrito (tenant, store, provider)
    const matchedExtSet = new Set(preview.matchedOrders.map((o) => o.externalOrderId));
    const linesByOrder = new Map<string, NormalizedStatementLineInput[]>();
    for (const line of normalized.lines) {
      if (!matchedExtSet.has(line.externalOrderId)) continue;
      const list = linesByOrder.get(line.externalOrderId) ?? [];
      list.push(line);
      linesByOrder.set(line.externalOrderId, list);
    }

    const compToRpcKey: Record<string, string> = {
      commission: 'platformCommissionCents',
      logistics_cost: 'logisticsCostCents',
      payment_processing_fee: 'paymentProcessingFeeCents',
      service_fee: 'serviceFeeCents',
      merchant_item_discount: 'merchantItemDiscountCents',
      platform_item_discount: 'platformItemDiscountCents',
      merchant_delivery_subsidy: 'merchantDeliverySubsidyCents',
      platform_delivery_subsidy: 'platformDeliverySubsidyCents',
      adjustment: 'platformAdjustmentsCents',
      demonstrated_payout: 'demonstratedPayoutCents',
      confirmed_payout: 'confirmedPayoutCents',
    };

    let importedOrdersCount = 0;
    let skippedOrdersCount = 0;
    let reconciledComponentsCount = 0;
    const failedOrders: Array<{ externalOrderId: string; error: string }> = [];

    for (const [extOrderId, orderLines] of linesByOrder.entries()) {
      const rpcPayload: Record<string, unknown> = {
        source: 'official_statement_import',
        statementId,
        statementRef: normalized.statementRef,
        documentRevision: normalized.documentRevision,
        currency: normalized.currency,
        capturedAt: normalized.capturedAt,
        actorUserId,
      };

      let competenceAt: string | null = null;
      let orderBatchRef: string | null = null;

      for (const line of orderLines) {
        if (line.amountCents === null) continue;
        const rpcKey = compToRpcKey[line.componentType];
        if (!rpcKey) continue;

        if (line.componentType === 'confirmed_payout') {
          const bInfo = line.batchRef ? batchIdByRef.get(line.batchRef) : undefined;
          // Lotes não transferidos ('scheduled', 'processing', 'failed', 'reversed')
          // não preenchem liquidação confirmada.
          if (
            !bInfo ||
            bInfo.batch.transferStatus !== 'transferred' ||
            !bInfo.batch.transferredAt
          ) {
            continue;
          }
          rpcPayload.batchId = bInfo.id;
          rpcPayload.batchRef = bInfo.batch.batchRef;
          rpcPayload.settledAt = bInfo.batch.transferredAt;
          orderBatchRef = bInfo.batch.batchRef;
        } else if (line.batchRef && !orderBatchRef) {
          const bInfo = batchIdByRef.get(line.batchRef);
          if (bInfo) {
            rpcPayload.batchId = bInfo.id;
            rpcPayload.batchRef = bInfo.batch.batchRef;
          }
        }

        if (line.competenceAt && !competenceAt) {
          competenceAt = line.competenceAt;
        }
        rpcPayload[rpcKey] = line.amountCents;
      }

      if (competenceAt) rpcPayload.competenceAt = competenceAt;

      const { data: rpcRes, error: rpcErr } = await this.db.rpc(
        'reconcile_external_order_financials',
        {
          p_tenant_id: tenantId,
          p_store_id: storeId,
          p_provider: normalized.provider,
          p_external_order_id: extOrderId,
          p_payload: rpcPayload,
        },
      );

      if (rpcErr || !rpcRes) {
        failedOrders.push({
          externalOrderId: extOrderId,
          error: rpcErr?.message ?? 'erro_conciliacao_rpc',
        });
        continue;
      }

      const applied = Number((rpcRes as any).appliedCount ?? 0);
      if (applied > 0) {
        importedOrdersCount += 1;
        reconciledComponentsCount += applied;
      } else {
        skippedOrdersCount += 1;
      }
    }

    const finalStatus: 'reconciled' | 'partially_reconciled' =
      failedOrders.length > 0 || preview.unmatchedExternalOrderIds.length > 0
        ? 'partially_reconciled'
        : 'reconciled';

    await this.db
      .from('marketplace_settlement_statements')
      .update({
        status: finalStatus,
        metadata_sanitized: {
          importedOrdersCount,
          skippedOrdersCount,
          unmatchedCount: preview.unmatchedExternalOrderIds.length,
          failedOrdersCount: failedOrders.length,
          divergencesCount: preview.divergences.length,
        },
      })
      .eq('id', statementId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId);

      return {
        statementId,
        provider: normalized.provider,
        statementRef: normalized.statementRef,
        documentRevision: normalized.documentRevision,
        status: finalStatus,
        idempotentHit: false,
        importedOrdersCount,
        skippedOrdersCount,
        unmatchedExternalOrderIds: preview.unmatchedExternalOrderIds,
        failedOrders,
        reconciledComponentsCount,
        divergencesCount: preview.divergences.length,
        batchesProcessed: batchIdByRef.size,
      };
    } finally {
      this.inFlightConfirmations.delete(lockKey);
    }
  }

  async listMarketplaceStatements(tenantId: string, storeId: string) {
    const [{ data: statements, error: stmtErr }, { data: batches, error: batchErr }] =
      await Promise.all([
        this.db
          .from('marketplace_settlement_statements')
          .select(
            'id, provider, statement_ref, document_revision, source, period_start, period_end, currency, gross_sales_cents, total_fees_cents, total_adjustments_cents, expected_period_payout_cents, status, metadata_sanitized, captured_at, created_at',
          )
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .order('created_at', { ascending: false })
          .limit(50),
        this.db
          .from('marketplace_payout_batches')
          .select(
            'id, statement_id, provider, batch_ref, statement_ref, net_transfer_cents, currency, transfer_status, scheduled_at, transferred_at, created_at',
          )
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .order('created_at', { ascending: false })
          .limit(50),
      ]);

    if (stmtErr || batchErr) {
      throw new InternalServerErrorException('Não foi possível consultar extratos de marketplace.');
    }

    return {
      statements: statements ?? [],
      batches: batches ?? [],
    };
  }

  async getMarketplaceStatementDetail(tenantId: string, storeId: string, statementId: string) {
    const { data: statement, error } = await this.db
      .from('marketplace_settlement_statements')
      .select('*')
      .eq('id', statementId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar detalhe do extrato.');
    }
    if (!statement) {
      throw new NotFoundException('Extrato financeiro não encontrado para esta loja.');
    }

    const [{ data: batches }, { data: entries }] = await Promise.all([
      this.db
        .from('marketplace_payout_batches')
        .select(
          'id, provider, batch_ref, net_transfer_cents, currency, transfer_status, scheduled_at, transferred_at',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('statement_id', statementId),
      this.db
        .from('marketplace_settlement_entries')
        .select(
          'id, order_id, external_order_id, component_type, amount_cents, currency, source, batch_ref, settled_at, created_at',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('statement_id', statementId)
        .order('created_at', { ascending: true })
        .limit(500),
    ]);

    return {
      statement,
      batches: batches ?? [],
      entries: entries ?? [],
    };
  }
}


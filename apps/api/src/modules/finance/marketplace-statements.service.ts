import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  sanitizeCsvCell,
  validateStatementUploadFile,
  ValidatedStatementFile,
} from './statement-file-validator.js';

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
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  /**
   * Estágio 1: validação de arquivo para upload de extrato.
   * Quando o adapter específico da 99Food (XLSX/CSV) for acionado sem amostra oficial homologada,
   * valida integralmente a segurança do arquivo e bloqueia o parsing com erro explícito (422).
   */
  validateUploadedStatementFile(
    provider: StatementProvider,
    adapterKind: StatementAdapterKind,
    file?: { buffer?: Buffer; originalname?: string; mimetype?: string; size?: number },
  ): {
    fileMeta: ValidatedStatementFile;
    parserReady: boolean;
    blockedReason?: string;
  } {
    const fileMeta = validateStatementUploadFile(file);

    if (adapterKind === '99food_xlsx' || adapterKind === '99food_csv') {
      throw new UnprocessableEntityException({
        code: 'OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED',
        message:
          'Arquivo validado com segurança, mas o parser específico de extratos da 99Food (XLSX/CSV) está bloqueado aguardando amostra oficial sanitizada e dicionário de colunas.',
        provider,
        fileMeta,
      });
    }

    return {
      fileMeta,
      parserReady: true,
    };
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
        if (typeof line.amountCents !== 'number' || !Number.isInteger(line.amountCents)) {
          validationErrors.push(
            `Linha ${idx + 1} (${extId}): valor monetário deve ser inteiro em centavos.`,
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

      sanitizedLines.push({
        externalOrderId: extId,
        componentType: compType,
        amountCents: line.amountCents ?? null,
        competenceAt: line.competenceAt ?? null,
        batchRef: line.batchRef ? String(line.batchRef).trim() : null,
        notes: line.notes ? sanitizeCsvCell(String(line.notes).slice(0, 400)) : null,
      });
    });

    const sanitizedBatches: NormalizedStatementBatchInput[] = rawBatches.map((b, idx) => {
      const batchRef = String(b?.batchRef ?? '').trim();
      if (!batchRef) {
        validationErrors.push(`Lote ${idx + 1}: batchRef obrigatório.`);
      }
      if (
        !['scheduled', 'processing', 'transferred', 'failed', 'reversed'].includes(
          String(b?.transferStatus),
        )
      ) {
        validationErrors.push(`Lote ${batchRef || idx + 1}: transferStatus inválido.`);
      }
      if (typeof b?.netTransferCents !== 'number' || !Number.isInteger(b.netTransferCents)) {
        validationErrors.push(`Lote ${batchRef || idx + 1}: netTransferCents inválido.`);
      }
      if (b?.transferStatus === 'transferred' && !b?.transferredAt) {
        validationErrors.push(
          `Lote ${batchRef || idx + 1}: lote marcado como 'transferred' exige transferredAt oficial.`,
        );
      }
      return {
        batchRef,
        transferStatus: b.transferStatus,
        netTransferCents: b.netTransferCents,
        grossBatchCents: b.grossBatchCents ?? null,
        adjustmentsCents: b.adjustmentsCents ?? null,
        scheduledAt: b.scheduledAt ?? null,
        transferredAt: b.transferredAt ?? null,
        bankReferenceMasked: b.bankReferenceMasked
          ? String(b.bankReferenceMasked).slice(0, 100)
          : null,
      };
    });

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
      periodStart: raw.periodStart ?? null,
      periodEnd: raw.periodEnd ?? null,
      currency,
      capturedAt: raw.capturedAt ?? new Date().toISOString(),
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
      preview.unknownComponents.length > 0
    ) {
      throw new BadRequestException({
        message: 'Extrato contém erros de validação, linhas duplicadas ou componentes desconhecidos.',
        validationErrors: preview.validationErrors,
        duplicateLines: preview.duplicateLines,
        unknownComponents: preview.unknownComponents,
      });
    }

    const normalized = this.normalizeAndValidateCanonical(input);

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


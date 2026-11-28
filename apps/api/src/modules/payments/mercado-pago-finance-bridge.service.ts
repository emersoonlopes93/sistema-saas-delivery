import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { FinanceLedgerService } from '../finance/finance-ledger.service.js';
import { FinanceRoutingService } from '../finance/finance-routing.service.js';

function deterministicUuid(seed: string): string {
  const hex = createHash('sha256').update(seed, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Toda escrita/leitura obrigatória deve falhar explicitamente; nunca é ignorada. */
function must<T>(res: { data: T | null; error: { message?: string } | null }, context: string): T | null {
  if (res.error) {
    throw new Error(`${context}: ${res.error.message ?? 'erro de persistência'}`);
  }
  return res.data;
}

export type BridgeTaskStatus = 'pending' | 'pending_routing' | 'completed' | 'skipped_shadow';

export type BridgeResult = {
  enqueued: boolean;
  reason?: string;
  /** `true` quando uma persistência obrigatória falhou: a tarefa permanece recuperável e NÃO é concluída. */
  failed?: boolean;
};

type TaskKind = 'confirmed' | 'released' | 'refunded';

@Injectable()
export class MercadoPagoFinanceBridgeService {
  private readonly logger = new Logger(MercadoPagoFinanceBridgeService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly financeLedger: FinanceLedgerService,
    private readonly financeRouting: FinanceRoutingService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async isBeforeStoreCutoff(tenantId: string, storeId: string, eventIso: string): Promise<boolean> {
    let cutoffAt: string | null = null;
    let cutoffTimezone = 'America/Sao_Paulo';
    if (typeof (this.financeLedger as any).getRolloutPolicy === 'function') {
      const policy = await (this.financeLedger as any).getRolloutPolicy(tenantId, storeId);
      cutoffAt = policy?.cutoffAt ? String(policy.cutoffAt) : null;
      if (policy?.cutoffTimezone) cutoffTimezone = String(policy.cutoffTimezone);
    } else if (typeof (this.db as any)?.from === 'function') {
      const tableQuery = this.db.from('finance_ledger_rollout_policies');
      if (tableQuery && typeof tableQuery.select === 'function') {
        const { data } = await tableQuery
          .select('cutoff_at, cutoff_timezone')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .maybeSingle();
        cutoffAt = data?.cutoff_at ? String(data.cutoff_at) : null;
        if (data?.cutoff_timezone) cutoffTimezone = String(data.cutoff_timezone);
      }
    }
    if (!cutoffAt) return false;
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: cutoffTimezone || 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const cutoffDate = fmt.format(new Date(cutoffAt));
    const eventDate = fmt.format(new Date(eventIso));
    return eventDate < cutoffDate;
  }

  /**
   * Garante a existência durável da tarefa (idempotente por `semantic_key`).
   * As RPCs atômicas já a criam na mesma transação do fato financeiro; aqui é apenas rede de segurança.
   */
  private async ensureTask(
    tenantId: string,
    storeId: string,
    chargeId: string,
    kind: TaskKind,
    semanticKey: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    must(
      await this.db.from('payment_financial_sync_tasks').upsert(
        {
          tenant_id: tenantId,
          store_id: storeId,
          charge_id: chargeId,
          semantic_key: semanticKey,
          event_kind: kind,
          payload_json: payload,
          status: 'pending',
        },
        { onConflict: 'tenant_id,store_id,semantic_key', ignoreDuplicates: true },
      ),
      `Persistência da tarefa financeira ${semanticKey}`,
    );
  }

  private async setTaskStatus(
    tenantId: string,
    storeId: string,
    semanticKey: string,
    status: BridgeTaskStatus,
    lastError: string | null,
    strict: boolean,
  ): Promise<void> {
    try {
      const res = await this.db
        .from('payment_financial_sync_tasks')
        .update({ status, last_error: lastError, updated_at: new Date().toISOString() })
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('semantic_key', semanticKey)
        .select('id');
      must(res, `Atualização da tarefa financeira ${semanticKey}`);
      if (strict && (!Array.isArray(res.data) || res.data.length === 0)) {
        throw new Error(`Tarefa financeira ${semanticKey} inexistente para atualização`);
      }
    } catch (err) {
      if (strict) throw err;
      this.logger.warn(`Falha ao registrar estado da tarefa ${semanticKey}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Executa um passo de reconhecimento. Qualquer exceção deixa a tarefa `pending` (com `last_error`),
   * nunca `completed`; a reexecução é idempotente (semantic_key / idempotency_key determinísticas).
   */
  private async guarded(
    tenantId: string,
    storeId: string,
    taskKey: string,
    step: () => Promise<BridgeResult>,
  ): Promise<BridgeResult> {
    try {
      return await step();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Tarefa financeira ${taskKey} permanece pendente: ${message}`);
      await this.setTaskStatus(tenantId, storeId, taskKey, 'pending', message.slice(0, 500), false);
      return { enqueued: false, failed: true, reason: 'persistence_failed' };
    }
  }

  private async hasOrderRevenueAlreadyRecognized(
    tenantId: string,
    storeId: string,
    orderId: string,
  ): Promise<boolean> {
    const rows = must(
      await this.db
        .from('finance_ledger_transactions')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('origin_domain', 'order_payment_allocation')
        .like('origin_entity_id', `${orderId}:%`)
        .limit(1),
      'Consulta de reconhecimento de venda do pedido',
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  /**
   * Resolve (uma única vez) e persiste a conta histórica da cobrança. Se outra execução já gravou o
   * destino, o valor persistido prevalece (`.is(coluna, null)`), preservando a origem histórica.
   */
  private async pinChargeAccount(
    tenantId: string,
    storeId: string,
    chargeId: string,
    column: 'receivable_account_id' | 'wallet_account_id',
    resolvedAccountId: string,
  ): Promise<string> {
    must(
      await this.db
        .from('payment_charges')
        .update({ [column]: resolvedAccountId })
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', chargeId)
        .is(column, null),
      `Persistência de ${column}`,
    );
    const stored = must(
      await this.db
        .from('payment_charges')
        .select(column)
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', chargeId)
        .maybeSingle(),
      `Releitura de ${column}`,
    ) as Record<string, string | null> | null;
    const pinned = stored?.[column] ?? null;
    if (!pinned) throw new Error(`${column} não persistido para a cobrança ${chargeId}`);
    return pinned;
  }

  private async markOutboxQueued(taskKey: string, tenantId: string, storeId: string, chargeId: string, syncStatus: boolean) {
    if (syncStatus) {
      must(
        await this.db
          .from('payment_charges')
          .update({ financial_sync_status: 'outbox_queued' })
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('id', chargeId),
        'Atualização de financial_sync_status',
      );
    }
    await this.setTaskStatus(tenantId, storeId, taskKey, 'completed', null, true);
  }

  private async enqueueOutbox(row: {
    tenantId: string;
    storeId: string;
    semanticKey: string;
    idempotencyKey: string;
    entryKind: string;
    originDomain: string;
    originEntityId: string;
    payload: Record<string, unknown>;
  }): Promise<void> {
    if (['pix_charge_fee','pix_charge_release'].includes(row.originDomain) && typeof this.db.rpc==='function') {
      const target=Number(row.semanticKey.split(':').at(-1));
      must(await this.db.rpc('enqueue_pix_economic_outbox',{p_row:row,p_target:target}), 'Serialização do fato econômico Pix');
      return;
    }
    must(
      await this.db.from('finance_ledger_outbox').upsert(
        {
          tenant_id: row.tenantId,
          store_id: row.storeId,
          semantic_key: row.semanticKey,
          idempotency_key: row.idempotencyKey,
          entry_kind: row.entryKind,
          origin_domain: row.originDomain,
          origin_entity_id: row.originEntityId,
          status: 'pending',
          payload_json: row.payload,
        },
        { onConflict: 'tenant_id,store_id,semantic_key', ignoreDuplicates: true },
      ),
      `Enfileiramento na outbox ${row.semanticKey}`,
    );
  }

  /**
   * Reconhece o recebível de Pix online confirmado em `gateway_receivable` (`projected`), com
   * contrapartidas nominais canônicas. Persiste `receivable_account_id` histórico na cobrança.
   */
  async onPixChargeConfirmed(input: {
    tenantId: string;
    storeId: string;
    chargeId: string;
    orderId: string;
    grossCents: number;
    commissionCents?: number;
    providerCode: string;
    confirmedAt: string;
  }): Promise<BridgeResult> {
    const taskKey = `pix_confirm:${input.chargeId}`;
    return this.guarded(input.tenantId, input.storeId, taskKey, async () => {
      await this.ensureTask(input.tenantId, input.storeId, input.chargeId, 'confirmed', taskKey, {
        chargeId: input.chargeId,
        orderId: input.orderId,
        providerCode: input.providerCode,
        grossCents: input.grossCents,
        commissionCents: input.commissionCents ?? 0,
        confirmedAt: input.confirmedAt,
      });

      const enabled = await this.financeLedger.isStorePostingEnabled(input.tenantId, input.storeId);
      if (!enabled) {
        await this.setTaskStatus(input.tenantId, input.storeId, taskKey, 'skipped_shadow', null, true);
        return { enqueued: false, reason: 'ledger_posting_disabled' };
      }
      if (await this.isBeforeStoreCutoff(input.tenantId, input.storeId, input.confirmedAt)) {
        await this.setTaskStatus(
          input.tenantId,
          input.storeId,
          taskKey,
          'completed',
          'skipped_before_cutoff_included_in_opening_balance',
          true,
        );
        return { enqueued: false, reason: 'before_cutoff_opening_balance' };
      }
      if (!Number.isInteger(input.grossCents) || input.grossCents <= 0) {
        return { enqueued: false, reason: 'invalid_amount' };
      }

      const charge = must(
        await this.db
          .from('payment_charges')
          .select('receivable_account_id, commission_cents')
          .eq('tenant_id', input.tenantId)
          .eq('store_id', input.storeId)
          .eq('id', input.chargeId)
          .maybeSingle(),
        'Leitura da cobrança',
      ) as { receivable_account_id: string | null; commission_cents: number | null } | null;
      if (!charge) throw new Error(`Cobrança ${input.chargeId} não encontrada`);

      let receivableAccountId = charge.receivable_account_id;
      if (!receivableAccountId) {
        const resolved = await this.financeRouting.resolveDestinationForContext({
          tenantId: input.tenantId,
          storeId: input.storeId,
          originDomain: 'pix_charge_confirmation',
          originEntityId: input.chargeId,
          salesChannel: 'storefront',
          paymentMethod: 'pix',
          providerCode: input.providerCode,
          collectionResponsibility: 'gateway',
          receiptModality: 'deferred',
          amountCents: input.grossCents,
        });
        if (!resolved.matched || !resolved.rule || resolved.rule.destinationAccountType !== 'gateway_receivable') {
          const errMsg = !resolved.matched || !resolved.rule
            ? 'NO_ROUTING_RULE: conta gateway_receivable não configurada para Pix online.'
            : `INVALID_ACCOUNT_TYPE: conta destino (${resolved.rule.destinationAccountType}) deve ser gateway_receivable.`;
          must(
            await this.db
              .from('payment_charges')
              .update({ financial_sync_status: 'routing_issue' })
              .eq('tenant_id', input.tenantId)
              .eq('store_id', input.storeId)
              .eq('id', input.chargeId),
            'Registro de pendência de roteamento',
          );
          await this.setTaskStatus(input.tenantId, input.storeId, taskKey, 'pending_routing', errMsg, true);
          return { enqueued: false, reason: !resolved.matched ? 'no_routing_rule' : 'invalid_account_type' };
        }
        receivableAccountId = await this.pinChargeAccount(
          input.tenantId, input.storeId, input.chargeId, 'receivable_account_id', resolved.rule.destinationAccountId,
        );
      }

      const commissionCents = Math.max(0, Math.trunc(input.commissionCents ?? Number(charge.commission_cents ?? 0)));
      const netReceivableBeforeFee = Math.max(0, input.grossCents - commissionCents);
      const alreadyRecognized = await this.hasOrderRevenueAlreadyRecognized(input.tenantId, input.storeId, input.orderId);
      const creditNominal = alreadyRecognized ? 'RECEIVABLE_RECOGNITION' : 'REVENUE_SALES';

      const entries: Array<Record<string, unknown>> = [];
      if (netReceivableBeforeFee > 0) {
        entries.push({
          accountId: receivableAccountId, entrySide: 'debit', amountCents: netReceivableBeforeFee,
          balanceBucket: 'projected', isRevenueImpact: false, isExpenseImpact: false,
        });
      }
      if (commissionCents > 0) {
        entries.push({
          nominalCode: 'EXPENSE_OPERATIONAL', entrySide: 'debit', amountCents: commissionCents,
          balanceBucket: 'projected', isRevenueImpact: false, isExpenseImpact: true,
        });
      }
      entries.push({
        nominalCode: creditNominal, entrySide: 'credit', amountCents: input.grossCents,
        balanceBucket: 'projected', isRevenueImpact: !alreadyRecognized, isExpenseImpact: false,
      });

      const semanticKey = `mp_pix_confirm:${input.chargeId}`;
      const idempotencyKey = deterministicUuid(semanticKey);
      const competenceDate = input.confirmedAt.slice(0, 10);

      await this.enqueueOutbox({
        tenantId: input.tenantId,
        storeId: input.storeId,
        semanticKey,
        idempotencyKey,
        entryKind: 'receivable_recognition',
        originDomain: 'pix_charge_confirmation',
        originEntityId: input.chargeId,
        payload: {
          p_tenant_id: input.tenantId,
          p_store_id: input.storeId,
          p_entry_kind: 'receivable_recognition',
          p_origin_domain: 'pix_charge_confirmation',
          p_origin_entity_id: input.chargeId,
          p_from_account_id: null,
          p_to_account_id: receivableAccountId,
          p_amount_cents: input.grossCents,
          p_competence_date: competenceDate,
          p_effective_date: competenceDate,
          p_reason: `Recebível Pix Online (${input.providerCode}) pedido ${input.orderId.slice(0, 8)}`,
          p_reference: input.chargeId,
          p_idempotency_key: idempotencyKey,
          p_request_hash: sha256(JSON.stringify({ semanticKey, grossCents: input.grossCents, commissionCents })),
          p_actor_user_id: null,
          p_entries: entries,
          p_reversal_of_id: null,
          p_semantic_key: semanticKey,
          p_allow_negative_balance: false,
        },
      });

      await this.markOutboxQueued(taskKey, input.tenantId, input.storeId, input.chargeId, true);
      return { enqueued: true };
    });
  }

  /**
   * Ajusta a tarifa efetiva (apenas pelo DELTA frente ao já lançado para a cobrança) e transfere o
   * líquido liberado da conta histórica `receivable_account_id` (`projected`) para `digital_wallet`
   * (`available`). Nunca gera receita nova nem credita conta bancária diretamente.
   *
   * Premissa: `gatewayFeeCents` reportado em cada revisão de evidência é o total acumulado por
   * cobrança (`fee_details` do pagamento). Tarifa desconhecida (`null`) nunca altera o ledger.
   */
  async onPixChargeReleased(input: {
    tenantId: string;
    storeId: string;
    chargeId: string;
    settledMerchantNetCents: number;
    gatewayFeeCents?: number | null;
    settledPlatformCommissionCents?: number | null;
    settlementReference?: string;
    evidenceHash?: string;
    settledAt: string;
    providerCode: string;
  }): Promise<BridgeResult> {
    const settlementRef = input.settlementReference || input.settledAt;
    const taskKey = `pix_release:${input.chargeId}:${settlementRef}`;
    return this.guarded(input.tenantId, input.storeId, taskKey, async () => {
      await this.ensureTask(input.tenantId, input.storeId, input.chargeId, 'released', taskKey, {
        chargeId: input.chargeId,
        providerCode: input.providerCode,
        settlementReference: settlementRef,
        evidenceHash: input.evidenceHash ?? null,
        gatewayFeeCents: input.gatewayFeeCents ?? null,
        settledPlatformCommissionCents: input.settledPlatformCommissionCents ?? null,
        settledMerchantNetCents: input.settledMerchantNetCents,
        settledAt: input.settledAt,
      });

      const enabled = await this.financeLedger.isStorePostingEnabled(input.tenantId, input.storeId);
      if (!enabled) {
        await this.setTaskStatus(input.tenantId, input.storeId, taskKey, 'skipped_shadow', null, true);
        return { enqueued: false, reason: 'ledger_posting_disabled' };
      }
      if (await this.isBeforeStoreCutoff(input.tenantId, input.storeId, input.settledAt)) {
        await this.setTaskStatus(
          input.tenantId,
          input.storeId,
          taskKey,
          'completed',
          'skipped_before_cutoff_included_in_opening_balance',
          true,
        );
        return { enqueued: false, reason: 'before_cutoff_opening_balance' };
      }
      if (!Number.isInteger(input.settledMerchantNetCents) || input.settledMerchantNetCents <= 0) {
        return { enqueued: false, reason: 'invalid_amount' };
      }

      const charge = must(
        await this.db
          .from('payment_charges')
          .select('receivable_account_id, wallet_account_id, commission_cents, merchant_gateway_fee_cents, settled_merchant_net_cents')
          .eq('tenant_id', input.tenantId)
          .eq('store_id', input.storeId)
          .eq('id', input.chargeId)
          .maybeSingle(),
        'Leitura da cobrança',
      ) as { receivable_account_id: string | null; wallet_account_id: string | null; commission_cents: number | null; merchant_gateway_fee_cents?:number|null;settled_merchant_net_cents?:number|null } | null;
      if (!charge) throw new Error(`Cobrança ${input.chargeId} não encontrada`);
      if(charge.settled_merchant_net_cents!=null) input={...input,settledMerchantNetCents:charge.settled_merchant_net_cents};

      let receivableAccountId = charge.receivable_account_id;
      if (!receivableAccountId) {
        const recRoute = await this.financeRouting.resolveDestinationForContext({
          tenantId: input.tenantId,
          storeId: input.storeId,
          originDomain: 'pix_charge_release_source',
          originEntityId: input.chargeId,
          salesChannel: 'storefront',
          paymentMethod: 'pix',
          providerCode: input.providerCode,
          collectionResponsibility: 'gateway',
          receiptModality: 'deferred',
          amountCents: input.settledMerchantNetCents,
        });
        if (!recRoute.matched || !recRoute.rule || recRoute.rule.destinationAccountType !== 'gateway_receivable') {
          await this.setTaskStatus(input.tenantId, input.storeId, taskKey, 'pending_routing', 'Conta gateway_receivable de origem ausente ou inválida.', true);
          return { enqueued: false, reason: 'no_receivable_account' };
        }
        receivableAccountId = await this.pinChargeAccount(
          input.tenantId, input.storeId, input.chargeId, 'receivable_account_id', recRoute.rule.destinationAccountId,
        );
      }

      let walletAccountId = charge.wallet_account_id;
      if (!walletAccountId) {
        const walletRoute = await this.financeRouting.resolveDestinationForContext({
          tenantId: input.tenantId,
          storeId: input.storeId,
          originDomain: 'pix_charge_release_wallet',
          originEntityId: input.chargeId,
          salesChannel: 'storefront',
          paymentMethod: 'pix',
          providerCode: input.providerCode,
          collectionResponsibility: 'gateway',
          receiptModality: 'settlement',
          amountCents: input.settledMerchantNetCents,
        });
        if (!walletRoute.matched || !walletRoute.rule || walletRoute.rule.destinationAccountType !== 'digital_wallet') {
          await this.setTaskStatus(input.tenantId, input.storeId, taskKey, 'pending_routing', 'Conta digital_wallet de destino ausente ou inválida.', true);
          return { enqueued: false, reason: 'no_wallet_account' };
        }
        walletAccountId = await this.pinChargeAccount(
          input.tenantId, input.storeId, input.chargeId, 'wallet_account_id', walletRoute.rule.destinationAccountId,
        );
      }

      const effectiveDate = input.settledAt.slice(0, 10);

      // --- Tarifa: delta frente ao total já lançado em revisões anteriores (nunca o total de novo) ---
      if (input.gatewayFeeCents !== null && input.gatewayFeeCents !== undefined) {
        const gatewayFeeCents = Math.max(0, Math.trunc(charge.merchant_gateway_fee_cents ?? input.gatewayFeeCents));
        const targetTotalFee = gatewayFeeCents;

        const feeSemKey = `mp_pix_fee:${input.chargeId}:total:${targetTotalFee}`;
        const priorRows = (must(
          await this.db
            .from('finance_ledger_outbox')
            .select('semantic_key, entry_kind, payload_json')
            .eq('tenant_id', input.tenantId)
            .eq('store_id', input.storeId)
            .eq('origin_domain', 'pix_charge_fee')
            .like('origin_entity_id', `${input.chargeId}:%`),
          'Consulta de tarifas já lançadas',
        ) ?? []) as Array<{ semantic_key: string; entry_kind: string; payload_json: Record<string, unknown> }>;

        // Esta mesma evidência (replay) mantém o delta originalmente calculado: nunca recalcula.
        const alreadyHasThisEvidence = typeof this.db.rpc!=='function' && priorRows.some((r) => r.semantic_key === feeSemKey);
        if (!alreadyHasThisEvidence) {
          const postedTotal = priorRows.reduce((sum, r) => {
            const amount = Number(r.payload_json?.p_amount_cents ?? 0);
            return sum + (r.entry_kind === 'expense_payment' ? amount : -amount);
          }, 0);
          const delta = targetTotalFee - postedTotal;
          if (delta !== 0) {
            const magnitude = Math.abs(delta);
            const isIncrease = delta > 0;
            const feeIdemp = deterministicUuid(feeSemKey);
            await this.enqueueOutbox({
              tenantId: input.tenantId,
              storeId: input.storeId,
              semanticKey: feeSemKey,
              idempotencyKey: feeIdemp,
              entryKind: isIncrease ? 'expense_payment' : 'manual_adjustment',
              originDomain: 'pix_charge_fee',
              originEntityId: `${input.chargeId}:${settlementRef}`,
              payload: {
                p_tenant_id: input.tenantId,
                p_store_id: input.storeId,
                p_entry_kind: isIncrease ? 'expense_payment' : 'manual_adjustment',
                p_origin_domain: 'pix_charge_fee',
                p_origin_entity_id: `${input.chargeId}:${settlementRef}`,
                p_from_account_id: isIncrease ? receivableAccountId : null,
                p_to_account_id: isIncrease ? null : receivableAccountId,
                p_amount_cents: magnitude,
                p_competence_date: effectiveDate,
                p_effective_date: effectiveDate,
                p_reason: `${isIncrease ? 'Tarifa efetiva' : 'Ajuste (redução) de tarifa'} gateway/comissão ${input.providerCode} (${input.chargeId.slice(0, 8)})`,
                p_reference: settlementRef,
                p_idempotency_key: feeIdemp,
                p_request_hash: sha256(feeSemKey),
                p_actor_user_id: null,
                p_entries: isIncrease
                  ? [
                      { nominalCode: 'EXPENSE_OPERATIONAL', entrySide: 'debit', amountCents: magnitude, balanceBucket: 'projected', isRevenueImpact: false, isExpenseImpact: true },
                      { accountId: receivableAccountId, entrySide: 'credit', amountCents: magnitude, balanceBucket: 'projected', isRevenueImpact: false, isExpenseImpact: false },
                    ]
                  : [
                      { accountId: receivableAccountId, entrySide: 'debit', amountCents: magnitude, balanceBucket: 'projected', isRevenueImpact: false, isExpenseImpact: false },
                      { nominalCode: 'EXPENSE_OPERATIONAL', entrySide: 'credit', amountCents: magnitude, balanceBucket: 'projected', isRevenueImpact: false, isExpenseImpact: true },
                    ],
                p_reversal_of_id: null,
                p_semantic_key: feeSemKey,
                p_allow_negative_balance: false,
              },
            });
          }
        }
      }

      const semanticKey = `mp_pix_release:${input.chargeId}:net:${input.settledMerchantNetCents}`;
      const previousReleases = (must(await this.db.from('finance_ledger_outbox').select('semantic_key,payload_json')
        .eq('tenant_id',input.tenantId).eq('store_id',input.storeId).eq('origin_domain','pix_charge_release')
        .like('origin_entity_id',`${input.chargeId}:%`),'Consulta de liberações anteriores') ?? []) as Array<{semantic_key:string;payload_json:Record<string,any>}>;
      const releasedBefore=previousReleases.reduce((sum,row)=>sum+(row.payload_json.p_from_account_id===walletAccountId?-1:1)*Number(row.payload_json.p_amount_cents??0),0);
      const releaseDelta=input.settledMerchantNetCents-releasedBefore;
      if(releaseDelta===0 || (typeof this.db.rpc!=='function' && previousReleases.some(row=>row.semantic_key===semanticKey))) {
        await this.markOutboxQueued(taskKey,input.tenantId,input.storeId,input.chargeId,false);
        return {enqueued:true};
      }
      const fromAccount=releaseDelta>0?receivableAccountId:walletAccountId;
      const toAccount=releaseDelta>0?walletAccountId:receivableAccountId;
      const idempotencyKey = deterministicUuid(semanticKey);
      await this.enqueueOutbox({
        tenantId: input.tenantId,
        storeId: input.storeId,
        semanticKey,
        idempotencyKey,
        entryKind: 'settlement_liquidation',
        originDomain: 'pix_charge_release',
        originEntityId: `${input.chargeId}:${settlementRef}`,
        payload: {
          p_tenant_id: input.tenantId,
          p_store_id: input.storeId,
          p_entry_kind: 'settlement_liquidation',
          p_origin_domain: 'pix_charge_release',
          p_origin_entity_id: `${input.chargeId}:${settlementRef}`,
          p_from_account_id: fromAccount,
          p_to_account_id: toAccount,
          p_amount_cents: Math.abs(releaseDelta),
          p_competence_date: effectiveDate,
          p_effective_date: effectiveDate,
          p_reason: `Liberação na carteira ${input.providerCode} (${input.chargeId.slice(0, 8)})`,
          p_reference: settlementRef,
          p_idempotency_key: idempotencyKey,
          p_request_hash: sha256(semanticKey),
          p_actor_user_id: null,
          p_entries: [
            { accountId: fromAccount, entrySide: 'credit', amountCents: Math.abs(releaseDelta), balanceBucket: releaseDelta>0?'projected':'available', isRevenueImpact: false, isExpenseImpact: false },
            { accountId: toAccount, entrySide: 'debit', amountCents: Math.abs(releaseDelta), balanceBucket: releaseDelta>0?'available':'projected', isRevenueImpact: false, isExpenseImpact: false },
          ],
          p_reversal_of_id: null,
          p_semantic_key: semanticKey,
          p_allow_negative_balance: false,
        },
      });

      await this.markOutboxQueued(taskKey, input.tenantId, input.storeId, input.chargeId, false);
      return { enqueued: true };
    });
  }

  /**
   * Reverte o fato financeiro de estorno (total ou parcial) na conta histórica, preservando tarifas
   * não devolvidas e CMV irrecuperável.
   */
  async onPixChargeRefunded(input: {
    tenantId: string;
    storeId: string;
    chargeId: string;
    providerRefundId: string;
    refundDeltaCents: number;
    refundedAt: string;
    providerCode: string;
  }): Promise<BridgeResult> {
    const taskKey = `pix_refund:${input.chargeId}:${input.providerRefundId}`;
    return this.guarded(input.tenantId, input.storeId, taskKey, async () => {
      await this.ensureTask(input.tenantId, input.storeId, input.chargeId, 'refunded', taskKey, {
        chargeId: input.chargeId,
        providerCode: input.providerCode,
        providerRefundId: input.providerRefundId,
        refundDeltaCents: input.refundDeltaCents,
        refundedAt: input.refundedAt,
      });

      const enabled = await this.financeLedger.isStorePostingEnabled(input.tenantId, input.storeId);
      if (!enabled) {
        await this.setTaskStatus(input.tenantId, input.storeId, taskKey, 'skipped_shadow', null, true);
        return { enqueued: false, reason: 'ledger_posting_disabled' };
      }
      if (await this.isBeforeStoreCutoff(input.tenantId, input.storeId, input.refundedAt)) {
        await this.setTaskStatus(
          input.tenantId,
          input.storeId,
          taskKey,
          'completed',
          'skipped_before_cutoff_included_in_opening_balance',
          true,
        );
        return { enqueued: false, reason: 'before_cutoff_opening_balance' };
      }
      if (!Number.isInteger(input.refundDeltaCents) || input.refundDeltaCents <= 0) {
        return { enqueued: false, reason: 'invalid_amount' };
      }

      const charge = must(
        await this.db
          .from('payment_charges')
          .select('receivable_account_id, wallet_account_id, settled_at')
          .eq('tenant_id', input.tenantId)
          .eq('store_id', input.storeId)
          .eq('id', input.chargeId)
          .maybeSingle(),
        'Leitura da cobrança',
      ) as { receivable_account_id: string | null; wallet_account_id: string | null; settled_at: string | null } | null;
      if (!charge) throw new Error(`Cobrança ${input.chargeId} não encontrada`);

      const useWallet = Boolean(charge.settled_at && charge.wallet_account_id);
      const sourceAccountId = useWallet ? charge.wallet_account_id : charge.receivable_account_id;
      const bucket = useWallet ? 'available' : 'projected';
      if (!sourceAccountId) {
        await this.setTaskStatus(input.tenantId, input.storeId, taskKey, 'pending_routing', 'Conta histórica de origem para estorno não encontrada.', true);
        return { enqueued: false, reason: 'no_source_account' };
      }

      const semanticKey = `mp_pix_refund:${input.chargeId}:${input.providerRefundId}`;
      const idempotencyKey = deterministicUuid(semanticKey);
      const effectiveDate = input.refundedAt.slice(0, 10);

      await this.enqueueOutbox({
        tenantId: input.tenantId,
        storeId: input.storeId,
        semanticKey,
        idempotencyKey,
        entryKind: 'refund_reversal',
        originDomain: 'pix_charge_refund',
        originEntityId: `${input.chargeId}:${input.providerRefundId}`,
        payload: {
          p_tenant_id: input.tenantId,
          p_store_id: input.storeId,
          p_entry_kind: 'refund_reversal',
          p_origin_domain: 'pix_charge_refund',
          p_origin_entity_id: `${input.chargeId}:${input.providerRefundId}`,
          p_from_account_id: sourceAccountId,
          p_to_account_id: null,
          p_amount_cents: input.refundDeltaCents,
          p_competence_date: effectiveDate,
          p_effective_date: effectiveDate,
          p_reason: `Estorno Pix ${input.providerCode} (${input.providerRefundId})`,
          p_reference: input.providerRefundId,
          p_idempotency_key: idempotencyKey,
          p_request_hash: sha256(semanticKey),
          p_actor_user_id: null,
          p_entries: [
            { nominalCode: 'REFUND_DEDUCTION', entrySide: 'debit', amountCents: input.refundDeltaCents, balanceBucket: bucket, isRevenueImpact: true, isExpenseImpact: false },
            { accountId: sourceAccountId, entrySide: 'credit', amountCents: input.refundDeltaCents, balanceBucket: bucket, isRevenueImpact: false, isExpenseImpact: false },
          ],
          p_reversal_of_id: null,
          p_semantic_key: semanticKey,
          p_allow_negative_balance: true,
        },
      });

      await this.markOutboxQueued(taskKey, input.tenantId, input.storeId, input.chargeId, false);
      return { enqueued: true };
    });
  }

  /**
   * Reprocessa tarefas duráveis pendentes (inclusive as preservadas em modo sombra) de uma loja,
   * opcionalmente restritas a uma cobrança. Falhas de uma tarefa não interrompem as demais.
   */
  async processPendingSyncTasks(
    tenantId: string,
    storeId: string,
    chargeId?: string,
  ): Promise<{ processed: number; enqueued: number; failed: number }> {
    const enabled = await this.financeLedger.isStorePostingEnabled(tenantId, storeId);
    if (!enabled) {
      return { processed: 0, enqueued: 0, failed: 0 };
    }

    let query = this.db
      .from('payment_financial_sync_tasks')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .in('status', ['pending', 'pending_routing', 'skipped_shadow'])
      .order('created_at', { ascending: true })
      .limit(100);
    if (chargeId) query = query.eq('charge_id', chargeId);
    const tasks = (must(await query, 'Consulta de tarefas financeiras pendentes') ?? []) as Array<Record<string, any>>;

    let processed = 0;
    let enqueued = 0;
    let failed = 0;
    for (const task of tasks) {
      processed += 1;
      const p = (task.payload_json ?? {}) as Record<string, any>;
      let res: BridgeResult;
      if (task.event_kind === 'confirmed') {
        res = await this.onPixChargeConfirmed({
          tenantId, storeId,
          chargeId: String(task.charge_id),
          orderId: String(p.orderId ?? ''),
          grossCents: Number(p.grossCents ?? 0),
          commissionCents: Number(p.commissionCents ?? 0),
          providerCode: String(p.providerCode ?? 'mercado_pago'),
          confirmedAt: String(p.confirmedAt ?? new Date().toISOString()),
        });
      } else if (task.event_kind === 'released') {
        res = await this.onPixChargeReleased({
          tenantId, storeId,
          chargeId: String(task.charge_id),
          settledMerchantNetCents: Number(p.settledMerchantNetCents ?? 0),
          gatewayFeeCents: p.gatewayFeeCents !== undefined && p.gatewayFeeCents !== null ? Number(p.gatewayFeeCents) : null,
          settledPlatformCommissionCents: p.settledPlatformCommissionCents !== undefined && p.settledPlatformCommissionCents !== null ? Number(p.settledPlatformCommissionCents) : null,
          settlementReference: String(p.settlementReference ?? ''),
          evidenceHash: p.evidenceHash ? String(p.evidenceHash) : undefined,
          settledAt: String(p.settledAt ?? new Date().toISOString()),
          providerCode: String(p.providerCode ?? 'mercado_pago'),
        });
      } else if (task.event_kind === 'refunded') {
        res = await this.onPixChargeRefunded({
          tenantId, storeId,
          chargeId: String(task.charge_id),
          providerRefundId: String(p.providerRefundId ?? ''),
          refundDeltaCents: Number(p.refundDeltaCents ?? 0),
          refundedAt: String(p.refundedAt ?? new Date().toISOString()),
          providerCode: String(p.providerCode ?? 'mercado_pago'),
        });
      } else {
        continue;
      }
      if (res.enqueued) enqueued += 1;
      if (res.failed) failed += 1;
    }

    if(typeof this.financeLedger.retryPendingOutbox==='function') {
      const posted=await this.financeLedger.retryPendingOutbox(tenantId,storeId);
      failed+=posted.failedCount;
    }
    return { processed, enqueued, failed };
  }

  /** Varredura finita para o runner de recuperação: lojas com tarefas pendentes (ledger habilitado por loja). */
  async processAllPendingFinancialTasks(maxStores = 50): Promise<{ stores: number; processed: number; enqueued: number; failed: number }> {
    const rows = (must(
      await this.db
        .from('payment_financial_sync_tasks')
        .select('tenant_id, store_id')
        .in('status', ['pending', 'pending_routing', 'skipped_shadow'])
        .order('created_at', { ascending: true })
        .limit(500),
      'Consulta global de tarefas financeiras pendentes',
    ) ?? []) as Array<{ tenant_id: string; store_id: string }>;

    const outboxRows=(must(await this.db.from('finance_ledger_outbox').select('tenant_id,store_id')
      .eq('status','pending').order('created_at',{ascending:true}).limit(500),'Consulta de outbox pendente')??[]) as Array<{tenant_id:string;store_id:string}>;
    const seen = new Set<string>();
    const total = { stores: 0, processed: 0, enqueued: 0, failed: 0 };
    for (const row of [...rows,...outboxRows]) {
      const key = `${row.tenant_id}:${row.store_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (seen.size > maxStores) break;
      const res = await this.processPendingSyncTasks(row.tenant_id, row.store_id);
      total.stores += 1;
      total.processed += res.processed;
      total.enqueued += res.enqueued;
      total.failed += res.failed;
    }
    return total;
  }
}

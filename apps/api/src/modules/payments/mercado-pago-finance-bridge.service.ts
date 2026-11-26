import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { FinanceLedgerService } from '../finance/finance-ledger.service.js';
import { FinanceRoutingService } from '../finance/finance-routing.service.js';

function deterministicUuid(seed: string): string {
  const hex = createHash('sha256').update(seed, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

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

  /**
   * Reconhece recebível de Pix online confirmado na conta gateway_receivable (projected).
   * Nunca trata pagamento confirmado como dinheiro disponível em banco.
   * Quando FINANCE_LEDGER_POSTING_ENABLED=false ou política da loja desligada, não grava no ledger.
   */
  async onPixChargeConfirmed(input: {
    tenantId: string;
    storeId: string;
    chargeId: string;
    orderId: string;
    grossCents: number;
    providerCode: string;
    confirmedAt: string;
  }): Promise<{ enqueued: boolean; reason?: string }> {
    const enabled = await this.financeLedger.isStorePostingEnabled(input.tenantId, input.storeId);
    if (!enabled) {
      return { enqueued: false, reason: 'ledger_posting_disabled' };
    }
    if (!Number.isInteger(input.grossCents) || input.grossCents <= 0) {
      return { enqueued: false, reason: 'invalid_amount' };
    }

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

    const semanticKey = `mp_pix_confirm:${input.chargeId}`;
    const idempotencyKey = deterministicUuid(semanticKey);

    if (!resolved.matched || !resolved.rule) {
      await this.db.from('finance_ledger_outbox').upsert(
        {
          tenant_id: input.tenantId,
          store_id: input.storeId,
          semantic_key: semanticKey,
          idempotency_key: idempotencyKey,
          entry_kind: 'receivable_recognition',
          origin_domain: 'pix_charge_confirmation',
          origin_entity_id: input.chargeId,
          status: 'failed_blocked',
          last_error: 'NO_ROUTING_RULE: conta gateway_receivable não configurada para Pix online.',
          payload_json: {
            chargeId: input.chargeId,
            orderId: input.orderId,
            grossCents: input.grossCents,
          },
        },
        { onConflict: 'tenant_id,store_id,semantic_key', ignoreDuplicates: true },
      );
      return { enqueued: false, reason: 'no_routing_rule' };
    }

    const competenceDate = input.confirmedAt.slice(0, 10);
    const outboxPayload = {
      p_tenant_id: input.tenantId,
      p_store_id: input.storeId,
      p_entry_kind: 'receivable_recognition',
      p_origin_domain: 'pix_charge_confirmation',
      p_origin_entity_id: input.chargeId,
      p_from_account_id: null,
      p_to_account_id: resolved.rule.destinationAccountId,
      p_amount_cents: input.grossCents,
      p_competence_date: competenceDate,
      p_effective_date: competenceDate,
      p_reason: `Recebível Pix Online (${input.providerCode}) pedido ${input.orderId.slice(0, 8)}`,
      p_reference: input.chargeId,
      p_idempotency_key: idempotencyKey,
      p_request_hash: createHash('sha256').update(semanticKey).digest('hex'),
      p_actor_user_id: null,
      p_entries: [
        {
          accountId: resolved.rule.destinationAccountId,
          entrySide: 'debit',
          amountCents: input.grossCents,
          balanceBucket: 'projected',
          isRevenueImpact: true,
          isExpenseImpact: false,
        },
        {
          accountId: resolved.rule.destinationAccountId,
          entrySide: 'credit',
          amountCents: input.grossCents,
          balanceBucket: 'projected',
          isRevenueImpact: false,
          isExpenseImpact: false,
        },
      ],
      p_reversal_of_id: null,
      p_semantic_key: semanticKey,
      p_allow_negative_balance: false,
    };

    const { error } = await this.db.from('finance_ledger_outbox').upsert(
      {
        tenant_id: input.tenantId,
        store_id: input.storeId,
        semantic_key: semanticKey,
        idempotency_key: idempotencyKey,
        entry_kind: 'receivable_recognition',
        origin_domain: 'pix_charge_confirmation',
        origin_entity_id: input.chargeId,
        status: 'pending',
        payload_json: outboxPayload,
      },
      { onConflict: 'tenant_id,store_id,semantic_key', ignoreDuplicates: true },
    );

    if (error) {
      this.logger.warn(`Falha ao enfileirar outbox Pix confirm (${input.chargeId}): ${error.message}`);
      return { enqueued: false, reason: 'outbox_insert_failed' };
    }

    return { enqueued: true };
  }

  /**
   * Movimenta recebível líquido liberado para a carteira digital Mercado Pago (digital_wallet).
   * Não gera nova receita (isRevenueImpact = false) e não credita conta bancária diretamente.
   */
  async onPixChargeReleased(input: {
    tenantId: string;
    storeId: string;
    chargeId: string;
    settledMerchantNetCents: number;
    settledAt: string;
    providerCode: string;
  }): Promise<{ enqueued: boolean; reason?: string }> {
    const enabled = await this.financeLedger.isStorePostingEnabled(input.tenantId, input.storeId);
    if (!enabled) {
      return { enqueued: false, reason: 'ledger_posting_disabled' };
    }
    if (!Number.isInteger(input.settledMerchantNetCents) || input.settledMerchantNetCents <= 0) {
      return { enqueued: false, reason: 'invalid_amount' };
    }

    const [receivableRoute, walletRoute] = await Promise.all([
      this.financeRouting.resolveDestinationForContext({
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
      }),
      this.financeRouting.resolveDestinationForContext({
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
      }),
    ]);

    const semanticKey = `mp_pix_release:${input.chargeId}`;
    const idempotencyKey = deterministicUuid(semanticKey);

    if (!receivableRoute.matched || !receivableRoute.rule || !walletRoute.matched || !walletRoute.rule) {
      return { enqueued: false, reason: 'no_routing_rule' };
    }

    const effectiveDate = input.settledAt.slice(0, 10);
    const outboxPayload = {
      p_tenant_id: input.tenantId,
      p_store_id: input.storeId,
      p_entry_kind: 'settlement_liquidation',
      p_origin_domain: 'pix_charge_release',
      p_origin_entity_id: input.chargeId,
      p_from_account_id: receivableRoute.rule.destinationAccountId,
      p_to_account_id: walletRoute.rule.destinationAccountId,
      p_amount_cents: input.settledMerchantNetCents,
      p_competence_date: effectiveDate,
      p_effective_date: effectiveDate,
      p_reason: `Liberação na carteira ${input.providerCode} (${input.chargeId.slice(0, 8)})`,
      p_reference: input.chargeId,
      p_idempotency_key: idempotencyKey,
      p_request_hash: createHash('sha256').update(semanticKey).digest('hex'),
      p_actor_user_id: null,
      p_entries: [
        {
          accountId: receivableRoute.rule.destinationAccountId,
          entrySide: 'credit',
          amountCents: input.settledMerchantNetCents,
          balanceBucket: 'projected',
          isRevenueImpact: false,
          isExpenseImpact: false,
        },
        {
          accountId: walletRoute.rule.destinationAccountId,
          entrySide: 'debit',
          amountCents: input.settledMerchantNetCents,
          balanceBucket: 'available',
          isRevenueImpact: false,
          isExpenseImpact: false,
        },
      ],
      p_reversal_of_id: null,
      p_semantic_key: semanticKey,
      p_allow_negative_balance: false,
    };

    const { error } = await this.db.from('finance_ledger_outbox').upsert(
      {
        tenant_id: input.tenantId,
        store_id: input.storeId,
        semantic_key: semanticKey,
        idempotency_key: idempotencyKey,
        entry_kind: 'settlement_liquidation',
        origin_domain: 'pix_charge_release',
        origin_entity_id: input.chargeId,
        status: 'pending',
        payload_json: outboxPayload,
      },
      { onConflict: 'tenant_id,store_id,semantic_key', ignoreDuplicates: true },
    );

    if (error) {
      this.logger.warn(`Falha ao enfileirar outbox Pix release (${input.chargeId}): ${error.message}`);
      return { enqueued: false, reason: 'outbox_insert_failed' };
    }

    return { enqueued: true };
  }
}

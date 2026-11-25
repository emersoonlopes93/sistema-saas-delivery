import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import type {
  CourierCashHoldingDto,
  CourierDeliverySettlementInput,
  CreateDriverPayoutInput,
  FinanceRoutingIssueDto,
  ReceiptRoutingRuleDto,
  UpsertOrderPaymentAllocationsInput,
  UpsertReceiptRoutingRuleInput,
} from '@saas/contracts';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { FinanceLedgerService } from './finance-ledger.service.js';

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

@Injectable()
export class FinanceRoutingService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly ledgerService: FinanceLedgerService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  async listRules(tenantId: string, storeId: string): Promise<ReceiptRoutingRuleDto[]> {
    const { data, error } = await this.db
      .from('finance_receipt_routing_rules')
      .select('*, finance_bank_accounts(name, canonical_type)')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('active', { ascending: false })
      .order('priority', { ascending: true });

    if (error) {
      throw new InternalServerErrorException('Não foi possível listar regras de roteamento.');
    }

    return (data ?? []).map((row: any) => {
      const acc = Array.isArray(row.finance_bank_accounts)
        ? row.finance_bank_accounts[0]
        : row.finance_bank_accounts;
      return {
        id: String(row.id),
        tenantId: String(row.tenant_id),
        storeId: String(row.store_id),
        name: String(row.name),
        salesChannel: row.sales_channel ?? null,
        paymentMethod: String(row.payment_method),
        providerCode: row.provider_code ? String(row.provider_code) : null,
        connectionId: row.connection_id ? String(row.connection_id) : null,
        collectionResponsibility: row.collection_responsibility ?? null,
        receiptModality: row.receipt_modality ?? null,
        destinationAccountId: String(row.destination_account_id),
        destinationAccountName: acc?.name ? String(acc.name) : null,
        destinationAccountType: acc?.canonical_type ?? null,
        destinationBucket: row.destination_bucket ?? 'available',
        priority: Number(row.priority),
        active: Boolean(row.active),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      };
    });
  }

  async upsertRule(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: UpsertReceiptRoutingRuleInput,
  ): Promise<ReceiptRoutingRuleDto> {
    const { data: destAcc } = await this.db
      .from('finance_bank_accounts')
      .select('id,active')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', input.destinationAccountId)
      .maybeSingle();

    if (!destAcc || !destAcc.active) {
      throw new NotFoundException('Conta de destino inexistente ou arquivada nesta loja.');
    }

    const payload: Record<string, unknown> = {
      tenant_id: tenantId,
      store_id: storeId,
      name: input.name.trim(),
      sales_channel: input.salesChannel ?? null,
      payment_method: input.paymentMethod.trim(),
      provider_code: input.providerCode ?? null,
      connection_id: input.connectionId ?? null,
      collection_responsibility: input.collectionResponsibility ?? null,
      receipt_modality: input.receiptModality ?? null,
      destination_account_id: input.destinationAccountId,
      destination_bucket: input.destinationBucket ?? 'available',
      priority: input.priority ?? 100,
      active: input.active ?? true,
    };

    if (input.id) {
      const { data, error } = await this.db
        .from('finance_receipt_routing_rules')
        .update(payload)
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', input.id)
        .select('id')
        .maybeSingle();
      if (error) throw new InternalServerErrorException('Falha ao atualizar regra de roteamento.');
      if (!data) throw new NotFoundException('Regra de roteamento não encontrada.');
      const all = await this.listRules(tenantId, storeId);
      return all.find((r) => r.id === String(data.id))!;
    }

    const { data, error } = await this.db
      .from('finance_receipt_routing_rules')
      .insert({ ...payload, created_by_user_id: actorUserId })
      .select('id')
      .single();

    if (error || !data) {
      throw new InternalServerErrorException('Falha ao criar regra de roteamento.');
    }

    const all = await this.listRules(tenantId, storeId);
    return all.find((r) => r.id === String(data.id))!;
  }

  async resolveDestinationForContext(params: {
    tenantId: string;
    storeId: string;
    originDomain: string;
    originEntityId: string;
    salesChannel: string;
    paymentMethod: string;
    providerCode?: string | null;
    connectionId?: string | null;
    collectionResponsibility?: string | null;
    receiptModality?: string | null;
    amountCents: number;
  }): Promise<{
    matched: boolean;
    rule: ReceiptRoutingRuleDto | null;
    issueId: string | null;
  }> {
    const rules = (await this.listRules(params.tenantId, params.storeId)).filter((r) => r.active);

    const scored = rules
      .filter((r) => {
        if (r.paymentMethod !== params.paymentMethod) return false;
        if (r.salesChannel && r.salesChannel !== params.salesChannel) return false;
        if (r.providerCode && r.providerCode !== (params.providerCode ?? null)) return false;
        if (r.connectionId && r.connectionId !== (params.connectionId ?? null)) return false;
        if (
          r.collectionResponsibility &&
          r.collectionResponsibility !== (params.collectionResponsibility ?? null)
        ) {
          return false;
        }
        if (r.receiptModality && r.receiptModality !== (params.receiptModality ?? null)) {
          return false;
        }
        return true;
      })
      .map((r) => {
        let specificity = 0;
        if (r.salesChannel) specificity += 1;
        if (r.providerCode) specificity += 2;
        if (r.connectionId) specificity += 4;
        if (r.collectionResponsibility) specificity += 2;
        if (r.receiptModality) specificity += 1;
        return { r, specificity };
      })
      .sort((a, b) => a.r.priority - b.r.priority || b.specificity - a.specificity);

    const best = scored[0]?.r ?? null;
    if (best) {
      return { matched: true, rule: best, issueId: null };
    }

    const { data: issueRow } = await this.db
      .from('finance_routing_issues')
      .upsert(
        {
          tenant_id: params.tenantId,
          store_id: params.storeId,
          origin_domain: params.originDomain,
          origin_entity_id: params.originEntityId,
          sales_channel: params.salesChannel,
          payment_method: params.paymentMethod,
          provider_code: params.providerCode ?? null,
          collection_responsibility: params.collectionResponsibility ?? null,
          amount_cents: Math.max(0, Math.trunc(params.amountCents)),
          reason_code: 'NO_ROUTING_RULE',
          reason_message: `Nenhuma regra ativa de destino encontrada para ${params.salesChannel} / ${params.paymentMethod}.`,
          status: 'open',
        },
        { onConflict: 'tenant_id,store_id,origin_domain,origin_entity_id' },
      )
      .select('id')
      .single();

    return {
      matched: false,
      rule: null,
      issueId: issueRow?.id ? String(issueRow.id) : null,
    };
  }

  async listRoutingIssues(
    tenantId: string,
    storeId: string,
    status: 'open' | 'resolved' | 'ignored' | 'all' = 'open',
  ): Promise<FinanceRoutingIssueDto[]> {
    let query = this.db
      .from('finance_routing_issues')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(200);

    if (status !== 'all') {
      query = query.eq('status', status);
    }

    const { data, error } = await query;
    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar pendências de roteamento.');
    }

    return (data ?? []).map((row: any) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      storeId: String(row.store_id),
      originDomain: String(row.origin_domain),
      originEntityId: String(row.origin_entity_id),
      salesChannel: row.sales_channel ? String(row.sales_channel) : null,
      paymentMethod: row.payment_method ? String(row.payment_method) : null,
      providerCode: row.provider_code ? String(row.provider_code) : null,
      collectionResponsibility: row.collection_responsibility
        ? String(row.collection_responsibility)
        : null,
      amountCents: Number(row.amount_cents ?? 0),
      reasonCode: String(row.reason_code),
      reasonMessage: String(row.reason_message),
      status: row.status,
      resolvedAccountId: row.resolved_account_id ? String(row.resolved_account_id) : null,
      resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
      createdAt: String(row.created_at),
    }));
  }

  async resolveRoutingIssue(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    issueId: string,
    accountId: string,
  ) {
    const { data: acc } = await this.db
      .from('finance_bank_accounts')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', accountId)
      .maybeSingle();

    if (!acc) {
      throw new NotFoundException('Conta de destino não encontrada.');
    }

    const { data, error } = await this.db
      .from('finance_routing_issues')
      .update({
        status: 'resolved',
        resolved_account_id: accountId,
        resolved_by_user_id: actorUserId,
        resolved_at: new Date().toISOString(),
      })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', issueId)
      .select('id,status,resolved_account_id')
      .maybeSingle();

    if (error) throw new InternalServerErrorException('Não foi possível resolver pendência de roteamento.');
    if (!data) throw new NotFoundException('Pendência de roteamento não encontrada.');
    return data;
  }

  async upsertOrderPaymentAllocations(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    orderId: string,
    input: UpsertOrderPaymentAllocationsInput,
  ) {
    const { data: order, error: orderErr } = await this.db
      .from('orders')
      .select('id,total_cents,source,external_provider,operational_status,payment_status')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', orderId)
      .maybeSingle();

    if (orderErr || !order) {
      throw new NotFoundException('Pedido não encontrado.');
    }

    const sumCents = input.allocations.reduce((acc, a) => acc + a.amountCents, 0);
    if (sumCents !== Number(order.total_cents)) {
      throw new BadRequestException(
        `Soma das parcelas (${sumCents}c) diverge do total do pedido (${order.total_cents}c).`,
      );
    }

    const salesChannel = String(order.external_provider ?? order.source ?? 'storefront');
    const resolvedItems: Record<string, unknown>[] = [];

    for (let idx = 0; idx < input.allocations.length; idx++) {
      const alloc = input.allocations[idx]!;
      let routedAccountId = alloc.destinationAccountId ?? null;
      let routingRuleId: string | null = null;
      let ruleSnapshot: Record<string, unknown> | null = null;

      if (!routedAccountId) {
        const res = await this.resolveDestinationForContext({
          tenantId,
          storeId,
          originDomain: 'order_payment_allocation',
          originEntityId: `${orderId}:${idx + 1}`,
          salesChannel,
          paymentMethod: alloc.paymentMethod,
          providerCode: alloc.providerCode ?? null,
          collectionResponsibility: alloc.collectionResponsibility,
          receiptModality: alloc.receiptModality,
          amountCents: alloc.amountCents,
        });
        if (res.rule) {
          routedAccountId = res.rule.destinationAccountId;
          routingRuleId = res.rule.id;
          ruleSnapshot = {
            ruleId: res.rule.id,
            name: res.rule.name,
            destinationAccountId: res.rule.destinationAccountId,
            destinationAccountName: res.rule.destinationAccountName,
            destinationBucket: res.rule.destinationBucket,
            capturedAt: new Date().toISOString(),
          };
        }
      } else {
        ruleSnapshot = {
          manualAccountOverride: true,
          destinationAccountId: routedAccountId,
          capturedAt: new Date().toISOString(),
        };
      }

      resolvedItems.push({
        paymentMethod: alloc.paymentMethod,
        providerCode: alloc.providerCode ?? null,
        amountCents: alloc.amountCents,
        collectionResponsibility: alloc.collectionResponsibility,
        receiptModality: alloc.receiptModality,
        paymentTiming: alloc.paymentTiming,
        isAdvancePayment: alloc.isAdvancePayment,
        paymentConfirmed: Boolean(alloc.paymentConfirmed),
        paymentEvidenceRef: alloc.paymentEvidenceRef ?? null,
        courierConfirmed: Boolean(alloc.courierConfirmed),
        routedAccountId,
        routingRuleId,
        routingRuleSnapshot: ruleSnapshot,
        externalReference: alloc.externalReference ?? null,
      });
    }

    const postToLedger = await this.ledgerService.isStorePostingEnabled(tenantId, storeId);
    const { data, error } = await this.db.rpc('upsert_order_payment_allocations_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_actor_user_id: actorUserId,
      p_allocations: resolvedItems,
      p_post_to_ledger: postToLedger,
    });

    if (error) {
      const msg = String(error.message ?? '');
      if (msg.includes('order_allocation_already_posted_to_ledger')) {
        throw new ConflictException(
          'Parcelas já contabilizadas no ledger não podem ser alteradas silenciosamente; realize o estorno antes.',
        );
      }
      if (msg.includes('order_allocations_sum_mismatch')) {
        throw new BadRequestException('Soma das parcelas diverge do total do pedido.');
      }
      if (msg.includes('finance_account_not_found') || msg.includes('order_not_found')) {
        throw new NotFoundException('Pedido ou conta de destino não encontrada.');
      }
      if (msg.includes('negative_balance_not_allowed') || msg.includes('incompatible_account_bucket')) {
        throw new BadRequestException(`Regra financeira violada ao lançar parcela: ${msg}`);
      }
      throw new InternalServerErrorException(`Falha ao salvar/contabilizar divisão de pagamento: ${msg}`);
    }

    return data;
  }

  async listCourierHoldings(
    tenantId: string,
    storeId: string,
    status: string = 'all',
  ): Promise<CourierCashHoldingDto[]> {
    let query = this.db
      .from('courier_cash_holdings')
      .select('*, orders(order_number)')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(200);

    if (status !== 'all') {
      query = query.eq('status', status);
    }

    const { data, error } = await query;
    if (error) {
      throw new InternalServerErrorException('Não foi possível listar valores com entregadores.');
    }

    return (data ?? []).map((row: any) => {
      const ord = Array.isArray(row.orders) ? row.orders[0] : row.orders;
      return {
        id: String(row.id),
        orderId: String(row.order_id),
        orderNumber: ord?.order_number ? Number(ord.order_number) : null,
        driverUserId: row.driver_user_id ? String(row.driver_user_id) : null,
        driverName: String(row.driver_name),
        paymentMethod: String(row.payment_method),
        expectedCents: Number(row.expected_cents),
        collectedCents: Number(row.collected_cents),
        status: row.status,
        paymentTiming: row.payment_timing,
        collectedAt: row.collected_at ? String(row.collected_at) : null,
        settledBatchId: row.settled_batch_id ? String(row.settled_batch_id) : null,
        createdAt: String(row.created_at),
      };
    });
  }

  async settleCourierBatch(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: CourierDeliverySettlementInput,
  ) {
    const requestHash = sha256(input);
    const postToLedger = await this.ledgerService.isStorePostingEnabled(tenantId, storeId);
    const { data, error } = await this.db.rpc('settle_courier_cash_batch', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_driver_user_id: input.driverUserId ?? null,
      p_driver_name: input.driverName.trim(),
      p_holding_ids: input.holdingIds,
      p_received_total_cents: input.receivedCents,
      p_destination_account_id: input.destinationAccountId,
      p_settled_date: input.settledDate,
      p_notes: input.notes ?? null,
      p_actor_user_id: actorUserId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_post_to_ledger: postToLedger,
    });

    if (error) {
      if (String(error.message).includes('finance_ledger_posting_disabled_for_store')) {
        throw new ConflictException('Modo sombra ativo: loja não possui política habilitada para postagem no ledger.');
      }
      if (String(error.message).includes('courier_holdings_not_eligible')) {
        throw new ConflictException('Um ou mais recebimentos de entregador já foram prestados ou são inválidos.');
      }
      if (String(error.message).includes('destination_account_not_found')) {
        throw new NotFoundException('Conta de destino inexistente ou inativa.');
      }
      throw new InternalServerErrorException(`Falha ao liquidar prestação de contas: ${error.message}`);
    }

    return data;
  }

  async listDriverPayouts(tenantId: string, storeId: string) {
    const { data, error } = await this.db
      .from('driver_delivery_payouts')
      .select('*, finance_bank_accounts(name)')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('effective_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      throw new InternalServerErrorException('Não foi possível listar repasses aos entregadores.');
    }

    return (data ?? []).map((row: any) => {
      const acc = Array.isArray(row.finance_bank_accounts)
        ? row.finance_bank_accounts[0]
        : row.finance_bank_accounts;
      return {
        id: String(row.id),
        driverUserId: row.driver_user_id ? String(row.driver_user_id) : null,
        driverName: String(row.driver_name),
        deliveryRunCount: Number(row.delivery_run_count),
        amountCents: Number(row.amount_cents),
        sourceAccountId: String(row.source_account_id),
        sourceAccountName: acc?.name ? String(acc.name) : null,
        paymentMethod: String(row.payment_method),
        competenceDate: String(row.competence_date),
        effectiveDate: String(row.effective_date),
        notes: row.notes ? String(row.notes) : null,
        ledgerTransactionId: row.ledger_transaction_id ? String(row.ledger_transaction_id) : null,
        createdAt: String(row.created_at),
      };
    });
  }

  async createDriverPayout(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: CreateDriverPayoutInput,
  ) {
    const requestHash = sha256(input);
    const postToLedger = await this.ledgerService.isStorePostingEnabled(tenantId, storeId);

    const { data, error } = await this.db.rpc('create_driver_delivery_payout_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_driver_user_id: input.driverUserId ?? null,
      p_driver_name: input.driverName.trim(),
      p_delivery_run_count: input.deliveryRunCount,
      p_amount_cents: input.amountCents,
      p_source_account_id: input.sourceAccountId,
      p_payment_method: input.paymentMethod,
      p_competence_date: input.competenceDate,
      p_effective_date: input.effectiveDate,
      p_notes: input.notes ?? null,
      p_actor_user_id: actorUserId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_post_to_ledger: postToLedger,
      p_allow_negative_balance: false,
    });

    if (error) {
      const msg = String(error.message ?? '');
      if (msg.includes('finance_account_not_found')) {
        throw new NotFoundException('Conta pagadora não encontrada ou arquivada para esta loja.');
      }
      if (msg.includes('negative_balance_not_allowed') || msg.includes('incompatible_account_bucket')) {
        throw new BadRequestException(`Pagamento não permitido pela política da conta: ${msg}`);
      }
      throw new InternalServerErrorException(`Erro ao registrar pagamento do entregador: ${msg}`);
    }

    return data;
  }
}

import { Injectable, InternalServerErrorException } from '@nestjs/common';
import {
  computeOrderProfitabilitySnapshot,
  type ChannelProfitabilityRow,
  type DeliveryModeProfitabilityRow,
  type MoneyFactDto,
  type MoneyKnowledgeState,
  type MultichannelProfitabilityResponse,
  type OrderFinancialProjectionDto,
  type ProductProfitabilityRow,
  type ProfitabilityCoverageDto,
  type ProfitabilityQuery,
} from '@saas/contracts';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  formatDateInTimezone,
  resolveFinanceDateRange,
  resolveStoreTimezone,
} from '../../core/utils/timezone.js';

function fact(
  amountCents: number | null,
  state: MoneyKnowledgeState,
  source: string | null,
  provenanceRef?: string | null,
  note?: string | null,
): MoneyFactDto {
  return {
    amountCents,
    state,
    source,
    provenanceRef: provenanceRef ?? null,
    note: note ?? null,
  };
}

function channelDisplayLabel(channel: string): string {
  switch (channel) {
    case '99food':
      return '99Food';
    case 'ifood':
      return 'iFood';
    case 'storefront':
      return 'Cardápio Digital';
    case 'pos':
      return 'PDV / Balcão';
    default:
      return channel;
  }
}

@Injectable()
export class OrderProjectionAndProfitabilityService {
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async getStoreTimezone(tenantId: string, storeId: string): Promise<string> {
    const { data, error } = await this.db
      .from('stores')
      .select('settings')
      .eq('tenant_id', tenantId)
      .eq('id', storeId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar fuso horário da loja.');
    }
    const rawSettings =
      data?.settings && typeof data.settings === 'object'
        ? (data.settings as Record<string, unknown>)
        : null;
    const rawTz =
      typeof rawSettings?.timezone === 'string' && rawSettings.timezone.trim()
        ? rawSettings.timezone.trim()
        : undefined;
    return resolveStoreTimezone(rawTz).timezone;
  }

  /**
   * Sincroniza e versiona projeções econômicas/financeiras canônicas dos pedidos
   * do período sem duplicar API Financeira vs Planilha XLSX e sem tratar CMV ausente como zero.
   */
  async syncOrderProjectionsForRange(
    tenantId: string,
    storeId: string,
    startIso: string,
    endIso: string,
    timezone: string,
    triggerSource = 'profitability_refresh',
  ): Promise<void> {
    const { data: orders, error: ordErr } = await this.db
      .from('orders')
      .select(`
        id,
        order_number,
        source,
        external_provider,
        external_order_id,
        fulfillment_type,
        delivery_ownership,
        operational_status,
        payment_status,
        payment_method,
        subtotal_cents,
        delivery_fee_cents,
        discount_cents,
        total_cents,
        customer_paid_cents,
        merchant_funded_discount_cents,
        platform_funded_discount_cents,
        platform_fee_cents,
        platform_net_cents,
        platform_commission_cents,
        platform_logistics_cost_cents,
        payment_processing_fee_cents,
        platform_adjustments_cents,
        service_fee_cents,
        expected_payout_cents,
        demonstrated_payout_cents,
        confirmed_payout_cents,
        merchant_delivery_subsidy_cents,
        platform_delivery_subsidy_cents,
        financial_reconciliation_status,
        created_at
      `)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .limit(2000);

    if (ordErr) {
      throw new InternalServerErrorException(`Erro ao consultar pedidos para projeção: ${ordErr.message}`);
    }

    const orderRows = orders ?? [];
    if (orderRows.length === 0) return;

    const orderIds = orderRows.map((o: any) => String(o.id));
    const extOrderIds = orderRows
      .map((o: any) => (o.external_order_id ? String(o.external_order_id) : null))
      .filter((v): v is string => Boolean(v));

    const [
      { data: consumptions },
      { data: billEntries },
      { data: xlsxEntries },
      { data: charges },
      { data: existingProjs },
      { data: driverConfirmations },
    ] = await Promise.all([
      this.db
        .from('order_inventory_consumptions')
        .select('order_id,status,total_cost_cents,unrecoverable_on_cancel,cancel_stage')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('order_id', orderIds),
      extOrderIds.length > 0
        ? this.db
            .from('marketplace_financial_bill_entries')
            .select('*')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('external_order_id', extOrderIds)
        : Promise.resolve({ data: [] as any[] }),
      extOrderIds.length > 0
        ? this.db
            .from('marketplace_effective_settlement_entries')
            .select('external_order_id,component_type,amount_cents')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('external_order_id', extOrderIds)
        : Promise.resolve({ data: [] as any[] }),
      this.db
        .from('payment_charges')
        .select('order_id,provider_code,status,gross_cents,gateway_fee_cents,merchant_net_cents,settled_merchant_net_cents,commission_cents')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('order_id', orderIds)
        .in('status', ['confirmed', 'partially_refunded', 'refunded']),
      this.db
        .from('order_financial_projections')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('order_id', orderIds),
      extOrderIds.length > 0
        ? this.db
            .from('marketplace_financial_settlement_day_payments')
            .select('day_payment_id, settlement_id, marketplace_financial_settlements!inner(withdraw_date), marketplace_financial_settlement_confirmations(confirmed_amount_cents,status)')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
        : Promise.resolve({ data: [] as any[] }),
    ]);

    const cmvByOrderId = new Map<string, any>(
      (consumptions ?? []).map((c: any) => [String(c.order_id), c]),
    );
    const billsByExtId = new Map<string, any[]>();
    for (const b of billEntries ?? []) {
      const k = String((b as any).external_order_id);
      const arr = billsByExtId.get(k) ?? [];
      arr.push(b);
      billsByExtId.set(k, arr);
    }

    const xlsxByExtId = new Map<string, Map<string, number>>();
    for (const x of xlsxEntries ?? []) {
      const ext = String((x as any).external_order_id);
      const m = xlsxByExtId.get(ext) ?? new Map<string, number>();
      const ctype = String((x as any).component_type);
      m.set(ctype, (m.get(ctype) ?? 0) + Number((x as any).amount_cents ?? 0));
      xlsxByExtId.set(ext, m);
    }

    const chargeByOrderId = new Map<string, any>(
      (charges ?? []).map((c: any) => [String(c.order_id), c]),
    );
    const existingByOrderId = new Map<string, any>(
      (existingProjs ?? []).map((p: any) => [String(p.order_id), p]),
    );

    const confirmedDayPayments = new Set<string>();
    for (const dp of driverConfirmations ?? []) {
      const conf = (dp as any).marketplace_financial_settlement_confirmations;
      if (conf && ((Array.isArray(conf) && conf.length > 0) || (!Array.isArray(conf) && conf.status))) {
        confirmedDayPayments.add(String((dp as any).day_payment_id));
      }
    }

    const upsertBatch: any[] = [];
    const revisionBatch: any[] = [];

    for (const order of orderRows) {
      const orderId = String(order.id);
      const salesChannel = String(order.external_provider ?? order.source ?? 'storefront');
      const isMarketplace = salesChannel === '99food' || salesChannel === 'ifood';
      const deliveryMode =
        order.fulfillment_type === 'pickup'
          ? 'pickup'
          : order.delivery_ownership === 'platform'
            ? 'marketplace_delivery'
            : 'own_delivery';
      const competenceDate = formatDateInTimezone(new Date(order.created_at), timezone);

      const extId = order.external_order_id ? String(order.external_order_id) : null;
      const apiBills = extId ? billsByExtId.get(extId) ?? [] : [];
      const xlsxMap = extId ? xlsxByExtId.get(extId) ?? null : null;
      const mpCharge = chargeByOrderId.get(orderId) ?? null;
      const cmvRow = cmvByOrderId.get(orderId) ?? null;

      const hasApiFact = apiBills.length > 0;
      const hasXlsxFact = Boolean(xlsxMap && xlsxMap.size > 0);
      const primarySource = hasApiFact
        ? 'official_financial_api'
        : hasXlsxFact
          ? 'official_statement_import'
          : mpCharge
            ? `gateway_${mpCharge.provider_code}`
            : 'order_snapshot';

      // Nunca somar API + XLSX sobre o mesmo pedido; prioriza API oficial e usa XLSX como complemento/fallback
      const saleBills = apiBills.filter((b) => Number(b.order_type) === 1);
      const adjBills = apiBills.filter((b) => [2, 3, 4, 8, 9].includes(Number(b.order_type)));

      const apiGmv = saleBills.length > 0
        ? saleBills.reduce((s, b) => s + Number(b.gmv_cents ?? b.meal_original_amount_cents ?? b.order_amount_cents ?? 0), 0)
        : null;
      const apiNet = apiBills.length > 0
        ? apiBills.reduce((s, b) => s + Number(b.settlement_amount_cents ?? 0), 0)
        : null;
      const apiCommission = saleBills.length > 0
        ? saleBills.reduce((s, b) => s + Math.abs(Number(b.commission_amount_cents ?? 0)), 0)
        : null;
      const apiPayFee = saleBills.some((b) => b.pay_commission_amount_cents !== null && b.pay_commission_amount_cents !== undefined)
        ? saleBills.reduce((s, b) => s + Math.abs(Number(b.pay_commission_amount_cents ?? 0)), 0)
        : null;
      const apiLogistics = saleBills.some((b) => b.b2p_delivery_amount_cents !== null && b.b2p_delivery_amount_cents !== undefined)
        ? saleBills.reduce((s, b) => s + Math.abs(Number(b.b2p_delivery_amount_cents ?? 0)), 0)
        : null;
      const apiMerchantDisc = saleBills.length > 0
        ? saleBills.reduce((s, b) => s + Math.abs(Number(b.shop_activity_outcome_cents ?? 0)) + Math.abs(Number(b.free_delivery_outcome_cents ?? 0)), 0)
        : null;
      const apiSubsidy = saleBills.length > 0
        ? saleBills.reduce((s, b) => s + Math.abs(Number(b.shop_activity_subsidy_cents ?? 0)) + Math.abs(Number(b.free_delivery_subsidy_cents ?? 0)) + Math.abs(Number(b.commission_subsidy_amount_cents ?? 0)), 0)
        : null;
      const apiAdjustments = adjBills.length > 0
        ? adjBills.reduce((s, b) => s + Number(b.settlement_amount_cents ?? 0), 0)
        : 0;

      const xlsxGross = xlsxMap?.get('gross_sale') ?? null;
      const xlsxNet = xlsxMap
        ? (xlsxMap.get('confirmed_payout') ?? xlsxMap.get('demonstrated_payout') ?? 0) +
          (xlsxMap.get('refund') ?? 0) +
          (xlsxMap.get('adjustment') ?? 0)
        : null;

      const announcedPriceCents = apiGmv ?? xlsxGross ?? Number(order.subtotal_cents ?? order.total_cents ?? 0);
      const effectiveGrossSaleCents = Number(order.total_cents ?? order.subtotal_cents ?? 0);
      const customerPaidCents =
        order.customer_paid_cents !== null && order.customer_paid_cents !== undefined
          ? Number(order.customer_paid_cents)
          : order.payment_status === 'paid'
            ? effectiveGrossSaleCents
            : null;
      const merchantDiscountsCents =
        apiMerchantDisc ??
        (xlsxMap?.get('merchant_item_discount') !== undefined
          ? Math.abs(xlsxMap.get('merchant_item_discount')!)
          : Number(order.merchant_funded_discount_cents ?? order.discount_cents ?? 0));
      const marketplaceSubsidiesCents = isMarketplace
        ? apiSubsidy ?? Number(order.platform_funded_discount_cents ?? 0)
        : null;
      const commissionCents = isMarketplace
        ? apiCommission ??
          (xlsxMap?.get('commission') !== undefined
            ? Math.abs(xlsxMap.get('commission')!)
            : order.platform_commission_cents !== null && order.platform_commission_cents !== undefined
              ? Math.abs(Number(order.platform_commission_cents))
              : order.platform_fee_cents !== null
                ? Number(order.platform_fee_cents)
                : null)
        : 0;
      const paymentFeesCents = isMarketplace
        ? apiPayFee ?? (xlsxMap?.get('payment_processing_fee') !== undefined ? Math.abs(xlsxMap.get('payment_processing_fee')!) : Number(order.payment_processing_fee_cents ?? 0))
        : mpCharge
          ? mpCharge.gateway_fee_cents !== null && mpCharge.gateway_fee_cents !== undefined
            ? Number(mpCharge.gateway_fee_cents)
            : null
          : 0;
      const logisticsCostsCents = isMarketplace
        ? apiLogistics ?? (xlsxMap?.get('logistics_cost') !== undefined ? Math.abs(xlsxMap.get('logistics_cost')!) : Number(order.platform_logistics_cost_cents ?? 0))
        : 0;
      const otherAdjustmentsCents = isMarketplace
        ? hasApiFact
          ? apiAdjustments
          : Number(order.platform_adjustments_cents ?? 0)
        : 0;

      const calculatedReceivableCents = isMarketplace
        ? apiNet ??
          xlsxNet ??
          (order.platform_net_cents !== null && order.platform_net_cents !== undefined
            ? Number(order.platform_net_cents)
            : order.demonstrated_payout_cents !== null && order.demonstrated_payout_cents !== undefined
              ? Number(order.demonstrated_payout_cents)
              : null)
        : mpCharge
          ? Number(mpCharge.settled_merchant_net_cents ?? mpCharge.merchant_net_cents ?? effectiveGrossSaleCents)
          : order.operational_status === 'canceled'
            ? 0
            : effectiveGrossSaleCents;

      const estimatedReceivableCents =
        order.expected_payout_cents !== null && order.expected_payout_cents !== undefined
          ? Number(order.expected_payout_cents)
          : calculatedReceivableCents ?? effectiveGrossSaleCents;

      const isBillSettledConfirmed = apiBills.some((b) => confirmedDayPayments.has(String(b.day_payment_id)));
      const processedPayoutCents = isMarketplace
        ? order.confirmed_payout_cents !== null && order.confirmed_payout_cents !== undefined
          ? Number(order.confirmed_payout_cents)
          : hasApiFact && apiBills.some((b) => Boolean(b.day_payment_id))
            ? apiNet
            : null
        : order.payment_status === 'paid'
          ? calculatedReceivableCents
          : null;

      const confirmedBankReceiptCents = isMarketplace
        ? isBillSettledConfirmed
          ? apiNet
          : null
        : order.payment_status === 'paid' && !isMarketplace && mpCharge
          ? mpCharge.settled_merchant_net_cents !== null && mpCharge.settled_merchant_net_cents !== undefined
            ? Number(mpCharge.settled_merchant_net_cents)
            : null
          : order.payment_status === 'paid' && order.payment_method === 'cash'
            ? effectiveGrossSaleCents
            : null;

      const cmvKnown = Boolean(cmvRow && cmvRow.status === 'consumed');
      const historicalCmvCents = cmvKnown ? Number(cmvRow.total_cost_cents ?? 0) : null;
      const unrecoverableCancelledCmvCents =
        order.operational_status === 'canceled' && cmvKnown
          ? Number(cmvRow.total_cost_cents ?? 0)
          : null;

      const financialState: MoneyKnowledgeState =
        calculatedReceivableCents === null
          ? 'unavailable'
          : isMarketplace && !hasApiFact && !hasXlsxFact
            ? 'estimated'
            : paymentFeesCents === null
              ? 'partial'
              : 'known';

      const cmvState: MoneyKnowledgeState = cmvKnown ? 'known' : 'unavailable';

      const netForCalc = calculatedReceivableCents ?? estimatedReceivableCents;
      const prof = computeOrderProfitabilitySnapshot({
        announcedPriceCents,
        effectiveGrossSaleCents,
        netReceivableCents: netForCalc,
        historicalCmvCents,
        cmvKnown,
      });

      const factsSnapshot = {
        announcedPrice: fact(announcedPriceCents, apiGmv !== null || xlsxGross !== null || !isMarketplace ? 'known' : 'estimated', primarySource),
        effectiveGrossSale: fact(effectiveGrossSaleCents, 'known', 'order_snapshot'),
        customerPaid: fact(customerPaidCents, customerPaidCents !== null ? 'known' : 'unavailable', 'order_snapshot'),
        merchantDiscounts: fact(merchantDiscountsCents, 'known', primarySource),
        marketplaceSubsidies: fact(marketplaceSubsidiesCents, isMarketplace ? 'known' : 'not_applicable', primarySource),
        commission: fact(commissionCents, commissionCents !== null ? (isMarketplace && !hasApiFact && !hasXlsxFact ? 'estimated' : 'known') : 'unavailable', primarySource),
        paymentFees: fact(paymentFeesCents, paymentFeesCents !== null ? 'known' : 'unavailable', primarySource),
        logisticsCosts: fact(logisticsCostsCents, 'known', primarySource),
        otherAdjustments: fact(otherAdjustmentsCents, isMarketplace ? 'known' : 'not_applicable', primarySource),
        estimatedReceivable: fact(estimatedReceivableCents, isMarketplace && !hasApiFact && !hasXlsxFact ? 'estimated' : 'known', primarySource),
        calculatedReceivable: fact(calculatedReceivableCents, financialState, primarySource),
        processedPayout: fact(processedPayoutCents, processedPayoutCents !== null ? 'known' : 'unavailable', primarySource),
        confirmedBankReceipt: fact(confirmedBankReceiptCents, confirmedBankReceiptCents !== null ? 'known' : 'unavailable', isBillSettledConfirmed ? 'bank_confirmation' : primarySource),
        historicalCmv: fact(historicalCmvCents, cmvState, cmvKnown ? 'order_inventory_consumptions' : null),
        contributionMargin: fact(prof.contributionAfterCmvCents, cmvKnown && financialState !== 'unavailable' ? financialState : 'unavailable', 'computed_net_minus_historical_cmv'),
      };

      const factsSha256 = createHash('sha256').update(JSON.stringify(factsSnapshot)).digest('hex');
      const existing = existingByOrderId.get(orderId);
      if (existing && existing.facts_sha256 === factsSha256) {
        continue;
      }

      const nextRev = existing ? Number(existing.revision ?? 1) + 1 : 1;
      upsertBatch.push({
        tenant_id: tenantId,
        store_id: storeId,
        order_id: orderId,
        sales_channel: salesChannel,
        delivery_mode: deliveryMode,
        competence_date: competenceDate,
        operational_status: String(order.operational_status),
        payment_timing: isMarketplace
          ? 'marketplace_managed'
          : order.payment_status === 'paid'
            ? 'immediate_counter'
            : 'pay_on_delivery',
        primary_financial_source: primarySource,
        has_api_fact: hasApiFact,
        has_xlsx_fact: hasXlsxFact,
        revision: nextRev,
        cmv_state: cmvState,
        financial_state: financialState,
        announced_price_cents: announcedPriceCents,
        announced_price_state: factsSnapshot.announcedPrice.state,
        effective_gross_sale_cents: effectiveGrossSaleCents,
        effective_gross_sale_state: 'known',
        customer_paid_cents: customerPaidCents,
        customer_paid_state: factsSnapshot.customerPaid.state,
        merchant_discounts_cents: merchantDiscountsCents,
        merchant_discounts_state: factsSnapshot.merchantDiscounts.state,
        marketplace_subsidies_cents: marketplaceSubsidiesCents,
        marketplace_subsidies_state: factsSnapshot.marketplaceSubsidies.state,
        commission_cents: commissionCents,
        commission_state: factsSnapshot.commission.state,
        payment_fees_cents: paymentFeesCents,
        payment_fees_state: factsSnapshot.paymentFees.state,
        logistics_costs_cents: logisticsCostsCents,
        logistics_costs_state: factsSnapshot.logisticsCosts.state,
        other_adjustments_cents: otherAdjustmentsCents,
        other_adjustments_state: factsSnapshot.otherAdjustments.state,
        estimated_receivable_cents: estimatedReceivableCents,
        estimated_receivable_state: factsSnapshot.estimatedReceivable.state,
        calculated_receivable_cents: calculatedReceivableCents,
        calculated_receivable_state: factsSnapshot.calculatedReceivable.state,
        processed_payout_cents: processedPayoutCents,
        processed_payout_state: factsSnapshot.processedPayout.state,
        confirmed_bank_receipt_cents: confirmedBankReceiptCents,
        confirmed_bank_receipt_state: factsSnapshot.confirmedBankReceipt.state,
        historical_cmv_cents: historicalCmvCents,
        historical_cmv_state: cmvState,
        contribution_margin_cents: prof.contributionAfterCmvCents,
        contribution_margin_state: factsSnapshot.contributionMargin.state,
        unrecoverable_cancelled_cmv_cents: unrecoverableCancelledCmvCents,
        provenance_json: {
          hasApiFact,
          hasXlsxFact,
          primarySource,
          orderNumber: Number(order.order_number),
        },
        facts_sha256: factsSha256,
      });

      if (existing) {
        revisionBatch.push({
          tenant_id: tenantId,
          store_id: storeId,
          projection_id: existing.id,
          order_id: orderId,
          revision: nextRev,
          trigger_source: triggerSource,
          previous_facts: existing.provenance_json ?? null,
          next_facts: factsSnapshot,
        });
      }
    }

    if (upsertBatch.length > 0) {
      const { error: upErr } = await this.db
        .from('order_financial_projections')
        .upsert(upsertBatch, { onConflict: 'tenant_id,store_id,order_id' });
      if (upErr) {
        throw new InternalServerErrorException(`Erro ao persistir projeções financeiras: ${upErr.message}`);
      }
    }

    if (revisionBatch.length > 0) {
      await this.db.from('order_financial_projection_revisions').insert(revisionBatch);
    }
  }

  private mapProjectionRow(row: any): OrderFinancialProjectionDto {
    const prov = (row.provenance_json as Record<string, any> | null) ?? {};
    const src = String(row.primary_financial_source ?? 'order_snapshot');
    const optNum = (v: unknown) => (v !== null && v !== undefined ? Number(v) : null);

    return {
      id: String(row.id),
      orderId: String(row.order_id),
      orderNumber: prov?.orderNumber !== undefined ? Number(prov.orderNumber) : null,
      salesChannel: String(row.sales_channel),
      deliveryMode: String(row.delivery_mode),
      competenceDate: String(row.competence_date),
      operationalStatus: String(row.operational_status),
      paymentTiming: row.payment_timing,
      primaryFinancialSource: src,
      hasApiFact: Boolean(row.has_api_fact),
      hasXlsxFact: Boolean(row.has_xlsx_fact),
      revision: Number(row.revision ?? 1),
      cmvState: row.cmv_state,
      financialState: row.financial_state,
      facts: {
        announcedPrice: fact(optNum(row.announced_price_cents), row.announced_price_state, src),
        effectiveGrossSale: fact(optNum(row.effective_gross_sale_cents), row.effective_gross_sale_state, 'order_snapshot'),
        customerPaid: fact(optNum(row.customer_paid_cents), row.customer_paid_state, 'order_snapshot'),
        merchantDiscounts: fact(optNum(row.merchant_discounts_cents), row.merchant_discounts_state, src),
        marketplaceSubsidies: fact(optNum(row.marketplace_subsidies_cents), row.marketplace_subsidies_state, src),
        commission: fact(optNum(row.commission_cents), row.commission_state, src),
        paymentFees: fact(optNum(row.payment_fees_cents), row.payment_fees_state, src),
        logisticsCosts: fact(optNum(row.logistics_costs_cents), row.logistics_costs_state, src),
        otherAdjustments: fact(optNum(row.other_adjustments_cents), row.other_adjustments_state, src),
        estimatedReceivable: fact(optNum(row.estimated_receivable_cents), row.estimated_receivable_state, src),
        calculatedReceivable: fact(optNum(row.calculated_receivable_cents), row.calculated_receivable_state, src),
        processedPayout: fact(optNum(row.processed_payout_cents), row.processed_payout_state, src),
        confirmedBankReceipt: fact(optNum(row.confirmed_bank_receipt_cents), row.confirmed_bank_receipt_state, src),
        historicalCmv: fact(optNum(row.historical_cmv_cents), row.historical_cmv_state, row.cmv_state === 'known' ? 'order_inventory_consumptions' : null),
        contributionMargin: fact(optNum(row.contribution_margin_cents), row.contribution_margin_state, 'computed_net_minus_historical_cmv'),
      },
      unrecoverableCancelledCmvCents: optNum(row.unrecoverable_cancelled_cmv_cents),
      updatedAt: String(row.updated_at),
    };
  }

  async getMultichannelProfitability(
    tenantId: string,
    storeId: string,
    query: ProfitabilityQuery,
    refreshFirst = true,
    now = new Date(),
  ): Promise<MultichannelProfitabilityResponse> {
    const timezone = await this.getStoreTimezone(tenantId, storeId);
    const range = resolveFinanceDateRange(
      query.period,
      timezone,
      query.startDate,
      query.endDate,
      now,
    );

    if (refreshFirst) {
      await this.syncOrderProjectionsForRange(
        tenantId,
        storeId,
        range.rangeStartUtc.toISOString(),
        range.rangeEndExclusiveUtc.toISOString(),
        timezone,
      );
    }

    let baseQuery = this.db
      .from('order_financial_projections')
      .select('*', { count: 'exact' })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .gte('competence_date', range.startDateStr)
      .lte('competence_date', range.endDateStr)
      .order('competence_date', { ascending: false })
      .order('updated_at', { ascending: false });

    if (query.channel && query.channel !== 'all') {
      baseQuery = baseQuery.eq('sales_channel', query.channel);
    }
    if (query.deliveryMode && query.deliveryMode !== 'all') {
      baseQuery =
        query.deliveryMode === 'delivery'
          ? baseQuery.in('delivery_mode', ['own_delivery', 'marketplace_delivery', 'delivery'])
          : baseQuery.eq('delivery_mode', 'pickup');
    }

    const { data: allRows, error: projErr } = await baseQuery.limit(2000);
    if (projErr) {
      throw new InternalServerErrorException(`Erro ao consultar rentabilidade: ${projErr.message}`);
    }

    const rows = (allRows ?? []).filter((r: any) => {
      if (!query.search) return true;
      const q = query.search.trim().toLowerCase();
      const orderNum = String((r.provenance_json as any)?.orderNumber ?? '');
      return orderNum.includes(q) || String(r.sales_channel).toLowerCase().includes(q);
    });

    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;
    const pagedRows = rows.slice(offset, offset + limit).map((r) => this.mapProjectionRow(r));

    let knownCmvCount = 0;
    let partialCmvCount = 0;
    let unavailableCmvCount = 0;
    let knownFinCount = 0;
    let estFinCount = 0;
    let unavailFinCount = 0;

    let announcedTotal = 0;
    let effectiveGrossTotal = 0;
    let netReceivableTotal = 0;
    let confirmedBankTotal = 0;
    let commissionTotal = 0;
    let paymentFeesTotal = 0;
    let logisticsTotal = 0;
    let merchantDiscTotal = 0;
    let subsidiesTotal = 0;
    let historicalCmvTotal = 0;
    let unrecoverableCancelledCmvTotal = 0;
    let contributionAfterCmvTotal = 0;

    const channelAcc = new Map<string, any>();
    const modeAcc = new Map<string, any>();

    for (const r of rows) {
      const isCancelled = r.operational_status === 'canceled';
      const cmvKnown = r.cmv_state === 'known';
      if (!isCancelled) {
        if (cmvKnown) knownCmvCount += 1;
        else if (r.cmv_state === 'partial') partialCmvCount += 1;
        else unavailableCmvCount += 1;

        if (r.financial_state === 'known') knownFinCount += 1;
        else if (r.financial_state === 'estimated' || r.financial_state === 'partial') estFinCount += 1;
        else unavailFinCount += 1;
      }

      const ann = Number(r.announced_price_cents ?? 0);
      const gross = isCancelled ? 0 : Number(r.effective_gross_sale_cents ?? 0);
      const net = Number(r.calculated_receivable_cents ?? r.estimated_receivable_cents ?? 0);
      const bank = Number(r.confirmed_bank_receipt_cents ?? 0);
      const comm = Number(r.commission_cents ?? 0);
      const payFee = Number(r.payment_fees_cents ?? 0);
      const logi = Number(r.logistics_costs_cents ?? 0);
      const mDisc = Number(r.merchant_discounts_cents ?? 0);
      const sub = Number(r.marketplace_subsidies_cents ?? 0);
      const cmv = cmvKnown && !isCancelled ? Number(r.historical_cmv_cents ?? 0) : 0;
      const unrecCmv = Number(r.unrecoverable_cancelled_cmv_cents ?? 0);
      const contrib = cmvKnown && !isCancelled ? net - cmv : 0;

      if (!isCancelled) announcedTotal += ann;
      effectiveGrossTotal += gross;
      netReceivableTotal += net;
      confirmedBankTotal += bank;
      commissionTotal += comm;
      paymentFeesTotal += payFee;
      logisticsTotal += logi;
      merchantDiscTotal += mDisc;
      subsidiesTotal += sub;
      historicalCmvTotal += cmv;
      unrecoverableCancelledCmvTotal += unrecCmv;
      contributionAfterCmvTotal += contrib;

      const chKey = String(r.sales_channel);
      const ch = channelAcc.get(chKey) ?? {
        channel: chKey,
        channelLabel: channelDisplayLabel(chKey),
        ordersCount: 0,
        announcedPriceCents: 0,
        effectiveGrossSaleCents: 0,
        merchantDiscountsCents: 0,
        marketplaceSubsidiesCents: 0,
        commissionCents: 0,
        paymentFeesCents: 0,
        logisticsCostsCents: 0,
        netReceivableCents: 0,
        confirmedBankReceiptCents: 0,
        historicalCmvCents: 0,
        contributionAfterCmvCents: 0,
        cmvKnownOrdersCount: 0,
        financialKnownOrdersCount: 0,
      };
      if (!isCancelled) ch.ordersCount += 1;
      if (!isCancelled) ch.announcedPriceCents += ann;
      ch.effectiveGrossSaleCents += gross;
      ch.merchantDiscountsCents += mDisc;
      ch.marketplaceSubsidiesCents += sub;
      ch.commissionCents += comm;
      ch.paymentFeesCents += payFee;
      ch.logisticsCostsCents += logi;
      ch.netReceivableCents += net;
      ch.confirmedBankReceiptCents += bank;
      if (cmvKnown && !isCancelled) {
        ch.cmvKnownOrdersCount += 1;
        ch.historicalCmvCents += cmv;
        ch.contributionAfterCmvCents += contrib;
      }
      if (r.financial_state === 'known' && !isCancelled) ch.financialKnownOrdersCount += 1;
      channelAcc.set(chKey, ch);

      const mKey = String(r.delivery_mode);
      const md = modeAcc.get(mKey) ?? {
        deliveryMode: mKey,
        label:
          mKey === 'pickup'
            ? 'Retirada no Balcão'
            : mKey === 'marketplace_delivery'
              ? 'Entrega Parceira (Marketplace)'
              : 'Entrega Própria',
        ordersCount: 0,
        effectiveGrossSaleCents: 0,
        netReceivableCents: 0,
        logisticsCostsCents: 0,
        historicalCmvCents: 0,
        contributionAfterCmvCents: 0,
        hasKnownCmv: false,
      };
      if (!isCancelled) md.ordersCount += 1;
      md.effectiveGrossSaleCents += gross;
      md.netReceivableCents += net;
      md.logisticsCostsCents += logi;
      if (cmvKnown && !isCancelled) {
        md.hasKnownCmv = true;
        md.historicalCmvCents += cmv;
        md.contributionAfterCmvCents += contrib;
      }
      modeAcc.set(mKey, md);
    }

    // Produto / Categoria com transparência entre atribuição direta (1 item) e rateio proporcional explícito
    const nonCancelledIds = rows
      .filter((r) => r.operational_status !== 'canceled')
      .map((r) => String(r.order_id));

    const byProduct = await this.computeProductProfitability(
      tenantId,
      nonCancelledIds,
      new Map(rows.map((r) => [String(r.order_id), r])),
    );

    // Despesas operacionais de competência sem dupla contagem de estoque ou taxas de gateway
    const { data: opPayables } = await this.db
      .from('finance_payables')
      .select('amount_cents,status,finance_categories!inner(dre_group)')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .neq('status', 'canceled')
      .gte('competence_date', range.startDateStr)
      .lte('competence_date', range.endDateStr);

    const fixedOperatingExpensesCents = (opPayables ?? []).reduce((sum: number, p: any) => {
      const cat = Array.isArray(p.finance_categories) ? p.finance_categories[0] : p.finance_categories;
      return cat?.dre_group === 'operating_expense' ? sum + Number(p.amount_cents ?? 0) : sum;
    }, 0);

    const activeOrdersCount = rows.filter((r) => r.operational_status !== 'canceled').length;
    const cmvCovPct = activeOrdersCount > 0 ? Math.round((knownCmvCount / activeOrdersCount) * 100) : 100;
    const finCovPct = activeOrdersCount > 0 ? Math.round(((knownFinCount + estFinCount) / activeOrdersCount) * 100) : 100;

    const coverage: ProfitabilityCoverageDto = {
      totalOrdersCount: activeOrdersCount,
      knownCmvOrdersCount: knownCmvCount,
      partialCmvOrdersCount: partialCmvCount,
      unavailableCmvOrdersCount: unavailableCmvCount,
      cmvCoveragePercent: cmvCovPct,
      knownFinancialOrdersCount: knownFinCount,
      estimatedFinancialOrdersCount: estFinCount,
      unavailableFinancialOrdersCount: unavailFinCount,
      financialCoveragePercent: finCovPct,
      isPartial: unavailableCmvCount > 0 || unavailFinCount > 0,
    };

    const byChannel: ChannelProfitabilityRow[] = Array.from(channelAcc.values()).map((c) => ({
      ...c,
      historicalCmvCents: c.cmvKnownOrdersCount > 0 ? c.historicalCmvCents : null,
      contributionAfterCmvCents: c.cmvKnownOrdersCount > 0 ? c.contributionAfterCmvCents : null,
      contributionMarginPercent:
        c.cmvKnownOrdersCount > 0 && c.netReceivableCents > 0
          ? Number(((c.contributionAfterCmvCents / c.netReceivableCents) * 100).toFixed(2))
          : null,
      cmvCoveragePercent:
        c.ordersCount > 0 ? Math.round((c.cmvKnownOrdersCount / c.ordersCount) * 100) : 100,
    }));

    const byDeliveryMode: DeliveryModeProfitabilityRow[] = Array.from(modeAcc.values()).map((m) => ({
      deliveryMode: m.deliveryMode,
      label: m.label,
      ordersCount: m.ordersCount,
      effectiveGrossSaleCents: m.effectiveGrossSaleCents,
      netReceivableCents: m.netReceivableCents,
      logisticsCostsCents: m.logisticsCostsCents,
      historicalCmvCents: m.hasKnownCmv ? m.historicalCmvCents : null,
      contributionAfterCmvCents: m.hasKnownCmv ? m.contributionAfterCmvCents : null,
    }));

    const grossMarginBeforeChannelFeesCents = effectiveGrossTotal - historicalCmvTotal;
    const estimatedOperatingResultCents =
      contributionAfterCmvTotal - unrecoverableCancelledCmvTotal - fixedOperatingExpensesCents;

    return {
      timezone,
      periodStart: range.startDateStr,
      periodEnd: range.endDateStr,
      methodologyNote:
        'Margem de contribuição calculada sobre o recebível líquido apurado menos CMV histórico imutável (`order_inventory_consumptions`). Valores ausentes não são convertidos em zero.',
      marginTerminologyNotice:
        'Margem Bruta, Margem de Contribuição (antes de despesas fixas) e Resultado Operacional Estimado são apurados em regime de competência sem chamar margem de contribuição de lucro líquido.',
      coverage,
      summary: {
        ordersCount: activeOrdersCount,
        announcedPriceTotalCents: announcedTotal,
        effectiveGrossSaleCents: effectiveGrossTotal,
        netReceivableTotalCents: netReceivableTotal,
        confirmedBankReceiptCents: confirmedBankTotal,
        marketplaceCommissionTotalCents: commissionTotal,
        gatewayFeesTotalCents: paymentFeesTotal,
        logisticsCostsTotalCents: logisticsTotal,
        merchantDiscountsTotalCents: merchantDiscTotal,
        marketplaceSubsidiesTotalCents: subsidiesTotal,
        historicalCmvTotalCents: historicalCmvTotal,
        unrecoverableCancelledCmvCents: unrecoverableCancelledCmvTotal,
        grossMarginBeforeChannelFeesCents,
        contributionMarginAfterCmvCents: contributionAfterCmvTotal,
        fixedOperatingExpensesCents,
        estimatedOperatingResultCents,
      },
      byChannel,
      byDeliveryMode,
      byProduct,
      orders: {
        items: pagedRows,
        total: rows.length,
        limit,
        offset,
      },
    };
  }

  private async computeProductProfitability(
    tenantId: string,
    orderIds: string[],
    projByOrderId: Map<string, any>,
  ): Promise<ProductProfitabilityRow[]> {
    if (orderIds.length === 0) return [];

    const { data: items } = await this.db
      .from('order_items')
      .select('order_id,product_id,product_name,quantity,total_cents,products(category_id,categories(name))')
      .eq('tenant_id', tenantId)
      .in('order_id', orderIds);

    const itemsByOrder = new Map<string, any[]>();
    for (const it of items ?? []) {
      const k = String((it as any).order_id);
      const list = itemsByOrder.get(k) ?? [];
      list.push(it);
      itemsByOrder.set(k, list);
    }

    const prodMap = new Map<string, any>();
    for (const [orderId, orderItems] of itemsByOrder.entries()) {
      const proj = projByOrderId.get(orderId);
      if (!proj) continue;
      const isSingleItem = orderItems.length === 1;
      const orderItemsSum = orderItems.reduce((s, i) => s + Number(i.total_cents ?? 0), 0);
      const orderNet = Number(proj.calculated_receivable_cents ?? proj.estimated_receivable_cents ?? 0);
      const cmvKnown = proj.cmv_state === 'known' && proj.historical_cmv_cents !== null;
      const orderCmv = cmvKnown ? Number(proj.historical_cmv_cents) : 0;

      for (const it of orderItems) {
        const pid = it.product_id ? String(it.product_id) : `unmapped:${String(it.product_name)}`;
        const prodRel = Array.isArray(it.products) ? it.products[0] : it.products;
        const catRel = prodRel?.categories
          ? Array.isArray(prodRel.categories)
            ? prodRel.categories[0]
            : prodRel.categories
          : null;

        const share =
          isSingleItem || orderItemsSum <= 0
            ? 1 / orderItems.length
            : Number(it.total_cents ?? 0) / orderItemsSum;

        const cur = prodMap.get(pid) ?? {
          productId: pid,
          productName: String(it.product_name),
          categoryId: prodRel?.category_id ? String(prodRel.category_id) : null,
          categoryName: catRel?.name ? String(catRel.name) : null,
          unitsSold: 0,
          directOrdersCount: 0,
          multiItemAllocatedOrdersCount: 0,
          effectiveGrossSaleCents: 0,
          estimatedNetReceivableCents: 0,
          historicalCmvCents: 0,
          postCmvContributionCents: 0,
          cmvKnownCount: 0,
          totalAppearances: 0,
        };

        cur.unitsSold += Number(it.quantity ?? 1);
        cur.totalAppearances += 1;
        if (isSingleItem) cur.directOrdersCount += 1;
        else cur.multiItemAllocatedOrdersCount += 1;

        const allocGross = Number(it.total_cents ?? 0);
        const allocNet = Math.round(orderNet * share);
        cur.effectiveGrossSaleCents += allocGross;
        cur.estimatedNetReceivableCents += allocNet;

        if (cmvKnown) {
          const allocCmv = Math.round(orderCmv * share);
          cur.cmvKnownCount += 1;
          cur.historicalCmvCents += allocCmv;
          cur.postCmvContributionCents += allocNet - allocCmv;
        }
        prodMap.set(pid, cur);
      }
    }

    return Array.from(prodMap.values())
      .map((p) => ({
        productId: p.productId,
        productName: p.productName,
        categoryId: p.categoryId,
        categoryName: p.categoryName,
        unitsSold: p.unitsSold,
        directOrdersCount: p.directOrdersCount,
        multiItemAllocatedOrdersCount: p.multiItemAllocatedOrdersCount,
        allocationMethodology:
          p.multiItemAllocatedOrdersCount === 0
            ? ('direct_single_item' as const)
            : p.directOrdersCount === 0
              ? ('proportional_net_sale' as const)
              : ('mixed_with_estimate' as const),
        isEstimatedAllocation: p.multiItemAllocatedOrdersCount > 0,
        effectiveGrossSaleCents: p.effectiveGrossSaleCents,
        estimatedNetReceivableCents: p.estimatedNetReceivableCents,
        historicalCmvCents: p.cmvKnownCount > 0 ? p.historicalCmvCents : null,
        postCmvContributionCents: p.cmvKnownCount > 0 ? p.postCmvContributionCents : null,
        cmvCoveragePercent:
          p.totalAppearances > 0 ? Math.round((p.cmvKnownCount / p.totalAppearances) * 100) : 100,
      }))
      .sort((a, b) => b.effectiveGrossSaleCents - a.effectiveGrossSaleCents)
      .slice(0, 100);
  }
}

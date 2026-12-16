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

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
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
  constructor(private readonly supabase: SupabaseService) { }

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
   * do período em lotes seguros (compatível com >10.000 pedidos e PostgREST limit 1000)
   * sem duplicar API Financeira vs Planilha XLSX e sem tratar CMV ausente como zero.
   */
  async syncOrderProjectionsForRange(
    tenantId: string,
    storeId: string,
    startIso: string,
    endIso: string,
    timezone: string,
    triggerSource = 'profitability_refresh',
    maxOrders: number | null = null,
  ): Promise<{ processedCount: number; hasMorePending: boolean }> {
    const PAGE_SIZE = 500;
    const IN_BATCH = 200;
    const UPSERT_BATCH = 250;

    // Carregar confirmações bancárias da loja uma única vez (pequeno volume por loja)
    const { data: settlementConfirmations, error: scErr } = await this.db
      .from('marketplace_financial_settlement_confirmations')
      .select('settlement_id, status')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('status', 'confirmed');

    if (scErr) {
      throw new InternalServerErrorException(
        `Erro ao consultar confirmações de repasse para projeção: ${scErr.message}`,
      );
    }

    const confirmedSettlementIds = Array.from(
      new Set(
        (settlementConfirmations ?? [])
          .map((c: any) => String(c.settlement_id ?? ''))
          .filter(Boolean),
      ),
    );

    const confirmedDayPayments = new Set<string>();
    for (let i = 0; i < confirmedSettlementIds.length; i += 200) {
      const batch = confirmedSettlementIds.slice(i, i + 200);
      const { data: dayPayments, error: dpErr } = await this.db
        .from('marketplace_financial_settlement_day_payments')
        .select('day_payment_id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('settlement_id', batch);

      if (dpErr) {
        throw new InternalServerErrorException(
          `Erro ao consultar dias de repasse para projeção: ${dpErr.message}`,
        );
      }

      for (const dp of dayPayments ?? []) {
        if ((dp as any).day_payment_id) {
          confirmedDayPayments.add(String((dp as any).day_payment_id));
        }
      }
    }

    let rangeOffset = 0;
    let processedCount = 0;
    let hasMorePending = false;
    while (true) {
      const remaining = maxOrders !== null ? Math.max(0, maxOrders - processedCount) : PAGE_SIZE;
      if (maxOrders !== null && remaining <= 0) {
        hasMorePending = true;
        break;
      }
      const batchLimit = Math.min(PAGE_SIZE, remaining);
      const { data: orderRows, error: ordErr } = await this.db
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
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(rangeOffset, rangeOffset + batchLimit - 1);

      if (ordErr) {
        throw new InternalServerErrorException(`Erro ao consultar pedidos para projeção: ${ordErr.message}`);
      }

      if (!orderRows || orderRows.length === 0) {
        break;
      }

      const orderIds = orderRows.map((o: any) => String(o.id));
      const extOrderIds = Array.from(
        new Set(
          orderRows
            .map((o: any) => (o.external_order_id ? String(o.external_order_id) : null))
            .filter((v): v is string => Boolean(v)),
        ),
      );

      const consumptions: any[] = [];
      const charges: any[] = [];
      const existingProjs: any[] = [];
      for (const batchIds of chunkArray(orderIds, IN_BATCH)) {
        const [cRes, chRes, epRes] = await Promise.all([
          this.db
            .from('order_inventory_consumptions')
            .select('order_id,status,total_cost_cents,cost_coverage,unrecoverable_on_cancel,cancel_stage')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('order_id', batchIds),
          this.db
            .from('payment_charges')
            .select('order_id,provider_code,status,gross_cents,gateway_fee_cents,merchant_net_cents,settled_merchant_net_cents,commission_cents')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('order_id', batchIds)
            .in('status', ['confirmed', 'partially_refunded', 'refunded']),
          this.db
            .from('order_financial_projections')
            .select('id,order_id,revision,facts_sha256,provenance_json')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('order_id', batchIds),
        ]);
        if (cRes.error || chRes.error || epRes.error) {
          throw new InternalServerErrorException('Erro ao carregar dados relacionados para projeção.');
        }
        consumptions.push(...(cRes.data ?? []));
        charges.push(...(chRes.data ?? []));
        existingProjs.push(...(epRes.data ?? []));
      }

      const billEntries: any[] = [];
      const xlsxEntries: any[] = [];
      for (const extBatch of chunkArray(extOrderIds, IN_BATCH)) {
        const [bRes, xRes] = await Promise.all([
          this.db
            .from('marketplace_financial_bill_entries')
            .select('*')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('external_order_id', extBatch),
          this.db
            .from('marketplace_effective_settlement_entries')
            .select('external_order_id,component_type,amount_cents')
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .in('external_order_id', extBatch),
        ]);
        if (bRes.error || xRes.error) {
          throw new InternalServerErrorException('Erro ao carregar fatos externos para projeção.');
        }
        billEntries.push(...(bRes.data ?? []));
        xlsxEntries.push(...(xRes.data ?? []));
      }

      const cmvByOrderId = new Map<string, any>(consumptions.map((c: any) => [String(c.order_id), c]));
      const billsByExtId = new Map<string, any[]>();
      for (const b of billEntries) {
        const k = String(b.external_order_id);
        const arr = billsByExtId.get(k) ?? [];
        arr.push(b);
        billsByExtId.set(k, arr);
      }

      const xlsxByExtId = new Map<string, Map<string, number>>();
      for (const x of xlsxEntries) {
        const ext = String(x.external_order_id);
        const m = xlsxByExtId.get(ext) ?? new Map<string, number>();
        const ctype = String(x.component_type);
        m.set(ctype, (m.get(ctype) ?? 0) + Number(x.amount_cents ?? 0));
        xlsxByExtId.set(ext, m);
      }

      const chargeByOrderId = new Map<string, any>(charges.map((c: any) => [String(c.order_id), c]));
      const existingByOrderId = new Map<string, any>(existingProjs.map((p: any) => [String(p.order_id), p]));

      const upsertBatch: any[] = [];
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

        const saleBills = apiBills.filter((b) => Number(b.order_type) === 1);
        const adjBills = apiBills.filter((b) => [2, 3, 4, 8, 9].includes(Number(b.order_type)));

        const apiGmv = saleBills.length > 0
          ? saleBills.reduce((s, b) => {
              const gmv = Number(b.gmv_cents ?? 0);
              const meal = Number(b.meal_original_amount_cents ?? 0);
              return s + (gmv !== 0 ? gmv : meal !== 0 ? meal : 0);
            }, 0)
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
        const effectiveGrossSaleCents =
          apiGmv ??
          xlsxGross ??
          (Number(order.subtotal_cents ?? 0) + Number(order.delivery_fee_cents ?? 0));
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

        const cov = cmvRow?.cost_coverage as string | undefined;
        const cmvHasCompleteCost = !cov || cov === 'legacy' || cov === 'complete';
        const cmvIsPartial = cov === 'partial';
        const cmvKnown = Boolean(cmvRow && cmvRow.status === 'consumed' && cmvHasCompleteCost);
        const cmvConsumedPartial = Boolean(cmvRow && cmvRow.status === 'consumed' && cmvIsPartial);
        const historicalCmvCents = cmvKnown ? Number(cmvRow.total_cost_cents ?? 0) : null;
        const partialCmvKnownCents = cmvConsumedPartial ? Number(cmvRow.total_cost_cents ?? 0) : null;
        const unrecoverableCancelledCmvCents =
          order.operational_status === 'canceled' && (cmvKnown || cmvConsumedPartial)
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

        const cmvState: MoneyKnowledgeState = cmvKnown
          ? 'known'
          : cmvRow && cmvRow.status === 'consumed' && cmvIsPartial
            ? 'partial'
            : 'unavailable';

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
          historicalCmv: fact(
            cmvKnown ? historicalCmvCents : partialCmvKnownCents,
            cmvState,
            cmvKnown || cmvConsumedPartial ? 'order_inventory_consumptions' : null,
          ),
          contributionMargin: fact(prof.contributionAfterCmvCents, cmvKnown && financialState !== 'unavailable' ? financialState : 'unavailable', 'computed_net_minus_historical_cmv'),
        };

        const factsSha256 = createHash('sha256').update(JSON.stringify(factsSnapshot)).digest('hex');
        const existing = existingByOrderId.get(orderId);
        if (existing && existing.facts_sha256 === factsSha256) {
          continue;
        }

        upsertBatch.push({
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
          facts_snapshot: factsSnapshot,
          facts_sha256: factsSha256,
        });
      }

      for (const batch of chunkArray(upsertBatch, UPSERT_BATCH)) {
        const { error: rpcErr } = await this.db.rpc('upsert_order_financial_projections_atomic', {
          p_tenant_id: tenantId,
          p_store_id: storeId,
          p_trigger_source: triggerSource,
          p_items: batch,
        });
        if (rpcErr) {
          throw new InternalServerErrorException(
            `Erro ao persistir projeções e revisões financeiras atomicamente: ${rpcErr.message}`,
          );
        }
      }

      processedCount += orderRows.length;
      if (orderRows.length < batchLimit) {
        break;
      }
      if (maxOrders !== null && processedCount >= maxOrders) {
        hasMorePending = true;
        break;
      }
      rangeOffset += batchLimit;
    }
    return { processedCount, hasMorePending };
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

    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;

    let syncPending = false;
    if (refreshFirst && offset === 0) {
      const syncRes = await this.syncOrderProjectionsForRange(
        tenantId,
        storeId,
        range.rangeStartUtc.toISOString(),
        range.rangeEndExclusiveUtc.toISOString(),
        timezone,
        'profitability_refresh',
        250,
      );
      syncPending = syncRes.hasMorePending;
    }

    const { data: analytics, error: rpcErr } = await this.db.rpc('get_profitability_analytics', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_start_date: range.startDateStr,
      p_end_date: range.endDateStr,
      p_channel: query.channel ?? null,
      p_delivery_mode: query.deliveryMode ?? null,
      p_search: query.search ?? null,
      p_limit: limit,
      p_offset: offset,
    });

    if (rpcErr || !analytics) {
      throw new InternalServerErrorException(`Erro ao consultar rentabilidade agregada: ${rpcErr?.message ?? 'resposta vazia'}`);
    }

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

    const aggSummary = (analytics.summary ?? {}) as Record<string, any>;
    const contributionAfterCmvTotal = Number(aggSummary.contributionMarginAfterCmvCents ?? 0);
    const unrecoverableCancelledCmvTotal = Number(aggSummary.unrecoverableCancelledCmvCents ?? 0);
    const estimatedOperatingResultCents =
      contributionAfterCmvTotal - unrecoverableCancelledCmvTotal - fixedOperatingExpensesCents;

    const byChannel: ChannelProfitabilityRow[] = (Array.isArray(analytics.byChannel) ? analytics.byChannel : []).map((c: any) => {
      const ordersCount = Number(c.orders_count ?? 0);
      const cmvKnownOrdersCount = Number(c.cmv_known_orders_count ?? 0);
      const contributionCoveredOrdersCount = Number(c.contribution_covered_orders_count ?? cmvKnownOrdersCount);
      const netReceivableCents = Number(c.net_receivable_cents ?? 0);
      const coveredNetReceivableCents = Number(c.covered_net_receivable_cents ?? netReceivableCents);
      const contribCents = Number(c.contribution_after_cmv_cents ?? 0);
      return {
        channel: String(c.sales_channel),
        channelLabel: channelDisplayLabel(String(c.sales_channel)),
        ordersCount,
        announcedPriceCents: Number(c.announced_price_cents ?? 0),
        effectiveGrossSaleCents: Number(c.effective_gross_sale_cents ?? 0),
        coveredEffectiveGrossCents: Number(c.covered_effective_gross_cents ?? 0),
        uncoveredEffectiveGrossCents: Number(c.uncovered_effective_gross_cents ?? 0),
        merchantDiscountsCents: Number(c.merchant_discounts_cents ?? 0),
        marketplaceSubsidiesCents: Number(c.marketplace_subsidies_cents ?? 0),
        commissionCents: Number(c.commission_cents ?? 0),
        paymentFeesCents: Number(c.payment_fees_cents ?? 0),
        logisticsCostsCents: Number(c.logistics_costs_cents ?? 0),
        netReceivableCents,
        coveredNetReceivableCents,
        confirmedBankReceiptCents: Number(c.confirmed_bank_receipt_cents ?? 0),
        historicalCmvCents: cmvKnownOrdersCount > 0 ? Number(c.historical_cmv_cents ?? 0) : null,
        contributionAfterCmvCents: contributionCoveredOrdersCount > 0 ? contribCents : null,
        contributionMarginPercent:
          contributionCoveredOrdersCount > 0 && coveredNetReceivableCents > 0
            ? Number(((contribCents / coveredNetReceivableCents) * 100).toFixed(2))
            : null,
        financialKnownOrdersCount: Number(c.financial_known_orders_count ?? 0),
        cmvKnownOrdersCount,
        contributionCoveredOrdersCount,
        cmvCoveragePercent: ordersCount > 0 ? Math.round((cmvKnownOrdersCount / ordersCount) * 100) : 100,
      };
    });

    const byDeliveryMode: DeliveryModeProfitabilityRow[] = (Array.isArray(analytics.byDeliveryMode) ? analytics.byDeliveryMode : []).map((m: any) => {
      const mKey = String(m.delivery_mode);
      const hasKnownCmv = Boolean(m.has_known_cmv);
      const hasContributionCoverage =
        m.has_contribution_coverage !== undefined ? Boolean(m.has_contribution_coverage) : hasKnownCmv;
      return {
        deliveryMode: mKey,
        label:
          mKey === 'pickup'
            ? 'Retirada no Balcão'
            : mKey === 'marketplace_delivery'
              ? 'Entrega Parceira (Marketplace)'
              : 'Entrega Própria',
        ordersCount: Number(m.orders_count ?? 0),
        effectiveGrossSaleCents: Number(m.effective_gross_sale_cents ?? 0),
        netReceivableCents: Number(m.net_receivable_cents ?? 0),
        coveredNetReceivableCents: Number(m.covered_net_receivable_cents ?? 0),
        logisticsCostsCents: Number(m.logistics_costs_cents ?? 0),
        historicalCmvCents: hasKnownCmv ? Number(m.historical_cmv_cents ?? 0) : null,
        contributionAfterCmvCents: hasContributionCoverage ? Number(m.contribution_after_cmv_cents ?? 0) : null,
        hasContributionCoverage,
      };
    });

    const byProduct: ProductProfitabilityRow[] = (Array.isArray(analytics.byProduct) ? analytics.byProduct : []).map((p: any) => {
      const directCount = Number(p.direct_orders_count ?? 0);
      const multiCount = Number(p.multi_item_allocated_orders_count ?? 0);
      const cmvKnownCount = Number(p.cmv_known_count ?? 0);
      const contributionCoveredCount = Number(p.contribution_covered_count ?? cmvKnownCount);
      const totalAppearances = Number(p.total_appearances ?? 0);
      return {
        productId: String(p.product_id),
        productName: String(p.product_name),
        categoryId: p.category_id ? String(p.category_id) : null,
        categoryName: p.category_name ? String(p.category_name) : null,
        unitsSold: Number(p.units_sold ?? 0),
        directOrdersCount: directCount,
        multiItemAllocatedOrdersCount: multiCount,
        allocationMethodology:
          multiCount === 0
            ? ('direct_single_item' as const)
            : directCount === 0
              ? ('proportional_net_sale' as const)
              : ('mixed_with_estimate' as const),
        isEstimatedAllocation: multiCount > 0,
        effectiveGrossSaleCents: Number(p.effective_gross_sale_cents ?? 0),
        coveredEffectiveGrossCents: Number(p.covered_effective_gross_cents ?? 0),
        uncoveredEffectiveGrossCents: Number(p.uncovered_effective_gross_cents ?? 0),
        estimatedNetReceivableCents: Number(p.estimated_net_receivable_cents ?? 0),
        coveredNetReceivableCents: Number(p.covered_net_receivable_cents ?? 0),
        historicalCmvCents: cmvKnownCount > 0 ? Number(p.historical_cmv_cents ?? 0) : null,
        postCmvContributionCents: contributionCoveredCount > 0 ? Number(p.post_cmv_contribution_cents ?? 0) : null,
        contributionCoveredCount,
        cmvCoveragePercent: totalAppearances > 0 ? Math.round((cmvKnownCount / totalAppearances) * 100) : 100,
      };
    });

    const pagedRows = (Array.isArray(analytics.orders) ? analytics.orders : []).map((r: any) =>
      this.mapProjectionRow(r),
    );

    return {
      timezone,
      periodStart: range.startDateStr,
      periodEnd: range.endDateStr,
      methodologyNote: syncPending
        ? 'Margem de contribuição calculada sobre o recebível líquido apurado menos CMV histórico imutável (`order_inventory_consumptions`). Valores ausentes não são convertidos em zero. Atualização incremental limitada a 250 pedidos nesta consulta.'
        : 'Margem de contribuição calculada sobre o recebível líquido apurado menos CMV histórico imutável (`order_inventory_consumptions`). Valores ausentes não são convertidos em zero.',
      marginTerminologyNotice:
        'Margem Bruta, Margem de Contribuição (antes de despesas fixas) e Resultado Operacional Estimado são apurados em regime de competência sem chamar margem de contribuição de lucro líquido.',
      coverage: analytics.coverage as ProfitabilityCoverageDto,
      summary: {
        ordersCount: Number(aggSummary.ordersCount ?? 0),
        announcedPriceTotalCents:
          aggSummary.announcedPriceTotalCents !== null && aggSummary.announcedPriceTotalCents !== undefined
            ? Number(aggSummary.announcedPriceTotalCents)
            : null,
        effectiveGrossSaleCents: Number(aggSummary.effectiveGrossSaleCents ?? 0),
        coveredEffectiveGrossSaleCents: Number(aggSummary.coveredEffectiveGrossSaleCents ?? 0),
        uncoveredEffectiveGrossSaleCents: Number(aggSummary.uncoveredEffectiveGrossSaleCents ?? 0),
        netReceivableTotalCents: Number(aggSummary.netReceivableTotalCents ?? 0),
        coveredNetReceivableTotalCents: Number(aggSummary.coveredNetReceivableTotalCents ?? 0),
        confirmedBankReceiptCents: Number(aggSummary.confirmedBankReceiptCents ?? 0),
        marketplaceCommissionTotalCents: Number(aggSummary.marketplaceCommissionTotalCents ?? 0),
        gatewayFeesTotalCents: Number(aggSummary.gatewayFeesTotalCents ?? 0),
        logisticsCostsTotalCents: Number(aggSummary.logisticsCostsTotalCents ?? 0),
        merchantDiscountsTotalCents: Number(aggSummary.merchantDiscountsTotalCents ?? 0),
        marketplaceSubsidiesTotalCents: Number(aggSummary.marketplaceSubsidiesTotalCents ?? 0),
        historicalCmvTotalCents: Number(aggSummary.historicalCmvTotalCents ?? 0),
        partialCmvKnownSubtotalCents: Number(aggSummary.partialCmvKnownSubtotalCents ?? 0),
        unrecoverableCancelledCmvCents: unrecoverableCancelledCmvTotal,
        grossMarginBeforeChannelFeesCents: Number(aggSummary.grossMarginBeforeChannelFeesCents ?? 0),
        contributionMarginAfterCmvCents: contributionAfterCmvTotal,
        contributionCoveredOrdersCount: Number(aggSummary.contributionCoveredOrdersCount ?? 0),
        fixedOperatingExpensesCents,
        estimatedOperatingResultCents,
      },
      byChannel,
      byDeliveryMode,
      byProduct,
      orders: {
        items: pagedRows,
        total: Number(analytics.totalFiltered ?? pagedRows.length),
        limit: Number(analytics.limit ?? limit),
        offset: Number(analytics.offset ?? offset),
      },
    };
  }
}

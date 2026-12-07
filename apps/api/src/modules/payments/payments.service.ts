import { pizzaHistoricalDescription } from '@saas/contracts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import {
  ConfirmPaymentInput,
  parseComboCompositionSnapshot,
  PaymentDetail,
  PaymentListItem,
  PaymentsListResponse,
  PaymentsOverviewMetrics,
  PaymentsQuery,
  RefundPaymentInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { MarketingService } from '../marketing/marketing.service.js';
import { PixPaymentsService } from './pix-payments.service.js';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly supabase: SupabaseService,
    @Optional() @Inject(MarketingService) private readonly marketing?: MarketingService,
    @Optional() @Inject(PixPaymentsService) private readonly pixPayments?: PixPaymentsService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  async listAdmin(
    tenantId: string,
    storeId: string,
    query: PaymentsQuery,
  ): Promise<PaymentsListResponse> {
    const PAGE_SIZE = 1000;
    let batchOffset = 0;
    const allPayments: PaymentListItem[] = [];

    // Filtro de período direto no banco
    const now = new Date();
    let cutoffIso: string | null = null;
    if (query.period === 'today') {
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      cutoffIso = today.toISOString();
    } else if (query.period === '7d') {
      cutoffIso = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    } else if (query.period === '30d') {
      cutoffIso = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    }

    while (true) {
      let ordersQuery = this.db
        .from('orders')
        .select(`
          id,
          order_number,
          customer_name,
          customer_phone,
          fulfillment_type,
          operational_status,
          total_cents,
          amount_to_collect_cents,
          source,
          external_provider,
          external_payment_type,
          external_payment_status,
          collection_responsibility,
          payment_method,
          payment_status,
          created_at,
          updated_at,
          payment_records(id, status, amount_cents)
        `)
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId);

      if (cutoffIso) {
        ordersQuery = ordersQuery.gte('created_at', cutoffIso);
      }

      if (query.status !== 'all') {
        ordersQuery = ordersQuery.eq('payment_status', query.status);
      }

      if (query.method !== 'all') {
        ordersQuery = ordersQuery.eq('payment_method', query.method);
      }

      const { data, error } = await ordersQuery
        .order('created_at', { ascending: false })
        .range(batchOffset, batchOffset + PAGE_SIZE - 1);

      if (error) {
        throw new BadRequestException('Erro ao consultar pagamentos: ' + error.message);
      }

      const rows = data || [];
      for (const row of rows) {
        const pr = Array.isArray(row.payment_records) ? row.payment_records[0] : row.payment_records;
        const isUnknownPayment =
          (row as any).external_payment_status === 'unknown' ||
          (row as any).collection_responsibility === 'unknown';
        const isMarketplaceOnline =
          (row as any).external_payment_type === 'platform_online' ||
          (row as any).collection_responsibility === 'marketplace';
        const effectiveAmountCents =
          (row as any).collection_responsibility === 'merchant' &&
          (row as any).amount_to_collect_cents !== null &&
          (row as any).amount_to_collect_cents !== undefined
            ? Number((row as any).amount_to_collect_cents)
            : Number(row.total_cents || 0);

        allPayments.push({
          id: pr?.id || row.id,
          orderId: row.id,
          orderNumber: row.order_number,
          customerName: row.customer_name,
          customerPhone: row.customer_phone ?? '',
          method: row.payment_method as any,
          status: row.payment_status as any,
          amountCents: effectiveAmountCents,
          operationalStatus: row.operational_status,
          fulfillmentType: row.fulfillment_type as any,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          __isUnknownPayment: isUnknownPayment,
          __isMarketplaceOnline: isMarketplaceOnline,
        } as any);
      }

      if (rows.length < PAGE_SIZE) break;
      batchOffset += PAGE_SIZE;
    }

    // Filtro de busca por número do pedido ou nome do cliente
    let filtered = allPayments;
    if (query.search && query.search.trim().length > 0) {
      const term = query.search.trim().toLowerCase();
      const numTerm = term.replace(/\D/g, '');
      filtered = filtered.filter(p => {
        const matchName = p.customerName.toLowerCase().includes(term);
        const matchNum = numTerm.length > 0 && String(p.orderNumber).includes(numTerm);
        return matchName || matchNum;
      });
    }

    // Calcular métricas operacionais consolidadas
    let totalRevenueCents = 0;
    let paidTotalCents = 0;
    let paidCount = 0;
    let pendingTotalCents = 0;
    let pendingCount = 0;
    let refundedTotalCents = 0;
    let refundedCount = 0;
    let canceledTotalCents = 0;
    let canceledCount = 0;
    let cashPaidCents = 0;
    let pixPaidCents = 0;
    let cardPaidCents = 0;

    for (const p of filtered) {
      const meta = p as any;
      if (meta.__isUnknownPayment) {
        continue;
      }
      if (p.status === 'paid') {
        if (!meta.__isMarketplaceOnline) {
          paidTotalCents += p.amountCents;
          paidCount += 1;
          totalRevenueCents += p.amountCents;
          if (p.method === 'cash') cashPaidCents += p.amountCents;
          if (p.method === 'pix') pixPaidCents += p.amountCents;
          if (p.method === 'card') cardPaidCents += p.amountCents;
        }
      } else if (p.status === 'pending') {
        pendingTotalCents += p.amountCents;
        pendingCount += 1;
      } else if (p.status === 'refunded') {
        if (!meta.__isMarketplaceOnline) {
          refundedTotalCents += p.amountCents;
          refundedCount += 1;
        }
      } else if (p.status === 'canceled') {
        canceledTotalCents += p.amountCents;
        canceledCount += 1;
      }
    }

    const metrics: PaymentsOverviewMetrics = {
      totalRevenueCents,
      paidTotalCents,
      paidCount,
      pendingTotalCents,
      pendingCount,
      refundedTotalCents,
      refundedCount,
      canceledTotalCents,
      canceledCount,
      cashPaidCents,
      pixPaidCents,
      cardPaidCents,
    };

    const total = filtered.length;
    const paged = filtered.slice(query.offset, query.offset + query.limit);

    return {
      data: paged,
      total,
      limit: query.limit,
      offset: query.offset,
      metrics,
    };
  }

  async getDetail(
    tenantId: string,
    storeId: string,
    orderId: string,
  ): Promise<PaymentDetail> {
    const { data: order, error: orderError } = await this.db
      .from('orders')
      .select(`
        id,
        order_number,
        customer_name,
        customer_phone,
        fulfillment_type,
        delivery_zone_name,
        subtotal_cents,
        delivery_fee_cents,
        total_cents,
        change_for_cents,
        payment_method,
        payment_status,
        operational_status,
        created_at,
        updated_at,
        order_items(id, product_name, variant_name, quantity, unit_price_cents, total_cents, item_kind, composition_snapshot),
        payment_records(id, status, amount_cents)
      `)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', orderId)
      .maybeSingle();

    if (orderError) {
      throw new BadRequestException('Erro ao consultar pedido: ' + orderError.message);
    }
    if (!order) {
      throw new NotFoundException('Pedido não encontrado');
    }

    const { data: events, error: eventsError } = await this.db
      .from('payment_events')
      .select(`
        id,
        action,
        method,
        amount_cents,
        change_cents,
        performed_by_user_id,
        cash_session_id,
        proof_reference,
        reason,
        created_at
      `)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('order_id', orderId)
      .order('created_at', { ascending: false });

    if (eventsError) {
      throw new BadRequestException('Erro ao consultar eventos de pagamento: ' + eventsError.message);
    }

    const userIds = Array.from(new Set((events || []).map((e: any) => e.performed_by_user_id).filter(Boolean)));
    const profileMap = new Map<string, string>();
    if (userIds.length > 0) {
      const { data: profs } = await this.db.from('profiles').select('id, full_name').in('id', userIds);
      for (const p of profs || []) {
        profileMap.set(p.id, p.full_name);
      }
    }

    const pr = Array.isArray(order.payment_records) ? order.payment_records[0] : order.payment_records;
    const lastEvent = (events || [])[0];

    const formattedEvents = (events || []).map((ev: any) => ({
      id: ev.id,
      action: ev.action,
      method: ev.method,
      amountCents: Number(ev.amount_cents || 0),
      changeCents: Number(ev.change_cents || 0),
      performedByUserId: ev.performed_by_user_id,
      performedByName: profileMap.get(ev.performed_by_user_id) || null,
      cashSessionId: ev.cash_session_id || null,
      proofReference: ev.proof_reference || null,
      reason: ev.reason || null,
      createdAt: ev.created_at,
    }));

    return {
      payment: {
        id: pr?.id || order.id,
        orderId: order.id,
        orderNumber: order.order_number,
        customerName: order.customer_name,
        customerPhone: order.customer_phone ?? '',
        method: order.payment_method as any,
        status: order.payment_status as any,
        amountCents: Number(order.total_cents || 0),
        operationalStatus: order.operational_status,
        fulfillmentType: order.fulfillment_type as any,
        cashSessionId: lastEvent?.cash_session_id || null,
        proofReference: lastEvent?.proof_reference || null,
        createdAt: order.created_at,
        updatedAt: order.updated_at,
      },
      order: {
        id: order.id,
        orderNumber: order.order_number,
        subtotalCents: Number(order.subtotal_cents || 0),
        deliveryFeeCents: Number(order.delivery_fee_cents || 0),
        totalCents: Number(order.total_cents || 0),
        changeForCents: order.change_for_cents != null ? Number(order.change_for_cents) : null,
        operationalStatus: order.operational_status,
        fulfillmentType: order.fulfillment_type as any,
        customerName: order.customer_name,
        customerPhone: order.customer_phone ?? '',
        deliveryZoneName: order.delivery_zone_name || null,
        createdAt: order.created_at,
        items: (order.order_items || []).map((it: any) => {
          const parsedCombo = it.item_kind === 'combo' ? parseComboCompositionSnapshot(it.composition_snapshot) : null;
          return {
            id: it.id,
            productName: it.product_name,
            variantName: it.item_kind==='pizza'?pizzaHistoricalDescription(it.composition_snapshot):it.variant_name,
            quantity: it.quantity,
            unitPriceCents: it.unit_price_cents,
            totalCents: it.total_cents,
            ...(parsedCombo
              ? {
                  itemKind: 'combo' as const,
                  comboComponents: parsedCombo.components.map((c) => ({
                    groupName: c.groupName,
                    productName: c.productName,
                    variantName: c.variantName,
                    modifiers: c.modifiers.map((m) => ({ optionName: m.optionName, quantity: m.quantity })),
                  })),
                }
              : {}),
          };
        }),
      },
      events: formattedEvents,
    };
  }

  async confirmPayment(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorId: string,
    input: ConfirmPaymentInput,
  ) {
    const idempotencyKey = input.idempotencyKey || crypto.randomUUID();
    const { data, error } = await this.db.rpc('confirm_order_payment', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_actor_id: actorId,
      p_idempotency_key: idempotencyKey,
      p_proof_reference: input.proofReference || null,
    });

    if (error?.message?.includes('marketplace_online_payment_not_store_collectible')) {
      throw new ConflictException(
        'Pagamento online intermediado pelo marketplace não pode ser confirmado no caixa físico da loja.',
      );
    }
    if (error?.message?.includes('external_payment_status_unknown')) {
      throw new ConflictException(
        'O status ou canal de pagamento deste pedido não foi identificado pelo marketplace; aguarde confirmação oficial antes de lançar no caixa.',
      );
    }
    if (error?.message?.includes('cannot_pay_canceled_order')) {
      throw new ConflictException('Não é possível confirmar pagamento de um pedido cancelado');
    }
    if (error?.message?.includes('order_payment_canceled')) {
      throw new ConflictException('O pagamento deste pedido foi cancelado e não pode ser confirmado');
    }
    if (error?.message?.includes('order_payment_refunded')) {
      throw new ConflictException('O pagamento deste pedido foi estornado');
    }
    if (error?.message?.includes('payment_already_confirmed') || error?.code === 'PT409') {
      throw new ConflictException('Este pagamento já foi confirmado anteriormente');
    }
    if (error?.message?.includes('idempotency_key_mismatch')) {
      throw new BadRequestException('A chave de idempotência já foi utilizada em outra operação financeira com parâmetros diferentes');
    }
    if (error?.message?.includes('concurrent_payment_conflict')) {
      throw new ConflictException('Conflito de concorrência na confirmação do pagamento. Tente novamente.');
    }
    if (error?.message?.includes('cash_session_required')) {
      throw new BadRequestException('É obrigatório ter uma sessão de caixa aberta para receber pagamentos em dinheiro');
    }
    if (error?.message === 'order_not_found') {
      throw new NotFoundException('Pedido não encontrado nesta unidade');
    }
    if (error?.message === 'payment_record_not_found') {
      throw new NotFoundException('Registro de pagamento não encontrado');
    }
    if (error) {
      throw new InternalServerErrorException('Falha ao confirmar pagamento: ' + error.message);
    }

    if (this.marketing) {
      await this.marketing.accrueOrderLoyalty(tenantId, storeId, orderId, actorId).catch(() => null);
    }

    return data;
  }

  async recordRefund(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorId: string,
    input: RefundPaymentInput,
    canRefundOnline = false,
  ) {
    // Never treat a gateway charge as a manual cash-register refund. The
    // charge identity (not the payment method or the UI) determines routing.
    const { data: charges, error: chargeError } = await this.db.from('payment_charges')
      .select('id,status,last_provider_status,gross_cents,refunded_cents,provider_code')
      .eq('tenant_id', tenantId).eq('store_id', storeId).eq('order_id', orderId);
    if (chargeError || !Array.isArray(charges)) {
      throw new ServiceUnavailableException('Não foi possível verificar a origem do pagamento. Nenhum estorno foi registrado.');
    }
    const online = charges.filter((charge) => ['confirmed', 'partially_refunded', 'refunded'].includes(charge.status));
    const uncertain = charges.some((charge) => !['confirmed', 'partially_refunded', 'refunded', 'failed', 'canceled'].includes(charge.status)
      && charge.last_provider_status !== 'rejected');
    if (online.length > 1 || uncertain) {
      throw new ConflictException('Há cobrança Pix online pendente ou divergente. Consulte o provedor antes de estornar.');
    }
    if (online.length === 1) {
      const charge = online[0];
      if (!canRefundOnline) throw new ForbiddenException('Estorno Pix online requer permissão de gestão financeira.');
      if (charge.provider_code !== 'mercado_pago' || !this.pixPayments) {
        throw new ServiceUnavailableException('Estorno pelo provedor indisponível. Nenhum estorno manual foi registrado.');
      }
      if (charge.status === 'refunded') {
        if (Number(charge.refunded_cents) !== Number(charge.gross_cents)) throw new ConflictException('Cobrança com total de estorno divergente.');
        return { orderId, paymentStatus: 'refunded', replayed: true, refundedCents: Number(charge.refunded_cents), gateway: 'mercado_pago' };
      }
      // Stable for the remaining full refund, even if the modal is reopened.
      const result = await this.pixPayments.refundOnlinePixCharge(tenantId, storeId, charge.id, actorId, {
        reason: input.reason, idempotencyKey: `refund:${charge.id}:default`,
      });
      if (result?.ok !== true) throw new ServiceUnavailableException('Estorno sem confirmação local. Consulte a cobrança no Mercado Pago antes de repetir.');
      // A provider operation can be replayed or have been partially refunded previously.
      // Confirm the authoritative persisted total before reporting a full refund.
      const { data: finalCharge, error: finalError } = await this.db.from('payment_charges')
        .select('status,gross_cents,refunded_cents').eq('tenant_id', tenantId).eq('store_id', storeId).eq('id', charge.id).maybeSingle();
      if (finalError || !finalCharge || finalCharge.status !== 'refunded' || Number(finalCharge.refunded_cents) !== Number(finalCharge.gross_cents)) {
        throw new ServiceUnavailableException('Estorno total ainda não confirmado. Consulte a cobrança no Mercado Pago antes de repetir.');
      }
      if (this.marketing) await this.marketing.reverseOrderLoyalty(tenantId, storeId, orderId, actorId, input.reason).catch(() => null);
      return { ...result, orderId, paymentStatus: 'refunded', amountCents: Number(finalCharge.refunded_cents), gateway: 'mercado_pago' };
    }
    const idempotencyKey = input.idempotencyKey || crypto.randomUUID();
    const { data, error } = await this.db.rpc('refund_order_payment', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_actor_id: actorId,
      p_reason: input.reason,
      p_idempotency_key: idempotencyKey,
    });

    if (error?.message?.includes('marketplace_online_payment_not_store_refundable')) {
      throw new ConflictException(
        'Pedido pago online via marketplace deve ser estornado pela plataforma, não pelo caixa da loja',
      );
    }
    if (error?.message?.includes('external_payment_status_unknown')) {
      throw new ConflictException(
        'Não é possível registrar estorno local quando o pagamento do marketplace não foi informado',
      );
    }
    if (error?.code === 'PT409' || error?.message?.includes('cannot_refund_unpaid_order')) {
      throw new ConflictException('Somente pedidos com pagamento confirmado podem ser estornados');
    }
    if (error?.message?.includes('order_already_refunded')) {
      throw new ConflictException('Este pagamento já foi estornado');
    }
    if (error?.message?.includes('idempotency_key_mismatch')) {
      throw new BadRequestException('A chave de idempotência já foi utilizada em outro estorno com parâmetros diferentes');
    }
    if (error?.message?.includes('concurrent_refund_conflict')) {
      throw new ConflictException('Conflito de concorrência no estorno do pagamento. Tente novamente.');
    }
    if (error?.message?.includes('insufficient_cash_balance_for_refund')) {
      throw new BadRequestException('Saldo em dinheiro insuficiente no caixa aberto para realizar a devolução');
    }
    if (error?.message?.includes('cash_session_required_for_cash_refund')) {
      throw new BadRequestException('É obrigatório ter uma sessão de caixa aberta para registrar estorno em dinheiro físico');
    }
    if (error?.message?.includes('order_not_found')) {
      throw new NotFoundException('Pedido não encontrado nesta unidade');
    }
    if (error) {
      throw new InternalServerErrorException('Falha ao registrar estorno: ' + error.message);
    }

    if (this.marketing) {
      await this.marketing
        .reverseOrderLoyalty(tenantId, storeId, orderId, actorId, input.reason)
        .catch(() => null);
    }

    return data;
  }
}


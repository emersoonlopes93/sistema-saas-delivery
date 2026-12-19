import { InternalServerErrorException } from '@nestjs/common';
import type {
  DetailedRevenueOrderRow,
  EligibleRevenueRuleV2,
} from '@saas/contracts';

export class BillingReconciliationRequired extends Error {}

export const DEFAULT_BILLING_PAGE_SIZE = 500;
export const DEFAULT_IN_CHUNK_SIZE = 200;

export const ORDER_BILLING_SELECT =
  'id, store_id, source, operational_status, payment_status, subtotal_cents, delivery_fee_cents, discount_cents, service_fee_cents, payment_processing_fee_cents, total_cents, created_at, updated_at';

export interface PaginatedResult<T> {
  rows: T[];
  expectedCount: number;
  pagesFetched: number;
}

/**
 * Executa paginação determinística completa via `.range(from, to)` exigindo
 * `count: 'exact'` íntegro e consistente em todas as páginas — falha fechada
 * caso a contagem não esteja disponível, ocorra truncamento ou haja divergência.
 */
export async function fetchAllPaginated<T>(
  fetchPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; count?: number | null; error: any }>,
  options?: { pageSize?: number; label?: string },
): Promise<PaginatedResult<T>> {
  const pageSize = Math.max(1, options?.pageSize ?? DEFAULT_BILLING_PAGE_SIZE);
  const label = options?.label ?? 'registros';
  const rows: T[] = [];
  let expectedCount: number | null = null;
  let pagesFetched = 0;
  let offset = 0;

  while (true) {
    const { data, count, error } = await fetchPage(offset, offset + pageSize - 1);
    if (error) {
      throw new InternalServerErrorException(`Falha ao paginar ${label} durante apuração financeira.`);
    }

    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
      throw new InternalServerErrorException(
        `Contagem exata indisponível ou inválida ao ler ${label} (completeness guard).`,
      );
    }

    if (expectedCount === null) {
      expectedCount = count;
    } else if (count !== expectedCount) {
      throw new InternalServerErrorException(
        `Contagem exata inconsistente durante paginação em ${label}: inicial=${expectedCount}, página=${pagesFetched + 1}, atual=${count}.`,
      );
    }

    const chunk = data ?? [];
    rows.push(...chunk);
    pagesFetched += 1;

    if (rows.length > expectedCount) {
      throw new InternalServerErrorException(
        `Divergência de contagem em ${label}: obtido=${rows.length} > esperado=${expectedCount}.`,
      );
    }

    if (rows.length === expectedCount) {
      break;
    }

    if (chunk.length === 0 || chunk.length < pageSize) {
      throw new InternalServerErrorException(
        `Apuração truncada ou incompleta em ${label}: esperado=${expectedCount}, obtido=${rows.length} (página ${pagesFetched} retornou ${chunk.length}/${pageSize}).`,
      );
    }

    offset += chunk.length;
    if (pagesFetched > 2000) {
      throw new InternalServerErrorException(
        `Limite máximo de páginas excedido ao ler ${label} (completeness guard).`,
      );
    }
  }

  return { rows, expectedCount, pagesFetched };
}

export function chunkArray<T>(items: readonly T[], chunkSize = DEFAULT_IN_CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

function mapOrderOrigin(source: string | null | undefined, rule: EligibleRevenueRuleV2): DetailedRevenueOrderRow['origin'] {
  if (source === '99food' || source === 'ifood' || source === 'pos' || source === 'storefront') {
    return source;
  }
  return rule.originSemantics === 'independent' ? 'unknown' : 'storefront';
}

export interface CompetenceOrdersResult {
  rows: DetailedRevenueOrderRow[];
  countedRefundEvents: Map<string, string[]>;
  ambiguousRefundOrders: Set<string>;
  auditMeta: {
    competenceEvent: EligibleRevenueRuleV2['competenceEvent'];
    unconfirmedPaymentTimestampPolicy: EligibleRevenueRuleV2['unconfirmedPaymentTimestampPolicy'];
    totalFetchedOrders: number;
    pagesFetched: number;
    refundedOrdersCount: number;
    totalPersistedRefundsCents: number;
    postClosingRefundsCents?: number;
    reconciliation: {
      missingPaymentTimestampCount: number;
      missingPaymentTimestampCents: number;
      includedLegacyByCreatedAtCount: number;
      actionRequired: 'none' | 'reconcile_payment_confirmation_timestamps';
    };
  };
}

/**
 * Carrega pedidos e reembolsos reais persistidos no domínio financeiro (MVP-05 + MVP-13B)
 * sem truncamento e sem inventar reembolsos ou gerar dupla contagem.
 */
export async function loadCompetenceOrdersAndRefunds(
  db: any,
  tenantId: string,
  bounds: { startUtc: Date; endExclusiveUtc: Date },
  rule: EligibleRevenueRuleV2,
  pageSize = DEFAULT_BILLING_PAGE_SIZE,
): Promise<CompetenceOrdersResult> {
  const startIso = bounds.startUtc.toISOString();
  const endIso = bounds.endExclusiveUtc.toISOString();
  const startMs = bounds.startUtc.getTime();
  const endMs = bounds.endExclusiveUtc.getTime();

  let orders: any[] = [];
  let pagesFetched = 0;

  if (rule.competenceEvent === 'payment_confirmed') {
    const [confirmEventsRes, confirmedChargesRes, windowOrdersRes] = await Promise.all([
      fetchAllPaginated<any>(
        (from, to) =>
          db
            .from('payment_events')
            .select('order_id, created_at', { count: 'exact' })
            .eq('tenant_id', tenantId)
            .eq('action', 'confirm')
            .gte('created_at', startIso)
            .lt('created_at', endIso)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize, label: 'payment_events (confirm)' },
      ),
      fetchAllPaginated<any>(
        (from, to) =>
          db
            .from('payment_charges')
            .select('order_id, confirmed_at', { count: 'exact' })
            .eq('tenant_id', tenantId)
            .not('confirmed_at', 'is', null)
            .gte('confirmed_at', startIso)
            .lt('confirmed_at', endIso)
            .order('confirmed_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize, label: 'payment_charges (confirmed_at)' },
      ),
      fetchAllPaginated<any>(
        (from, to) =>
          db
            .from('orders')
            .select(ORDER_BILLING_SELECT, { count: 'exact' })
            .eq('tenant_id', tenantId)
            .in('payment_status', ['paid', 'refunded'])
            .gte('created_at', startIso)
            .lt('created_at', endIso)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize, label: 'orders (payment_confirmed window)' },
      ),
    ]);

    pagesFetched +=
      confirmEventsRes.pagesFetched + confirmedChargesRes.pagesFetched + windowOrdersRes.pagesFetched;

    const orderMap = new Map<string, any>();
    for (const o of windowOrdersRes.rows) {
      orderMap.set(o.id, o);
    }

    const candidateIds = new Set<string>(orderMap.keys());
    for (const ev of confirmEventsRes.rows) {
      if (ev.order_id) candidateIds.add(ev.order_id);
    }
    for (const ch of confirmedChargesRes.rows) {
      if (ch.order_id) candidateIds.add(ch.order_id);
    }

    const missingOrderIds = [...candidateIds].filter((id) => !orderMap.has(id));
    for (const idChunk of chunkArray(missingOrderIds)) {
      const fetched = await fetchAllPaginated<any>(
        (from, to) =>
          db
            .from('orders')
            .select(ORDER_BILLING_SELECT, { count: 'exact' })
            .eq('tenant_id', tenantId)
            .in('id', idChunk)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize, label: 'orders (by confirmed ids)' },
      );
      pagesFetched += fetched.pagesFetched;
      for (const o of fetched.rows) {
        orderMap.set(o.id, o);
      }
    }

    const confirmTimestampByOrder = new Map<string, number>();
    const allOrderIds = [...orderMap.keys()];
    for (const idChunk of chunkArray(allOrderIds)) {
      const [evChunk, chChunk] = await Promise.all([
        fetchAllPaginated<any>(
          (from, to) =>
            db
              .from('payment_events')
              .select('order_id, created_at', { count: 'exact' })
              .eq('tenant_id', tenantId)
              .eq('action', 'confirm')
              .in('order_id', idChunk)
              .order('created_at', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to),
          { pageSize, label: 'payment_events (authoritative confirm)' },
        ),
        fetchAllPaginated<any>(
          (from, to) =>
            db
              .from('payment_charges')
              .select('order_id, confirmed_at', { count: 'exact' })
              .eq('tenant_id', tenantId)
              .not('confirmed_at', 'is', null)
              .in('order_id', idChunk)
              .order('confirmed_at', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to),
          { pageSize, label: 'payment_charges (authoritative confirm)' },
        ),
      ]);
      pagesFetched += evChunk.pagesFetched + chChunk.pagesFetched;

      for (const ev of evChunk.rows) {
        const ts = Date.parse(ev.created_at);
        if (Number.isFinite(ts)) {
          const prev = confirmTimestampByOrder.get(ev.order_id);
          if (prev === undefined || ts < prev) confirmTimestampByOrder.set(ev.order_id, ts);
        }
      }
      for (const ch of chChunk.rows) {
        const ts = Date.parse(ch.confirmed_at);
        if (Number.isFinite(ts)) {
          const prev = confirmTimestampByOrder.get(ch.order_id);
          if (prev === undefined || ts < prev) confirmTimestampByOrder.set(ch.order_id, ts);
        }
      }
    }

    const legacyIncludedFlag =
      rule.unconfirmedPaymentTimestampPolicy === 'include_by_order_created_at_legacy';

    orders = [...orderMap.values()]
      .flatMap((o) => {
        const confirmedMs = confirmTimestampByOrder.get(o.id);
        if (confirmedMs !== undefined) {
          if (Number.isFinite(confirmedMs) && confirmedMs >= startMs && confirmedMs < endMs) {
            return [{
              ...o,
              __hasAuthoritativePaymentTimestamp: true,
              __paymentConfirmedAt: new Date(confirmedMs).toISOString(),
            }];
          }
          return [];
        }

        // Nunca tratar orders.created_at como confirmação autoritativa; aplicar política explícita para legados
        if (o.payment_status === 'paid' || o.payment_status === 'refunded') {
          const createdMs = Date.parse(o.created_at);
          if (Number.isFinite(createdMs) && createdMs >= startMs && createdMs < endMs) {
            return [{
              ...o,
              __hasAuthoritativePaymentTimestamp: false,
              __paymentConfirmedAt: null,
              __legacyIncludedByPolicy: legacyIncludedFlag,
            }];
          }
        }
        return [];
      })
      .sort((a, b) => {
        const cmp = String(a.created_at).localeCompare(String(b.created_at));
        return cmp !== 0 ? cmp : String(a.id).localeCompare(String(b.id));
      });
  } else {
    const ordersRes = await fetchAllPaginated<any>(
      (from, to) =>
        db
          .from('orders')
          .select(ORDER_BILLING_SELECT, { count: 'exact' })
          .eq('tenant_id', tenantId)
          .gte('created_at', startIso)
          .lt('created_at', endIso)
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize, label: 'orders' },
    );
    orders = ordersRes.rows;
    pagesFetched = ordersRes.pagesFetched;
  }

  // Consulta reembolsos reais persistidos (payment_events action='refund', payment_charges.refunded_cents, payment_records)
  const eventRefundsByOrder = new Map<string, number>();
  const lateEventRefundsByOrder = new Map<string, number>();
  const countedRefundEvents = new Map<string, string[]>();
  const ambiguousRefundOrders = new Set<string>();
  const strictRefundCutoff = rule.originSemantics === 'independent' &&
    rule.refundPolicy !== 'gross_only' && (rule.subtractRefunds || rule.refundPolicy === 'exclude_canceled');
  const chargeRefundsByOrder = new Map<string, number>();
  const recordRefundByOrder = new Map<string, { status: string; amountCents: number }>();

  for (const idChunk of chunkArray(orders.map((o) => o.id))) {
    const [refundEventsRes, chargesRes, payRecordsRes] = await Promise.all([
      fetchAllPaginated<any>(
        (from, to) =>
          db
            .from('payment_events')
            .select('id, order_id, amount_cents, created_at', { count: 'exact' })
            .eq('tenant_id', tenantId)
            .eq('action', 'refund')
            .in('order_id', idChunk)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize, label: 'payment_events (refund)' },
      ),
      fetchAllPaginated<any>(
        (from, to) =>
          db
            .from('payment_charges')
            .select('order_id, status, refunded_cents', { count: 'exact' })
            .eq('tenant_id', tenantId)
            .in('order_id', idChunk)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize, label: 'payment_charges (refunds)' },
      ),
      fetchAllPaginated<any>(
        (from, to) =>
          db
            .from('payment_records')
            .select('order_id, status, amount_cents', { count: 'exact' })
            .eq('tenant_id', tenantId)
            .in('order_id', idChunk)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize, label: 'payment_records' },
      ),
    ]);
    pagesFetched += refundEventsRes.pagesFetched + chargesRes.pagesFetched + payRecordsRes.pagesFetched;

    for (const ev of refundEventsRes.rows) {
      const timestamp = Date.parse(ev.created_at);
      if (strictRefundCutoff && !Number.isFinite(timestamp)) {
        throw new BillingReconciliationRequired('Estorno sem data autoritativa para fechar a competência.');
      }
      const target = strictRefundCutoff && timestamp >= endMs ? lateEventRefundsByOrder : eventRefundsByOrder;
      const amount = Number(ev.amount_cents ?? 0);
      if (!Number.isSafeInteger(amount) || amount < 0) {
        throw new InternalServerErrorException('Valor de estorno inválido.');
      }
      target.set(ev.order_id, (target.get(ev.order_id) ?? 0) + amount);
      if (target === eventRefundsByOrder && amount > 0) {
        const ids = countedRefundEvents.get(ev.order_id) ?? [];
        if (ev.id) ids.push(ev.id);
        else ambiguousRefundOrders.add(ev.order_id);
        countedRefundEvents.set(ev.order_id, ids);
      }
    }
    for (const ch of chargesRes.rows) {
      const prev = chargeRefundsByOrder.get(ch.order_id) ?? 0;
      chargeRefundsByOrder.set(ch.order_id, prev + Math.max(0, Number(ch.refunded_cents ?? 0)));
    }
    for (const rec of payRecordsRes.rows) {
      recordRefundByOrder.set(rec.order_id, {
        status: String(rec.status ?? ''),
        amountCents: Math.max(0, Number(rec.amount_cents ?? 0)),
      });
    }
  }

  let refundedOrdersCount = 0;
  let totalPersistedRefundsCents = 0;
  let missingPaymentTimestampCount = 0;
  let missingPaymentTimestampCents = 0;
  let includedLegacyByCreatedAtCount = 0;

  const rows: DetailedRevenueOrderRow[] = orders.map((o: any) => {
    const totalCents = Math.max(0, Number(o.total_cents ?? 0));
    const evRefund = eventRefundsByOrder.get(o.id) ?? 0;
    const chRefund = chargeRefundsByOrder.get(o.id) ?? 0;
    // refund_online_pix_charge espelha estorno total em payment_events; Math.max evita dupla contagem
    const trackedRefund = Math.max(chRefund, evRefund);
    const payRec = recordRefundByOrder.get(o.id);
    const lateEventRefund = lateEventRefundsByOrder.get(o.id) ?? 0;
    if (strictRefundCutoff && (chRefund > evRefund + lateEventRefund
      || (evRefund + lateEventRefund === 0 && (payRec?.status === 'refunded' || o.payment_status === 'refunded')))) {
      throw new BillingReconciliationRequired('Estorno sem eventos suficientes para conciliar a competência.');
    }
    const persistedFallback =
      trackedRefund === 0 && (payRec?.status === 'refunded' || o.payment_status === 'refunded')
        ? Math.min(totalCents, payRec?.amountCents || totalCents)
        : 0;
    const refundedCents = Math.min(totalCents, strictRefundCutoff ? evRefund : trackedRefund || persistedFallback);
    if (!strictRefundCutoff && refundedCents > evRefund) ambiguousRefundOrders.add(o.id);
    if (strictRefundCutoff && o.operational_status === 'canceled' && Date.parse(o.updated_at) >= endMs) {
      throw new BillingReconciliationRequired('Pedido cancelado após o fechamento exige conciliação.');
    }

    if (refundedCents > 0) {
      refundedOrdersCount += 1;
      totalPersistedRefundsCents += refundedCents;
    }

    if (rule.competenceEvent === 'payment_confirmed' && o.__hasAuthoritativePaymentTimestamp === false) {
      missingPaymentTimestampCount += 1;
      missingPaymentTimestampCents += totalCents;
      if (o.__legacyIncludedByPolicy) {
        includedLegacyByCreatedAtCount += 1;
      }
    }

    return {
      orderId: o.id,
      storeId: o.store_id,
      origin: mapOrderOrigin(o.source, rule),
      status: o.operational_status,
      subtotalCents: Math.max(0, Number(o.subtotal_cents ?? 0)),
      deliveryFeeCents: Math.max(0, Number(o.delivery_fee_cents ?? 0)),
      discountCents: Math.max(0, Number(o.discount_cents ?? 0)),
      serviceFeeCents: Math.max(0, Number(o.service_fee_cents ?? 0)),
      ...(rule.originSemantics === 'independent' && o.payment_processing_fee_cents == null
        ? {}
        : { paymentFeeCents: Math.max(0, Number(o.payment_processing_fee_cents ?? 0)) }),
      totalCents,
      refundedCents,
      createdAt: o.created_at,
      ...(rule.competenceEvent === 'payment_confirmed'
        ? {
            paymentConfirmedAt: o.__paymentConfirmedAt ?? null,
            hasAuthoritativePaymentTimestamp: Boolean(o.__hasAuthoritativePaymentTimestamp),
          }
        : {}),
    };
  });

  return {
    rows,
    countedRefundEvents,
    ambiguousRefundOrders,
    auditMeta: {
      competenceEvent: rule.competenceEvent,
      unconfirmedPaymentTimestampPolicy: rule.unconfirmedPaymentTimestampPolicy,
      totalFetchedOrders: orders.length,
      pagesFetched,
      refundedOrdersCount,
      totalPersistedRefundsCents,
      ...(strictRefundCutoff ? { postClosingRefundsCents: [...lateEventRefundsByOrder.values()].reduce((sum, cents) => sum + cents, 0) } : {}),
      reconciliation: {
        missingPaymentTimestampCount,
        missingPaymentTimestampCents,
        includedLegacyByCreatedAtCount,
        actionRequired:
          missingPaymentTimestampCount > 0
            ? 'reconcile_payment_confirmation_timestamps'
            : 'none',
      },
    },
  };
}

export type BillingLifecycleEvent = {
  created_at: string;
  from_status: string | null;
  to_status: string | null;
};

// Replay the recorded lifecycle across a half-open billing period.
export function resolveBillingCoverage(
  subscription: { created_at: string; status: string; canceled_at?: string | null; trial_ends_at?: string | null; current_period_start?: string | null },
  events: readonly BillingLifecycleEvent[],
  start: number,
  end: number,
): 'covered' | 'canceled' | 'reconcile' {
  const coveredStatuses = new Set(['active', 'grace', 'past_due']);
  const created = Date.parse(subscription.created_at);
  if (!Number.isFinite(created) || created > start) return 'reconcile';
  let state = events.length === 0 ? subscription.status : events[0]!.from_status;
  let cursor = created;
  let hasCoverage = false;
  let hasCancellation = false;
  let hasUncertainCoverage = false;
  const record = (until: number) => {
    if (Math.max(cursor, start) >= Math.min(until, end)) return;
    if (state === 'canceled') hasCancellation = true;
    else if (state && coveredStatuses.has(state)) hasCoverage = true;
    else hasUncertainCoverage = true;
  };
  for (const event of events) {
    const at = Date.parse(event.created_at);
    if (!event.to_status || !Number.isFinite(at) || at < cursor || event.from_status !== state) return 'reconcile';
    record(at);
    state = event.to_status;
    cursor = at;
  }
  if (state !== subscription.status) return 'reconcile';
  if (events.length === 0 && subscription.canceled_at) {
    const canceled = Date.parse(subscription.canceled_at);
    if (state !== 'canceled' || !Number.isFinite(canceled) || canceled < created) return 'reconcile';
    if (canceled >= end) return 'reconcile';
    if (canceled > start) return 'reconcile';
  }
  record(end);
  if (hasCancellation && !hasCoverage && !hasUncertainCoverage) return 'canceled';
  if (hasCancellation || hasUncertainCoverage || !hasCoverage) return 'reconcile';
  if (events.length === 0 && (Date.parse(subscription.trial_ends_at ?? '') > start
    || Date.parse(subscription.current_period_start ?? '') > start)) return 'reconcile';
  return 'covered';
}

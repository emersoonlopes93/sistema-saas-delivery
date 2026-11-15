import {
  getMarketplaceProviderLabel,
  getNextOrderStatus,
  isValidOrderTransition,
  resolveOrderDeliveryOwnership,
  type DeliveryOwnership,
  type DeliveryOwnershipSource,
  type ExternalCollectionResponsibility,
  type ExternalPaymentStatus,
  type FinancialReconciliationStatus,
  type OrderExternalFinancialSnapshot,
  type OrderFulfillmentType,
  type OrderOperationalStatus,
} from '@saas/contracts';

export type OrderModifierItem = {
  id: string;
  quantity?: number;
  modifier_name?: string;
  name?: string;
};

export type OrderItemSummary = {
  id?: string;
  product_id?: string | null;
  variant_id?: string | null;
  external_item_id?: string | null;
  is_unmapped?: boolean;
  quantity: number;
  product_name: string;
  variant_name?: string;
  total_cents?: number;
  notes?: string | null;
  order_item_modifiers?: OrderModifierItem[];
};

export type OrderStatusHistoryEntry = {
  id: string;
  previous_status: OrderOperationalStatus | null;
  new_status: OrderOperationalStatus;
  created_at: string;
  reason?: string | null;
};

export type OrderAddress = {
  formatted?: string | null;
  street?: string | null;
  number?: string | null;
  complement?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
  reference?: string | null;
  privacyProtected?: boolean;
  source?: string;
};

export type OrderRecord = {
  id: string;
  order_number: number;
  source?: 'storefront' | 'pos' | '99food' | 'ifood';
  external_provider?: string | null;
  external_order_id?: string | null;
  external_display_id?: string | null;
  external_payment_type?: string | null;
  external_payment_status?: ExternalPaymentStatus | null;
  collection_responsibility?: ExternalCollectionResponsibility | null;
  financial_reconciliation_status?: FinancialReconciliationStatus | null;
  platform_fee_cents?: number | null;
  platform_net_cents?: number | null;
  service_fee_cents?: number | null;
  platform_commission_cents?: number | null;
  expected_payout_cents?: number | null;
  confirmed_payout_cents?: number | null;
  customer_paid_cents?: number | null;
  amount_to_collect_cents?: number | null;
  merchant_funded_discount_cents?: number | null;
  platform_funded_discount_cents?: number | null;
  subtotal_cents?: number | null;
  discount_cents?: number | null;
  external_financial_snapshot?: OrderExternalFinancialSnapshot | null;
  has_unmapped_items?: boolean;
  customer_name: string;
  customer_phone?: string | null;
  fulfillment_type: OrderFulfillmentType;
  delivery_ownership?: DeliveryOwnership | 'platform' | null;
  delivery_ownership_source?: DeliveryOwnershipSource | null;
  delivery_zone_name?: string | null;
  delivery_fee_cents?: number | null;
  delivery_address?: OrderAddress | null;
  total_cents: number;
  payment_method?: string | null;
  payment_status: string;
  operational_status: OrderOperationalStatus;
  assigned_driver_id?: string | null;
  assigned_at?: string | null;
  assignment_version?: number;
  assigned_driver?: {
    id: string;
    full_name?: string;
    email?: string;
  } | null;
  created_at: string;
  updated_at?: string;
  notes?: string | null;
  order_items?: OrderItemSummary[];
  order_status_history?: OrderStatusHistoryEntry[];
};

export type KanbanColumnMeta = {
  status: OrderOperationalStatus;
  label: string;
  shortLabel: string;
  emptyText: string;
  isClosed?: boolean;
  accentClass: string;
  badgeVariant: 'default' | 'secondary' | 'outline' | 'destructive' | 'success';
};

export const ORDER_KANBAN_COLUMNS: readonly KanbanColumnMeta[] = [
  {
    status: 'pending',
    label: 'Novos',
    shortLabel: 'Novos',
    emptyText: 'Sem novos pedidos.',
    accentClass: 'border-t-4 border-t-amber-500',
    badgeVariant: 'default',
  },
  {
    status: 'accepted',
    label: 'Confirmados',
    shortLabel: 'Confirmados',
    emptyText: 'Nenhum pedido confirmado.',
    accentClass: 'border-t-4 border-t-sky-500',
    badgeVariant: 'secondary',
  },
  {
    status: 'preparing',
    label: 'Em preparo',
    shortLabel: 'Preparo',
    emptyText: 'Nenhum pedido em preparo.',
    accentClass: 'border-t-4 border-t-violet-500',
    badgeVariant: 'secondary',
  },
  {
    status: 'ready',
    label: 'Prontos',
    shortLabel: 'Prontos',
    emptyText: 'Nenhum pedido pronto.',
    accentClass: 'border-t-4 border-t-emerald-500',
    badgeVariant: 'success',
  },
  {
    status: 'dispatched',
    label: 'Em entrega',
    shortLabel: 'Entrega',
    emptyText: 'Nenhum pedido em rota.',
    accentClass: 'border-t-4 border-t-blue-500',
    badgeVariant: 'secondary',
  },
  {
    status: 'delivered',
    label: 'Concluídos',
    shortLabel: 'Concluídos',
    emptyText: 'Nenhum pedido concluído recente.',
    isClosed: true,
    accentClass: 'border-t-4 border-t-emerald-700/60',
    badgeVariant: 'outline',
  },
  {
    status: 'canceled',
    label: 'Cancelados',
    shortLabel: 'Cancelados',
    emptyText: 'Nenhum pedido cancelado recente.',
    isClosed: true,
    accentClass: 'border-t-4 border-t-destructive/70',
    badgeVariant: 'destructive',
  },
] as const;

export const ORDER_STATUS_LABELS: Record<OrderOperationalStatus, string> = {
  pending: 'Novo',
  accepted: 'Confirmado',
  preparing: 'Em preparo',
  ready: 'Pronto',
  dispatched: 'Em entrega',
  delivered: 'Concluído',
  canceled: 'Cancelado',
};

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Dinheiro',
  card: 'Cartão',
  pix: 'Pix',
};

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  pending: 'Pendente',
  paid: 'Pago',
  failed: 'Falhou',
  refund_pending: 'Estorno pendente',
  refunded: 'Estornado',
  canceled: 'Cancelado',
};

const ACTION_LABELS: Record<OrderOperationalStatus, string> = {
  pending: 'Novo',
  accepted: 'Aceitar',
  preparing: 'Iniciar preparo',
  ready: 'Marcar pronto',
  dispatched: 'Saiu para entrega',
  delivered: 'Confirmar entrega',
  canceled: 'Cancelar',
};

export function formatOrderPaymentStatusLabel(
  order: Pick<OrderRecord, 'payment_status' | 'external_payment_status'> &
    Partial<Pick<OrderRecord, 'financial_reconciliation_status'>>,
): string {
  if (order.external_payment_status === 'unknown') {
    return 'Não informado pela plataforma';
  }
  if (
    order.payment_status === 'paid' &&
    (order.financial_reconciliation_status === 'refund_pending' ||
      order.external_payment_status === 'refund_pending')
  ) {
    return 'Pago (estorno pendente)';
  }
  const key = order.external_payment_status ?? order.payment_status;
  return PAYMENT_STATUS_LABELS[key] ?? key;
}

export function getNextActionMeta(
  order: Pick<OrderRecord, 'operational_status' | 'fulfillment_type'> &
    Partial<
      Pick<
        OrderRecord,
        'source' | 'external_provider' | 'delivery_ownership' | 'delivery_zone_name'
      >
    >,
): { nextStatus: OrderOperationalStatus; label: string } | null {
  const nextStatus = getNextOrderStatus(order.operational_status, order.fulfillment_type);
  if (!nextStatus) return null;
  if (nextStatus === 'delivered' && order.fulfillment_type === 'pickup') {
    return { nextStatus, label: 'Finalizar retirada' };
  }
  if (nextStatus === 'dispatched') {
    const ownership = resolveOrderDeliveryOwnership(order);
    if (ownership === 'marketplace') {
      const providerLabel = getMarketplaceProviderLabel(order.external_provider ?? order.source);
      return {
        nextStatus,
        label: providerLabel ? `Despachar ${providerLabel}` : 'Despachar parceira',
      };
    }
    if (ownership === 'unknown') {
      return { nextStatus, label: 'Despachar entrega' };
    }
  }
  return { nextStatus, label: ACTION_LABELS[nextStatus] };
}

export function canCancelOrder(order: Pick<OrderRecord, 'operational_status'>): boolean {
  return order.operational_status === 'pending' || order.operational_status === 'accepted';
}

export function canMoveOrderToStage(
  order: Pick<OrderRecord, 'operational_status' | 'fulfillment_type'>,
  targetStage: OrderOperationalStatus,
  canUpdateStatus: boolean,
  canCancel: boolean,
): boolean {
  if (targetStage === 'canceled') {
    return canCancel && isValidOrderTransition(order.operational_status, 'canceled', order.fulfillment_type);
  }
  return canUpdateStatus && isValidOrderTransition(order.operational_status, targetStage, order.fulfillment_type);
}

export function formatMoney(cents: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
}

export function formatElapsedTime(isoDate: string, nowMs = Date.now()): string {
  const createdMs = new Date(isoDate).getTime();
  if (!Number.isFinite(createdMs)) return '';
  const diffSeconds = Math.max(0, Math.floor((nowMs - createdMs) / 1000));
  if (diffSeconds < 60) return 'agora';
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes} min`;
  const hours = Math.floor(diffMinutes / 60);
  const mins = diffMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

export function formatAddressLine(address?: OrderAddress | null): string {
  if (!address) return '';
  const main = [address.street, address.number].filter(Boolean).join(', ');
  const extra = [address.complement, address.neighborhood, address.city, address.state].filter(Boolean).join(' · ');
  const composed = [main, extra, address.zipCode ? `CEP ${address.zipCode}` : ''].filter(Boolean).join(' — ');
  if (composed) return composed;
  if (typeof address.formatted === 'string' && address.formatted.trim()) return address.formatted;
  if (address.privacyProtected) return 'Endereço protegido pela plataforma (privacidade)';
  return '';
}

export function detectNewPendingOrderIds(
  previousKnownIds: Set<string> | null,
  orders: Pick<OrderRecord, 'id' | 'operational_status'>[],
): { nextKnownIds: Set<string>; newlyArrivedIds: string[] } {
  if (previousKnownIds === null) {
    return {
      nextKnownIds: new Set(orders.map((order) => order.id)),
      newlyArrivedIds: [],
    };
  }
  const nextKnownIds = new Set(previousKnownIds);
  const newlyArrivedIds: string[] = [];
  for (const order of orders) {
    if (!previousKnownIds.has(order.id)) {
      if (order.operational_status === 'pending') {
        newlyArrivedIds.push(order.id);
      }
      nextKnownIds.add(order.id);
    }
  }
  return { nextKnownIds, newlyArrivedIds };
}


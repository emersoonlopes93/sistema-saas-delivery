'use client';

import * as React from 'react';
import { Clock, Truck } from 'lucide-react';
import { Badge, Button, Card, CardContent, cn } from '@saas/ui';
import {
  canAssignDriverToOrder,
  getMarketplaceProviderLabel,
  isDeliveryOwnershipUnknown,
  isMarketplacePlatformDelivery,
  resolveOrderDisplayNumber,
  type OrderOperationalStatus,
} from '@saas/contracts';
import {
  canCancelOrder,
  formatElapsedTime,
  formatMoney,
  formatOrderPaymentStatusLabel,
  formatPendingCatalogSummary,
  getNextActionMeta,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  type OrderRecord,
} from './order-kanban';

type OrderCardProps = {
  order: OrderRecord;
  busy: boolean;
  isNewArrival: boolean;
  showStatusBadge?: boolean;
  canUpdateStatus: boolean;
  canCancel: boolean;
  canDispatchDeliveries?: boolean;
  canResolveUnmapped?: boolean;
  nowMs: number;
  onOpenDetail: (order: OrderRecord) => void;
  onTransition: (order: OrderRecord, nextStatus: OrderOperationalStatus) => void;
  onRequestCancel: (order: OrderRecord) => void;
  onRequestAssignDriver?: (order: OrderRecord) => void;
  onRequestResolveUnmapped?: (order: OrderRecord) => void;
  onDismissHighlight?: (orderId: string) => void;
  onDragStartOrder?: (order: OrderRecord) => void;
  onDragEndOrder?: () => void;
};

export function OrderCard({
  order,
  busy,
  isNewArrival,
  showStatusBadge = false,
  canUpdateStatus,
  canCancel,
  canDispatchDeliveries = false,
  canResolveUnmapped = false,
  nowMs,
  onOpenDetail,
  onTransition,
  onRequestCancel,
  onRequestAssignDriver,
  onRequestResolveUnmapped,
  onDismissHighlight,
  onDragStartOrder,
  onDragEndOrder,
}: OrderCardProps) {
  const action = getNextActionMeta(order);
  const cancellable = canCancelOrder(order);
  const assignable = canAssignDriverToOrder(order);
  const platformDelivery = isMarketplacePlatformDelivery(order);
  const unknownDelivery = isDeliveryOwnershipUnknown(order);
  const providerOrigin = order.external_provider ?? (order.source === '99food' || order.source === 'ifood' ? order.source : null);
  const providerLabel = getMarketplaceProviderLabel(providerOrigin);
  const displayNum = resolveOrderDisplayNumber(order);
  const assignedDriverLabel =
    order.assigned_driver?.full_name || order.assigned_driver?.email || null;
  const canDrag =
    !!onDragStartOrder &&
    ((canUpdateStatus && action !== null) || (canCancel && cancellable));
  const elapsed = formatElapsedTime(order.created_at, nowMs);
  const paymentStatusLabel =
    order.external_payment_status === 'unknown'
      ? 'Pgto não informado'
      : formatOrderPaymentStatusLabel(order);
  const paymentMethodLabel =
    order.external_payment_type === 'unknown'
      ? 'Forma não informada'
      : order.payment_method
        ? (PAYMENT_METHOD_LABELS[order.payment_method] ?? order.payment_method)
        : null;
  const pendingCatalogLabel = formatPendingCatalogSummary(order);
  const itemSummary =
    order.order_items && order.order_items.length > 0
      ? order.order_items.map((item) => `${item.quantity}× ${item.product_name}`).join(' · ')
      : 'Ver detalhes';

  const recentlyDraggedRef = React.useRef(false);

  const handleCardClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (recentlyDraggedRef.current) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea, [data-prevent-card-open="true"]')) {
      return;
    }
    const selectedText = typeof window !== 'undefined' ? window.getSelection()?.toString().trim() : '';
    if (selectedText) return;
    onDismissHighlight?.(order.id);
    onOpenDetail(order);
  };

  const handleCardKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onDismissHighlight?.(order.id);
      onOpenDetail(order);
    }
  };

  return (
    <Card
      data-testid={`order-card-${order.order_number}`}
      tabIndex={0}
      aria-label={`Pedido #${order.order_number} — clique ou pressione Enter para abrir detalhes`}
      onClick={handleCardClick}
      onKeyDown={handleCardKeyDown}
      draggable={canDrag}
      onDragStart={(event) => {
        if (!canDrag || !onDragStartOrder) return;
        recentlyDraggedRef.current = true;
        event.dataTransfer.setData('text/plain', order.id);
        event.dataTransfer.effectAllowed = 'move';
        onDragStartOrder(order);
      }}
      onDragEnd={() => {
        setTimeout(() => {
          recentlyDraggedRef.current = false;
        }, 120);
        onDragEndOrder?.();
      }}
      className={cn(
        'cursor-pointer transition-all hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        canDrag && 'active:cursor-grabbing',
        isNewArrival
          ? 'border-amber-500/80 bg-amber-500/[0.06] ring-2 ring-amber-500/60 shadow-md'
          : order.operational_status === 'pending'
            ? 'border-amber-500/40'
            : 'border-border/80',
      )}
    >
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {displayNum.isMarketplace ? (
              <>
                <Badge
                  variant="default"
                  data-testid={`order-source-${providerOrigin}-${order.order_number}`}
                  title={displayNum.primary}
                  className="shrink-0 whitespace-nowrap bg-amber-400 px-2 py-0.5 text-[11px] font-bold text-slate-950 hover:bg-amber-400"
                >
                  {displayNum.primary}
                </Badge>
                {displayNum.secondary && (
                  <span className="text-xs font-medium text-muted-foreground">{displayNum.secondary}</span>
                )}
              </>
            ) : (
              <b className="text-sm font-semibold text-foreground">{displayNum.primary}</b>
            )}
            {pendingCatalogLabel && (
              <Badge
                variant="outline"
                className="border-amber-500/50 bg-amber-500/15 text-[11px] font-medium text-amber-900 dark:text-amber-200"
              >
                {pendingCatalogLabel}
              </Badge>
            )}
            {isNewArrival && (
              <Badge
                variant="default"
                className="animate-pulse bg-amber-500 text-slate-950 hover:bg-amber-500"
              >
                Novo pedido
              </Badge>
            )}
            {showStatusBadge && (
              <Badge variant={order.operational_status === 'canceled' ? 'destructive' : 'outline'}>
                {ORDER_STATUS_LABELS[order.operational_status]}
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {elapsed && (
              <span className="inline-flex items-center gap-1" title="Tempo desde a criação">
                <Clock className="h-3 w-3" aria-hidden="true" />
                {elapsed}
              </span>
            )}
            <span>{paymentStatusLabel}</span>
          </div>
        </div>

        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">
            {order.customer_name.split(' ')[0]} ·{' '}
            {order.fulfillment_type === 'delivery' ? 'Entrega' : 'Retirada'}
            {order.fulfillment_type === 'delivery' && order.delivery_zone_name
              ? ` · ${order.delivery_zone_name}`
              : ''}
          </p>
          <p className="line-clamp-2 text-xs text-muted-foreground">{itemSummary}</p>
          {order.fulfillment_type === 'delivery' &&
            (assignedDriverLabel || assignable || platformDelivery || unknownDelivery) && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Truck className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              {assignedDriverLabel ? (
                <Badge variant="secondary">Entregador: {assignedDriverLabel}</Badge>
              ) : platformDelivery ? (
                <Badge
                  data-testid={`order-platform-delivery-${order.order_number}`}
                  variant="secondary"
                >
                  {providerLabel ? `Logística ${providerLabel}` : 'Logística parceira'}
                </Badge>
              ) : unknownDelivery ? (
                <Badge
                  data-testid={`order-unknown-delivery-${order.order_number}`}
                  variant="outline"
                  className="border-amber-500/60 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                >
                  Logística não identificada
                </Badge>
              ) : (
                <Badge variant="outline">Sem entregador</Badge>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 text-sm">
          <b className="font-semibold text-foreground">{formatMoney(order.total_cents)}</b>
          {paymentMethodLabel && (
            <span className="text-xs text-muted-foreground">{paymentMethodLabel}</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={(event) => {
              event.stopPropagation();
              onDismissHighlight?.(order.id);
              onOpenDetail(order);
            }}
          >
            Detalhes
          </Button>
          {action && canUpdateStatus && (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                onDismissHighlight?.(order.id);
                onTransition(order, action.nextStatus);
              }}
            >
              {busy ? '…' : action.label}
            </Button>
          )}
          {assignable && canDispatchDeliveries && onRequestAssignDriver && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                onDismissHighlight?.(order.id);
                onRequestAssignDriver(order);
              }}
            >
              {order.assigned_driver_id ? 'Reatribuir' : 'Atribuir entregador'}
            </Button>
          )}
          {order.has_unmapped_items && canResolveUnmapped && onRequestResolveUnmapped && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                onDismissHighlight?.(order.id);
                onRequestResolveUnmapped(order);
              }}
            >
              Associar produto
            </Button>
          )}
          {cancellable && canCancel && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                onDismissHighlight?.(order.id);
                onRequestCancel(order);
              }}
            >
              {order.operational_status === 'pending' ? 'Recusar' : 'Cancelar'}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}


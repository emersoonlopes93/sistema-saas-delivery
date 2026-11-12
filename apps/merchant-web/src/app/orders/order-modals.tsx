'use client';

import * as React from 'react';
import { Badge, Button, Input, Label, ModalForm } from '@saas/ui';
import type { OrderOperationalStatus } from '@saas/contracts';
import {
  canCancelOrder,
  formatAddressLine,
  formatMoney,
  getNextActionMeta,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  type OrderRecord,
} from './order-kanban';

type OrderDetailModalProps = {
  detail: OrderRecord | null;
  busy: boolean;
  canUpdateStatus: boolean;
  canCancel: boolean;
  onClose: () => void;
  onTransition: (order: OrderRecord, nextStatus: OrderOperationalStatus) => void;
  onRequestCancel: (order: OrderRecord) => void;
};

export function OrderDetailModal({
  detail,
  busy,
  canUpdateStatus,
  canCancel,
  onClose,
  onTransition,
  onRequestCancel,
}: OrderDetailModalProps) {
  const nextAction = detail ? getNextActionMeta(detail) : null;
  const cancellable = detail ? canCancelOrder(detail) : false;
  const addressLine = detail ? formatAddressLine(detail.delivery_address) : '';

  return (
    <ModalForm
      open={!!detail}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={detail ? `Pedido #${detail.order_number}` : ''}
      submitLabel="Fechar"
      maxWidth="lg"
      onSubmit={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {detail && (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant={detail.operational_status === 'canceled' ? 'destructive' : 'outline'}>
              {ORDER_STATUS_LABELS[detail.operational_status]}
            </Badge>
            <span className="text-xs text-muted-foreground">
              {new Date(detail.created_at).toLocaleString('pt-BR')}
            </span>
          </div>

          <div className="space-y-1 rounded-lg border border-border/70 bg-muted/30 p-3">
            <p className="font-medium text-foreground">
              {detail.customer_name} · {detail.fulfillment_type === 'delivery' ? 'Entrega' : 'Retirada'}
            </p>
            {detail.customer_phone && (
              <p className="text-xs text-muted-foreground">Telefone: {detail.customer_phone}</p>
            )}
            {detail.delivery_zone_name && (
              <p className="text-xs text-muted-foreground">Região: {detail.delivery_zone_name}</p>
            )}
            {addressLine && (
              <p className="text-xs text-muted-foreground">Endereço: {addressLine}</p>
            )}
            {detail.delivery_address?.reference && (
              <p className="text-xs text-muted-foreground">
                Referência: {detail.delivery_address.reference}
              </p>
            )}
            {detail.notes && (
              <p className="text-xs text-foreground">Observações: {detail.notes}</p>
            )}
            <p className="text-xs text-muted-foreground">
              Pagamento:{' '}
              {detail.payment_method
                ? (PAYMENT_METHOD_LABELS[detail.payment_method] ?? detail.payment_method)
                : 'Não informado'}{' '}
              · {PAYMENT_STATUS_LABELS[detail.payment_status] ?? detail.payment_status}
            </p>
          </div>

          <div className="space-y-2">
            <p className="font-semibold text-foreground">Itens</p>
            {detail.order_items?.map((item, idx) => (
              <div key={item.id ?? `${detail.id}-item-${idx}`} className="border-b border-border/50 pb-2 last:border-b-0 last:pb-0">
                <div className="flex justify-between gap-2">
                  <span>
                    {item.quantity}× {item.product_name}
                    {item.variant_name ? ` · ${item.variant_name}` : ''}
                  </span>
                  {typeof item.total_cents === 'number' && (
                    <span className="font-medium">{formatMoney(item.total_cents)}</span>
                  )}
                </div>
                {item.order_item_modifiers?.map((modifier) => (
                  <p key={modifier.id} className="pl-3 text-xs text-muted-foreground">
                    + {modifier.quantity || 1} {modifier.modifier_name || modifier.name}
                  </p>
                ))}
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between border-t border-border pt-2">
            <span className="text-xs text-muted-foreground">
              {typeof detail.delivery_fee_cents === 'number' && detail.delivery_fee_cents > 0
                ? `Taxa de entrega: ${formatMoney(detail.delivery_fee_cents)}`
                : 'Total do pedido'}
            </span>
            <b className="text-base text-foreground">{formatMoney(detail.total_cents)}</b>
          </div>

          {((nextAction && canUpdateStatus) || (cancellable && canCancel)) && (
            <div className="flex flex-wrap gap-2 border-t border-border pt-3">
              {nextAction && canUpdateStatus && (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => onTransition(detail, nextAction.nextStatus)}
                >
                  {busy ? 'Atualizando...' : nextAction.label}
                </Button>
              )}
              {cancellable && canCancel && (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => onRequestCancel(detail)}
                >
                  {detail.operational_status === 'pending' ? 'Recusar pedido' : 'Cancelar pedido'}
                </Button>
              )}
            </div>
          )}

          <div className="space-y-1 border-t border-border pt-2">
            <p className="font-semibold text-foreground">Histórico</p>
            {detail.order_status_history?.length ? (
              detail.order_status_history.map((history) => (
                <p key={history.id} className="text-xs text-muted-foreground">
                  {history.previous_status
                    ? ORDER_STATUS_LABELS[history.previous_status]
                    : 'Criado'}{' '}
                  → {ORDER_STATUS_LABELS[history.new_status]} ·{' '}
                  {new Date(history.created_at).toLocaleString('pt-BR')}
                  {history.reason ? ` · ${history.reason}` : ''}
                </p>
              ))
            ) : (
              <p className="text-xs text-muted-foreground">Sem registros de transição.</p>
            )}
          </div>
        </div>
      )}
    </ModalForm>
  );
}

type OrderCancelModalProps = {
  target: OrderRecord | null;
  reason: string;
  busy: boolean;
  onReasonChange: (value: string) => void;
  onClose: () => void;
  onConfirm: (order: OrderRecord, reason: string) => void;
};

export function OrderCancelModal({
  target,
  reason,
  busy,
  onReasonChange,
  onClose,
  onConfirm,
}: OrderCancelModalProps) {
  const [validationError, setValidationError] = React.useState('');

  React.useEffect(() => {
    setValidationError('');
  }, [target?.id]);

  return (
    <ModalForm
      open={!!target}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={target ? `Recusar pedido #${target.order_number}` : 'Recusar pedido'}
      description="Informe a justificativa operacional. Esta ação é registrada no histórico do pedido."
      submitLabel="Confirmar cancelamento"
      isLoading={busy}
      onSubmit={(e) => {
        e.preventDefault();
        if (!target) return;
        const trimmed = reason.trim();
        if (trimmed.length < 3) {
          setValidationError('Informe uma justificativa com pelo menos 3 caracteres.');
          return;
        }
        setValidationError('');
        onConfirm(target, trimmed);
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="cancel-order-reason">Justificativa</Label>
        <Input
          id="cancel-order-reason"
          value={reason}
          onChange={(e) => {
            onReasonChange(e.target.value);
            if (validationError) setValidationError('');
          }}
          placeholder="Ex.: Item indisponível no momento"
          minLength={3}
          maxLength={500}
          required
        />
        {validationError && <p className="text-xs text-destructive">{validationError}</p>}
      </div>
    </ModalForm>
  );
}


'use client';

import * as React from 'react';
import { Badge, Button, Input, Label, ModalForm } from '@saas/ui';
import {
  canAssignDriverToOrder,
  isMarketplacePlatformDelivery,
  DELIVERY_AVAILABILITY_LABELS,
  type DeliveryDriverSummary,
  type OrderOperationalStatus,
} from '@saas/contracts';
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
  canDispatchDeliveries?: boolean;
  canResolveUnmapped?: boolean;
  onClose: () => void;
  onTransition: (order: OrderRecord, nextStatus: OrderOperationalStatus) => void;
  onRequestCancel: (order: OrderRecord) => void;
  onRequestAssignDriver?: (order: OrderRecord) => void;
  onRequestResolveUnmapped?: (order: OrderRecord) => void;
};

export function OrderDetailModal({
  detail,
  busy,
  canUpdateStatus,
  canCancel,
  canDispatchDeliveries = false,
  canResolveUnmapped = false,
  onClose,
  onTransition,
  onRequestCancel,
  onRequestAssignDriver,
  onRequestResolveUnmapped,
}: OrderDetailModalProps) {
  const nextAction = detail ? getNextActionMeta(detail) : null;
  const cancellable = detail ? canCancelOrder(detail) : false;
  const assignable = detail ? canAssignDriverToOrder(detail) : false;
  const addressLine = detail ? formatAddressLine(detail.delivery_address) : '';
  const assignedDriverName =
    detail?.assigned_driver?.full_name || detail?.assigned_driver?.email || null;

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
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                Pagamento:{' '}
                {detail.payment_method
                  ? (PAYMENT_METHOD_LABELS[detail.payment_method] ?? detail.payment_method)
                  : 'Não informado'}{' '}
                · {PAYMENT_STATUS_LABELS[detail.payment_status] ?? detail.payment_status}
              </span>
              <a
                href={`/payments?search=${encodeURIComponent(detail.order_number)}`}
                className="font-medium text-primary hover:underline"
              >
                Central de pagamentos &rarr;
              </a>
            </div>
            {detail.fulfillment_type === 'delivery' && (
              <p className="text-xs text-muted-foreground">
                Entregador:{' '}
                <strong className="text-foreground">
                  {assignedDriverName ||
                    (isMarketplacePlatformDelivery(detail)
                      ? 'Entrega parceira 99Food (logística da plataforma)'
                      : 'Aguardando atribuição')}
                </strong>
              </p>
            )}
          </div>

          <div className="space-y-2">
            {detail.has_unmapped_items && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs"
              >
                <div className="space-y-0.5">
                  <p className="font-semibold text-amber-900 dark:text-amber-200">
                    Produto não encontrado no cardápio
                  </p>
                  <p className="text-muted-foreground">
                    Um ou mais itens precisam de associação com o cardápio desta loja.
                  </p>
                </div>
                {canResolveUnmapped && onRequestResolveUnmapped && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => onRequestResolveUnmapped(detail)}
                  >
                    Resolver produto
                  </Button>
                )}
              </div>
            )}
            <p className="font-semibold text-foreground">Itens</p>
            {detail.order_items?.map((item, idx) => (
              <div key={item.id ?? `${detail.id}-item-${idx}`} className="border-b border-border/50 pb-2 last:border-b-0 last:pb-0">
                <div className="flex justify-between gap-2">
                  <span>
                    {item.quantity}× {item.product_name}
                    {item.variant_name ? ` · ${item.variant_name}` : ''}
                    {item.is_unmapped ? ' · (Sem vínculo no cardápio)' : ''}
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
                {item.notes && (
                  <p className="pl-3 text-xs italic text-amber-700 dark:text-amber-400">
                    Obs: {item.notes}
                  </p>
                )}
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

          {((nextAction && canUpdateStatus) ||
            (assignable && canDispatchDeliveries && onRequestAssignDriver) ||
            (cancellable && canCancel)) && (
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
              {assignable && canDispatchDeliveries && onRequestAssignDriver && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onRequestAssignDriver(detail)}
                >
                  {detail.assigned_driver_id ? 'Reatribuir entregador' : 'Atribuir entregador'}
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

export type AssignDriverTarget = {
  id: string;
  orderNumber: number;
  assignedDriverId?: string | null;
  assignedDriverName?: string | null;
  assignmentVersion: number;
};

type OrderAssignDriverModalProps = {
  target: AssignDriverTarget | null;
  drivers: DeliveryDriverSummary[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onConfirm: (driverId: string, reason: string) => void;
};

export function OrderAssignDriverModal({
  target,
  drivers,
  busy,
  error,
  onClose,
  onConfirm,
}: OrderAssignDriverModalProps) {
  const [selectedDriverId, setSelectedDriverId] = React.useState('');
  const [reason, setReason] = React.useState('');

  React.useEffect(() => {
    if (!target) {
      setSelectedDriverId('');
      setReason('');
      return;
    }
    const candidate =
      drivers.find((d) => d.userId !== target.assignedDriverId) ?? drivers[0];
    setSelectedDriverId(candidate?.userId ?? '');
    setReason('');
  }, [target, drivers]);

  const isReassignment = Boolean(target?.assignedDriverId);

  return (
    <ModalForm
      open={!!target}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        target
          ? `${isReassignment ? 'Reatribuir' : 'Atribuir'} entregador · Pedido #${target.orderNumber}`
          : 'Atribuir entregador'
      }
      description={
        isReassignment && target?.assignedDriverName
          ? `Atualmente atribuído a ${target.assignedDriverName}. Selecione o novo entregador autorizado desta loja.`
          : 'Selecione um entregador autorizado vinculado a esta loja.'
      }
      submitLabel={isReassignment ? 'Confirmar reatribuição' : 'Confirmar atribuição'}
      isLoading={busy}
      onSubmit={(e) => {
        e.preventDefault();
        if (!target || !selectedDriverId || busy) return;
        onConfirm(selectedDriverId, reason.trim());
      }}
    >
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}

      {drivers.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nenhum entregador ativo vinculado a esta loja. Convide ou vincule um colaborador com a função Entregador em Configurações → Equipe.
        </p>
      ) : (
        <div className="space-y-4">
          <div>
            <Label htmlFor="assign-driver-select" required>
              Entregador autorizado
            </Label>
            <select
              id="assign-driver-select"
              value={selectedDriverId}
              onChange={(e) => setSelectedDriverId(e.target.value)}
              disabled={busy}
              required
              className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
            >
              {drivers.map((driver) => (
                <option
                  key={driver.userId}
                  value={driver.userId}
                  disabled={driver.userId === target?.assignedDriverId}
                >
                  {driver.fullName || driver.email} (
                  {DELIVERY_AVAILABILITY_LABELS[driver.availability]} · {driver.activeAssignedCount} ativa(s))
                </option>
              ))}
            </select>
          </div>

          <div>
            <Label htmlFor="assign-driver-reason">
              Observação / motivo {isReassignment ? '(opcional)' : ''}
            </Label>
            <Input
              id="assign-driver-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={busy}
              maxLength={500}
              placeholder={
                isReassignment
                  ? 'Ex.: Redistribuição de rota'
                  : 'Ex.: Saída imediata'
              }
            />
          </div>
        </div>
      )}
    </ModalForm>
  );
}


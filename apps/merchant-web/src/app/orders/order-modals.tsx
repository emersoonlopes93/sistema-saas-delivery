'use client';

import * as React from 'react';
import { Badge, Button, Input, Label, ModalForm } from '@saas/ui';
import {
  canAssignDriverToOrder,
  getMarketplaceProviderLabel,
  resolveOrderDeliveryOwnership,
  DELIVERY_AVAILABILITY_LABELS,
  type DeliveryDriverSummary,
  type OrderOperationalStatus,
} from '@saas/contracts';
import {
  canCancelOrder,
  formatAddressLine,
  formatMoney,
  formatOrderPaymentStatusLabel,
  getNextActionMeta,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  type OrderRecord,
} from './order-kanban';

const UNKNOWN_PLATFORM_LABEL = 'Não informado pela plataforma';

function formatMoneyOrUnknown(cents?: number | null): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) {
    return UNKNOWN_PLATFORM_LABEL;
  }
  return formatMoney(cents);
}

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
  onUpdateDeliveryOwnership?: (
    order: OrderRecord,
    deliveryOwnership: 'merchant' | 'marketplace',
  ) => void;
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
  onUpdateDeliveryOwnership,
}: OrderDetailModalProps) {
  const nextAction = detail ? getNextActionMeta(detail) : null;
  const cancellable = detail ? canCancelOrder(detail) : false;
  const assignable = detail ? canAssignDriverToOrder(detail) : false;
  const addressLine = detail ? formatAddressLine(detail.delivery_address) : '';
  const assignedDriverName =
    detail?.assigned_driver?.full_name || detail?.assigned_driver?.email || null;
  const deliveryOwnership = detail ? resolveOrderDeliveryOwnership(detail) : null;
  const providerOrigin = detail
    ? (detail.external_provider ??
        (detail.source === '99food' || detail.source === 'ifood' ? detail.source : null))
    : null;
  const providerLabel = getMarketplaceProviderLabel(providerOrigin);
  const isMarketplaceOrder = Boolean(providerOrigin);
  const commissionCents = detail
    ? (detail.platform_commission_cents ?? detail.platform_fee_cents ?? null)
    : null;
  const payoutCents = detail
    ? (detail.confirmed_payout_cents ?? detail.expected_payout_cents ?? detail.platform_net_cents ?? null)
    : null;
  const payoutLabel =
    detail?.confirmed_payout_cents != null
      ? 'Repasse líquido confirmado'
      : 'Repasse estimado à loja';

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
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={detail.operational_status === 'canceled' ? 'destructive' : 'outline'}>
                {ORDER_STATUS_LABELS[detail.operational_status]}
              </Badge>
              {providerLabel && (
                <Badge className="bg-amber-400 font-bold text-slate-950 hover:bg-amber-400">
                  {providerLabel}
                  {detail.external_display_id ? ` · ${detail.external_display_id}` : ''}
                </Badge>
              )}
            </div>
            <span className="text-xs text-muted-foreground">
              {new Date(detail.created_at).toLocaleString('pt-BR')}
            </span>
          </div>

          <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/30 p-3">
            <p className="font-semibold text-foreground">
              Cliente: {detail.customer_name}
            </p>
            <p className="text-xs text-muted-foreground">
              Telefone:{' '}
              {detail.customer_phone ? detail.customer_phone : UNKNOWN_PLATFORM_LABEL}
            </p>
            {detail.notes && (
              <p className="text-xs text-foreground">Observações: {detail.notes}</p>
            )}
          </div>

          <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
            <p className="font-semibold text-foreground">Entrega</p>
            <p className="text-xs text-muted-foreground">
              Modalidade:{' '}
              <strong className="text-foreground">
                {detail.fulfillment_type === 'delivery' ? 'Delivery' : 'Retirada na loja'}
              </strong>
            </p>
            {detail.fulfillment_type === 'delivery' && (
              <>
                <p className="text-xs text-muted-foreground">
                  Responsabilidade logística:{' '}
                  <strong className="text-foreground">
                    {deliveryOwnership === 'marketplace'
                      ? `Entrega parceira ${providerLabel ?? 'Marketplace'}`
                      : deliveryOwnership === 'merchant'
                        ? 'Entrega própria da loja'
                        : 'Logística não identificada'}
                  </strong>
                </p>
                {deliveryOwnership === 'unknown' && (
                  <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
                    <p className="font-medium text-amber-900 dark:text-amber-200">
                      Este pedido não trouxe definição automática de logística. Confirme quem realiza a entrega antes de despachar ou atribuir entregador:
                    </p>
                    {canUpdateStatus &&
                      onUpdateDeliveryOwnership &&
                      detail.operational_status !== 'delivered' &&
                      detail.operational_status !== 'canceled' && (
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => onUpdateDeliveryOwnership(detail, 'merchant')}
                          >
                            Definir entrega própria da loja
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => onUpdateDeliveryOwnership(detail, 'marketplace')}
                          >
                            Definir entrega parceira ({providerLabel ?? 'Plataforma'})
                          </Button>
                        </div>
                      )}
                  </div>
                )}
                {detail.delivery_zone_name && (
                  <p className="text-xs text-muted-foreground">Região: {detail.delivery_zone_name}</p>
                )}
                <p className="text-xs text-muted-foreground">
                  Endereço:{' '}
                  {detail.delivery_address?.privacyProtected && !addressLine
                    ? 'Endereço protegido pela plataforma'
                    : addressLine || UNKNOWN_PLATFORM_LABEL}
                </p>
                {detail.delivery_address?.reference && (
                  <p className="text-xs text-muted-foreground">
                    Referência: {detail.delivery_address.reference}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Entregador:{' '}
                  <strong className="text-foreground">
                    {assignedDriverName ||
                      (deliveryOwnership === 'marketplace'
                        ? `Entregador parceiro ${providerLabel ?? 'da plataforma'}`
                        : deliveryOwnership === 'unknown'
                          ? 'Aguardando identificação logística'
                          : 'Aguardando atribuição')}
                  </strong>
                </p>
              </>
            )}
          </div>

          <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-foreground">Pagamento</p>
              <a
                href={`/payments?search=${encodeURIComponent(detail.order_number)}`}
                className="text-xs font-medium text-primary hover:underline"
              >
                Central de pagamentos &rarr;
              </a>
            </div>
            <p className="text-xs text-muted-foreground">
              Meio:{' '}
              <strong className="text-foreground">
                {detail.external_payment_type === 'unknown'
                  ? UNKNOWN_PLATFORM_LABEL
                  : detail.payment_method
                    ? (PAYMENT_METHOD_LABELS[detail.payment_method] ?? detail.payment_method)
                    : UNKNOWN_PLATFORM_LABEL}
              </strong>
              {' · '}Status:{' '}
              <strong className="text-foreground">{formatOrderPaymentStatusLabel(detail)}</strong>
            </p>
            <p className="text-xs text-muted-foreground">
              Cobrança / Recebimento:{' '}
              <strong className="text-foreground">
                {detail.collection_responsibility === 'marketplace'
                  ? 'Pago online via plataforma (sem cobrança na entrega)'
                  : detail.collection_responsibility === 'merchant'
                    ? 'Cobrança na entrega / loja'
                    : detail.collection_responsibility === 'unknown'
                      ? UNKNOWN_PLATFORM_LABEL
                      : 'Cobrança direta da loja'}
              </strong>
            </p>
            {typeof detail.customer_paid_cents === 'number' && (
              <p className="text-xs text-muted-foreground">
                Pago pelo cliente: <strong className="text-foreground">{formatMoney(detail.customer_paid_cents)}</strong>
              </p>
            )}
            {detail.collection_responsibility === 'merchant' && (
              <p className="text-xs text-muted-foreground">
                Valor a cobrar na entrega:{' '}
                <strong className="text-foreground">
                  {formatMoneyOrUnknown(detail.amount_to_collect_cents)}
                </strong>
              </p>
            )}
            {detail.payment_status === 'paid' &&
              detail.operational_status === 'canceled' &&
              (detail.financial_reconciliation_status === 'refund_pending' ||
                detail.external_payment_status === 'refund_pending') && (
                <p className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-900 dark:text-amber-200">
                  Pedido cancelado após confirmação de pagamento na loja. Registre o estorno real na
                  Central de Pagamentos somente após devolver o valor ao cliente.
                </p>
              )}
            {detail.payment_status !== 'paid' &&
              detail.operational_status === 'canceled' &&
              (detail.external_payment_status === 'refund_pending' ||
                detail.financial_reconciliation_status === 'refund_pending') && (
                <p className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-900 dark:text-amber-200">
                  Pedido pago online e cancelado sem comprovação oficial de estorno (
                  <code>refund_pending</code>). Nenhum estorno automático foi lançado no caixa da
                  loja.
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

          <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-3">
            <p className="font-semibold text-foreground">Financeiro</p>
            <div className="grid gap-1 text-xs text-muted-foreground">
              {typeof detail.subtotal_cents === 'number' && (
                <div className="flex justify-between">
                  <span>Valor bruto dos itens</span>
                  <span className="font-medium text-foreground">{formatMoney(detail.subtotal_cents)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span>Taxa de entrega</span>
                <span className="font-medium text-foreground">
                  {typeof detail.delivery_fee_cents === 'number'
                    ? formatMoney(detail.delivery_fee_cents)
                    : UNKNOWN_PLATFORM_LABEL}
                </span>
              </div>
              {typeof detail.service_fee_cents === 'number' && (
                <div className="flex justify-between">
                  <span>Taxa de serviço do app</span>
                  <span className="font-medium text-foreground">{formatMoney(detail.service_fee_cents)}</span>
                </div>
              )}
              {typeof detail.discount_cents === 'number' && detail.discount_cents > 0 && (
                <div className="flex justify-between">
                  <span>Desconto total / cupom</span>
                  <span className="font-medium text-foreground">-{formatMoney(detail.discount_cents)}</span>
                </div>
              )}
              {typeof detail.merchant_funded_discount_cents === 'number' && (
                <div className="flex justify-between">
                  <span>Subsídio / desconto custeado pela loja</span>
                  <span className="font-medium text-foreground">
                    {formatMoney(detail.merchant_funded_discount_cents)}
                  </span>
                </div>
              )}
              {isMarketplaceOrder && (
                <>
                  <div className="flex justify-between">
                    <span>Comissão marketplace</span>
                    <span className="font-medium text-foreground">
                      {formatMoneyOrUnknown(commissionCents)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>{payoutLabel}</span>
                    <span className="font-medium text-foreground">
                      {formatMoneyOrUnknown(payoutCents)}
                    </span>
                  </div>
                </>
              )}
              <div className="flex items-center justify-between border-t border-border pt-1.5 text-sm">
                <span className="font-medium text-foreground">Total do pedido</span>
                <b className="text-base text-foreground">{formatMoney(detail.total_cents)}</b>
              </div>
            </div>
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


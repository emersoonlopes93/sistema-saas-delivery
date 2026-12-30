'use client';

import * as React from 'react';
import { Badge, Button, Input, Label, ModalForm } from '@saas/ui';
import {
  buildCustomerDialTarget,
  canAssignDriverToOrder,
  evaluateOrderEditability,
  resolveOrderDisplayNumber,
  getMarketplaceProviderLabel,
  parseComboCompositionSnapshot,
  pizzaHistoricalDescription,
  resolveOrderDeliveryOwnership,
  DELIVERY_AVAILABILITY_LABELS,
  type DeliveryDriverSummary,
  type OrderOperationalStatus,
} from '@saas/contracts';
import { ChevronDown, ChevronRight, Copy, Pencil, Phone } from 'lucide-react';
import { PrintActionButton } from '@/components/printing/print-trigger-button';
import {
  canCancelOrder,
  formatAddressLine,
  formatMoney,
  formatOperationalPaymentPresentation,
  formatPendingCatalogSummary,
  formatShortDateTimeBR,
  formatSimpleOrderTimeline,
  getNextActionMeta,
  ORDER_STATUS_LABELS,
  type OrderRecord,
} from './order-kanban';

const UNKNOWN_PLATFORM_LABEL = 'Não informado pela plataforma';

function formatMoneyOrUnknown(cents?: number | null): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) {
    return UNKNOWN_PLATFORM_LABEL;
  }
  return formatMoney(cents);
}

function formatProvenanceBadgeLabel(source?: string | null): string {
  if (source === 'official_statement_import' || source === 'official_financial_api') {
    return 'Extrato oficial';
  }
  if (source === 'official_order_api') {
    return 'API oficial';
  }
  if (source === 'internally_calculated') {
    return 'Cálculo interno';
  }
  return 'Indisponível';
}

type OrderDetailModalProps = {
  detail: OrderRecord | null;
  busy: boolean;
  canUpdateStatus: boolean;
  canCancel: boolean;
  canEdit?: boolean;
  canDispatchDeliveries?: boolean;
  canResolveUnmapped?: boolean;
  canViewFinance?: boolean;
  canPrint?: boolean;
  tenantId?: string;
  storeId?: string;
  financeEnabled?: boolean;
  onClose: () => void;
  onTransition: (order: OrderRecord, nextStatus: OrderOperationalStatus) => void;
  onRequestCancel: (order: OrderRecord) => void;
  onRequestEdit?: (order: OrderRecord) => void;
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
  canEdit = false,
  canDispatchDeliveries = false,
  canResolveUnmapped = false,
  canViewFinance = false,
  canPrint = false,
  tenantId = '',
  storeId = '',
  financeEnabled = true,
  onClose,
  onTransition,
  onRequestCancel,
  onRequestEdit,
  onRequestAssignDriver,
  onRequestResolveUnmapped,
  onUpdateDeliveryOwnership,
}: OrderDetailModalProps) {
  const [financeExpanded, setFinanceExpanded] = React.useState(false);
  const [historyExpanded, setHistoryExpanded] = React.useState(false);
  const [copiedDial, setCopiedDial] = React.useState(false);

  React.useEffect(() => {
    setFinanceExpanded(false);
    setHistoryExpanded(false);
  }, [detail?.id]);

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
  const displayNum = detail ? resolveOrderDisplayNumber(detail) : null;
  const dialTarget = detail ? buildCustomerDialTarget(detail.customer_phone) : null;
  const editability = detail ? evaluateOrderEditability(detail) : null;
  const pendingCatalogLabel = detail ? formatPendingCatalogSummary(detail) : null;
  const paymentInfo = detail ? formatOperationalPaymentPresentation(detail) : null;
  const timeline = detail ? formatSimpleOrderTimeline(detail) : [];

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
      title={displayNum ? (displayNum.isMarketplace ? displayNum.primary : `Pedido ${displayNum.primary}`) : ''}
      submitLabel="Fechar"
      hideCancelButton
      disableDirtyGuard
      maxWidth="lg"
      onSubmit={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {detail && paymentInfo && (
        <div className="space-y-4 text-sm">
          {/* 1. Cabeçalho operacional */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={detail.operational_status === 'canceled' ? 'destructive' : 'outline'}>
                {ORDER_STATUS_LABELS[detail.operational_status]}
              </Badge>
              {providerLabel && (
                <Badge className="bg-amber-400 font-bold text-slate-950 hover:bg-amber-400">
                  {providerLabel}
                  {detail.external_display_id ? ` · #${detail.external_display_id}` : ''}
                </Badge>
              )}
            </div>
            <span className="text-xs text-muted-foreground">
              {formatShortDateTimeBR(detail.created_at) ||
                new Date(detail.created_at).toLocaleString('pt-BR')}
            </span>
          </div>

          <div className="space-y-1.5 rounded-xl border border-border/80 bg-muted/30 p-3.5">
            <p className="font-semibold text-foreground">{detail.customer_name}</p>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>
                Telefone:{' '}
                <span className="text-foreground">
                  {detail.customer_phone ? detail.customer_phone : UNKNOWN_PLATFORM_LABEL}
                </span>
              </span>
              {dialTarget?.telUri && (
                <a
                  href={dialTarget.telUri}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-muted"
                >
                  <Phone className="h-3 w-3" />
                  {dialTarget.combined ? 'Ligar (com ID)' : 'Ligar'}
                </a>
              )}
              {dialTarget?.copyText && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(dialTarget.copyText!);
                    setCopiedDial(true);
                    setTimeout(() => setCopiedDial(false), 1800);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted"
                >
                  <Copy className="h-3 w-3" />
                  {copiedDial ? 'Copiado' : 'Copiar'}
                </button>
              )}
            </div>
            {displayNum?.secondary && (
              <p className="text-[11px] text-muted-foreground">{displayNum.secondary}</p>
            )}
            {detail.notes && (
              <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-950 dark:text-amber-200">
                Obs. do cliente: {detail.notes}
              </p>
            )}
          </div>

          {/* 2. Itens do pedido */}
          <div className="space-y-2.5 rounded-xl border border-border/80 bg-card p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-foreground">Itens do pedido</p>
              {typeof detail.total_cents === 'number' && (
                <span className="text-xs font-semibold text-foreground">
                  Total: {formatMoney(detail.total_cents)}
                </span>
              )}
            </div>

            {pendingCatalogLabel && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs"
              >
                <div className="space-y-0.5">
                  <p className="font-medium text-amber-900 dark:text-amber-200">
                    Vinculação de catálogo pendente · {pendingCatalogLabel}
                  </p>
                  <p className="text-muted-foreground">
                    O pedido continua liberado para preparo e entrega. Associe ao cardápio quando quiser atualizar o estoque.
                  </p>
                </div>
                {canResolveUnmapped && onRequestResolveUnmapped && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onRequestResolveUnmapped(detail)}
                  >
                    Associar produto
                  </Button>
                )}
              </div>
            )}

            <div className="space-y-2">
              {detail.order_items?.map((item, idx) => {
                const comboSnap =
                  item.item_kind === 'combo' ? parseComboCompositionSnapshot(item.composition_snapshot) : null;
                return (
                  <div
                    key={item.id ?? `${detail.id}-item-${idx}`}
                    className="border-b border-border/50 pb-2 last:border-b-0 last:pb-0"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <p className="font-medium text-foreground">
                          {item.quantity}× {item.product_name}
                          {item.item_kind==='pizza'?` · ${pizzaHistoricalDescription(item.composition_snapshot)}`:item.variant_name ? ` · ${item.variant_name}` : ''}
                        </p>
                        {item.is_unmapped && (
                          <span className="inline-flex items-center rounded-md border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 dark:text-amber-200">
                            Aguardando associação no cardápio
                          </span>
                        )}
                      </div>
                      {typeof item.total_cents === 'number' && (
                        <span className="shrink-0 font-medium text-foreground">
                          {formatMoney(item.total_cents)}
                        </span>
                      )}
                    </div>
                    {comboSnap && (
                      <ul className="mt-1 space-y-0.5 border-l-2 border-primary/40 pl-3 text-xs text-muted-foreground">
                        {comboSnap.components.map((comp, cIdx) => (
                          <li key={`${comp.itemId}-${cIdx}`}>
                            • {comp.productName}
                            {comp.variantName ? ` (${comp.variantName})` : ''}
                            {comp.modifiers.length > 0
                              ? ` — ${comp.modifiers.map((m) => `${m.quantity}× ${m.optionName}`).join(', ')}`
                              : ''}
                          </li>
                        ))}
                      </ul>
                    )}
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
                );
              })}
            </div>
          </div>

          {/* 3. Entrega / Retirada */}
          <div className="space-y-2 rounded-xl border border-border/80 bg-muted/20 p-3.5">
            <p className="font-semibold text-foreground">
              {detail.fulfillment_type === 'delivery' ? 'Entrega' : 'Retirada na loja'}
            </p>
            <p className="text-xs text-muted-foreground">
              Modalidade:{' '}
              <strong className="text-foreground">
                {detail.fulfillment_type === 'delivery' ? 'Delivery' : 'Retirada no balcão'}
              </strong>
            </p>
            {detail.fulfillment_type === 'delivery' && (
              <>
                <p className="text-xs text-muted-foreground">
                  Responsabilidade logística:{' '}
                  <strong className="text-foreground">
                    {deliveryOwnership === 'marketplace'
                      ? `Entrega parceira ${providerLabel ?? 'da plataforma'}`
                      : deliveryOwnership === 'merchant'
                        ? 'Entrega própria da loja'
                        : 'Aguardando confirmação logística'}
                  </strong>
                </p>
                {deliveryOwnership === 'unknown' && (
                  <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
                    <p className="font-medium text-amber-900 dark:text-amber-200">
                      Confirme quem realiza esta entrega antes de despachar ou atribuir entregador:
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
                            Entrega própria da loja
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => onUpdateDeliveryOwnership(detail, 'marketplace')}
                          >
                            Entrega parceira ({providerLabel ?? 'Plataforma'})
                          </Button>
                        </div>
                      )}
                  </div>
                )}
                {detail.delivery_zone_name && (
                  <p className="text-xs text-muted-foreground">
                    Região: <span className="text-foreground">{detail.delivery_zone_name}</span>
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Endereço:{' '}
                  <span className="text-foreground">
                    {detail.delivery_address?.privacyProtected && !addressLine
                      ? 'Endereço protegido pela plataforma'
                      : addressLine || UNKNOWN_PLATFORM_LABEL}
                  </span>
                </p>
                {detail.delivery_address?.reference && (
                  <p className="text-xs text-muted-foreground">
                    Referência: <span className="text-foreground">{detail.delivery_address.reference}</span>
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Entregador:{' '}
                  <strong className="text-foreground">
                    {assignedDriverName ||
                      (deliveryOwnership === 'marketplace'
                        ? `Entregador parceiro ${providerLabel ?? 'da plataforma'}`
                        : deliveryOwnership === 'unknown'
                          ? 'Aguardando definição logística'
                          : 'Aguardando atribuição')}
                  </strong>
                </p>
              </>
            )}
          </div>

          {/* 4. Pagamento operacional */}
          <div className="space-y-2 rounded-xl border border-border/80 bg-muted/20 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-foreground">Pagamento operacional</p>
              <a
                href={`/payments?search=${encodeURIComponent(detail.order_number)}`}
                className="text-xs font-medium text-primary hover:underline"
              >
                Central de pagamentos →
              </a>
            </div>
            <div className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
              <p>
                Forma / canal:{' '}
                <strong className="text-foreground">{paymentInfo.channelLabel}</strong>
              </p>
              <p>
                Status:{' '}
                <strong className="text-foreground">{paymentInfo.statusLabel}</strong>
              </p>
            </div>
            <div
              className={
                paymentInfo.alreadyPaidOnline
                  ? 'rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-900 dark:text-emerald-200'
                  : 'rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium text-foreground'
              }
            >
              {paymentInfo.collectInstruction}
            </div>
            {detail.payment_status === 'paid' &&
              detail.operational_status === 'canceled' &&
              (detail.financial_reconciliation_status === 'refund_pending' ||
                detail.external_payment_status === 'refund_pending') && (
                <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-900 dark:text-amber-200">
                  Pedido cancelado após pagamento confirmado na loja. Registre a devolução na Central
                  de Pagamentos somente após reembolsar o cliente.
                </p>
              )}
            {detail.payment_status !== 'paid' &&
              detail.operational_status === 'canceled' &&
              (detail.external_payment_status === 'refund_pending' ||
                detail.financial_reconciliation_status === 'refund_pending') && (
                <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-900 dark:text-amber-200">
                  Pedido pago online e cancelado sem comprovação automática de estorno pela plataforma.
                  Nenhum estorno automático foi lançado no caixa da loja.
                </p>
              )}
          </div>

          {/* 5. Ações operacionais */}
          {((nextAction && canUpdateStatus) ||
            (assignable && canDispatchDeliveries && onRequestAssignDriver) ||
            (cancellable && canCancel) ||
            (canPrint && tenantId && storeId)) && (
            <div className="flex flex-wrap gap-2 border-t border-border pt-3">
              {canPrint && tenantId && storeId && (
                <>
                  <PrintActionButton
                    mode="order"
                    targetId={detail.id}
                    tenantId={tenantId}
                    storeId={storeId}
                    destination="kitchen"
                    documentType="kitchen_ticket"
                    label="Imprimir cozinha"
                    data-testid="order-print-kitchen-button"
                  />
                  <PrintActionButton
                    mode="order"
                    targetId={detail.id}
                    tenantId={tenantId}
                    storeId={storeId}
                    destination="counter"
                    documentType="counter_receipt"
                    label="Imprimir balcão"
                    data-testid="order-print-counter-button"
                  />
                </>
              )}
              {canEdit && editability?.editable && onRequestEdit && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  data-testid="order-edit-button"
                  onClick={() => onRequestEdit(detail)}
                  className="w-full sm:w-auto"
                >
                  <Pencil className="mr-1.5 h-3.5 w-3.5" />
                  Editar pedido
                </Button>
              )}              {nextAction && canUpdateStatus && (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => onTransition(detail, nextAction.nextStatus)}
                  className="w-full sm:w-auto"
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
                  className="w-full sm:w-auto"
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
                  className="w-full sm:w-auto"
                >
                  {detail.operational_status === 'pending' ? 'Recusar pedido' : 'Cancelar pedido'}
                </Button>
              )}
            </div>
          )}

          {/* Seção gerencial colapsada por padrão e restrita a quem possui FINANCE_VIEW */}
          {canViewFinance && (
            <div className="rounded-xl border border-border/80 bg-muted/15">
              <button
                type="button"
                aria-expanded={financeExpanded}
                onClick={() => setFinanceExpanded((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-semibold text-foreground transition hover:bg-muted/30"
              >
                <span>Detalhes financeiros e repasse</span>
                {financeExpanded ? (
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                )}
              </button>
              {financeExpanded && (
                <div className="space-y-3 border-t border-border/70 px-3.5 py-3 text-xs text-muted-foreground">
                  {/* Bloco 1: Resumo comercial do pedido */}
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground/80">
                      Resumo do pedido
                    </p>
                    {typeof detail.subtotal_cents === 'number' && (
                      <div className="flex justify-between gap-2">
                        <span>Valor bruto dos itens</span>
                        <span className="font-medium text-foreground">
                          {formatMoney(detail.subtotal_cents)}
                        </span>
                      </div>
                    )}
                    {typeof detail.discount_cents === 'number' && detail.discount_cents > 0 && (
                      <div className="flex justify-between gap-2">
                        <span>Desconto total / cupom</span>
                        <span className="font-medium text-foreground">
                          -{formatMoney(detail.discount_cents)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <span>Taxa de entrega</span>
                      <span className="font-medium text-foreground">
                        {typeof detail.delivery_fee_cents === 'number'
                          ? formatMoney(detail.delivery_fee_cents)
                          : UNKNOWN_PLATFORM_LABEL}
                      </span>
                    </div>
                    {typeof detail.service_fee_cents === 'number' && (
                      <div className="flex justify-between gap-2">
                        <span>Taxa de serviço do app</span>
                        <span className="font-medium text-foreground">
                          {formatMoney(detail.service_fee_cents)}
                        </span>
                      </div>
                    )}
                    {typeof detail.customer_paid_cents === 'number' && (
                      <div className="flex justify-between gap-2">
                        <span>Valor pago pelo cliente (oficial)</span>
                        <span className="font-medium text-foreground">
                          {formatMoney(detail.customer_paid_cents)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2 pt-0.5 text-foreground">
                      <span className="font-medium">Total do pedido</span>
                      <b>{formatMoney(detail.total_cents)}</b>
                    </div>
                  </div>

                  {/* Bloco 2: Demonstrativo do marketplace */}
                  {isMarketplaceOrder && (
                    <div className="space-y-1.5 border-t border-border/60 pt-2.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground/80">
                        Demonstrativo do marketplace
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          Comissão marketplace{' '}
                          {commissionCents !== null && (
                            <span className="text-[10px] text-muted-foreground">
                              ({formatProvenanceBadgeLabel(detail.financial_provenance?.platform_commission?.source)})
                            </span>
                          )}
                        </span>
                        <span className="font-medium text-foreground">
                          {commissionCents !== null ? `-${formatMoney(commissionCents)}` : UNKNOWN_PLATFORM_LABEL}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          Processamento de pagamento{' '}
                          {typeof detail.payment_processing_fee_cents === 'number' && (
                            <span className="text-[10px] text-muted-foreground">
                              ({formatProvenanceBadgeLabel(detail.financial_provenance?.payment_processing_fee?.source)})
                            </span>
                          )}
                        </span>
                        <span className="font-medium text-foreground">
                          {typeof detail.payment_processing_fee_cents === 'number'
                            ? `-${formatMoney(detail.payment_processing_fee_cents)}`
                            : 'Aguardando extrato oficial'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          Logística de entrega{' '}
                          {typeof detail.platform_logistics_cost_cents === 'number' && (
                            <span className="text-[10px] text-muted-foreground">
                              ({formatProvenanceBadgeLabel(detail.financial_provenance?.logistics_cost?.source)})
                            </span>
                          )}
                        </span>
                        <span className="font-medium text-foreground">
                          {typeof detail.platform_logistics_cost_cents === 'number'
                            ? `-${formatMoney(detail.platform_logistics_cost_cents)}`
                            : UNKNOWN_PLATFORM_LABEL}
                        </span>
                      </div>
                      {(typeof detail.merchant_item_discount_cents === 'number' ||
                        typeof detail.merchant_funded_discount_cents === 'number') && (
                        <div className="flex justify-between gap-2">
                          <span>Subsídio da loja em produtos</span>
                          <span className="font-medium text-foreground">
                            -
                            {formatMoney(
                              detail.merchant_item_discount_cents ??
                                detail.merchant_funded_discount_cents ??
                                0,
                            )}
                          </span>
                        </div>
                      )}
                      {typeof detail.merchant_delivery_subsidy_cents === 'number' && (
                        <div className="flex justify-between gap-2">
                          <span>Subsídio líquido da loja no frete</span>
                          <span className="font-medium text-foreground">
                            -{formatMoney(detail.merchant_delivery_subsidy_cents)}
                          </span>
                        </div>
                      )}
                      {typeof detail.platform_adjustments_cents === 'number' && (
                        <div className="flex justify-between gap-2">
                          <span>Ajustes / estornos oficiais</span>
                          <span className="font-medium text-foreground">
                            {formatMoney(detail.platform_adjustments_cents)}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Bloco 3: Recebimento e liquidação */}
                  {isMarketplaceOrder && (
                    <div className="space-y-1.5 border-t border-border/60 pt-2.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground/80">
                        Recebimento
                      </p>
                      <div className="flex justify-between gap-2">
                        <span>{payoutLabel}</span>
                        <span className="font-medium text-foreground">
                          {formatMoneyOrUnknown(payoutCents)}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Ganho demonstrado (extrato)</span>
                        <span className="font-medium text-foreground">
                          {formatMoneyOrUnknown(detail.demonstrated_payout_cents)}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Repasse liquidado (lote)</span>
                        <span className="font-semibold text-foreground">
                          {formatMoneyOrUnknown(detail.confirmed_payout_cents)}
                        </span>
                      </div>
                      {(detail.settlement_batch_ref || detail.settled_at) && (
                        <div className="flex flex-wrap justify-between gap-2 text-[11px]">
                          <span>Lote / liquidação</span>
                          <span className="text-foreground">
                            {detail.settlement_batch_ref ?? '—'}
                            {detail.settled_at
                              ? ` · ${formatShortDateTimeBR(detail.settled_at)}`
                              : ''}
                          </span>
                        </div>
                      )}
                      <p className="rounded-md border border-border/70 bg-muted/30 p-2 text-[11px] leading-relaxed text-muted-foreground">
                        Ganhos demonstrados no pedido/extrato não equivalem a transferência bancária
                        liquidada. Valores não informados permanecem ocultos até evidência oficial.
                      </p>
                    </div>
                  )}
                  {!financeEnabled && (
                    <p className="text-[11px] text-muted-foreground">
                      Módulo Financeiro gerencial não habilitado no plano atual; exibindo resumo do pedido.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Histórico operacional colapsado por padrão e sem jargões técnicos */}
          <div className="rounded-xl border border-border/80 bg-muted/15">
            <button
              type="button"
              aria-expanded={historyExpanded}
              onClick={() => setHistoryExpanded((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-semibold text-foreground transition hover:bg-muted/30"
            >
              <span>Histórico do pedido</span>
              {historyExpanded ? (
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              )}
            </button>
            {historyExpanded && (
              <div className="space-y-1.5 border-t border-border/70 px-3.5 py-3">
                {timeline.length > 0 ? (
                  timeline.map((entry) => (
                    <div
                      key={entry.key}
                      className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
                    >
                      <span className="font-medium text-foreground">{entry.label}</span>
                      <span>{entry.timestampLabel}</span>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-muted-foreground">Sem movimentações registradas.</p>
                )}
              </div>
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


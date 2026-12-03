'use client';

import { useEffect, useRef, useState } from 'react';
import type {
  CartConversionIncentive,
  ConversionPlacement,
  ConversionRecommendationItem,
  PublicRecommendationsResponse,
} from '@saas/contracts';
import { trackConversionEvent } from '@/lib/conversion-telemetry';

const money = (c: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((Number(c) || 0) / 100);

export function ConversionRecommendations({
  path,
  tenantSlug,
  storeSlug,
  placement,
  productId,
  variantId,
  selectedModifierOptionIds = [],
  cartItems,
  cartSubtotalCents,
  fulfillmentType,
  deliveryZoneId,
  couponCode,
  title,
  onOpenProduct,
  onOpenCombo,
  onAcceptDirectAdd,
  onAcceptReplace,
}: {
  path: string;
  tenantSlug: string;
  storeSlug: string;
  placement: ConversionPlacement;
  productId?: string;
  variantId?: string;
  selectedModifierOptionIds?: string[];
  cartItems: Array<{ productId: string; variantId?: string; quantity: number; itemKind: 'simple' | 'combo' }>;
  cartSubtotalCents: number;
  fulfillmentType?: 'delivery' | 'pickup';
  deliveryZoneId?: string;
  couponCode?: string;
  title?: string;
  onOpenProduct: (productId: string) => void;
  onOpenCombo: (productId: string) => void;
  onAcceptDirectAdd: (item: ConversionRecommendationItem) => void;
  onAcceptReplace?: (item: ConversionRecommendationItem) => void;
}) {
  const [items, setItems] = useState<ConversionRecommendationItem[]>([]);
  const [incentives, setIncentives] = useState<CartConversionIncentive[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [pendingConfirmId, setPendingConfirmId] = useState<string | null>(null);
  const seqRef = useRef(0);

  const payloadKey = JSON.stringify({
    placement,
    productId,
    variantId,
    selectedModifierOptionIds,
    cartItems,
    cartSubtotalCents,
    fulfillmentType,
    deliveryZoneId,
    couponCode,
    dismissedIds,
  });

  useEffect(() => {
    const controller = new AbortController();
    const seq = ++seqRef.current;

    fetch(`${path}/conversion/recommendations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
      body: payloadKey,
    })
      .then((res) => (res.ok ? (res.json() as Promise<PublicRecommendationsResponse>) : null))
      .then((data) => {
        if (seq !== seqRef.current || !data) return;
        setItems(data.items ?? []);
        setIncentives(data.incentives ?? []);
        for (const rec of data.items ?? []) {
          trackConversionEvent(path, tenantSlug, storeSlug, {
            eventKey: `imp:${placement}:${rec.ruleId ?? 'co'}:${rec.productId}`,
            eventType: 'recommendation_impression',
            placement,
            sourceKind: rec.sourceKind,
            ...(rec.ruleId ? { ruleId: rec.ruleId } : {}),
            productId: rec.productId,
            variantId: rec.variantId,
            itemKind: rec.productKind,
          });
        }
      })
      .catch(() => {
        // Recomendações fail-safe nunca bloqueiam o cardápio ou checkout
      });

    return () => controller.abort();
  }, [path, tenantSlug, storeSlug, placement, payloadKey]);

  function handleDismiss(pid: string) {
    setDismissedIds((prev) => (prev.includes(pid) ? prev : [...prev, pid]));
    setItems((prev) => prev.filter((item) => item.productId !== pid));
    if (pendingConfirmId === pid) setPendingConfirmId(null);
  }

  function recordClickAndAccept(item: ConversionRecommendationItem, accepted: boolean) {
    trackConversionEvent(path, tenantSlug, storeSlug, {
      eventKey: `clk:${placement}:${item.ruleId ?? 'co'}:${item.productId}:${Date.now()}`,
      eventType: 'recommendation_click',
      placement,
      sourceKind: item.sourceKind,
      ...(item.ruleId ? { ruleId: item.ruleId } : {}),
      productId: item.productId,
      variantId: item.variantId,
      itemKind: item.productKind,
    });
    if (accepted) {
      trackConversionEvent(path, tenantSlug, storeSlug, {
        eventKey: `acc:${placement}:${item.ruleId ?? 'co'}:${item.productId}:${Date.now()}`,
        eventType: 'recommendation_accept',
        placement,
        sourceKind: item.sourceKind,
        ...(item.ruleId ? { ruleId: item.ruleId } : {}),
        productId: item.productId,
        variantId: item.variantId,
        itemKind: item.productKind,
      });
    }
  }

  function handleAction(item: ConversionRecommendationItem) {
    if (item.actionMode === 'replace' && onAcceptReplace) {
      if (item.productKind === 'combo') {
        recordClickAndAccept(item, true);
        onOpenCombo(item.productId);
        return;
      }
      if (item.modifierCompatibility.requiresConfirmation && pendingConfirmId !== item.productId) {
        recordClickAndAccept(item, false);
        setPendingConfirmId(item.productId);
        return;
      }
      recordClickAndAccept(item, true);
      setPendingConfirmId(null);
      onAcceptReplace(item);
      return;
    }

    if (item.productKind === 'combo') {
      recordClickAndAccept(item, true);
      onOpenCombo(item.productId);
      return;
    }
    if (item.requiresConfiguration) {
      recordClickAndAccept(item, true);
      onOpenProduct(item.productId);
      return;
    }
    recordClickAndAccept(item, true);
    onAcceptDirectAdd(item);
  }

  if (!items.length && !incentives.length) return null;

  return (
    <section className="rec-box" aria-label={title || 'Sugestões para o seu pedido'}>
      {incentives.length > 0 && (
        <div className="incentive-list">
          {incentives.map((inc) => (
            <div key={inc.kind} className={inc.achieved ? 'incentive-card achieved' : 'incentive-card'}>
              <strong>{inc.title}</strong>
              <small>{inc.description}</small>
            </div>
          ))}
        </div>
      )}

      {items.length > 0 && (
        <>
          <p className="rec-heading">{title || (placement === 'cart' ? 'Complete seu pedido' : 'Aproveite também')}</p>
          <div className="rec-grid">
            {items.map((item) => {
              const awaitingConfirm = pendingConfirmId === item.productId;
              return (
                <div key={`${item.actionMode}:${item.productId}:${item.variantId}`} className="rec-card">
                  <div className="rec-card-head">
                    <div className="rec-copy">
                      {item.headline && <span className="rec-kicker">{item.headline}</span>}
                      <strong>{item.name}</strong>
                      <small>
                        {item.productKind === 'combo' ? 'Combo' : item.variantName} · {money(item.priceCents)}
                        {item.savingsCents > 0 && item.originalPriceCents != null
                          ? ` (antes ${money(item.originalPriceCents)})`
                          : ''}
                      </small>
                      {item.coPurchaseOrdersCount != null && (
                        <small>Frequentemente pedido junto na loja</small>
                      )}
                      {awaitingConfirm && (
                        <small className="rec-warn">
                          Alguns complementos atuais não existem neste item. Confirme para trocar ou configure novamente.
                        </small>
                      )}
                    </div>
                    <button
                      type="button"
                      className="rec-dismiss"
                      aria-label={`Dispensar ${item.name}`}
                      onClick={() => handleDismiss(item.productId)}
                    >
                      ×
                    </button>
                  </div>
                  <button type="button" className="secondary rec-action" onClick={() => handleAction(item)}>
                    {item.actionMode === 'replace'
                      ? awaitingConfirm
                        ? 'Confirmar troca'
                        : 'Fazer upgrade'
                      : item.requiresConfiguration || item.productKind === 'combo'
                        ? 'Escolher opções'
                        : '+ Adicionar'}
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

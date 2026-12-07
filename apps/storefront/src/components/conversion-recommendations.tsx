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
  cartItems: Array<{ productId: string; variantId?: string; quantity: number; itemKind: 'simple' | 'combo' | 'pizza' }>;
  cartSubtotalCents: number;
  fulfillmentType?: 'delivery' | 'pickup';
  deliveryZoneId?: string;
  couponCode?: string;
  title?: string;
  onOpenProduct: (productId: string, rec?: ConversionRecommendationItem) => void;
  onOpenCombo: (productId: string, rec?: ConversionRecommendationItem) => void;
  onAcceptDirectAdd: (item: ConversionRecommendationItem) => void;
  onAcceptReplace?: (item: ConversionRecommendationItem) => void;
}) {
  const [items, setItems] = useState<ConversionRecommendationItem[]>([]);
  const [incentives, setIncentives] = useState<CartConversionIncentive[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [pendingConfirmId, setPendingConfirmId] = useState<string | null>(null);
  const seqRef = useRef(0);
  const containerRef = useRef<HTMLElement | null>(null);
  const impressionRecordedRef = useRef<Set<string>>(new Set());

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
    dismissedProductIds: dismissedIds,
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
      })
      .catch(() => {
        // Recomendações fail-safe nunca bloqueiam o cardápio ou checkout
      });

    return () => controller.abort();
  }, [path, tenantSlug, storeSlug, placement, payloadKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || items.length === 0) return;
    const recordVisible = () => {
      for (const rec of items) {
        const k = `imp:${placement}:${rec.ruleId ?? 'co'}:${rec.productId}`;
        if (impressionRecordedRef.current.has(k)) continue;
        impressionRecordedRef.current.add(k);
        trackConversionEvent(path, tenantSlug, storeSlug, {
          eventKey: k,
          eventType: 'recommendation_impression',
          placement,
          sourceKind: rec.sourceKind,
          ...(rec.ruleId ? { ruleId: rec.ruleId } : {}),
          productId: rec.productId,
          variantId: rec.variantId,
          itemKind: rec.productKind,
        });
      }
    };
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          recordVisible();
          observer.disconnect();
        }
      },
      { threshold: 0.35 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [items, path, tenantSlug, storeSlug, placement]);

  function handleDismiss(pid: string) {
    setDismissedIds((prev) => (prev.includes(pid) ? prev : [...prev, pid]));
    setItems((prev) => prev.filter((item) => item.productId !== pid));
    if (pendingConfirmId === pid) setPendingConfirmId(null);
  }

  function recordClick(item: ConversionRecommendationItem, configStarted: boolean) {
    const ts = Date.now();
    trackConversionEvent(path, tenantSlug, storeSlug, {
      eventKey: `clk:${placement}:${item.ruleId ?? 'co'}:${item.productId}:${ts}`,
      eventType: 'recommendation_click',
      placement,
      sourceKind: item.sourceKind,
      ...(item.ruleId ? { ruleId: item.ruleId } : {}),
      productId: item.productId,
      variantId: item.variantId,
      itemKind: item.productKind,
    });
    if (configStarted) {
      trackConversionEvent(path, tenantSlug, storeSlug, {
        eventKey: `cfg:${placement}:${item.ruleId ?? 'co'}:${item.productId}:${ts}`,
        eventType: 'recommendation_config_start',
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
      if (item.productKind === 'combo' || item.productKind==='pizza') {
        recordClick(item, true);
        onAcceptReplace(item);
        return;
      }
      if (item.modifierCompatibility.requiresConfirmation && pendingConfirmId !== item.productId) {
        recordClick(item, true);
        setPendingConfirmId(item.productId);
        return;
      }
      recordClick(item, item.requiresConfiguration);
      setPendingConfirmId(null);
      onAcceptReplace(item);
      return;
    }

    if (item.productKind === 'combo') {
      recordClick(item, true);
      onOpenCombo(item.productId, item);
      return;
    }
    if (item.requiresConfiguration) {
      recordClick(item, true);
      onOpenProduct(item.productId, item);
      return;
    }
    recordClick(item, false);
    onAcceptDirectAdd(item);
  }

  if (!items.length && !incentives.length) return null;

  return (
    <section ref={containerRef} className="rec-box" aria-label={title || 'Sugestões para o seu pedido'}>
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

'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

export interface ComboModifierGroup {
  id: string;
  name: string;
  description: string | null;
  min: number;
  max: number;
  free: number;
  maxPerOption: number;
  options: Array<{
    id: string;
    name: string;
    description: string | null;
    priceCents: number;
    max: number | null;
  }>;
}

export interface ComboPizzaDetailPublic {
  pizzaVersion: number;
  pricingPolicy: 'highest' | 'proportional';
  size: {
    id: string;
    variantId: string;
    name: string;
    divisions: number[];
    flavors: Array<{ id: string; name: string; description?: string | null; priceCents: number }>;
    modifierGroups: ComboModifierGroup[];
  };
}

export interface ComboGroupItemPublic {
  id: string;
  componentKind?: 'simple' | 'pizza';
  componentProductId: string;
  componentVariantId: string;
  pizzaSizeId?: string | null;
  pizzaMaxParts?: number | null;
  componentName: string;
  variantName: string;
  quantity: number;
  surchargeCents: number;
  maxPicks: number | null;
  isDefault: boolean;
  modifiersIncluded: boolean;
  available: boolean;
  unitPriceCents: number;
  modifierGroups: ComboModifierGroup[];
  pizzaDetail?: ComboPizzaDetailPublic | null;
}

export interface ComboGroupPublic {
  id: string;
  name: string;
  kind: 'fixed' | 'choice';
  minQuantity: number;
  maxQuantity: number;
  position: number;
  items: ComboGroupItemPublic[];
}

export interface ComboPublicDetail {
  id: string;
  name: string;
  description: string | null;
  categoryId: string;
  imageUrl: string | null;
  comboVariantId: string;
  version: number;
  pricingMode: string;
  minPriceCents: number;
  referenceCents: number;
  savingsCents: number;
  labels?: Array<{ id: string; name: string; tone: string }>;
  groups: ComboGroupPublic[];
}

export interface ComboPickPayload {
  groupId: string;
  itemId: string;
  selections: Array<{ optionId: string; quantity: number }>;
  pizza?: {
    pizzaVersion: number;
    sizeId: string;
    parts: 1 | 2 | 3 | 4;
    flavorIds: string[];
    selections: Array<{ optionId: string; quantity: number }>;
  };
}

export interface ComboCartLine {
  key: string;
  itemKind: 'combo';
  productId: string;
  name: string;
  variantId: string;
  variantName: string;
  selections: { optionId: string; quantity: number; name: string }[];
  combo: { comboVersion: number; picks: ComboPickPayload[] };
  componentsSummary: string[];
  quantity: number;
  price: number;
  valid: boolean;
}

interface PickSlot {
  slotKey: string;
  groupId: string;
  itemId: string;
  selected: Record<string, number>;
  pizzaParts?: 1 | 2 | 3 | 4;
  pizzaFlavorIds?: string[];
}

function defaultPizzaForItem(item: ComboGroupItemPublic): { pizzaParts?: 1 | 2 | 3 | 4; pizzaFlavorIds?: string[] } {
  if (item.componentKind !== 'pizza' || !item.pizzaDetail) return {};
  const firstDiv = (item.pizzaDetail.size.divisions[0] ?? 1) as 1 | 2 | 3 | 4;
  return { pizzaParts: firstDiv, pizzaFlavorIds: [] };
}

const money = (c: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((Number(c) || 0) / 100);

function buildInitialSlots(detail: ComboPublicDetail): PickSlot[] {
  const slots: PickSlot[] = [];
  let seq = 0;
  for (const g of detail.groups) {
    if (g.kind === 'fixed') {
      for (const item of g.items) {
        if (!item.available) continue;
        for (let q = 0; q < item.quantity; q++) {
          slots.push({ slotKey: `slot-${++seq}`, groupId: g.id, itemId: item.id, selected: {}, ...defaultPizzaForItem(item) });
        }
      }
    } else if (g.minQuantity > 0) {
      const defaults = g.items.filter((i) => i.available && i.isDefault);
      const avail = g.items.filter((i) => i.available);
      const seedPool = defaults.length ? defaults : avail;
      if (seedPool.length) {
        let added = 0;
        const perItemCount = new Map<string, number>();
        let guard = 0;
        while (added < g.minQuantity && guard < 100) {
          guard += 1;
          const candidate = seedPool[(added + guard - 1) % seedPool.length];
          if (!candidate) break;
          const cap = candidate.maxPicks ?? g.maxQuantity;
          const cur = perItemCount.get(candidate.id) ?? 0;
          if (cur < cap) {
            perItemCount.set(candidate.id, cur + 1);
            slots.push({ slotKey: `slot-${++seq}`, groupId: g.id, itemId: candidate.id, selected: {}, ...defaultPizzaForItem(candidate) });
            added += 1;
          }
        }
      }
    }
  }
  return slots;
}

export function ComboConfiguratorModal({
  open,
  productId,
  path,
  initialQuantity = 1,
  replaceNotice = null,
  onClose,
  onAddToCart,
}: {
  open: boolean;
  productId: string | null;
  path: string;
  initialQuantity?: number;
  replaceNotice?: string | null;
  onClose: () => void;
  onAddToCart: (line: ComboCartLine) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const slotSeqRef = useRef(1000);
  const quoteSeqRef = useRef(0);

  const [detail, setDetail] = useState<ComboPublicDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [slots, setSlots] = useState<PickSlot[]>([]);
  const [flavorSearchBySlot, setFlavorSearchBySlot] = useState<Record<string, string>>({});
  const [qty, setQty] = useState(1);

  const [quote, setQuote] = useState<{
    unitTotalCents: number;
    referenceCents: number;
    savingsCents: number;
    componentsSummary: string[];
    quotedHash: string;
  } | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState('');

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    if (!open && dlg.open) dlg.close();
  }, [open]);

  useEffect(() => {
    if (!open || !productId) {
      setDetail(null);
      setSlots([]);
      setQuote(null);
      setLoadError('');
      setQuoteError('');
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError('');
    setQuote(null);
    setQty(Math.max(1, Math.min(50, initialQuantity || 1)));
    fetch(`${path}/combos/${encodeURIComponent(productId)}`, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.message || 'Combo indisponível no momento.');
        }
        return res.json() as Promise<ComboPublicDetail>;
      })
      .then((data) => {
        if (!active) return;
        setDetail(data);
        setSlots(buildInitialSlots(data));
      })
      .catch((err) => {
        if (active) setLoadError(err instanceof Error ? err.message : 'Não foi possível carregar o combo.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, productId, path]);

  const itemLookup = useMemo(() => {
    const map = new Map<string, ComboGroupItemPublic>();
    for (const g of detail?.groups ?? []) {
      for (const it of g.items) map.set(`${g.id}:${it.id}`, it);
    }
    return map;
  }, [detail]);

  const picksPayload = useMemo<ComboPickPayload[]>(
    () =>
      slots.map((s) => {
        const item = itemLookup.get(`${s.groupId}:${s.itemId}`);
        const sels = Object.entries(s.selected)
          .filter(([, q]) => q > 0)
          .map(([optionId, quantity]) => ({ optionId, quantity }));
        if (item?.componentKind === 'pizza' && item.pizzaDetail) {
          const parts = (s.pizzaParts ?? (item.pizzaDetail.size.divisions[0] ?? 1)) as 1 | 2 | 3 | 4;
          return {
            groupId: s.groupId,
            itemId: s.itemId,
            selections: [],
            pizza: {
              pizzaVersion: item.pizzaDetail.pizzaVersion,
              sizeId: item.pizzaDetail.size.id,
              parts,
              flavorIds: s.pizzaFlavorIds ?? [],
              selections: sels,
            },
          };
        }
        return {
          groupId: s.groupId,
          itemId: s.itemId,
          selections: sels,
        };
      }),
    [slots, itemLookup],
  );

  const selectionSignature = useMemo(
    () => (detail ? JSON.stringify([detail.id, detail.version, picksPayload]) : ''),
    [detail, picksPayload],
  );

  const hasIncompletePizza = useMemo(
    () =>
      picksPayload.some(
        (p) => p.pizza && p.pizza.flavorIds.length < p.pizza.parts,
      ),
    [picksPayload],
  );

  useEffect(() => {
    if (!open || !detail) return;
    if (hasIncompletePizza) {
      setQuote(null);
      setQuoting(false);
      setQuoteError('Escolha os sabores da pizza para calcular o preço e adicionar ao carrinho.');
      return;
    }
    const seq = ++quoteSeqRef.current;
    const sig = selectionSignature;
    setQuoting(true);
    setQuoteError('');
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${path}/combos/${encodeURIComponent(detail.id)}/price`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ comboVersion: detail.version, picks: picksPayload }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(body?.message || 'Complete as escolhas obrigatórias deste combo.');
        }
        if (quoteSeqRef.current !== seq) return;
        const comps: any[] = Array.isArray(body?.components) ? body.components : [];
        const summary = comps.map((c) => {
          const flText = c.pizza?.flavors?.length
            ? ` (${c.pizza.flavors.map((f: any) => `${f.numerator}/${f.denominator} ${f.name}`).join(' + ')})`
            : '';
          const mods = Array.isArray(c.modifiers) && c.modifiers.length
            ? ` (${c.modifiers.map((m: any) => `${m.quantity}× ${m.optionName}`).join(', ')})`
            : '';
          return `${c.productName}${c.variantName ? ` · ${c.variantName}` : ''}${flText}${mods}`;
        });
        setQuote({
          unitTotalCents: Number(body.unitTotalCents),
          referenceCents: Number(body.commercialComparison?.referenceCents ?? body.unitTotalCents),
          savingsCents: Number(body.commercialComparison?.savingsCents ?? 0),
          componentsSummary: summary,
          quotedHash: sig,
        });
      } catch (err) {
        if (quoteSeqRef.current === seq) {
          setQuote(null);
          setQuoteError(err instanceof Error ? err.message : 'Complete as escolhas obrigatórias.');
        }
      } finally {
        if (quoteSeqRef.current === seq) setQuoting(false);
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [open, detail, path, picksPayload, selectionSignature, hasIncompletePizza]);

  function addChoicePick(group: ComboGroupPublic, item: ComboGroupItemPublic) {
    if (!item.available) return;
    const groupSlots = slots.filter((s) => s.groupId === group.id);
    if (groupSlots.length >= group.maxQuantity) return;
    const itemCount = groupSlots.filter((s) => s.itemId === item.id).length;
    if (itemCount >= (item.maxPicks ?? group.maxQuantity)) return;
    setSlots((prev) => [
      ...prev,
      { slotKey: `slot-${++slotSeqRef.current}`, groupId: group.id, itemId: item.id, selected: {}, ...defaultPizzaForItem(item) },
    ]);
  }

  function removeLastChoicePick(groupId: string, itemId: string) {
    setSlots((prev) => {
      const idx = [...prev].reverse().findIndex((s) => s.groupId === groupId && s.itemId === itemId);
      if (idx === -1) return prev;
      const realIdx = prev.length - 1 - idx;
      return prev.filter((_, i) => i !== realIdx);
    });
  }

  function removeSlotByKey(slotKey: string) {
    setSlots((prev) => prev.filter((s) => s.slotKey !== slotKey));
  }

  function setSlotOptionQty(slotKey: string, optionId: string, nextQty: number) {
    setSlots((prev) =>
      prev.map((s) =>
        s.slotKey === slotKey
          ? { ...s, selected: { ...s.selected, [optionId]: Math.max(0, nextQty) } }
          : s,
      ),
    );
  }

  function setSlotPizzaParts(slotKey: string, parts: 1 | 2 | 3 | 4) {
    setSlots((prev) =>
      prev.map((s) =>
        s.slotKey === slotKey
          ? { ...s, pizzaParts: parts, pizzaFlavorIds: (s.pizzaFlavorIds ?? []).slice(0, parts) }
          : s,
      ),
    );
  }

  function addSlotPizzaFlavor(slotKey: string, flavorId: string, parts: number) {
    setSlots((prev) =>
      prev.map((s) => {
        if (s.slotKey !== slotKey) return s;
        const cur = s.pizzaFlavorIds ?? [];
        if (cur.length >= parts) return s;
        return { ...s, pizzaFlavorIds: [...cur, flavorId] };
      }),
    );
  }

  function removeSlotPizzaFlavor(slotKey: string, flavorId: string) {
    setSlots((prev) =>
      prev.map((s) => {
        if (s.slotKey !== slotKey) return s;
        const cur = [...(s.pizzaFlavorIds ?? [])];
        const idx = cur.lastIndexOf(flavorId);
        if (idx === -1) return s;
        cur.splice(idx, 1);
        return { ...s, pizzaFlavorIds: cur };
      }),
    );
  }

  function handleConfirmAdd() {
    if (!detail || !quote || quote.quotedHash !== selectionSignature || quoting) return;
    const lineKey = JSON.stringify(['combo', detail.id, detail.version, picksPayload]);
    onAddToCart({
      key: lineKey,
      itemKind: 'combo',
      productId: detail.id,
      name: detail.name,
      variantId: detail.comboVariantId,
      variantName: 'Combo',
      selections: [],
      combo: { comboVersion: detail.version, picks: picksPayload },
      componentsSummary: quote.componentsSummary,
      quantity: qty,
      price: quote.unitTotalCents,
      valid: true,
    });
  }

  return (
    <dialog ref={dialogRef} onClose={onClose} className="sheet" aria-label="Configurar combo">
      <div className="sheet-inner">
        <div className="sheet-head">
          <div>
            <small>COMBO PERSONALIZÁVEL</small>
            <h2>{detail?.name || 'Carregando combo...'}</h2>
          </div>
          <button type="button" className="icon" onClick={onClose} aria-label="Fechar combo">
            ✕
          </button>
        </div>

        {loading && <p className="hint">Carregando opções do combo...</p>}
        {loadError && <p role="alert" className="state">{loadError}</p>}

        {detail && !loading && (
          <>
            {replaceNotice && <p className="rec-warn" role="status">{replaceNotice}</p>}
            {detail.imageUrl && (
              <div className="detail-image-wrap">
                <img className="detail-image" src={detail.imageUrl} alt={detail.name} />
              </div>
            )}
            {detail.description && <p className="detail-description">{detail.description}</p>}

            {detail.labels && detail.labels.length > 0 && (
              <div className="label-row">
                {detail.labels.map((lbl) => (
                  <span key={lbl.id} className={`label-pill tone-${lbl.tone}`}>
                    {lbl.name}
                  </span>
                ))}
              </div>
            )}

            {detail.groups.map((group) => {
              const groupSlots = slots.filter((s) => s.groupId === group.id);
              const itemById = new Map(group.items.map((it) => [it.id, it]));
              return (
                <fieldset key={group.id} className="combo-group">
                  <legend>{group.name}</legend>
                  <p className="hint">
                    {group.kind === 'fixed'
                      ? 'Itens incluídos neste grupo.'
                      : `Escolha de ${group.minQuantity} até ${group.maxQuantity} (${groupSlots.length}/${group.maxQuantity}).`}
                  </p>

                  {group.kind === 'choice' && (
                    <div className="combo-options-list">
                      {group.items.map((item) => {
                        const count = groupSlots.filter((s) => s.itemId === item.id).length;
                        const cap = item.maxPicks ?? group.maxQuantity;
                        return (
                          <div className={item.available ? 'choice' : 'choice unavailable'} key={item.id}>
                            <span>
                              <strong>{item.componentName}</strong>
                              {item.variantName ? ` · ${item.variantName}` : ''}
                              <small>
                                {item.available
                                  ? item.surchargeCents > 0
                                    ? ` + ${money(item.surchargeCents)}`
                                    : ' Incluso'
                                  : ' · Indisponível'}
                                {item.modifiersIncluded ? ' · Adicionais inclusos' : ''}
                              </small>
                            </span>
                            <div className="step">
                              <button
                                type="button"
                                aria-label={`Remover ${item.componentName}`}
                                disabled={count === 0}
                                onClick={() => removeLastChoicePick(group.id, item.id)}
                              >
                                −
                              </button>
                              <span>{count}</span>
                              <button
                                type="button"
                                aria-label={`Escolher ${item.componentName}`}
                                disabled={!item.available || groupSlots.length >= group.maxQuantity || count >= cap}
                                onClick={() => addChoicePick(group, item)}
                              >
                                +
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Cada unidade escolhida/fixa mantém seus próprios sabores de pizza e adicionais independentes */}
                  {groupSlots.map((slot, sIdx) => {
                    const item = itemById.get(slot.itemId);
                    if (!item) return null;
                    const isPizza = item.componentKind === 'pizza' && Boolean(item.pizzaDetail);
                    if (!isPizza && !item.modifierGroups.length && group.kind === 'fixed') {
                      return (
                        <div key={slot.slotKey} className="combo-pick-card">
                          <strong>{item.componentName}</strong>
                          <small>{item.variantName}</small>
                        </div>
                      );
                    }
                    if (!isPizza && !item.modifierGroups.length) return null;
                    const pizzaParts = (slot.pizzaParts ?? (item.pizzaDetail?.size.divisions[0] ?? 1)) as 1 | 2 | 3 | 4;
                    const pizzaFlavorIds = slot.pizzaFlavorIds ?? [];
                    const pizzaIncomplete = isPizza && pizzaFlavorIds.length < pizzaParts;
                    const missing = item.modifierGroups.filter(mg => mg.options.reduce((sum,o) => sum + (slot.selected[o.id] || 0),0) < mg.min);
                    const picked = Object.values(slot.selected).reduce((sum,q) => sum+q,0);
                    return (
                      <details key={slot.slotKey} className="combo-pick-card" open={sIdx === 0 || pizzaIncomplete}>
                        <summary className="combo-pick-head">
                          <strong>
                            {isPizza ? `Monte a ${sIdx + 1}ª pizza` : `Personalize o ${sIdx + 1}º item`}: {item.componentName}{item.variantName && !item.componentName.includes(item.variantName) ? ` · ${item.variantName}` : ''}
                            <small>
                              {isPizza
                                ? `${pizzaFlavorIds.length}/${pizzaParts} sabor(es)${pizzaIncomplete ? ' · Escolha os sabores' : ' · Sabores completos'}`
                                : `${picked} escolha(s)`}
                              {missing.length ? ` · Complete: ${missing.map(g => g.name).join(', ')}` : !pizzaIncomplete ? ' · Pronto' : ''}
                            </small>
                            {item.modifiersIncluded ? ' (Complementos cobertos pelo combo)' : ''}
                          </strong>
                          {group.kind === 'choice' && groupSlots.length > group.minQuantity && (
                            <button type="button" className="link" onClick={() => removeSlotByKey(slot.slotKey)}>
                              Remover
                            </button>
                          )}
                        </summary>

                        {isPizza && item.pizzaDetail && (
                          <div className="combo-mod-group">
                            {item.pizzaDetail.size.divisions.length > 1 && (
                              <div className="choice" style={{ flexWrap: 'wrap', gap: 8 }}>
                                <span><strong>Quantos sabores?</strong></span>
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                  {item.pizzaDetail.size.divisions.map((div) => (
                                    <button
                                      key={div}
                                      type="button"
                                      className={pizzaParts === div ? 'primary' : 'link'}
                                      style={{ padding: '4px 10px', borderRadius: 999, fontSize: 12 }}
                                      onClick={() => setSlotPizzaParts(slot.slotKey, div as 1 | 2 | 3 | 4)}
                                    >
                                      {div === 1 ? 'Inteira (1)' : `${div} sabores`}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                            <p className="hint">
                              Escolha {pizzaParts === 1 ? '1 sabor' : `${pizzaParts} sabores`} ({pizzaFlavorIds.length}/{pizzaParts})
                            </p>
                            {item.pizzaDetail.size.flavors.length > 8 && (
                              <input
                                type="search"
                                placeholder="Buscar sabor..."
                                value={flavorSearchBySlot[slot.slotKey] ?? ''}
                                onChange={(e) =>
                                  setFlavorSearchBySlot((prev) => ({
                                    ...prev,
                                    [slot.slotKey]: e.target.value,
                                  }))
                                }
                                style={{
                                  width: '100%',
                                  padding: '8px 10px',
                                  marginBottom: 8,
                                  borderRadius: 8,
                                  border: '1px solid var(--border, #d4d4d8)',
                                  fontSize: 13,
                                }}
                              />
                            )}
                            {item.pizzaDetail.size.flavors
                              .filter((fl) => {
                                const q = (flavorSearchBySlot[slot.slotKey] ?? '').trim().toLowerCase();
                                return !q || fl.name.toLowerCase().includes(q) || (fl.description ?? '').toLowerCase().includes(q);
                              })
                              .map((fl) => {
                              const flCount = pizzaFlavorIds.filter((id) => id === fl.id).length;
                              return (
                                <div className="choice" key={fl.id}>
                                  <span>
                                    <strong>{fl.name}</strong>
                                    {fl.description ? <small>{fl.description}</small> : null}
                                    {detail.pricingMode !== 'fixed' && detail.pricingMode !== 'fixed_plus_surcharges' && (
                                      <small> · {money(fl.priceCents)}</small>
                                    )}
                                  </span>
                                  <div className="step">
                                    <button
                                      type="button"
                                      aria-label={`Remover sabor ${fl.name}`}
                                      disabled={flCount === 0}
                                      onClick={() => removeSlotPizzaFlavor(slot.slotKey, fl.id)}
                                    >
                                      −
                                    </button>
                                    <span>{flCount}</span>
                                    <button
                                      type="button"
                                      aria-label={`Escolher sabor ${fl.name}`}
                                      disabled={pizzaFlavorIds.length >= pizzaParts}
                                      onClick={() => addSlotPizzaFlavor(slot.slotKey, fl.id, pizzaParts)}
                                    >
                                      +
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {item.modifierGroups.map((mg) => {
                          const totalSelected = mg.options.reduce((sum, o) => sum + (slot.selected[o.id] || 0), 0);
                          return (
                            <div key={mg.id} className="combo-mod-group">
                              <p className="hint">
                                {mg.name} · Escolha até {mg.max}{mg.free >= mg.max ? ' complementos grátis' : ''} ({mg.min > 0 ? `mín ${mg.min}, ` : ''}máx {mg.max}
                                {mg.free > 0 ? `, até ${mg.free} grátis nas opções de menor preço` : ''}) · {totalSelected}/{mg.max} escolhidos
                                {totalSelected < mg.min && <strong role="status"> · Escolha pelo menos {mg.min}</strong>}
                              </p>
                              {mg.options.map((opt) => {
                                const cur = slot.selected[opt.id] || 0;
                                const optCap = Math.min(mg.maxPerOption, opt.max ?? mg.maxPerOption);
                                return (
                                  <div className="choice" key={opt.id}>
                                    <span>
                                      {opt.name}
                                      <small>
                                        {item.modifiersIncluded
                                          ? ' Coberto pelo combo'
                                          : mg.free >= mg.max
                                            ? ' Grátis'
                                          : opt.priceCents > 0
                                            ? mg.free > 0 ? ` ${money(opt.priceCents)} por unidade após a gratuidade` : ` + ${money(opt.priceCents)}`
                                            : ' Incluso'}
                                      </small>
                                    </span>
                                    <div className="step">
                                      <button
                                        type="button"
                                        aria-label={`Diminuir ${opt.name}`}
                                        disabled={cur === 0}
                                        onClick={() => setSlotOptionQty(slot.slotKey, opt.id, cur - 1)}
                                      >
                                        −
                                      </button>
                                      <span>{cur}</span>
                                      <button
                                        type="button"
                                        aria-label={`Aumentar ${opt.name}`}
                                        disabled={cur >= optCap || totalSelected >= mg.max}
                                        onClick={() => setSlotOptionQty(slot.slotKey, opt.id, cur + 1)}
                                      >
                                        +
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          );
                        })}
                      </details>
                    );
                  })}
                </fieldset>
              );
            })}

            {quoteError && (
              <p role="status" className="hint">
                {quoteError}
              </p>
            )}

            {quote && quote.savingsCents > 0 && (
              <p className="savings-pill" data-testid="combo-real-savings">
                Economia real de {money(quote.savingsCents)} comparado aos itens avulsos ({money(quote.referenceCents)})
              </p>
            )}

            <div className="sheet-footer">
              <div className="step">
                <button type="button" aria-label="Diminuir quantidade" onClick={() => setQty((n) => Math.max(1, n - 1))}>
                  −
                </button>
                <span>{qty}</span>
                <button type="button" aria-label="Aumentar quantidade" onClick={() => setQty((n) => Math.min(50, n + 1))}>
                  +
                </button>
              </div>
              <button
                type="button"
                className="primary"
                disabled={!quote || quoting || quote.quotedHash !== selectionSignature}
                onClick={handleConfirmAdd}
                data-testid="combo-add-to-cart"
              >
                {quoting
                  ? 'Calculando...'
                  : `Adicionar combo${quote ? ` · ${money(quote.unitTotalCents * qty)}` : ''}`}
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}

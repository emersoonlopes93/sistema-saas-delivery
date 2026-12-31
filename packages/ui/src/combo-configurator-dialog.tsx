'use client';
import * as React from 'react';

export interface ComboConfiguratorModifierGroup {
  id: string;
  name: string;
  description?: string | null;
  min: number;
  max: number;
  free: number;
  maxPerOption: number;
  options: Array<{
    id: string;
    name: string;
    description?: string | null;
    priceCents: number;
    max?: number | null;
  }>;
}

export interface ComboConfiguratorPizzaDetail {
  pizzaVersion: number;
  pricingPolicy: 'highest' | 'proportional';
  size: {
    id: string;
    variantId: string;
    name: string;
    divisions: number[];
    flavors: Array<{ id: string; name: string; description?: string | null; priceCents: number }>;
    modifierGroups: ComboConfiguratorModifierGroup[];
  };
}

export interface ComboConfiguratorGroupItem {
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
  modifierGroups: ComboConfiguratorModifierGroup[];
  pizzaDetail?: ComboConfiguratorPizzaDetail | null;
}

export interface ComboConfiguratorGroup {
  id: string;
  name: string;
  kind: 'fixed' | 'choice';
  minQuantity: number;
  maxQuantity: number;
  position: number;
  items: ComboConfiguratorGroupItem[];
}

export interface ComboConfiguratorDetail {
  id: string;
  name: string;
  description?: string | null;
  comboVariantId: string;
  version: number;
  pricingMode: string;
  minPriceCents: number;
  referenceCents?: number;
  savingsCents?: number;
  groups: ComboConfiguratorGroup[];
}

export interface ComboConfiguratorPick {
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

export interface ComboConfiguratorQuote {
  comboProductId?: string;
  comboName?: string;
  comboVariantId?: string;
  comboVariantName?: string;
  baseCents: number;
  extrasCents: number;
  unitTotalCents: number;
  componentsSummary?: string[];
}

interface PickSlot {
  slotKey: string;
  groupId: string;
  itemId: string;
  selected: Record<string, number>;
  pizzaParts?: 1 | 2 | 3 | 4;
  pizzaFlavorIds?: string[];
}

const fmtBRL = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((Number(cents) || 0) / 100);

function defaultPizzaForItem(item: ComboConfiguratorGroupItem): { pizzaParts?: 1 | 2 | 3 | 4; pizzaFlavorIds?: string[] } {
  if (item.componentKind !== 'pizza' || !item.pizzaDetail) return {};
  const firstDiv = (item.pizzaDetail.size.divisions[0] ?? 1) as 1 | 2 | 3 | 4;
  const firstFlavor = item.pizzaDetail.size.flavors[0]?.id;
  return {
    pizzaParts: firstDiv,
    pizzaFlavorIds: firstFlavor ? Array.from({ length: firstDiv }, () => firstFlavor) : [],
  };
}

function buildInitialSlots(detail: ComboConfiguratorDetail, initial?: ComboConfiguratorPick[]): PickSlot[] {
  let seq = 0;
  if (initial && initial.length > 0) {
    return initial.map((p) => {
      const sel: Record<string, number> = {};
      for (const s of p.pizza ? p.pizza.selections : p.selections) {
        if (s.quantity > 0) sel[s.optionId] = s.quantity;
      }
      return {
        slotKey: `slot-${++seq}`,
        groupId: p.groupId,
        itemId: p.itemId,
        selected: sel,
        ...(p.pizza ? { pizzaParts: p.pizza.parts, pizzaFlavorIds: [...p.pizza.flavorIds] } : {}),
      };
    });
  }
  const slots: PickSlot[] = [];
  for (const g of detail.groups) {
    if (g.kind === 'fixed') {
      for (const item of g.items) {
        if (!item.available) continue;
        for (let q = 0; q < item.quantity; q += 1) {
          slots.push({ slotKey: `slot-${++seq}`, groupId: g.id, itemId: item.id, selected: {}, ...defaultPizzaForItem(item) });
        }
      }
    } else if (g.minQuantity > 0) {
      const defaults = g.items.filter((i) => i.available && i.isDefault);
      const avail = g.items.filter((i) => i.available);
      const pool = defaults.length ? defaults : avail;
      if (pool.length) {
        let added = 0;
        const counts = new Map<string, number>();
        let guard = 0;
        while (added < g.minQuantity && guard < 100) {
          guard += 1;
          const cand = pool[(added + guard - 1) % pool.length];
          if (!cand) break;
          const cap = cand.maxPicks ?? g.maxQuantity;
          const cur = counts.get(cand.id) ?? 0;
          if (cur < cap) {
            counts.set(cand.id, cur + 1);
            slots.push({ slotKey: `slot-${++seq}`, groupId: g.id, itemId: cand.id, selected: {}, ...defaultPizzaForItem(cand) });
            added += 1;
          }
        }
      }
    }
  }
  return slots;
}
export function ComboConfiguratorDialog({
  detail,
  initialPicks,
  initialQuantity = 1,
  initialNotes = '',
  isEditing = false,
  quote,
  onConfirm,
  onClose,
}: {
  detail: ComboConfiguratorDetail;
  initialPicks?: ComboConfiguratorPick[];
  initialQuantity?: number;
  initialNotes?: string;
  isEditing?: boolean;
  quote: (payload: { comboVersion: number; picks: ComboConfiguratorPick[] }) => Promise<ComboConfiguratorQuote>;
  onConfirm: (
    picks: ComboConfiguratorPick[],
    priced: ComboConfiguratorQuote,
    quantity: number,
    notes: string,
    summary: string[],
  ) => void;
  onClose: () => void;
}) {
  const slotSeqRef = React.useRef(500);
  const quoteSeqRef = React.useRef(0);
  const quoteFnRef = React.useRef(quote);
  React.useEffect(() => {
    quoteFnRef.current = quote;
  });

  const [slots, setSlots] = React.useState<PickSlot[]>(() => buildInitialSlots(detail, initialPicks));
  const [quantity, setQuantity] = React.useState(() => Math.max(1, Math.min(50, initialQuantity || 1)));
  const [notes, setNotes] = React.useState(() => initialNotes ?? '');
  const [priced, setPriced] = React.useState<(ComboConfiguratorQuote & { sig: string }) | null>(null);
  const [quoting, setQuoting] = React.useState(false);
  const [quoteError, setQuoteError] = React.useState('');

  const itemLookup = React.useMemo(() => {
    const map = new Map<string, ComboConfiguratorGroupItem>();
    for (const g of detail.groups) {
      for (const it of g.items) map.set(`${g.id}:${it.id}`, it);
    }
    return map;
  }, [detail]);

  const picksPayload = React.useMemo<ComboConfiguratorPick[]>(
    () =>
      slots.map((s) => {
        const item = itemLookup.get(`${s.groupId}:${s.itemId}`);
        const sels = Object.entries(s.selected)
          .filter(([, q]) => q > 0)
          .map(([optionId, q]) => ({ optionId, quantity: q }));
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
        return { groupId: s.groupId, itemId: s.itemId, selections: sels };
      }),
    [slots, itemLookup],
  );

  const summaryLines = React.useMemo(() => {
    const out: string[] = [];
    for (const s of slots) {
      const it = itemLookup.get(`${s.groupId}:${s.itemId}`);
      if (!it) continue;
      const base = `${it.componentName}${it.variantName ? ` (${it.variantName})` : ''}`;
      if (it.componentKind === 'pizza' && it.pizzaDetail) {
        const flMap = new Map(it.pizzaDetail.size.flavors.map((f) => [f.id, f.name]));
        const fls = (s.pizzaFlavorIds ?? []).map((id) => flMap.get(id) ?? '').filter(Boolean);
        out.push(fls.length ? `${base}: ${fls.join(' / ')}` : base);
      } else {
        out.push(base);
      }
      const mGroups = it.componentKind === 'pizza' && it.pizzaDetail ? it.pizzaDetail.size.modifierGroups : it.modifierGroups;
      const optMap = new Map<string, string>();
      for (const mg of mGroups) {
        for (const opt of mg.options) optMap.set(opt.id, opt.name);
      }
      for (const [optId, q] of Object.entries(s.selected)) {
        if (q > 0) {
          const optName = optMap.get(optId);
          if (optName) out.push(`  + ${q}× ${optName}`);
        }
      }
    }
    return out;
  }, [slots, itemLookup]);

  const groupsSatisfied = React.useMemo(() => {
    for (const g of detail.groups) {
      if (g.kind === 'choice') {
        const count = slots.filter((s) => s.groupId === g.id).length;
        if (count < g.minQuantity || count > g.maxQuantity) return false;
      }
    }
    for (const p of picksPayload) {
      if (p.pizza && p.pizza.flavorIds.length !== p.pizza.parts) return false;
    }
    return true;
  }, [detail.groups, slots, picksPayload]);

  const signature = React.useMemo(
    () => JSON.stringify([detail.id, detail.version, picksPayload]),
    [detail.id, detail.version, picksPayload],
  );

  React.useEffect(() => {
    setPriced(null);
    if (!groupsSatisfied) {
      setQuoting(false);
      setQuoteError('Complete as escolhas obrigatórias do combo para calcular o preço.');
      return;
    }
    const seq = ++quoteSeqRef.current;
    setQuoting(true);
    setQuoteError('');
    const timer = setTimeout(async () => {
      try {
        const res = await quoteFnRef.current({ comboVersion: detail.version, picks: picksPayload });
        if (seq !== quoteSeqRef.current) return;
        setPriced({ ...res, sig: signature });
      } catch (err) {
        if (seq !== quoteSeqRef.current) return;
        setPriced(null);
        setQuoteError(err instanceof Error ? err.message : 'Configuração inválida de combo.');
      } finally {
        if (seq === quoteSeqRef.current) setQuoting(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [detail.version, groupsSatisfied, picksPayload, signature]);

  const addChoiceSlot = (group: ComboConfiguratorGroup, item: ComboConfiguratorGroupItem) => {
    setSlots((prev) => {
      const groupCount = prev.filter((s) => s.groupId === group.id).length;
      if (groupCount >= group.maxQuantity) return prev;
      const itemCount = prev.filter((s) => s.groupId === group.id && s.itemId === item.id).length;
      if (item.maxPicks != null && itemCount >= item.maxPicks) return prev;
      return [
        ...prev,
        {
          slotKey: `slot-${++slotSeqRef.current}`,
          groupId: group.id,
          itemId: item.id,
          selected: {},
          ...defaultPizzaForItem(item),
        },
      ];
    });
  };

  const removeSlot = (slotKey: string) => {
    setSlots((prev) => prev.filter((s) => s.slotKey !== slotKey));
  };

  const changeSlotMod = (slotKey: string, group: ComboConfiguratorModifierGroup, optId: string, delta: number) => {
    setSlots((prev) =>
      prev.map((s) => {
        if (s.slotKey !== slotKey) return s;
        const cur = s.selected[optId] ?? 0;
        const next = Math.max(0, cur + delta);
        const opt = group.options.find((o) => o.id === optId);
        const perCap = opt?.max ?? group.maxPerOption ?? group.max;
        if (delta > 0 && perCap > 0 && next > perCap) return s;
        const groupTotal = group.options.reduce((acc, o) => acc + (o.id === optId ? next : s.selected[o.id] ?? 0), 0);
        if (delta > 0 && group.max > 0 && groupTotal > group.max) return s;
        return { ...s, selected: { ...s.selected, [optId]: next } };
      }),
    );
  };

  const setSlotPizzaParts = (slotKey: string, parts: 1 | 2 | 3 | 4, defaultFlavorId?: string) => {
    setSlots((prev) =>
      prev.map((s) => {
        if (s.slotKey !== slotKey) return s;
        const cur = s.pizzaFlavorIds ?? [];
        const nextFlavors = Array.from({ length: parts }, (_, i) => cur[i] ?? cur[0] ?? defaultFlavorId ?? '').filter(Boolean);
        return { ...s, pizzaParts: parts, pizzaFlavorIds: nextFlavors };
      }),
    );
  };

  const setSlotPizzaFlavorAt = (slotKey: string, index: number, flavorId: string) => {
    setSlots((prev) =>
      prev.map((s) => {
        if (s.slotKey !== slotKey) return s;
        const parts = s.pizzaParts ?? 1;
        const next = Array.from({ length: parts }, (_, i) => (i === index ? flavorId : (s.pizzaFlavorIds ?? [])[i] ?? flavorId));
        return { ...s, pizzaFlavorIds: next };
      }),
    );
  };

  const readyQuote = priced && priced.sig === signature ? priced : null;
  const canConfirm = Boolean(readyQuote) && !quoting && !quoteError && groupsSatisfied;

  return (
    <div
      role="presentation"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 90,
        background: 'rgba(0,0,0,0.62)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 12,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={`Configurar combo ${detail.name}`}
        style={{
          width: '100%',
          maxWidth: 620,
          maxHeight: '90dvh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 18,
          background: 'var(--surface, hsl(var(--card, 0 0% 100%)))',
          color: 'var(--ink, hsl(var(--foreground, 222 47% 11%)))',
          border: '1px solid var(--line, hsl(var(--border, 214 32% 91%)))',
          boxShadow: '0 24px 60px rgba(0,0,0,0.35)',
          overflow: 'hidden',
        }}
      >
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '14px 18px',
            borderBottom: '1px solid var(--line, rgba(128,128,128,0.25))',
          }}
        >
          <div>
            <div style={{ fontSize: 11, opacity: 0.7, textTransform: 'uppercase', fontWeight: 700 }}>
              Configurar combo
            </div>
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>{detail.name}</h3>
          </div>
          <button
            type="button"
            aria-label="Fechar configuração de combo"
            onClick={onClose}
            style={{
              border: '1px solid rgba(128,128,128,0.3)',
              background: 'transparent',
              color: 'inherit',
              borderRadius: 8,
              width: 32,
              height: 32,
              cursor: 'pointer',
              fontSize: 18,
            }}
          >
            ×
          </button>
        </header>

        <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {detail.groups.map((group) => {
            const groupSlots = slots.filter((s) => s.groupId === group.id);
            return (
              <div
                key={group.id}
                style={{
                  border: '1px solid rgba(128,128,128,0.25)',
                  borderRadius: 12,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <strong style={{ fontSize: 14 }}>{group.name}</strong>
                  <span style={{ fontSize: 12, opacity: 0.75 }}>
                    {group.kind === 'fixed'
                      ? 'Incluso no combo'
                      : `Escolha ${group.minQuantity === group.maxQuantity ? group.maxQuantity : `${group.minQuantity} a ${group.maxQuantity}`} (${groupSlots.length}/${group.maxQuantity})`}
                  </span>
                </div>

                {group.kind === 'choice' && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {group.items
                      .filter((it) => it.available)
                      .map((it) => {
                        const count = groupSlots.filter((s) => s.itemId === it.id).length;
                        const reachedGroupMax = groupSlots.length >= group.maxQuantity;
                        const reachedItemMax = it.maxPicks != null && count >= it.maxPicks;
                        return (
                          <button
                            key={it.id}
                            type="button"
                            disabled={reachedGroupMax || reachedItemMax}
                            onClick={() => addChoiceSlot(group, it)}
                            style={{
                              padding: '6px 10px',
                              fontSize: 12.5,
                              borderRadius: 8,
                              border: '1px solid rgba(128,128,128,0.35)',
                              background: count > 0 ? 'rgba(37,99,235,0.12)' : 'transparent',
                              color: 'inherit',
                              cursor: reachedGroupMax || reachedItemMax ? 'not-allowed' : 'pointer',
                              opacity: reachedGroupMax || reachedItemMax ? 0.5 : 1,
                            }}
                          >
                            + {it.componentName}
                            {it.variantName ? ` (${it.variantName})` : ''}
                            {it.surchargeCents > 0 ? ` +${fmtBRL(it.surchargeCents)}` : ''}
                            {count > 0 ? ` [${count}]` : ''}
                          </button>
                        );
                      })}
                  </div>
                )}

                {groupSlots.map((slot, idx) => {
                  const item = itemLookup.get(`${slot.groupId}:${slot.itemId}`);
                  if (!item) return null;
                  const modGroups =
                    item.componentKind === 'pizza' && item.pizzaDetail
                      ? item.pizzaDetail.size.modifierGroups
                      : item.modifierGroups;
                  return (
                    <div
                      key={slot.slotKey}
                      style={{
                        borderRadius: 10,
                        padding: 10,
                        background: 'rgba(128,128,128,0.08)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 13, fontWeight: 600 }}>
                          {idx + 1}. {item.componentName}
                          {item.variantName ? ` · ${item.variantName}` : ''}
                          {item.surchargeCents > 0 ? ` (+${fmtBRL(item.surchargeCents)})` : ''}
                        </span>
                        {group.kind === 'choice' && (
                          <button
                            type="button"
                            onClick={() => removeSlot(slot.slotKey)}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: '#dc2626',
                              fontSize: 12,
                              cursor: 'pointer',
                              fontWeight: 600,
                            }}
                          >
                            Remover
                          </button>
                        )}
                      </div>

                      {item.componentKind === 'pizza' && item.pizzaDetail && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span>Divisão:</span>
                            {item.pizzaDetail.size.divisions.map((div) => (
                              <button
                                key={div}
                                type="button"
                                onClick={() =>
                                  setSlotPizzaParts(slot.slotKey, div as 1 | 2 | 3 | 4, item.pizzaDetail?.size.flavors[0]?.id)
                                }
                                style={{
                                  padding: '3px 8px',
                                  borderRadius: 6,
                                  border: '1px solid rgba(128,128,128,0.35)',
                                  background: (slot.pizzaParts ?? 1) === div ? 'rgba(37,99,235,0.18)' : 'transparent',
                                  color: 'inherit',
                                  cursor: 'pointer',
                                }}
                              >
                                {div === 1 ? 'Inteira' : `${div} sabores`}
                              </button>
                            ))}
                          </div>
                          {Array.from({ length: slot.pizzaParts ?? 1 }).map((_, partIdx) => (
                            <select
                              key={partIdx}
                              aria-label={`Sabor ${partIdx + 1}`}
                              value={(slot.pizzaFlavorIds ?? [])[partIdx] ?? ''}
                              onChange={(e) => setSlotPizzaFlavorAt(slot.slotKey, partIdx, e.target.value)}
                              style={{
                                height: 34,
                                borderRadius: 8,
                                border: '1px solid rgba(128,128,128,0.35)',
                                background: 'transparent',
                                color: 'inherit',
                                padding: '0 8px',
                              }}
                            >
                              {item.pizzaDetail!.size.flavors.map((fl) => (
                                <option key={fl.id} value={fl.id}>
                                  Parte {partIdx + 1}: {fl.name} ({fmtBRL(fl.priceCents)})
                                </option>
                              ))}
                            </select>
                          ))}
                        </div>
                      )}

                      {modGroups.map((mg) => {
                        const mgCount = mg.options.reduce((sum, opt) => sum + (slot.selected[opt.id] ?? 0), 0);
                        return (
                        <div key={mg.id} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                          <strong>
                            {mg.name} · {mgCount} de até {mg.max}
                            {mg.free > 0 ? ` (${mg.free} grátis)` : ''}
                            {mg.min > 0 ? ` · mín. ${mg.min}` : ''}
                          </strong>
                          {mg.options.map((opt) => {
                            const q = slot.selected[opt.id] ?? 0;
                            return (
                              <div key={opt.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span>
                                  {opt.name}
                                  {!item.modifiersIncluded && opt.priceCents > 0 ? ` (+${fmtBRL(opt.priceCents)})` : ''}
                                </span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <button
                                    type="button"
                                    onClick={() => changeSlotMod(slot.slotKey, mg, opt.id, -1)}
                                    style={{ width: 24, height: 24, borderRadius: 6, border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', color: 'inherit' }}
                                  >
                                    -
                                  </button>
                                  <span>{q}</span>
                                  <button
                                    type="button"
                                    onClick={() => changeSlotMod(slot.slotKey, mg, opt.id, 1)}
                                    style={{ width: 24, height: 24, borderRadius: 6, border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', color: 'inherit' }}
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
                    </div>
                  );
                })}
              </div>
            );
          })}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>Qtd:</span>
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                style={{ width: 30, height: 30, borderRadius: 8, border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', color: 'inherit' }}
              >
                -
              </button>
              <strong>{quantity}</strong>
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.min(50, q + 1))}
                style={{ width: 30, height: 30, borderRadius: 8, border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', color: 'inherit' }}
              >
                +
              </button>
            </div>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Observação do combo (opcional)"
              maxLength={500}
              style={{
                flex: 1,
                minWidth: 180,
                height: 34,
                borderRadius: 8,
                border: '1px solid rgba(128,128,128,0.35)',
                background: 'transparent',
                color: 'inherit',
                padding: '0 10px',
                fontSize: 13,
              }}
            />
          </div>

          {quoteError && (
            <div style={{ fontSize: 12.5, color: '#dc2626', padding: '8px 10px', borderRadius: 8, background: 'rgba(220,38,38,0.1)' }}>
              {quoteError}
            </div>
          )}
        </div>

        <footer
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            padding: '12px 16px',
            borderTop: '1px solid rgba(128,128,128,0.25)',
          }}
        >
          <div style={{ fontSize: 13 }}>
            {quoting ? (
              <span>Calculando...</span>
            ) : readyQuote ? (
              <strong>Total: {fmtBRL(readyQuote.unitTotalCents * quantity)}</strong>
            ) : (
              <span>A partir de {fmtBRL(detail.minPriceCents)}</span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '8px 14px',
                borderRadius: 10,
                border: '1px solid rgba(128,128,128,0.35)',
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                fontSize: 13,
              }}
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={!canConfirm}
              onClick={() => {
                if (!readyQuote) return;
                onConfirm(picksPayload, readyQuote, quantity, notes, summaryLines);
              }}
              style={{
                padding: '8px 16px',
                borderRadius: 10,
                border: 'none',
                background: canConfirm ? '#2563eb' : 'rgba(128,128,128,0.35)',
                color: '#fff',
                cursor: canConfirm ? 'pointer' : 'not-allowed',
                fontWeight: 600,
                fontSize: 13,
              }}
            >
              {isEditing ? 'Confirmar combo' : 'Adicionar combo'}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
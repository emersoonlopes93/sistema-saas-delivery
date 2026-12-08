'use client';
import * as React from 'react';

export interface PizzaConfiguratorFlavor {
  id: string;
  name: string;
  description?: string | null;
  priceCents: number;
}

export interface PizzaConfiguratorModifierOption {
  id: string;
  name: string;
  description?: string | null;
  priceCents: number;
  max: number | null;
}

export interface PizzaConfiguratorModifierGroup {
  id: string;
  name: string;
  description?: string | null;
  min: number;
  max: number;
  free: number;
  maxPerOption: number;
  options: PizzaConfiguratorModifierOption[];
}

export interface PizzaConfiguratorSize {
  id: string;
  variantId: string;
  name: string;
  description?: string | null;
  diameterCm?: number | null;
  slices?: number | null;
  minPriceCents?: number;
  priceFrom?: boolean;
  divisions: number[];
  flavors: PizzaConfiguratorFlavor[];
  modifierGroups: PizzaConfiguratorModifierGroup[];
}

export interface PizzaConfiguratorDetail {
  id: string;
  name: string;
  description: string | null;
  version: number;
  imageUrl?: string | null;
  pricingPolicy?: 'highest' | 'proportional';
  sizes: PizzaConfiguratorSize[];
}

export interface PizzaConfiguration {
  pizzaVersion: number;
  sizeId: string;
  parts: 1 | 2 | 3 | 4;
  flavorIds: string[];
  selections: Array<{ optionId: string; quantity: number }>;
}

const WEDGE_FILLS = ['#d95d39', '#e09f3e', '#5b8e7d', '#8c5e58'];
const WEDGE_STROKES = ['#9e3a1c', '#a46f1a', '#355c4f', '#5d3b37'];

const DIVISION_META: Record<1 | 2 | 3 | 4, { title: string; subtitle: string }> = {
  1: { title: 'Inteira', subtitle: '1 sabor' },
  2: { title: 'Meio a meio', subtitle: 'Até 2 sabores' },
  3: { title: '3 partes', subtitle: '1/3 cada parte' },
  4: { title: '4 partes', subtitle: '1/4 cada parte' },
};

function formatMoneyBRL(cents: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
}

function formatPartLabel(count: number, parts: 1 | 2 | 3 | 4): string {
  if (count === parts) return 'Inteira';
  if (parts === 4 && count === 2) return '1/2';
  return `${count}/${parts}`;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeWedgePath(cx: number, cy: number, r: number, startAngle: number, endAngle: number): string {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArcFlag = endAngle - startAngle <= 180 ? '0' : '1';
  return `M ${cx} ${cy} L ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)} Z`;
}

function DivisionGlyph({ division, active }: { division: 1 | 2 | 3 | 4; active: boolean }) {
  const stroke = active ? 'currentColor' : 'var(--pz-muted)';
  return (
    <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true" style={{ flexShrink: 0 }}>
      <circle
        cx="16"
        cy="16"
        r="13"
        fill={active ? 'var(--pz-accent-soft)' : 'transparent'}
        stroke={stroke}
        strokeWidth="2"
      />
      <circle cx="16" cy="16" r="10.2" fill="none" stroke={stroke} strokeOpacity="0.45" strokeWidth="1" />
      {division === 2 && <line x1="16" y1="3" x2="16" y2="29" stroke={stroke} strokeWidth="1.8" />}
      {division === 3 && (
        <>
          <line x1="16" y1="16" x2="16" y2="3" stroke={stroke} strokeWidth="1.8" />
          <line x1="16" y1="16" x2="27.25" y2="22.5" stroke={stroke} strokeWidth="1.8" />
          <line x1="16" y1="16" x2="4.75" y2="22.5" stroke={stroke} strokeWidth="1.8" />
        </>
      )}
      {division === 4 && (
        <>
          <line x1="16" y1="3" x2="16" y2="29" stroke={stroke} strokeWidth="1.8" />
          <line x1="3" y1="16" x2="29" y2="16" stroke={stroke} strokeWidth="1.8" />
        </>
      )}
    </svg>
  );
}

function PizzaCompositionSvg({
  parts,
  slots,
  compact,
}: {
  parts: 1 | 2 | 3 | 4;
  slots: Array<{ flavorId: string; name: string | null; colorIndex: number }>;
  compact: boolean;
}) {
  const dim = compact ? 68 : 84;
  const cx = 44;
  const cy = 44;
  const outerR = 40;
  const innerR = 34;

  return (
    <svg
      width={dim}
      height={dim}
      viewBox="0 0 88 88"
      role="img"
      aria-label={`Ilustração da pizza dividida em ${parts} ${parts === 1 ? 'parte' : 'partes'}`}
      style={{ flexShrink: 0 }}
    >
      <circle cx={cx} cy={cy} r={outerR} fill="#d49b57" stroke="#9d6b32" strokeWidth="2" />
      <circle cx={cx} cy={cy} r={innerR} fill="var(--pz-surface-alt)" stroke="#c28845" strokeWidth="1.2" />
      {parts === 1 ? (
        slots[0]?.name ? (
          <>
            <circle
              cx={cx}
              cy={cy}
              r={innerR - 1}
              fill={WEDGE_FILLS[0]}
              fillOpacity="0.88"
              stroke={WEDGE_STROKES[0]}
              strokeWidth="1.4"
            />
            <circle cx="33" cy="34" r="3" fill="#fff" fillOpacity="0.35" />
            <circle cx="54" cy="36" r="2.6" fill="#fff" fillOpacity="0.35" />
            <circle cx="43" cy="54" r="3" fill="#fff" fillOpacity="0.35" />
            <text
              x={cx}
              y={cy + 4}
              textAnchor="middle"
              fontSize="12"
              fontWeight="800"
              fill="#ffffff"
            >
              {slots[0].name.slice(0, 2).toUpperCase()}
            </text>
          </>
        ) : (
          <text x={cx} y={cy + 5} textAnchor="middle" fontSize="16" fontWeight="700" fill="var(--pz-muted)">
            ?
          </text>
        )
      ) : (
        Array.from({ length: parts }, (_, idx) => {
          const step = 360 / parts;
          const startAngle = idx * step;
          const endAngle = (idx + 1) * step;
          const midAngle = startAngle + step / 2;
          const labelPos = polarToCartesian(cx, cy, innerR * 0.56, midAngle);
          const slot = slots[idx];
          const filled = Boolean(slot?.name);
          const fill = filled ? WEDGE_FILLS[slot!.colorIndex % WEDGE_FILLS.length] : 'transparent';
          const stroke = filled ? WEDGE_STROKES[slot!.colorIndex % WEDGE_STROKES.length] : 'var(--pz-border)';
          return (
            <g key={idx}>
              <path
                d={describeWedgePath(cx, cy, innerR - 1, startAngle, endAngle)}
                fill={fill}
                fillOpacity={filled ? '0.88' : '1'}
                stroke={stroke}
                strokeWidth="1.5"
                strokeDasharray={filled ? undefined : '3 2'}
              />
              <text
                x={labelPos.x.toFixed(1)}
                y={(labelPos.y + 3.5).toFixed(1)}
                textAnchor="middle"
                fontSize="10"
                fontWeight="800"
                fill={filled ? '#ffffff' : 'var(--pz-muted)'}
              >
                {filled ? slot!.name!.slice(0, 2).toUpperCase() : idx + 1}
              </text>
            </g>
          );
        })
      )}
    </svg>
  );
}

export const PIZZA_CONFIGURATOR_STYLES = `
.pz-dialog {
  --pz-card: hsl(var(--card, 0 0% 100%));
  --pz-surface-alt: hsl(var(--muted, 210 40% 96.1%));
  --pz-text: hsl(var(--foreground, 222.2 84% 4.9%));
  --pz-muted: hsl(var(--muted-foreground, 215.4 16.3% 46.9%));
  --pz-border: hsl(var(--border, 214.3 31.8% 91.4%));
  --pz-accent: hsl(var(--primary, 24.6 95% 53.1%));
  --pz-accent-soft: color-mix(in srgb, var(--pz-accent) 13%, var(--pz-card));
  --pz-danger: #dc2626;
  --pz-danger-bg: color-mix(in srgb, #dc2626 11%, var(--pz-card));
  --pz-ok: #15803d;
  --pz-ok-bg: color-mix(in srgb, #16a34a 12%, var(--pz-card));
  border: 1px solid var(--pz-border);
  border-radius: 20px;
  padding: 0;
  width: min(720px, calc(100% - 24px));
  max-width: 720px;
  max-height: 92dvh;
  overflow: hidden;
  background: var(--pz-card);
  color: var(--pz-text);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.28);
}
.pz-dialog[open] {
  display: flex;
  flex-direction: column;
}
.pz-dialog::backdrop {
  background: rgba(0, 0, 0, 0.58);
  backdrop-filter: blur(2px);
}
@media (max-width: 639px) {
  .pz-dialog {
    width: 100%;
    max-width: 100%;
    max-height: 95dvh;
    margin: auto 0 0 0;
    border-radius: 20px 20px 0 0;
    border-bottom: 0;
  }
}
.pz-dialog-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--pz-border);
  background: var(--pz-card);
  flex-shrink: 0;
}
.pz-dialog-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--pz-accent);
}
.pz-dialog-title {
  margin: 3px 0 0;
  font-size: clamp(18px, 2.6vw, 22px);
  font-weight: 800;
  line-height: 1.2;
}
.pz-close-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 1px solid var(--pz-border);
  background: var(--pz-surface-alt);
  color: var(--pz-text);
  display: grid;
  place-items: center;
  font-size: 18px;
  line-height: 1;
  flex-shrink: 0;
  cursor: pointer;
}
.pz-close-btn:hover {
  border-color: var(--pz-accent);
}
.pz-root {
  --pz-card: hsl(var(--card, 0 0% 100%));
  --pz-surface-alt: hsl(var(--muted, 210 40% 96.1%));
  --pz-text: hsl(var(--foreground, 222.2 84% 4.9%));
  --pz-muted: hsl(var(--muted-foreground, 215.4 16.3% 46.9%));
  --pz-border: hsl(var(--border, 214.3 31.8% 91.4%));
  --pz-accent: hsl(var(--primary, 24.6 95% 53.1%));
  --pz-accent-soft: color-mix(in srgb, var(--pz-accent) 13%, var(--pz-card));
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.site .pz-dialog,
.site .pz-root {
  --pz-card: var(--card, #ffffff);
  --pz-surface-alt: var(--surface-alt, #f0ece4);
  --pz-text: var(--text, #171411);
  --pz-muted: var(--muted, #5c5751);
  --pz-border: var(--border, #e3ddd3);
  --pz-accent: var(--accent, #c84b31);
  --pz-accent-soft: color-mix(in srgb, var(--pz-accent) 13%, var(--pz-card));
}
.pz-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 20px 22px;
  display: grid;
  gap: 20px;
}
.pz-root.pz-pos .pz-scroll {
  padding: 14px 16px 18px;
  gap: 15px;
}
@media (max-width: 480px) {
  .pz-dialog-head {
    padding: 14px 16px;
  }
  .pz-scroll {
    padding: 14px 16px 18px;
    gap: 16px;
  }
}
.pz-hero {
  display: flex;
  gap: 14px;
  align-items: center;
}
.pz-hero-img {
  width: 84px;
  height: 84px;
  border-radius: 14px;
  object-fit: cover;
  border: 1px solid var(--pz-border);
  background: var(--pz-surface-alt);
  flex-shrink: 0;
}
.pz-desc {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.48;
  color: var(--pz-muted);
}
.pz-replace-banner {
  margin: 0;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--pz-accent);
  background: var(--pz-accent-soft);
  font-size: 12.5px;
  font-weight: 600;
}
.pz-section {
  display: grid;
  gap: 10px;
}
.pz-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.pz-section-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 800;
  letter-spacing: -0.01em;
}
.pz-section-sub {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--pz-muted);
}
.pz-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  border: 1px solid var(--pz-border);
  background: var(--pz-surface-alt);
  color: var(--pz-muted);
}
.pz-pill.req {
  border-color: var(--pz-accent);
  background: var(--pz-accent-soft);
  color: var(--pz-accent);
}
.pz-pill.ok {
  border-color: color-mix(in srgb, #16a34a 45%, var(--pz-border));
  background: var(--pz-ok-bg, rgba(22, 163, 74, 0.12));
  color: var(--pz-ok, #15803d);
}
.pz-size-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}
.pz-card-choice {
  text-align: left;
  border: 1.5px solid var(--pz-border);
  border-radius: 14px;
  background: var(--pz-card);
  color: var(--pz-text);
  padding: 12px 13px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}
.pz-card-choice:hover {
  border-color: var(--pz-accent);
}
.pz-card-choice[aria-checked="true"] {
  border-color: var(--pz-accent);
  background: var(--pz-accent-soft);
  box-shadow: inset 0 0 0 1px var(--pz-accent);
}
.pz-size-name {
  font-size: 14.5px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.pz-size-meta {
  font-size: 12px;
  color: var(--pz-muted);
}
.pz-size-price {
  margin-top: auto;
  padding-top: 3px;
  font-size: 13px;
  font-weight: 700;
  color: var(--pz-accent);
}
.pz-div-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(132px, 1fr));
  gap: 8px;
}
@media (max-width: 420px) {
  .pz-size-grid,
  .pz-div-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.pz-div-card {
  border: 1.5px solid var(--pz-border);
  border-radius: 13px;
  background: var(--pz-card);
  color: var(--pz-text);
  padding: 10px 11px;
  display: flex;
  align-items: center;
  gap: 10px;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}
.pz-div-card:hover {
  border-color: var(--pz-accent);
}
.pz-div-card[aria-checked="true"] {
  border-color: var(--pz-accent);
  background: var(--pz-accent-soft);
  color: var(--pz-accent);
  box-shadow: inset 0 0 0 1px var(--pz-accent);
}
.pz-div-card strong {
  display: block;
  font-size: 13px;
  font-weight: 800;
  color: var(--pz-text);
}
.pz-div-card small {
  display: block;
  font-size: 11px;
  color: var(--pz-muted);
}
.pz-summary-box {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 14px;
  border-radius: 15px;
  border: 1px solid var(--pz-border);
  background: var(--pz-surface-alt);
}
.pz-summary-copy {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 6px;
}
.pz-summary-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.pz-summary-status {
  font-size: 13px;
  font-weight: 800;
}
.pz-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.pz-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: 999px;
  background: var(--pz-card);
  border: 1px solid var(--pz-border);
  font-size: 12px;
  font-weight: 700;
  max-width: 100%;
}
.pz-chip-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}
.pz-chip-rm {
  border: 0;
  background: transparent;
  color: var(--pz-muted);
  padding: 0 2px;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.pz-chip-rm:hover {
  color: var(--pz-danger, #dc2626);
}
.pz-policy-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--pz-muted);
}
.pz-flavor-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.pz-search-wrap {
  position: relative;
  flex: 1 1 220px;
  min-width: 0;
}
.pz-search-input {
  width: 100%;
  border: 1px solid var(--pz-border);
  border-radius: 11px;
  background: var(--pz-card);
  color: var(--pz-text);
  padding: 9px 32px 9px 12px;
  font-size: 13.5px;
}
.pz-search-clear {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  border: 0;
  background: transparent;
  color: var(--pz-muted);
  font-size: 15px;
  cursor: pointer;
  padding: 2px 5px;
}
.pz-filter-pills {
  display: flex;
  gap: 6px;
  align-items: center;
}
.pz-filter-btn {
  border: 1px solid var(--pz-border);
  border-radius: 999px;
  background: var(--pz-card);
  color: var(--pz-text);
  padding: 6px 11px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}
.pz-filter-btn.active {
  background: var(--pz-accent);
  border-color: var(--pz-accent);
  color: #ffffff;
}
.pz-flavor-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 600px) {
  .pz-flavor-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.pz-flavor-card {
  border: 1.5px solid var(--pz-border);
  border-radius: 14px;
  background: var(--pz-card);
  padding: 12px 13px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 10px;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}
.pz-flavor-card.selected {
  border-color: var(--pz-accent);
  background: var(--pz-accent-soft);
}
.pz-flavor-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.pz-flavor-name {
  font-size: 14px;
  font-weight: 800;
  line-height: 1.3;
}
.pz-flavor-badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--pz-accent);
  color: #ffffff;
  font-size: 11px;
  font-weight: 800;
  white-space: nowrap;
  flex-shrink: 0;
}
.pz-flavor-desc {
  margin: 4px 0 0;
  font-size: 12.5px;
  line-height: 1.42;
  color: var(--pz-muted);
}
.pz-flavor-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
}
.pz-flavor-price {
  display: flex;
  flex-direction: column;
}
.pz-flavor-price strong {
  font-size: 13.5px;
  font-weight: 800;
  color: var(--pz-text);
}
.pz-flavor-price small {
  font-size: 11px;
  color: var(--pz-muted);
}
.pz-action-btn {
  border: 1px solid var(--pz-accent);
  border-radius: 10px;
  background: var(--pz-card);
  color: var(--pz-accent);
  font-size: 12.5px;
  font-weight: 700;
  padding: 6px 11px;
  cursor: pointer;
  white-space: nowrap;
}
.pz-action-btn.primary {
  background: var(--pz-accent);
  color: #ffffff;
}
.pz-action-btn.subtle {
  border-color: var(--pz-border);
  color: var(--pz-text);
  background: var(--pz-surface-alt);
}
.pz-action-btn.subtle:hover {
  border-color: var(--pz-accent);
  color: var(--pz-accent);
}
.pz-stepper {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: var(--pz-card);
  border: 1px solid var(--pz-border);
  border-radius: 10px;
  padding: 2px;
}
.pz-step-btn {
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 8px;
  background: var(--pz-surface-alt);
  color: var(--pz-text);
  font-size: 16px;
  font-weight: 700;
  display: grid;
  place-items: center;
  cursor: pointer;
}
.pz-step-btn:hover:not(:disabled) {
  background: var(--pz-accent);
  color: #ffffff;
}
.pz-step-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}
.pz-step-val {
  min-width: 24px;
  text-align: center;
  font-size: 13px;
  font-weight: 800;
}
.pz-mod-list {
  display: grid;
  gap: 7px;
}
.pz-mod-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1.5px solid var(--pz-border);
  border-radius: 12px;
  background: var(--pz-card);
  color: var(--pz-text);
  text-align: left;
  width: 100%;
}
button.pz-mod-row {
  cursor: pointer;
}
button.pz-mod-row:hover:not(:disabled) {
  border-color: var(--pz-accent);
}
button.pz-mod-row:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.pz-mod-row.selected {
  border-color: var(--pz-accent);
  background: var(--pz-accent-soft);
}
.pz-mod-check {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2px solid var(--pz-muted);
  display: grid;
  place-items: center;
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 900;
}
.pz-mod-check.box {
  border-radius: 5px;
}
.pz-mod-row.selected .pz-mod-check {
  border-color: var(--pz-accent);
  background: var(--pz-accent);
  color: #ffffff;
}
.pz-notes {
  width: 100%;
  min-height: 68px;
  resize: vertical;
  border: 1px solid var(--pz-border);
  border-radius: 12px;
  background: var(--pz-card);
  color: var(--pz-text);
  padding: 10px 12px;
  font-size: 13.5px;
}
.pz-alert {
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid #ef4444;
  background: var(--pz-danger-bg, rgba(220, 38, 38, 0.1));
  color: var(--pz-danger, #dc2626);
  font-size: 12.5px;
  font-weight: 600;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pz-footer {
  border-top: 1px solid var(--pz-border);
  background: var(--pz-card);
  padding: 12px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}
@media (max-width: 480px) {
  .pz-footer {
    padding: 10px 14px;
    gap: 8px;
  }
}
.pz-qty-input {
  width: 38px;
  border: 0;
  background: transparent;
  color: var(--pz-text);
  text-align: center;
  font-size: 14px;
  font-weight: 800;
  padding: 0;
  -moz-appearance: textfield;
}
.pz-qty-input::-webkit-outer-spin-button,
.pz-qty-input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.pz-submit-btn {
  flex: 1;
  min-height: 44px;
  border: 0;
  border-radius: 12px;
  background: var(--pz-accent);
  color: #ffffff;
  font-size: 14px;
  font-weight: 800;
  padding: 10px 16px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.pz-submit-btn.guide {
  background: var(--pz-surface-alt);
  color: var(--pz-text);
  border: 1px solid var(--pz-border);
}
.pz-submit-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
`;

export function PizzaConfigurator<Q extends { unitTotalCents: number }>({
  detail,
  initial,
  initialQuantity = 1,
  initialNotes = '',
  isEditing,
  mode = 'storefront',
  replaceNotice = null,
  quote,
  onConfirm,
}: {
  detail: PizzaConfiguratorDetail;
  initial?: PizzaConfiguration;
  initialQuantity?: number;
  initialNotes?: string;
  isEditing?: boolean;
  mode?: 'storefront' | 'pos';
  replaceNotice?: string | null;
  quote: (selection: PizzaConfiguration) => Promise<Q>;
  onConfirm: (selection: PizzaConfiguration, quote: Q, quantity: number, notes: string) => void;
}) {
  const editingCartItem = isEditing ?? Boolean(initial);
  const initialSize = detail.sizes.find((s) => s.id === initial?.sizeId) ?? detail.sizes[0];
  const [sizeId, setSizeId] = React.useState(initial?.sizeId ?? initialSize?.id ?? '');
  const [parts, setParts] = React.useState<1 | 2 | 3 | 4>(() => {
    if (initial?.parts && (initialSize?.divisions.includes(initial.parts) ?? true)) {
      return initial.parts;
    }
    return ((initialSize?.divisions[0] ?? 1) as 1 | 2 | 3 | 4);
  });
  const [flavorIds, setFlavorIds] = React.useState<string[]>(() =>
    (initial?.flavorIds ?? []).filter(Boolean),
  );
  const [selections, setSelections] = React.useState<Array<{ optionId: string; quantity: number }>>(
    () => (initial?.selections ?? []).filter((s) => s.quantity > 0),
  );
  const [notes, setNotes] = React.useState(initialNotes);
  const [quantity, setQuantity] = React.useState(initialQuantity);
  const [flavorQuery, setFlavorQuery] = React.useState('');
  const [onlyChosenFlavors, setOnlyChosenFlavors] = React.useState(false);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [priced, setPriced] = React.useState<{ key: string; value: Q } | null>(null);

  const flavorsSectionRef = React.useRef<HTMLElement>(null);
  const size = detail.sizes.find((s) => s.id === sizeId);
  const flavorMap = React.useMemo(
    () => new Map((size?.flavors ?? []).map((f) => [f.id, f])),
    [size],
  );

  const unavailableFlavorIds = React.useMemo(
    () => flavorIds.filter((id) => Boolean(id) && !flavorMap.has(id)),
    [flavorIds, flavorMap],
  );

  const validOptionIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const group of size?.modifierGroups ?? []) {
      for (const opt of group.options) set.add(opt.id);
    }
    return set;
  }, [size]);

  const unavailableOptionIds = React.useMemo(
    () => selections.filter((s) => s.quantity > 0 && !validOptionIds.has(s.optionId)),
    [selections, validOptionIds],
  );

  const pendingRequiredGroup = React.useMemo(() => {
    for (const group of size?.modifierGroups ?? []) {
      if (group.min <= 0) continue;
      const sum = group.options.reduce((acc, opt) => {
        const found = selections.find((s) => s.optionId === opt.id);
        return acc + (found?.quantity ?? 0);
      }, 0);
      if (sum < group.min) return group;
    }
    return null;
  }, [size, selections]);

  const filledCount = flavorIds.length;
  const remainingParts = Math.max(0, parts - filledCount);
  const hasUnavailableSelection =
    !size || unavailableFlavorIds.length > 0 || unavailableOptionIds.length > 0;
  const readyForQuote =
    Boolean(size) &&
    !hasUnavailableSelection &&
    filledCount === parts &&
    !pendingRequiredGroup;

  const selection: PizzaConfiguration = React.useMemo(
    () => ({
      pizzaVersion: detail.version,
      sizeId,
      parts,
      flavorIds,
      selections: selections.filter((s) => s.quantity > 0),
    }),
    [detail.version, sizeId, parts, flavorIds, selections],
  );
  const key = JSON.stringify(selection);

  React.useEffect(() => {
    setPriced(null);
    setError('');
    setBusy(false);
    if (!readyForQuote) return;
    let active = true;
    const timer = setTimeout(() => {
      setBusy(true);
      void quote(JSON.parse(key) as PizzaConfiguration)
        .then((value) => {
          if (active) setPriced({ key, value });
        })
        .catch((err: unknown) => {
          if (active) {
            setError(err instanceof Error ? err.message : 'Não foi possível calcular a pizza.');
          }
        })
        .finally(() => {
          if (active) setBusy(false);
        });
    }, mode === 'pos' ? 90 : 170);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, readyForQuote, quote, mode]);

  function handleSelectSize(nextSize: PizzaConfiguratorSize) {
    if (nextSize.id === sizeId) return;
    const nextParts = (nextSize.divisions.includes(parts)
      ? parts
      : (nextSize.divisions[0] ?? 1)) as 1 | 2 | 3 | 4;
    const allowedFlavors = new Set(nextSize.flavors.map((f) => f.id));
    const preservedFlavors = flavorIds.filter((id) => allowedFlavors.has(id)).slice(0, nextParts);
    const allowedOptions = new Set(
      nextSize.modifierGroups.flatMap((g) => g.options.map((o) => o.id)),
    );
    const preservedSelections = selections.filter((s) => allowedOptions.has(s.optionId));

    setSizeId(nextSize.id);
    setParts(nextParts);
    setFlavorIds(preservedFlavors);
    setSelections(preservedSelections);
    setPriced(null);
    setError('');
  }

  function handleSelectDivision(nextParts: 1 | 2 | 3 | 4) {
    if (nextParts === parts) return;
    setParts(nextParts);
    setFlavorIds((current) => current.filter((id) => flavorMap.has(id)).slice(0, nextParts));
    setPriced(null);
    setError('');
  }

  function addFlavorPart(flavorId: string) {
    setFlavorIds((current) => {
      const clean = current.filter((id) => flavorMap.has(id));
      if (parts === 1) return [flavorId];
      if (clean.length >= parts) return clean;
      return [...clean, flavorId];
    });
    setPriced(null);
  }

  function removeFlavorPart(flavorId: string) {
    setFlavorIds((current) => {
      const idx = current.lastIndexOf(flavorId);
      if (idx === -1) return current;
      const next = [...current];
      next.splice(idx, 1);
      return next;
    });
    setPriced(null);
  }

  function replaceLastFlavorWith(flavorId: string) {
    setFlavorIds((current) => {
      const clean = current.filter((id) => flavorMap.has(id));
      if (parts === 1 || clean.length === 0) return [flavorId];
      const next = clean.slice(0, parts);
      if (next.length < parts) return [...next, flavorId];
      next[next.length - 1] = flavorId;
      return next;
    });
    setPriced(null);
  }

  function clearUnavailableSelections() {
    setFlavorIds((current) => current.filter((id) => flavorMap.has(id)).slice(0, parts));
    setSelections((current) => current.filter((s) => validOptionIds.has(s.optionId)));
    setError('');
    setPriced(null);
  }

  function setOptionQuantity(group: PizzaConfiguratorModifierGroup, optionId: string, nextQty: number) {
    const option = group.options.find((o) => o.id === optionId);
    if (!option) return;
    const maxForOption = Math.min(group.maxPerOption, option.max ?? group.maxPerOption);
    const clamped = Math.max(0, Math.min(maxForOption, nextQty));

    setSelections((current) => {
      if (group.max === 1) {
        const groupOptionIds = new Set(group.options.map((o) => o.id));
        const others = current.filter((s) => !groupOptionIds.has(s.optionId));
        return clamped > 0 ? [...others, { optionId, quantity: 1 }] : others;
      }
      const otherInGroupSum = group.options
        .filter((o) => o.id !== optionId)
        .reduce((acc, o) => acc + (current.find((s) => s.optionId === o.id)?.quantity ?? 0), 0);
      const allowedQty = Math.min(clamped, Math.max(0, group.max - otherInGroupSum));
      const others = current.filter((s) => s.optionId !== optionId);
      return allowedQty > 0 ? [...others, { optionId, quantity: allowedQty }] : others;
    });
    setPriced(null);
  }

  const flavorCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const id of flavorIds) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [flavorIds]);

  const distinctFlavorOrder = React.useMemo(() => {
    const order: string[] = [];
    for (const id of flavorIds) {
      if (!order.includes(id)) order.push(id);
    }
    return order;
  }, [flavorIds]);

  const compositionChips = React.useMemo(() => {
    return distinctFlavorOrder.map((id, index) => {
      const count = flavorCounts.get(id) ?? 0;
      const flavor = flavorMap.get(id);
      return {
        id,
        count,
        name: flavor?.name ?? 'Sabor indisponível',
        available: Boolean(flavor),
        fractionLabel: formatPartLabel(count, parts),
        colorIndex: index,
      };
    });
  }, [distinctFlavorOrder, flavorCounts, flavorMap, parts]);

  const svgSlots = React.useMemo(() => {
    return Array.from({ length: parts }, (_, idx) => {
      const id = flavorIds[idx] ?? '';
      const flavor = id ? flavorMap.get(id) : undefined;
      const colorIndex = Math.max(0, distinctFlavorOrder.indexOf(id));
      return {
        flavorId: id,
        name: flavor?.name ?? null,
        colorIndex,
      };
    });
  }, [parts, flavorIds, flavorMap, distinctFlavorOrder]);

  const normalizedQuery = flavorQuery.trim().toLowerCase();
  const filteredFlavors = React.useMemo(() => {
    const all = size?.flavors ?? [];
    return all.filter((f) => {
      const count = flavorCounts.get(f.id) ?? 0;
      if (onlyChosenFlavors && count === 0) return false;
      if (normalizedQuery) {
        const hay = `${f.name} ${f.description ?? ''}`.toLowerCase();
        if (!hay.includes(normalizedQuery)) return false;
      }
      return true;
    });
  }, [size, flavorCounts, onlyChosenFlavors, normalizedQuery]);

  const pricingPolicy = detail.pricingPolicy ?? 'highest';
  const policyLabel =
    pricingPolicy === 'proportional'
      ? 'Cobrança proporcional às frações escolhidas'
      : 'Cobrança pelo maior valor entre os sabores escolhidos';

  function computeSizeDisplayPrice(s: PizzaConfiguratorSize): { cents: number | null; from: boolean } {
    if (typeof s.minPriceCents === 'number' && s.minPriceCents > 0) {
      return { cents: s.minPriceCents, from: Boolean(s.priceFrom) };
    }
    if (!s.flavors.length) return { cents: null, from: false };
    const prices = s.flavors.map((f) => f.priceCents);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    return { cents: min, from: max > min };
  }

  function handleGuideClick() {
    if (remainingParts > 0 || hasUnavailableSelection) {
      flavorsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (pendingRequiredGroup) {
      document
        .getElementById(`pizza-mod-group-${pendingRequiredGroup.id}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  const canConfirm = readyForQuote && !busy && priced?.key === key;
  const actionVerb = editingCartItem ? 'Atualizar pizza' : 'Adicionar';

  let ctaLabel = 'Complete a pizza';
  if (hasUnavailableSelection) {
    ctaLabel = 'Substitua o item indisponível';
  } else if (remainingParts > 0) {
    ctaLabel =
      parts === 1
        ? 'Escolha o sabor da pizza'
        : `Escolha mais ${remainingParts} ${remainingParts === 1 ? 'parte' : 'partes'}`;
  } else if (pendingRequiredGroup) {
    ctaLabel = `Escolha: ${pendingRequiredGroup.name}`;
  } else if (busy) {
    ctaLabel = 'Calculando…';
  } else if (priced?.key === key) {
    ctaLabel = `${actionVerb} · ${formatMoneyBRL(priced.value.unitTotalCents * quantity)}`;
  }

  return (
    <form
      className={`pizza-configurator pz-root ${mode === 'pos' ? 'pz-pos' : ''}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (canConfirm && priced) {
          onConfirm(selection, priced.value, quantity, notes);
        }
      }}
    >
      <div className="pz-scroll">
        {replaceNotice && (
          <p className="pz-replace-banner" role="status">
            {replaceNotice}
          </p>
        )}

        {(detail.description || (detail.imageUrl && mode !== 'pos')) && (
          <div className="pz-hero">
            {detail.imageUrl && mode !== 'pos' && (
              <img src={detail.imageUrl} alt={detail.name} className="pz-hero-img" />
            )}
            {detail.description && <p className="pz-desc">{detail.description}</p>}
          </div>
        )}

        {/* 1. Tamanho */}
        <section className="pz-section" aria-labelledby="pz-step-size">
          <div className="pz-section-head">
            <div>
              <h3 id="pz-step-size" className="pz-section-title">
                1. Escolha o tamanho
              </h3>
            </div>
            <span className="pz-pill ok">Selecionado: {size?.name ?? '—'}</span>
          </div>
          <div className="pz-size-grid" role="radiogroup" aria-label="Tamanho">
            {detail.sizes.map((s) => {
              const checked = s.id === sizeId;
              const metaParts = [
                s.diameterCm ? `${s.diameterCm} cm` : null,
                s.slices ? `${s.slices} ${s.slices === 1 ? 'fatia' : 'fatias'}` : null,
              ].filter(Boolean);
              const priceInfo = computeSizeDisplayPrice(s);
              return (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  className="pz-card-choice"
                  onClick={() => handleSelectSize(s)}
                >
                  <span className="pz-size-name">
                    <span>{s.name}</span>
                    {checked && <span aria-hidden="true">✓</span>}
                  </span>
                  {metaParts.length > 0 && (
                    <span className="pz-size-meta">{metaParts.join(' · ')}</span>
                  )}
                  {priceInfo.cents !== null && (
                    <span className="pz-size-price">
                      {priceInfo.from ? 'A partir de ' : ''}
                      {formatMoneyBRL(priceInfo.cents)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {/* 2. Divisão */}
        {size && size.divisions.length > 0 && (
          <section className="pz-section" aria-labelledby="pz-step-division">
            <div className="pz-section-head">
              <div>
                <h3 id="pz-step-division" className="pz-section-title">
                  2. Como deseja dividir?
                </h3>
                <p className="pz-section-sub">
                  {size.divisions.length === 1
                    ? 'Este tamanho é montado com 1 sabor.'
                    : 'Você pode combinar sabores diferentes ou repetir o mesmo sabor.'}
                </p>
              </div>
            </div>
            <div className="pz-div-grid" role="radiogroup" aria-label="Divisão">
              {size.divisions.map((d) => {
                const div = d as 1 | 2 | 3 | 4;
                const meta = DIVISION_META[div] ?? { title: `${d} partes`, subtitle: `1/${d} cada` };
                const checked = parts === div;
                return (
                  <button
                    key={div}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    className="pz-div-card"
                    onClick={() => handleSelectDivision(div)}
                  >
                    <DivisionGlyph division={div} active={checked} />
                    <span>
                      <strong>{meta.title}</strong>
                      <small>{meta.subtitle}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Resumo visual da pizza em montagem */}
        <div className="pz-summary-box" aria-live="polite">
          <PizzaCompositionSvg parts={parts} slots={svgSlots} compact={mode === 'pos'} />
          <div className="pz-summary-copy">
            <div className="pz-summary-top">
              <span className="pz-summary-status">
                {remainingParts === 0
                  ? `Pizza completa (${parts}/${parts})`
                  : parts === 1
                    ? 'Escolha 1 sabor para sua pizza'
                    : `Faltam ${remainingParts} de ${parts} partes`}
              </span>
              {flavorIds.length > 0 && (
                <button
                  type="button"
                  className="pz-action-btn subtle"
                  style={{ padding: '3px 8px', fontSize: 11.5 }}
                  onClick={() => {
                    setFlavorIds([]);
                    setOnlyChosenFlavors(false);
                    setPriced(null);
                  }}
                >
                  Limpar sabores
                </button>
              )}
            </div>

            {compositionChips.length > 0 ? (
              <div className="pz-chips">
                {compositionChips.map((chip) => (
                  <span
                    key={chip.id}
                    className="pz-chip"
                    style={
                      !chip.available
                        ? { borderColor: '#ef4444', color: '#dc2626' }
                        : undefined
                    }
                  >
                    <span
                      className="pz-chip-dot"
                      aria-hidden="true"
                      style={{
                        background: chip.available
                          ? WEDGE_FILLS[chip.colorIndex % WEDGE_FILLS.length]
                          : '#ef4444',
                      }}
                    />
                    <span>
                      {chip.fractionLabel} {chip.name}
                    </span>
                    <button
                      type="button"
                      className="pz-chip-rm"
                      aria-label={`Remover 1 parte de ${chip.name} do resumo`}
                      onClick={() => removeFlavorPart(chip.id)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="pz-policy-hint">
                Toque nos sabores abaixo para montar sua pizza.
              </p>
            )}

            {parts > 1 && <p className="pz-policy-hint">{policyLabel}</p>}
          </div>
        </div>

        {hasUnavailableSelection && (
          <div role="alert" className="pz-alert">
            <span>
              Um ou mais sabores ou adicionais escolhidos anteriormente não estão mais disponíveis
              neste tamanho. Remova ou substitua para continuar.
            </span>
            <button
              type="button"
              className="pz-action-btn"
              onClick={clearUnavailableSelections}
            >
              Limpar indisponíveis
            </button>
          </div>
        )}

        {/* 3. Sabores */}
        {size && (
          <section
            ref={flavorsSectionRef}
            className="pz-section"
            aria-labelledby="pz-step-flavors"
          >
            <div className="pz-section-head">
              <div>
                <h3 id="pz-step-flavors" className="pz-section-title">
                  3. Escolha {parts === 1 ? 'o sabor' : 'os sabores'}
                </h3>
                <p className="pz-section-sub">
                  {size.flavors.length}{' '}
                  {size.flavors.length === 1 ? 'sabor disponível' : 'sabores disponíveis'} · preços
                  exibidos para a pizza inteira neste tamanho
                </p>
              </div>
              <span className={`pz-pill ${remainingParts === 0 ? 'ok' : 'req'}`}>
                {filledCount}/{parts} {parts === 1 ? 'sabor' : 'partes'}
              </span>
            </div>

            {(size.flavors.length >= 5 || flavorQuery || onlyChosenFlavors) && (
              <div className="pz-flavor-toolbar">
                <div className="pz-search-wrap">
                  <input
                    type="search"
                    aria-label="Buscar sabor"
                    className="pz-search-input"
                    placeholder="Buscar sabor ou ingrediente..."
                    value={flavorQuery}
                    onChange={(event) => setFlavorQuery(event.target.value)}
                  />
                  {flavorQuery && (
                    <button
                      type="button"
                      className="pz-search-clear"
                      aria-label="Limpar busca de sabor"
                      onClick={() => setFlavorQuery('')}
                    >
                      ×
                    </button>
                  )}
                </div>
                {distinctFlavorOrder.length > 0 && (
                  <div className="pz-filter-pills">
                    <button
                      type="button"
                      className={`pz-filter-btn ${!onlyChosenFlavors ? 'active' : ''}`}
                      onClick={() => setOnlyChosenFlavors(false)}
                    >
                      Todos ({size.flavors.length})
                    </button>
                    <button
                      type="button"
                      className={`pz-filter-btn ${onlyChosenFlavors ? 'active' : ''}`}
                      onClick={() => setOnlyChosenFlavors(true)}
                    >
                      Escolhidos ({distinctFlavorOrder.length})
                    </button>
                  </div>
                )}
              </div>
            )}

            {filteredFlavors.length === 0 ? (
              <div
                style={{
                  padding: '16px',
                  borderRadius: 12,
                  border: '1px dashed var(--pz-border)',
                  textAlign: 'center',
                  fontSize: 13,
                  color: 'var(--pz-muted)',
                }}
              >
                Nenhum sabor encontrado para &ldquo;{flavorQuery}&rdquo;.{' '}
                <button
                  type="button"
                  className="pz-action-btn subtle"
                  style={{ marginLeft: 6 }}
                  onClick={() => {
                    setFlavorQuery('');
                    setOnlyChosenFlavors(false);
                  }}
                >
                  Mostrar todos
                </button>
              </div>
            ) : (
              <div className="pz-flavor-grid">
                {filteredFlavors.map((flavor) => {
                  const count = flavorCounts.get(flavor.id) ?? 0;
                  const selected = count > 0;
                  const proportionalPartCents =
                    parts > 1 && pricingPolicy === 'proportional'
                      ? Math.round(flavor.priceCents / parts)
                      : null;

                  return (
                    <div
                      key={flavor.id}
                      className={`pz-flavor-card ${selected ? 'selected' : ''}`}
                      data-testid={`pizza-flavor-card-${flavor.id}`}
                    >
                      <div>
                        <div className="pz-flavor-top">
                          <strong className="pz-flavor-name">{flavor.name}</strong>
                          {selected && (
                            <span className="pz-flavor-badge">
                              {formatPartLabel(count, parts)}
                            </span>
                          )}
                        </div>
                        {flavor.description && (
                          <p className="pz-flavor-desc">{flavor.description}</p>
                        )}
                      </div>

                      <div className="pz-flavor-bottom">
                        <div className="pz-flavor-price">
                          <strong>{formatMoneyBRL(flavor.priceCents)}</strong>
                          <small>
                            {proportionalPartCents !== null
                              ? `pizza inteira · 1/${parts} ${formatMoneyBRL(proportionalPartCents)}`
                              : 'pizza inteira'}
                          </small>
                        </div>

                        {parts === 1 ? (
                          <button
                            type="button"
                            className={`pz-action-btn ${selected ? 'primary' : ''}`}
                            aria-label={`Escolher sabor ${flavor.name}`}
                            aria-pressed={selected}
                            onClick={() => addFlavorPart(flavor.id)}
                          >
                            {selected ? 'Selecionado ✓' : 'Escolher'}
                          </button>
                        ) : selected ? (
                          <div className="pz-stepper">
                            <button
                              type="button"
                              className="pz-step-btn"
                              aria-label={`Remover parte de ${flavor.name}`}
                              onClick={() => removeFlavorPart(flavor.id)}
                            >
                              −
                            </button>
                            <span className="pz-step-val" aria-label={`Partes de ${flavor.name}`}>
                              {count}
                            </span>
                            <button
                              type="button"
                              className="pz-step-btn"
                              aria-label={`Adicionar parte de ${flavor.name}`}
                              disabled={remainingParts === 0}
                              onClick={() => addFlavorPart(flavor.id)}
                            >
                              +
                            </button>
                          </div>
                        ) : remainingParts > 0 ? (
                          <button
                            type="button"
                            className="pz-action-btn"
                            aria-label={`Adicionar parte de ${flavor.name}`}
                            onClick={() => addFlavorPart(flavor.id)}
                          >
                            + 1/{parts}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="pz-action-btn subtle"
                            aria-label={`Trocar por ${flavor.name}`}
                            title="Substitui a última parte selecionada por este sabor"
                            onClick={() => replaceLastFlavorWith(flavor.id)}
                          >
                            Trocar 1/{parts}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* 4. Complementos (Bordas, Massas, Adicionais) */}
        {size?.modifierGroups.map((group) => {
          const groupSum = group.options.reduce((acc, opt) => {
            return acc + (selections.find((s) => s.optionId === opt.id)?.quantity ?? 0);
          }, 0);
          const isRequired = group.min > 0;
          const isSatisfied = groupSum >= group.min;
          const isSingleChoice = group.max === 1 && group.maxPerOption === 1;
          const isMultiCheckbox = group.max > 1 && group.maxPerOption === 1;

          const ruleParts: string[] = [];
          if (group.min > 0 && group.min === group.max) {
            ruleParts.push(`Escolha ${group.min}`);
          } else if (group.min > 0) {
            ruleParts.push(`Escolha de ${group.min} a ${group.max}`);
          } else {
            ruleParts.push(`Escolha até ${group.max}`);
          }
          if (group.free > 0) {
            ruleParts.push(`${group.free} grátis`);
          }

          return (
            <section
              key={group.id}
              id={`pizza-mod-group-${group.id}`}
              className="pz-section"
              aria-label={group.name}
            >
              <div className="pz-section-head">
                <div>
                  <h3 className="pz-section-title">{group.name}</h3>
                  <p className="pz-section-sub">
                    {ruleParts.join(' · ')}
                    {group.description ? ` · ${group.description}` : ''}
                  </p>
                </div>
                <span
                  className={`pz-pill ${isRequired ? (isSatisfied ? 'ok' : 'req') : ''}`}
                >
                  {isRequired
                    ? isSatisfied
                      ? 'Obrigatório ✓'
                      : `Obrigatório (${groupSum}/${group.min})`
                    : groupSum > 0
                      ? `${groupSum}/${group.max}`
                      : 'Opcional'}
                </span>
              </div>

              <div
                className="pz-mod-list"
                role={isSingleChoice ? 'radiogroup' : undefined}
                aria-label={isSingleChoice ? group.name : undefined}
              >
                {group.options.map((option) => {
                  const qty = selections.find((s) => s.optionId === option.id)?.quantity ?? 0;
                  const maxAllowed = Math.min(group.maxPerOption, option.max ?? group.maxPerOption);
                  const priceText =
                    option.priceCents > 0 ? `+ ${formatMoneyBRL(option.priceCents)}` : 'Incluso';

                  if (isSingleChoice) {
                    const checked = qty > 0;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        className={`pz-mod-row ${checked ? 'selected' : ''}`}
                        onClick={() => {
                          if (checked && group.min === 0) {
                            setOptionQuantity(group, option.id, 0);
                          } else {
                            setOptionQuantity(group, option.id, 1);
                          }
                        }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span className="pz-mod-check" aria-hidden="true">
                            {checked ? '•' : ''}
                          </span>
                          <span>
                            <strong style={{ display: 'block', fontSize: 13.5 }}>
                              {option.name}
                            </strong>
                            {option.description && (
                              <small style={{ color: 'var(--pz-muted)', fontSize: 12 }}>
                                {option.description}
                              </small>
                            )}
                          </span>
                        </span>
                        <strong style={{ fontSize: 13, color: 'var(--pz-muted)' }}>
                          {priceText}
                        </strong>
                      </button>
                    );
                  }

                  if (isMultiCheckbox) {
                    const checked = qty > 0;
                    const disabled = !checked && groupSum >= group.max;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        disabled={disabled}
                        className={`pz-mod-row ${checked ? 'selected' : ''}`}
                        onClick={() => setOptionQuantity(group, option.id, checked ? 0 : 1)}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span className="pz-mod-check box" aria-hidden="true">
                            {checked ? '✓' : ''}
                          </span>
                          <span>
                            <strong style={{ display: 'block', fontSize: 13.5 }}>
                              {option.name}
                            </strong>
                            {option.description && (
                              <small style={{ color: 'var(--pz-muted)', fontSize: 12 }}>
                                {option.description}
                              </small>
                            )}
                          </span>
                        </span>
                        <strong style={{ fontSize: 13, color: 'var(--pz-muted)' }}>
                          {priceText}
                        </strong>
                      </button>
                    );
                  }

                  const canIncrement = qty < maxAllowed && groupSum < group.max;
                  return (
                    <div
                      key={option.id}
                      className={`pz-mod-row ${qty > 0 ? 'selected' : ''}`}
                    >
                      <div>
                        <strong style={{ display: 'block', fontSize: 13.5 }}>{option.name}</strong>
                        <small style={{ color: 'var(--pz-muted)', fontSize: 12 }}>
                          {priceText}
                          {option.description ? ` · ${option.description}` : ''}
                        </small>
                      </div>
                      <div className="pz-stepper">
                        <button
                          type="button"
                          className="pz-step-btn"
                          aria-label={`Diminuir ${option.name}`}
                          disabled={qty <= 0}
                          onClick={() => setOptionQuantity(group, option.id, qty - 1)}
                        >
                          −
                        </button>
                        <span className="pz-step-val" aria-label={`Quantidade de ${option.name}`}>
                          {qty}
                        </span>
                        <button
                          type="button"
                          className="pz-step-btn"
                          aria-label={`Aumentar ${option.name}`}
                          disabled={!canIncrement}
                          onClick={() => setOptionQuantity(group, option.id, qty + 1)}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}

        {/* 5. Observações */}
        <section className="pz-section">
          <div className="pz-section-head">
            <label htmlFor="pz-notes-input" className="pz-section-title">
              Observações
            </label>
            <span style={{ fontSize: 11.5, color: 'var(--pz-muted)' }}>{notes.length}/300</span>
          </div>
          <textarea
            id="pz-notes-input"
            aria-label="Observações"
            className="pz-notes"
            maxLength={300}
            placeholder="Alguma preferência no preparo? Ex.: tirar cebola, bem assada..."
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </section>

        {error && (
          <div role="alert" className="pz-alert">
            <span>{error}</span>
          </div>
        )}
      </div>

      <div className="pz-footer">
        <div className="pz-stepper" aria-label="Quantidade da pizza">
          <button
            type="button"
            className="pz-step-btn"
            aria-label="Diminuir quantidade da pizza"
            disabled={quantity <= 1}
            onClick={() => setQuantity((q) => Math.max(1, q - 1))}
          >
            −
          </button>
          <input
            type="number"
            aria-label="Quantidade"
            className="pz-qty-input"
            min={1}
            max={50}
            required
            value={quantity}
            onChange={(event) =>
              setQuantity(Math.min(50, Math.max(1, Number(event.target.value) || 1)))
            }
          />
          <button
            type="button"
            className="pz-step-btn"
            aria-label="Aumentar quantidade da pizza"
            disabled={quantity >= 50}
            onClick={() => setQuantity((q) => Math.min(50, q + 1))}
          >
            +
          </button>
        </div>

        {!readyForQuote ? (
          <button
            type="button"
            className="pz-submit-btn guide"
            onClick={handleGuideClick}
          >
            {ctaLabel}
          </button>
        ) : (
          <button
            type="submit"
            className="pz-submit-btn"
            disabled={!canConfirm}
          >
            {ctaLabel}
          </button>
        )}
      </div>
    </form>
  );
}

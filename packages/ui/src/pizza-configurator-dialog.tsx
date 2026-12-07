'use client';
import * as React from 'react';
import {
  PIZZA_CONFIGURATOR_STYLES,
  PizzaConfigurator,
  type PizzaConfiguration,
  type PizzaConfiguratorDetail,
} from './pizza-configurator.js';

export function PizzaConfiguratorDialog<Q extends { unitTotalCents: number }>({
  detail,
  initial,
  initialQuantity,
  initialNotes,
  isEditing,
  mode = 'storefront',
  replaceNotice = null,
  quote,
  onConfirm,
  onClose,
}: {
  detail: PizzaConfiguratorDetail;
  initial?: PizzaConfiguration;
  initialQuantity?: number;
  initialNotes?: string;
  isEditing?: boolean;
  mode?: 'storefront' | 'pos';
  replaceNotice?: string | null;
  quote: (s: PizzaConfiguration) => Promise<Q>;
  onConfirm: (s: PizzaConfiguration, q: Q, quantity: number, notes: string) => void;
  onClose: () => void;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);

  React.useEffect(() => {
    const el = ref.current;
    if (el && !el.open) {
      el.showModal();
    }
    return () => {
      if (el?.open) {
        el.close();
      }
    };
  }, []);

  const policyBadge =
    detail.pricingPolicy === 'proportional' ? 'Média proporcional' : 'Maior preço';

  return (
    <dialog
      className="pizza-dialog pz-dialog bg-card text-card-foreground"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) {
          onClose();
        }
      }}
      aria-label={`Configurar ${detail.name}`}
    >
      <style>{PIZZA_CONFIGURATOR_STYLES}</style>
      <div className="pz-dialog-head">
        <div style={{ minWidth: 0 }}>
          <span className="pz-dialog-eyebrow">
            {mode === 'pos' ? 'PDV · Montagem rápida' : 'Monte sua pizza'} · {policyBadge}
          </span>
          <h2 className="pz-dialog-title">{detail.name}</h2>
        </div>
        <button
          type="button"
          className="pz-close-btn"
          aria-label="Fechar configuração de pizza"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <PizzaConfigurator
        key={`${detail.id}:${initial?.sizeId ?? ''}:${initial?.parts ?? ''}`}
        detail={detail}
        initial={initial}
        initialQuantity={initialQuantity}
        initialNotes={initialNotes}
        isEditing={isEditing}
        mode={mode}
        replaceNotice={replaceNotice}
        quote={quote}
        onConfirm={onConfirm}
      />
    </dialog>
  );
}

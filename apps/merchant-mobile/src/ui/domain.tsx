import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  Check,
  ChevronRight,
  ExternalLink,
  Flame,
  MessageCircle,
  MonitorSmartphone,
  Smartphone,
  Store,
  Tag,
  UtensilsCrossed,
} from "lucide-react";
import type { OrderFulfillmentType, OrderOperationalStatus } from "@saas/contracts";
import {
  buildOrderProgressSteps,
  getOrderChannelMeta,
} from "./redesign-helpers";

export function ChannelBadge({
  source,
  externalProvider,
}: {
  source?: string | null;
  externalProvider?: string | null;
}) {
  const meta = getOrderChannelMeta(source, externalProvider);
  const Icon =
    meta.key === "ifood"
      ? UtensilsCrossed
      : meta.key === "99food"
        ? Flame
        : meta.key === "whatsapp"
          ? MessageCircle
          : meta.key === "pos"
            ? MonitorSmartphone
            : meta.key === "storefront"
              ? Smartphone
              : Tag;
  return (
    <span className={`ds-channel-badge ds-channel-${meta.tone}`}>
      <Icon size={12} aria-hidden="true" />
      <span>{meta.label}</span>
    </span>
  );
}

export function HeroMetricCard({
  label,
  value,
  caption,
  icon,
  className = "",
}: {
  label: string;
  value: string;
  caption?: string;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`hero ds-hero-card ${className}`.trim()} aria-label={label}>
      <div className="ds-hero-copy">
        <span className="ds-hero-label">{label}</span>
        <strong className="ds-hero-value">{value}</strong>
        {caption && <span className="ds-hero-caption">{caption}</span>}
      </div>
      <div className="ds-hero-watermark" aria-hidden="true">
        {icon ?? <Store size={52} strokeWidth={1.6} />}
      </div>
    </section>
  );
}

export function MetricCard({
  label,
  value,
  caption,
  icon,
  highlight = false,
}: {
  label: string;
  value: string | number;
  caption?: string;
  icon?: ReactNode;
  highlight?: boolean;
}) {
  return (
    <article className={`ds-metric-card ${highlight ? "is-highlight" : ""}`.trim()}>
      {icon && (
        <span className="ds-metric-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <div className="ds-metric-body">
        <span className="ds-metric-label">{label}</span>
        <strong className="ds-metric-value">{value}</strong>
        {caption && <small className="ds-metric-caption">{caption}</small>}
      </div>
    </article>
  );
}

export function OrderProgressStepper({
  status,
  fulfillmentType,
}: {
  status: OrderOperationalStatus;
  fulfillmentType: OrderFulfillmentType;
}) {
  const steps = buildOrderProgressSteps(status, fulfillmentType);
  if (status === "canceled") {
    return (
      <div className="ds-stepper-canceled" role="status">
        Pedido cancelado
      </div>
    );
  }
  return (
    <ol className="ds-stepper" aria-label="Progresso do pedido">
      {steps.map((step, idx) => (
        <li key={step.key} className={`ds-step ds-step-${step.state}`}>
          {idx > 0 && (
            <span
              className={`ds-step-line ${
                step.state === "done" || step.state === "current" ? "is-filled" : ""
              }`}
              aria-hidden="true"
            />
          )}
          <span className="ds-step-dot" aria-hidden="true">
            {step.state === "done" ? (
              <Check size={13} strokeWidth={3} />
            ) : step.state === "current" ? (
              <span className="ds-step-inner-dot" />
            ) : null}
          </span>
          <span className="ds-step-label">{step.label}</span>
        </li>
      ))}
    </ol>
  );
}

export function SectionHeader({
  title,
  action,
  className = "",
}: {
  title: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`ds-section-header ${className}`.trim()}>
      <h2>{title}</h2>
      {action}
    </div>
  );
}

export function SettingsGroup({
  title,
  footer,
  children,
}: {
  title?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="ds-settings-group">
      {title && <h2 className="ds-settings-group-title">{title}</h2>}
      <div className="ds-settings-card">{children}</div>
      {footer && <div className="ds-settings-group-footer">{footer}</div>}
    </section>
  );
}

export function SettingsItem({
  icon,
  label,
  hint,
  to,
  onClick,
  external = false,
  trailingBadge,
  className = "",
}: {
  icon: ReactNode;
  label: string;
  hint?: string;
  to?: string;
  onClick?: () => void;
  external?: boolean;
  trailingBadge?: string;
  className?: string;
}) {
  const inner = (
    <>
      <span className="ds-settings-item-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="ds-settings-item-body">
        <span className="ds-settings-item-label-row">
          <strong>{label}</strong>
          {trailingBadge && <span className="ds-mini-tag">{trailingBadge}</span>}
        </span>
        {hint && <span className="ds-settings-item-hint">{hint}</span>}
      </span>
      <span className="ds-settings-item-chevron" aria-hidden="true">
        {external ? <ExternalLink size={16} /> : <ChevronRight size={18} />}
      </span>
    </>
  );

  if (to) {
    return (
      <Link to={to} className={`ds-settings-item ${className}`.trim()}>
        {inner}
      </Link>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className={`ds-settings-item ${className}`.trim()}
    >
      {inner}
    </button>
  );
}

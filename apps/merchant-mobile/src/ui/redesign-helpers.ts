import type {
  DashboardDailyMetric,
  OrderFulfillmentType,
  OrderOperationalStatus,
  PaymentsOverviewMetrics,
} from "@saas/contracts";

export type OrderChannelKey =
  | "storefront"
  | "ifood"
  | "99food"
  | "whatsapp"
  | "pos"
  | "manual"
  | "other";

export interface OrderChannelMeta {
  key: OrderChannelKey;
  label: string;
  tone: "store" | "ifood" | "99food" | "whatsapp" | "pos" | "neutral";
}

export function getOrderChannelMeta(
  source?: string | null,
  externalProvider?: string | null,
): OrderChannelMeta {
  const raw = (externalProvider || source || "").trim().toLowerCase();
  if (raw === "ifood") return { key: "ifood", label: "iFood", tone: "ifood" };
  if (raw === "99food" || raw === "nine9food") {
    return { key: "99food", label: "99Food", tone: "99food" };
  }
  if (raw === "whatsapp") {
    return { key: "whatsapp", label: "WhatsApp", tone: "whatsapp" };
  }
  if (raw === "pos") return { key: "pos", label: "PDV", tone: "pos" };
  if (raw === "manual" || raw === "merchant") {
    return { key: "manual", label: "Manual", tone: "neutral" };
  }
  if (raw === "storefront" || raw === "web" || raw === "") {
    return { key: "storefront", label: "Cardápio digital", tone: "store" };
  }
  return { key: "other", label: raw, tone: "neutral" };
}

export type OrderStepState = "done" | "current" | "upcoming" | "canceled";

export interface OrderProgressStep {
  key: OrderOperationalStatus;
  label: string;
  state: OrderStepState;
}

export function buildOrderProgressSteps(
  status: OrderOperationalStatus,
  fulfillmentType: OrderFulfillmentType,
): OrderProgressStep[] {
  const flow: Array<{ key: OrderOperationalStatus; label: string }> =
    fulfillmentType === "delivery"
      ? [
          { key: "accepted", label: "Aceito" },
          { key: "preparing", label: "Em preparo" },
          { key: "ready", label: "Pronto" },
          { key: "dispatched", label: "Entrega" },
        ]
      : [
          { key: "accepted", label: "Aceito" },
          { key: "preparing", label: "Em preparo" },
          { key: "ready", label: "Pronto" },
          { key: "delivered", label: "Concluído" },
        ];

  if (status === "canceled") {
    return flow.map((step) => ({ ...step, state: "canceled" }));
  }

  if (status === "pending") {
    return flow.map((step) => ({ ...step, state: "upcoming" }));
  }

  if (status === "delivered") {
    return flow.map((step) => ({ ...step, state: "done" }));
  }

  const currentIdx = flow.findIndex((step) => step.key === status);
  return flow.map((step, idx) => ({
    ...step,
    state: idx < currentIdx ? "done" : idx === currentIdx ? "current" : "upcoming",
  }));
}

export function formatDashboardTodayLabel(now = new Date()): string {
  const day = now.toLocaleDateString("pt-BR", { day: "numeric" });
  const month = now.toLocaleDateString("pt-BR", { month: "long" });
  return `Hoje, ${day} de ${month}`;
}

export interface SalesChartBar {
  date: string;
  dayShort: string;
  dateShort: string;
  totalCents: number;
  ordersCount: number;
  heightPct: number;
}

export interface SalesChartModel {
  maxCents: number;
  ticks: number[];
  bars: SalesChartBar[];
  hasData: boolean;
}

const WEEKDAYS_SHORT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

function niceCeiling(value: number): number {
  if (value <= 0) return 10000; // R$ 100 baseline when empty
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  if (normalized <= 1) return magnitude;
  if (normalized <= 2) return 2 * magnitude;
  if (normalized <= 2.5) return 2.5 * magnitude;
  if (normalized <= 5) return 5 * magnitude;
  return 10 * magnitude;
}

export function computeSalesChartModel(
  dailySeries: readonly DashboardDailyMetric[],
): SalesChartModel {
  const rawMax = dailySeries.reduce(
    (acc, item) => Math.max(acc, item.eligibleTotalCents || 0),
    0,
  );
  const hasData = rawMax > 0;
  const maxCents = niceCeiling(rawMax);
  const ticks = [0, Math.round(maxCents * 0.5), maxCents];

  const bars: SalesChartBar[] = dailySeries.map((item) => {
    const parsed = new Date(`${item.date}T12:00:00Z`);
    const validDate = Number.isFinite(parsed.getTime());
    const dayShort = validDate
      ? WEEKDAYS_SHORT[parsed.getUTCDay()] ?? item.label
      : item.label;
    const dateShort = validDate
      ? `${String(parsed.getUTCDate()).padStart(2, "0")}/${String(parsed.getUTCMonth() + 1).padStart(2, "0")}`
      : "";
    const totalCents = Math.max(0, item.eligibleTotalCents || 0);
    const heightPct =
      totalCents > 0 ? Math.max(6, Math.round((totalCents / maxCents) * 100)) : 0;

    return {
      date: item.date,
      dayShort,
      dateShort,
      totalCents,
      ordersCount: item.eligibleOrdersCount,
      heightPct,
    };
  });

  return { maxCents, ticks, bars, hasData };
}

export interface PaymentBreakdownBar {
  key: "pix" | "card" | "cash";
  label: string;
  amountCents: number;
  widthPct: number;
  opacity: number;
}

export function buildPaymentBreakdownBars(
  metrics: Pick<
    PaymentsOverviewMetrics,
    "pixPaidCents" | "cardPaidCents" | "cashPaidCents"
  >,
): PaymentBreakdownBar[] {
  const rows: Array<{ key: "pix" | "card" | "cash"; label: string; amountCents: number; opacity: number }> = [
    { key: "pix", label: "Pix", amountCents: Math.max(0, metrics.pixPaidCents || 0), opacity: 1 },
    { key: "card", label: "Cartão", amountCents: Math.max(0, metrics.cardPaidCents || 0), opacity: 0.72 },
    { key: "cash", label: "Dinheiro", amountCents: Math.max(0, metrics.cashPaidCents || 0), opacity: 0.48 },
  ];
  const total = rows.reduce((sum, r) => sum + r.amountCents, 0);
  return rows.map((row) => ({
    key: row.key,
    label: row.label,
    amountCents: row.amountCents,
    widthPct: total > 0 && row.amountCents > 0 ? Math.max(4, Math.round((row.amountCents / total) * 100)) : 0,
    opacity: row.opacity,
  }));
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

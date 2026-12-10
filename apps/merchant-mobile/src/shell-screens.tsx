import { useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import {
  Bell,
  ChevronDown,
  ChevronRight,
  Printer,
  Settings,
  Store,
  UserRound,
  UtensilsCrossed,
  BarChart3,
  Check,
} from "lucide-react";
import type {
  CommercialDashboardResponse,
  DashboardPeriod,
  OperationalNotificationsFeedResponse,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { useSession } from "./session";
import {
  DataState,
  Message,
  Sheet,
  money,
  useCan,
  useOnline,
  useResource,
} from "./ui/kit";

const periods: [DashboardPeriod, string][] = [
  ["today", "Hoje"],
  ["7d", "7 dias"],
  ["30d", "30 dias"],
];

/** Topbar store selector + quick unit switcher bottom sheet. */
export function UnitSwitcher() {
  const { scope, memberships, select, reload, chooseContext } = useSession();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  if (!scope) return null;
  return (
    <>
      <button
        type="button"
        className="unit-pill"
        aria-label="Selecionar unidade"
        onClick={() => setOpen(true)}
      >
        <span className="unit-pill-text">
          <strong>PedeHub</strong>
          <span>{scope.storeName}</span>
        </span>
        <ChevronDown size={16} />
      </button>
      <Sheet
        open={open}
        title="Selecionar unidade"
        onClose={() => setOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="ghost-btn"
              disabled={busy || !online}
              onClick={() => {
                setBusy(true);
                void reload().finally(() => setBusy(false));
              }}
            >
              Atualizar lista
            </button>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => {
                setOpen(false);
                void chooseContext();
              }}
            >
              Ver todas
            </button>
          </>
        }
      >
        <p className="muted">
          Empresa atual: <strong>{scope.tenantName}</strong>
        </p>
        {memberships.map((m) => (
          <div className="section-card" key={m.tenantId}>
            <strong>{m.tenantName}</strong>
            {m.stores.map((s) => {
              const active =
                m.tenantId === scope.tenantId && s.storeId === scope.storeId;
              return (
                <button
                  key={s.storeId}
                  type="button"
                  className="store-option"
                  disabled={busy || !online}
                  onClick={() => {
                    if (active) {
                      setOpen(false);
                      return;
                    }
                    setBusy(true);
                    void select(m, s.storeId)
                      .then(() => {
                        setOpen(false);
                        navigate("/");
                      })
                      .catch(() => undefined)
                      .finally(() => setBusy(false));
                  }}
                >
                  <Store size={18} />
                  <span>{s.storeName}</span>
                  {active ? <Check size={18} /> : <ChevronRight size={18} />}
                </button>
              );
            })}
          </div>
        ))}
      </Sheet>
    </>
  );
}

/** Topbar alert center button with live unread indicator. */
export function AlertBell() {
  const q = useResource<OperationalNotificationsFeedResponse>(
    "operational-alert-feed",
    "/notifications/operational-feed?limit=20",
    true,
    true,
  );
  const unread = q.data?.unreadCount ?? 0;
  return (
    <NavLink
      to="/alerts"
      className="topbar-bell"
      aria-label={
        unread > 0
          ? `Central de alertas (${unread} não lidos)`
          : "Central de alertas"
      }
    >
      <Bell size={21} />
      {unread > 0 && (
        <span className="bell-badge">{unread > 99 ? "99+" : unread}</span>
      )}
    </NavLink>
  );
}

/** Sales: only real, authorised dashboard data. No PDV/cash/reports are invented here. */
export function Sales() {
  const can = useCan();
  const [period, setPeriod] = useState<DashboardPeriod>("today");
  const allowed =
    can(Permissions.ORDERS_VIEW) && can(Permissions.STORE_SETTINGS_MANAGE);
  const q = useResource<CommercialDashboardResponse>(
    "dashboard",
    `/orders/dashboard?period=${period}`,
    allowed,
  );
  if (!allowed)
    return (
      <>
        <div className="page-title">
          <div>
            <p className="eyebrow">DESEMPENHO</p>
            <h1>Vendas</h1>
          </div>
        </div>
        <Message>Seu papel não possui acesso aos indicadores de vendas.</Message>
      </>
    );
  const d = q.data;
  return (
    <>
      <div className="page-title">
        <div>
          <p className="eyebrow">DESEMPENHO</p>
          <h1>Vendas</h1>
        </div>
      </div>
      <div className="chip-row" role="group" aria-label="Período">
        {periods.map(([value, label]) => (
          <button
            key={value}
            aria-pressed={period === value}
            onClick={() => setPeriod(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <DataState query={q} rows={5}>
        {d && (
          <>
            <div className="metrics">
              <article>
                <span>Faturamento</span>
                <strong>{money(d.summary.eligibleTotalCents)}</strong>
                <small>{d.summary.eligibleOrders} pedidos válidos</small>
              </article>
              <article>
                <span>Ticket médio</span>
                <strong>{money(d.summary.averageTicketCents)}</strong>
                <small>no período</small>
              </article>
              <article>
                <span>Pedidos</span>
                <strong>{d.summary.totalOrders}</strong>
                <small>
                  {d.summary.completedOrders} concluídos ·{" "}
                  {d.summary.canceledOrders} cancelados
                </small>
              </article>
              <article>
                <span>Entrega × retirada</span>
                <strong>
                  {d.fulfillment.deliveryOrders} / {d.fulfillment.pickupOrders}
                </strong>
                <small>pedidos</small>
              </article>
            </div>
            {d.financial.hasOnlinePaymentConfirmation && (
              <section className="section-card">
                <h2>Pagamentos confirmados</h2>
                <div className="toggle-row">
                  <span>Recebido ({d.financial.paidOrdersCount})</span>
                  <strong>{money(d.financial.paidTotalCents)}</strong>
                </div>
                <div className="toggle-row">
                  <span>Pendente ({d.financial.pendingPaymentOrdersCount})</span>
                  <strong>{money(d.financial.pendingPaymentTotalCents)}</strong>
                </div>
              </section>
            )}
            {period !== "today" && d.dailySeries.length > 0 && (
              <section className="section-card">
                <h2>Por dia</h2>
                {d.dailySeries.map((day) => (
                  <div className="toggle-row" key={day.date}>
                    <span>
                      {day.label} · {day.eligibleOrdersCount} pedidos
                    </span>
                    <strong>{money(day.eligibleTotalCents)}</strong>
                  </div>
                ))}
              </section>
            )}
            <Message>
              PDV, caixa e relatórios gerenciais completos permanecem no painel
              Web e serão integrados no próximo ciclo.
            </Message>
          </>
        )}
      </DataState>
    </>
  );
}

/** "Mais": account, store settings and operational tools. */
export function More() {
  const can = useCan();
  const { scope } = useSession();
  const items: [string, string, string, typeof Bell, boolean][] = [
    [
      "/settings",
      "Configurações da loja",
      "Empresa, horários, entrega, pagamentos e visual",
      Settings,
      can(Permissions.STORE_SETTINGS_MANAGE) || can(Permissions.STORE_VIEW),
    ],
    [
      "/catalog",
      "Cardápio e catálogo",
      "Produtos, categorias, complementos, combos e pizzas",
      UtensilsCrossed,
      can(Permissions.CATALOG_VIEW),
    ],
    [
      "/printing",
      "Central de impressão",
      "Fila e reimpressão no Print Agent Windows",
      Printer,
      can(Permissions.PRINTING_VIEW),
    ],
    [
      "/alerts",
      "Central de alertas",
      "Notificações operacionais da unidade",
      Bell,
      true,
    ],
    [
      "/account",
      "Conta, tema e preferências",
      "Tema claro/escuro, som, notificações e unidade",
      UserRound,
      true,
    ],
  ];
  return (
    <>
      <div className="page-title">
        <div>
          <p className="eyebrow">{scope?.tenantName || "PEDEHUB"}</p>
          <h1>Mais</h1>
        </div>
      </div>
      <div className="more-list">
        {items
          .filter(([, , , , show]) => show)
          .map(([to, label, hint, Icon]) => {
            const I = Icon;
            return (
              <NavLink className="list-card" key={to} to={to}>
                <I size={22} />
                <div>
                  <strong>{label}</strong>
                  <p className="muted">{hint}</p>
                </div>
                <ChevronRight size={18} />
              </NavLink>
            );
          })}
      </div>
    </>
  );
}

export const navIcons = { Store, BarChart3, UtensilsCrossed };

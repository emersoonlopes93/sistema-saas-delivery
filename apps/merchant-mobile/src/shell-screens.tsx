import { useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import {
  ArrowLeftRight,
  Bell,
  Building2,
  ChevronDown,
  ChevronRight,
  Clock,
  MapPin,
  Palette,
  Printer,
  QrCode,
  Settings,
  Store,
  Truck,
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
    "/notifications?limit=20",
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

interface MoreEntry {
  key: string;
  to?: string;
  onClick?: () => void;
  label: string;
  hint: string;
  icon: typeof Bell;
  show: boolean;
}

interface MoreSection {
  title: string;
  items: MoreEntry[];
}

/** "Mais": grouped store settings, units, printing, alerts and account tools. */
export function More() {
  const can = useCan();
  const { scope, memberships, chooseContext } = useSession();
  const hasMultipleUnits =
    memberships.length > 1 || (memberships[0]?.stores.length ?? 0) > 1;

  const sections: MoreSection[] = [
    {
      title: "Empresa e unidades",
      items: [
        {
          key: "company",
          to: "/settings/company",
          label: "Dados da empresa",
          hint: scope?.tenantName || "Nome comercial e CPF/CNPJ",
          icon: Building2,
          show: can(Permissions.TENANT_VIEW),
        },
        {
          key: "store",
          to: "/settings/store",
          label: "Dados da unidade",
          hint: scope?.storeName || "Endereço, telefone e unidades",
          icon: Store,
          show: can(Permissions.STORE_VIEW),
        },
        {
          key: "switch-unit",
          onClick: () => void chooseContext(),
          label: "Trocar empresa ou unidade",
          hint: `${scope?.tenantName || "Empresa"} · ${scope?.storeName || "Unidade"}`,
          icon: ArrowLeftRight,
          show: hasMultipleUnits,
        },
      ],
    },
    {
      title: "Configurações da loja",
      items: [
        {
          key: "settings-home",
          to: "/settings",
          label: "Painel de configurações",
          hint: "Visão geral das configurações da unidade",
          icon: Settings,
          show:
            can(Permissions.STORE_SETTINGS_MANAGE) ||
            can(Permissions.STORE_VIEW),
        },
        {
          key: "hours",
          to: "/settings/hours",
          label: "Horários de funcionamento",
          hint: "Turnos, madrugada, pausa e feriados",
          icon: Clock,
          show: can(Permissions.STORE_VIEW),
        },
        {
          key: "orders-settings",
          to: "/settings/orders",
          label: "Entrega, retirada e pagamentos",
          hint: "Modalidades, pedido mínimo e Pix manual",
          icon: Truck,
          show: can(Permissions.STORE_SETTINGS_MANAGE),
        },
        {
          key: "delivery-areas",
          to: "/settings/delivery-areas",
          label: "Áreas de entrega geográficas",
          hint: "Raios, polígonos e teste de endereço",
          icon: MapPin,
          show: can(Permissions.STORE_SETTINGS_MANAGE),
        },
        {
          key: "branding",
          to: "/settings/branding",
          label: "Identidade visual",
          hint: "Logo, banner, cores e descrição",
          icon: Palette,
          show: can(Permissions.STORE_VIEW),
        },
        {
          key: "menu-link",
          to: "/settings/menu-link",
          label: "Link e QR Code do cardápio",
          hint: "Compartilhar endereço público e SVG",
          icon: QrCode,
          show: can(Permissions.STORE_VIEW),
        },
      ],
    },
    {
      title: "Impressão e alertas",
      items: [
        {
          key: "printing",
          to: "/printing",
          label: "Central de impressão",
          hint: "Impressoras Bluetooth, agente Android e fila",
          icon: Printer,
          show: can(Permissions.PRINTING_VIEW),
        },
        {
          key: "alerts",
          to: "/alerts",
          label: "Central de alertas",
          hint: "Notificações operacionais da unidade",
          icon: Bell,
          show: true,
        },
      ],
    },
    {
      title: "Conta e aplicativo",
      items: [
        {
          key: "account",
          to: "/account",
          label: "Conta, tema e preferências",
          hint: "Tema claro, escuro ou automático, som e notificações",
          icon: UserRound,
          show: true,
        },
      ],
    },
  ];

  const visibleSections = sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => item.show),
    }))
    .filter((section) => section.items.length > 0);

  return (
    <>
      <div className="page-title">
        <div>
          <p className="eyebrow">{scope?.tenantName || "PEDEHUB"}</p>
          <h1>Mais</h1>
        </div>
      </div>
      <div className="more-sections">
        {visibleSections.map((section) => (
          <section className="more-section" key={section.title}>
            <h2 className="more-section-title">{section.title}</h2>
            <div className="more-list">
              {section.items.map((item) => {
                const Icon = item.icon;
                const content = (
                  <>
                    <Icon size={22} />
                    <div>
                      <strong>{item.label}</strong>
                      <p className="muted">{item.hint}</p>
                    </div>
                    <ChevronRight size={18} />
                  </>
                );
                if (item.to) {
                  return (
                    <NavLink className="list-card" key={item.key} to={item.to}>
                      {content}
                    </NavLink>
                  );
                }
                return (
                  <button
                    type="button"
                    className="list-card"
                    key={item.key}
                    onClick={item.onClick}
                  >
                    {content}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

export const navIcons = { Store, BarChart3, UtensilsCrossed };

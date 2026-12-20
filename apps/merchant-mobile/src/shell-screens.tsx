import { useEffect, useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  Building2,
  Calculator,
  ChefHat,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  LifeBuoy,
  Moon,
  Plug,
  Printer,
  Settings,
  Store,
  Sun,
  UserRound,
  Users,
  UtensilsCrossed,
  Wallet,
  Check,
  PauseCircle,
  Power,
  PlayCircle,
} from "lucide-react";
import {
  describeStoreOperatingState,
  type CommercialDashboardResponse,
  type DashboardPeriod,
  type OperationalNotificationsFeedResponse,
  type StoreOperatingState,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { api, queries } from "./client";
import { useSession } from "./session";
import { applyTheme } from "./theme";
import {
  buildStoreStatusPayload,
  getAllowedStoreActions,
  getThemePreference,
  hasEntitledModule,
  isDarkEffective,
  persistThemePreference,
  resolveMerchantWebOrigin,
  toggleLightDark,
  tryBuildMerchantWebUrl,
  type PauseDurationMinutes,
  type StoreStatusActionKind,
  type ThemePreference,
} from "./ui-refinement";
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
      <Bell size={20} />
      {unread > 0 && (
        <span className="bell-badge">{unread > 99 ? "99+" : unread}</span>
      )}
    </NavLink>
  );
}

/** Compact Light/Dark theme toggle button placed next to AlertBell in topbar. */
export function ThemeQuickToggle() {
  const [pref, setPref] = useState<ThemePreference>(() => getThemePreference());

  useEffect(() => {
    const sync = () => setPref(getThemePreference());
    window.addEventListener("storage", sync);
    window.addEventListener("pedehub:theme-changed", sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("pedehub:theme-changed", sync);
    };
  }, []);

  const dark = isDarkEffective(pref);
  return (
    <button
      type="button"
      className="topbar-icon-btn"
      aria-label={dark ? "Alternar para tema claro" : "Alternar para tema escuro"}
      title={dark ? "Tema escuro ativo (toque para claro)" : "Tema claro ativo (toque para escuro)"}
      onClick={() => {
        const next = toggleLightDark(pref);
        setPref(next);
        persistThemePreference(next, applyTheme);
        window.dispatchEvent(new Event("pedehub:theme-changed"));
      }}
    >
      {dark ? <Sun size={19} /> : <Moon size={19} />}
    </button>
  );
}

const PAUSE_DURATIONS: Array<{ value: PauseDurationMinutes; label: string }> = [
  { value: 15, label: "15 min" },
  { value: 30, label: "30 min" },
  { value: 60, label: "1 hora" },
  { value: null, label: "Até retomar" },
];

/** Clickable store operating status pill + modal bottom sheet aligned with Merchant Web. */
export function StoreStatusControls() {
  const { scope } = useSession();
  const can = useCan();
  const online = useOnline();
  const navigate = useNavigate();
  const canView = can(Permissions.STORE_VIEW);
  const canManage = can(Permissions.STORE_SETTINGS_MANAGE);

  const operating = useResource<StoreOperatingState>(
    "operating",
    "/operating-hours/status",
    canView,
    true,
  );

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pauseMinutes, setPauseMinutes] = useState<PauseDurationMinutes>(30);

  if (!scope || !canView) return null;

  const data = operating.data;
  const desc = data ? describeStoreOperatingState(data) : null;
  const toneClass =
    data?.status === "open"
      ? "status-open"
      : data?.status === "paused"
        ? "status-paused"
        : data?.status === "closed"
          ? "status-closed"
          : "status-loading";

  const allowedActions: StoreStatusActionKind[] = data ? getAllowedStoreActions(data) : [];

  const applyAction = async (action: StoreStatusActionKind) => {
    if (!data || busy || !online || !canManage) return;
    if (action === "close") {
      if (!window.confirm("Fechar a loja agora? Novos pedidos do Cardápio Digital serão bloqueados.")) {
        return;
      }
    }
    setBusy(true);
    setErr("");
    try {
      const payload = buildStoreStatusPayload(data, action, pauseMinutes);
      await api<StoreOperatingState>("/operating-hours/status", {
        method: "PUT",
        body: payload,
      });
      await operating.refetch();
      void queries.invalidateQueries({ queryKey: [scope.tenantId, scope.storeId, "operating"] });
      setOpen(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Não foi possível atualizar o estado operacional.");
      await operating.refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className={`store-status-pill ${toneClass}`}
        aria-label="Estado operacional da loja"
        onClick={() => {
          setErr("");
          setOpen(true);
        }}
      >
        <span className="status-dot" aria-hidden="true" />
        <span>{desc ? desc.badgeLabel : "Status"}</span>
      </button>

      <Sheet
        open={open}
        title="Estado operacional da loja"
        onClose={() => setOpen(false)}
        footer={
          <button
            type="button"
            className="ghost-btn"
            onClick={() => {
              setOpen(false);
              navigate("/settings/hours");
            }}
          >
            <Clock size={16} />
            Configurar horários completos
          </button>
        }
      >
        {data && desc ? (
          <div className="stack">
            <div className={`status-summary-box ${toneClass}`}>
              <strong>{desc.panelLabel}</strong>
              <p>{desc.reasonText}</p>
            </div>

            {err && <Message error>{err}</Message>}

            {canManage ? (
              <>
                {allowedActions.includes("pause") && (
                  <div className="stack">
                    <p className="muted">
                      <strong>Pausar temporariamente:</strong> suspende o recebimento de novos
                      pedidos sem alterar sua grade de horários.
                    </p>
                    <div className="chips" role="group" aria-label="Duração da pausa">
                      {PAUSE_DURATIONS.map((opt) => (
                        <button
                          key={String(opt.value)}
                          type="button"
                          className={pauseMinutes === opt.value ? "chip active" : "chip"}
                          onClick={() => setPauseMinutes(opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="action-btn warn"
                      disabled={busy || !online}
                      onClick={() => void applyAction("pause")}
                    >
                      <PauseCircle size={18} />
                      Pausar temporariamente
                    </button>
                  </div>
                )}

                {allowedActions.includes("resume") && (
                  <button
                    type="button"
                    className="action-btn primary"
                    disabled={busy || !online}
                    onClick={() => void applyAction("resume")}
                  >
                    <PlayCircle size={18} />
                    Retomar atendimento (seguir horário)
                  </button>
                )}

                {allowedActions.includes("open") && (
                  <button
                    type="button"
                    className="action-btn primary"
                    disabled={busy || !online}
                    onClick={() => void applyAction("open")}
                  >
                    <PlayCircle size={18} />
                    Abrir loja manualmente
                  </button>
                )}

                {allowedActions.includes("close") && (
                  <button
                    type="button"
                    className="action-btn danger"
                    disabled={busy || !online}
                    onClick={() => void applyAction("close")}
                  >
                    <Power size={18} />
                    Fechar loja manualmente
                  </button>
                )}
              </>
            ) : (
              <Message>
                Seu papel permite visualizar o estado operacional, mas não alterá-lo.
              </Message>
            )}
          </div>
        ) : (
          <Message>Consultando estado operacional da unidade…</Message>
        )}
      </Sheet>
    </>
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
  externalUrl?: string;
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

/** "Mais": central de acesso agrupada sem duplicar os subitens de Configurações. */
export function More() {
  const can = useCan();
  const { session, scope, memberships, chooseContext } = useSession();
  const entitlements = useResource<{ activeModules: string[] }>(
    "more-entitlements",
    "/entitlements",
    Boolean(scope),
    false,
  );
  const activeModules = entitlements.data?.activeModules;
  const hasModule = (mod: string) =>
    hasEntitledModule(entitlements.status, activeModules, mod);
  const webOrigin = resolveMerchantWebOrigin();
  const [pendingWebShortcut, setPendingWebShortcut] = useState<{
    label: string;
    url: string;
  } | null>(null);
  const hasMultipleUnits =
    memberships.length > 1 || (memberships[0]?.stores.length ?? 0) > 1;

  const webShortcut = (path: string, label: string) => {
    const expectedContext = scope
      ? {
          tenantId: scope.tenantId,
          storeId: scope.storeId,
          ...(session?.user?.id ? { userId: session.user.id } : {}),
        }
      : undefined;
    const built = tryBuildMerchantWebUrl(path, undefined, undefined, expectedContext);
    return () => {
      if (!built.ok || !scope) return;
      setPendingWebShortcut({ label, url: built.url });
    };
  };

  const sections: MoreSection[] = [
    {
      title: "Operação",
      items: [
        {
          key: "sales",
          to: "/sales",
          label: "Vendas e resumo",
          hint: "Faturamento, ticket médio e canais de venda",
          icon: BarChart3,
          show: can(Permissions.ORDERS_VIEW),
        },
        {
          key: "printing",
          to: "/printing",
          label: "Central de impressão",
          hint: "Impressoras Bluetooth, dispositivo e fila",
          icon: Printer,
          show: can(Permissions.PRINTING_VIEW),
        },
      ],
    },
    {
      title: "Gestão",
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
      title: "Configurações",
      items: [
        {
          key: "settings-home",
          to: "/settings",
          label: "Configurações da loja",
          hint: "Horários, entrega, áreas, pagamentos, visual e QR Code",
          icon: Settings,
          show:
            can(Permissions.STORE_SETTINGS_MANAGE) ||
            can(Permissions.STORE_VIEW) ||
            can(Permissions.TENANT_VIEW),
        },
      ],
    },
    {
      title: "Conta e suporte",
      items: [
        {
          key: "account",
          to: "/account",
          label: "Conta, tema e preferências",
          hint: "Tema claro, escuro ou automático, alertas e sessão",
          icon: UserRound,
          show: true,
        },
      ],
    },
    {
      title: "Painel Web (Recursos avançados)",
      items: webOrigin.ok
        ? [
            {
              key: "web-pos",
              onClick: webShortcut("/pos", "PDV de Balcão"),
              label: "PDV de Balcão",
              hint: "Lançar vendas presenciais no navegador seguro",
              icon: Calculator,
              show: can(Permissions.POS_ACCESS) && hasModule("pos") && hasModule("orders"),
            },
            {
              key: "web-cash",
              onClick: webShortcut("/cash", "Caixa e Pagamentos"),
              label: "Caixa e Pagamentos",
              hint: "Abertura, sangrias, suprimentos e fechamento",
              icon: Wallet,
              show: can(Permissions.CASH_VIEW) && hasModule("catalog"),
            },
            {
              key: "web-kds",
              onClick: webShortcut("/kds", "KDS Cozinha"),
              label: "KDS Cozinha",
              hint: "Fila de preparo e status de produção",
              icon: ChefHat,
              show: can(Permissions.KDS_VIEW) && hasModule("kds") && hasModule("orders"),
            },
            {
              key: "web-team",
              onClick: webShortcut("/settings/team", "Equipe e Permissões"),
              label: "Equipe e Permissões",
              hint: "Convites, papéis RBAC e vínculo por unidade",
              icon: Users,
              show: can(Permissions.TENANT_MEMBERS_MANAGE),
            },
            {
              key: "web-integrations",
              onClick: webShortcut("/integrations", "Integrações"),
              label: "Integrações",
              hint: "Hub de integrações e mapeamentos",
              icon: Plug,
              show:
                can(Permissions.INTEGRATIONS_VIEW) &&
                hasModule("integrations") &&
                hasModule("orders"),
            },
            {
              key: "web-support",
              onClick: webShortcut("/support", "Ajuda e Suporte"),
              label: "Ajuda e Suporte",
              hint: "Chamados técnicos e comerciais",
              icon: LifeBuoy,
              show: can(Permissions.STORE_VIEW),
            },
          ]
        : [],
    },
  ];

  const visibleSections = sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => item.show),
    }))
    .filter((section) => section.items.length > 0);

  return (
    <div className="settings-page">
      <header className="settings-header">
        <div>
          <p className="eyebrow">{scope?.tenantName || "PEDEHUB"}</p>
          <h1>Mais</h1>
          <p>{scope?.storeName || "Central de acesso da unidade"}</p>
        </div>
      </header>
      <div className="more-sections">
        {visibleSections.map((section) => (
          <section className="more-section" key={section.title}>
            <h2 className="more-section-title">{section.title}</h2>
            <nav className="settings-menu-grid" aria-label={section.title}>
              {section.items.map((item) => {
                const Icon = item.icon;
                const content = (
                  <>
                    <span className="settings-menu-icon" aria-hidden="true">
                      <Icon size={20} />
                    </span>
                    <span className="settings-menu-text">
                      <strong>{item.label}</strong>
                      <span>{item.hint}</span>
                    </span>
                    {item.externalUrl ? (
                      <ExternalLink size={17} color="var(--muted)" aria-hidden="true" />
                    ) : (
                      <ChevronRight size={18} color="var(--muted)" aria-hidden="true" />
                    )}
                  </>
                );
                if (item.externalUrl) {
                  return (
                    <a
                      className="settings-menu-item"
                      key={item.key}
                      href={item.externalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {content}
                    </a>
                  );
                }
                if (item.to) {
                  return (
                    <Link className="settings-menu-item" key={item.key} to={item.to}>
                      {content}
                    </Link>
                  );
                }
                return (
                  <button
                    type="button"
                    className="settings-menu-item settings-menu-btn"
                    key={item.key}
                    onClick={item.onClick}
                  >
                    {content}
                  </button>
                );
              })}
            </nav>
            {section.title.startsWith("Painel Web") && (
              <p className="muted" style={{ fontSize: "0.78rem", marginTop: "0.5rem" }}>
                Estes recursos abrem o PedeHub Web no navegador seguro do celular (pode exigir login web).
              </p>
            )}
          </section>
        ))}
        {!webOrigin.ok && (
          <section className="more-section">
            <h2 className="more-section-title">Painel Web (Recursos avançados)</h2>
            <Message>{webOrigin.reason}</Message>
          </section>
        )}
        {webOrigin.ok && entitlements.status === "error" && (
          <section className="more-section">
            <p className="muted" style={{ fontSize: "0.8rem" }}>
              Alguns atalhos que dependem dos módulos do plano estão temporariamente
              indisponíveis até a confirmação de entitlements.
            </p>
          </section>
        )}
      </div>
      <Sheet
        open={Boolean(pendingWebShortcut)}
        onClose={() => setPendingWebShortcut(null)}
        title="Abrir Painel Web no navegador"
      >
        {pendingWebShortcut && (
          <div className="stack-gap" style={{ paddingBottom: "0.5rem" }}>
            <div className="section-card" style={{ margin: 0 }}>
              <div className="toggle-row">
                <span>Empresa no app</span>
                <strong>{scope?.tenantName || "Não identificada"}</strong>
              </div>
              <div className="toggle-row">
                <span>Unidade no app</span>
                <strong>{scope?.storeName || "Não identificada"}</strong>
              </div>
              <div className="toggle-row">
                <span>Destino</span>
                <strong>{pendingWebShortcut.label}</strong>
              </div>
            </div>
            <Message>
              O navegador usa uma sessão independente. Antes de realizar operações
              críticas, confira no topo do Painel Web se a empresa e a unidade acima
              estão selecionadas. Nenhuma credencial é enviada na URL.
            </Message>
            <div className="row-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setPendingWebShortcut(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  const target = pendingWebShortcut.url;
                  setPendingWebShortcut(null);
                  window.open(target, "_blank", "noopener,noreferrer");
                }}
              >
                <ExternalLink size={16} />
                Abrir no navegador
              </button>
            </div>
          </div>
        )}
      </Sheet>
    </div>
  );
}

export const navIcons = { Store, BarChart3, UtensilsCrossed };

import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  Building2,
  Calculator,
  Check,
  ChefHat,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  LifeBuoy,
  Moon,
  PauseCircle,
  PlayCircle,
  Plug,
  Power,
  Printer,
  Receipt,
  Settings,
  ShoppingBag,
  Store,
  Sun,
  Tag,
  UserCheck,
  UserRound,
  Users,
  UtensilsCrossed,
  Wallet,
} from "lucide-react";
import {
  describeStoreOperatingState,
  type CommercialDashboardResponse,
  type DashboardPeriod,
  type OperationalNotificationsFeedResponse,
  type PaymentsListResponse,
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
  HeroMetricCard,
  MetricCard,
  SectionHeader,
  SettingsGroup,
  SettingsItem,
} from "./ui/domain";
import {
  buildPaymentBreakdownBars,
  computeSalesChartModel,
} from "./ui/redesign-helpers";
import {
  DataState,
  EmptyState,
  Message,
  PageHeader,
  SegmentedControl,
  Sheet,
  money,
  useCan,
  useOnline,
  useResource,
} from "./ui/kit";

const PERIOD_ITEMS: ReadonlyArray<{ id: DashboardPeriod; label: string }> = [
  { id: "today", label: "Hoje" },
  { id: "7d", label: "7 dias" },
  { id: "30d", label: "30 dias" },
];

const STATUS_BREAKDOWN_LABELS: Array<{ key: keyof CommercialDashboardResponse["byStatus"]; label: string }> = [
  { key: "pending", label: "Novos" },
  { key: "accepted", label: "Aceitos" },
  { key: "preparing", label: "Em preparo" },
  { key: "ready", label: "Prontos" },
  { key: "dispatched", label: "Em entrega" },
  { key: "delivered", label: "Concluídos" },
  { key: "canceled", label: "Cancelados" },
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
        <span className="unit-pill-left">
          <Store size={15} className="unit-pill-icon" aria-hidden="true" />
          <span className="unit-pill-label">{scope.storeName}</span>
        </span>
        <ChevronDown size={15} className="unit-pill-chevron" aria-hidden="true" />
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
          <div className="ds-settings-group" key={m.tenantId}>
            <h3 className="ds-settings-group-title">{m.tenantName}</h3>
            <div className="ds-settings-card">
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
                    <span className="store-option-icon" aria-hidden="true">
                      <Store size={17} />
                    </span>
                    <span>{s.storeName}</span>
                    {active ? (
                      <Check size={18} color="var(--accent)" />
                    ) : (
                      <ChevronRight size={18} color="var(--muted)" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </Sheet>
    </>
  );
}

/** Topbar alert center button with live unread indicator. */
export function AlertBell() {
  const navigate = useNavigate();
  const q = useResource<OperationalNotificationsFeedResponse>(
    "operational-alert-feed",
    "/notifications?limit=20",
    true,
    true,
  );
  const unread = q.data?.unreadCount ?? 0;
  return (
    <a
      href="#/alerts"
      onClick={(e) => {
        e.preventDefault();
        navigate("/alerts");
      }}
      className="topbar-bell"
      aria-label={
        unread > 0
          ? `Central de alertas (${unread} não lidos)`
          : "Central de alertas"
      }
    >
      <Bell size={19} />
      {unread > 0 && (
        <span className="bell-badge">{unread > 99 ? "99+" : unread}</span>
      )}
    </a>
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
      title={
        dark
          ? "Tema escuro ativo (toque para claro)"
          : "Tema claro ativo (toque para escuro)"
      }
      onClick={() => {
        const next = toggleLightDark(pref);
        setPref(next);
        persistThemePreference(next, applyTheme);
        window.dispatchEvent(new Event("pedehub:theme-changed"));
      }}
    >
      {dark ? <Sun size={18} /> : <Moon size={18} />}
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

  const allowedActions: StoreStatusActionKind[] = data
    ? getAllowedStoreActions(data)
    : [];

  const applyAction = async (action: StoreStatusActionKind) => {
    if (!data || busy || !online || !canManage) return;
    if (action === "close") {
      if (
        !window.confirm(
          "Fechar a loja agora? Novos pedidos do Cardápio Digital serão bloqueados.",
        )
      ) {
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
      void queries.invalidateQueries({
        queryKey: [scope.tenantId, scope.storeId, "operating"],
      });
      setOpen(false);
    } catch (e) {
      setErr(
        e instanceof Error
          ? e.message
          : "Não foi possível atualizar o estado operacional.",
      );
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
            Configurar horários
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
                      <strong>Pausar temporariamente:</strong> suspende o
                      recebimento de novos pedidos sem alterar sua grade de
                      horários.
                    </p>
                    <div className="chips" role="group" aria-label="Duração da pausa">
                      {PAUSE_DURATIONS.map((opt) => (
                        <button
                          key={String(opt.value)}
                          type="button"
                          className={
                            pauseMinutes === opt.value ? "chip active" : "chip"
                          }
                          onClick={() => setPauseMinutes(opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="ds-btn ds-btn-full"
                      style={{
                        background: "#D97706",
                        color: "#FFFFFF",
                        border: 0,
                      }}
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
                    className="ds-btn ds-btn-primary ds-btn-full"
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
                    className="ds-btn ds-btn-primary ds-btn-full"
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
                    className="ds-btn ds-btn-danger ds-btn-full"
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
                Seu papel permite visualizar o estado operacional, mas não
                alterá-lo.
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

/** Vertical SVG bar chart strictly representing real dailySeries data. */
function SalesDailyBarChart({
  dailySeries,
}: {
  dailySeries: CommercialDashboardResponse["dailySeries"];
}) {
  const model = computeSalesChartModel(dailySeries);
  if (!model.bars.length) return null;

  const isDense = model.bars.length > 10;
  const width = Math.max(320, isDense ? model.bars.length * 36 + 52 : 340);
  const height = 210;
  const padLeft = 44;
  const padRight = 10;
  const padTop = 26;
  const padBottom = 42;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const slotW = plotW / model.bars.length;
  const barW = Math.min(34, Math.max(10, slotW * 0.64));

  return (
    <div className="sales-chart-scroll">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="sales-chart-svg"
        role="img"
        aria-label="Gráfico de faturamento por dia no período selecionado"
      >
        {/* Horizontal gridlines and Y axis ticks */}
        {model.ticks.map((tick) => {
          const ratio = model.maxCents > 0 ? tick / model.maxCents : 0;
          const y = padTop + plotH - ratio * plotH;
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="var(--border)"
                strokeWidth="1"
              />
              <text
                x={padLeft - 6}
                y={y + 4}
                textAnchor="end"
                fontSize="10"
                fill="var(--muted)"
              >
                {Math.round(tick / 100)}
              </text>
            </g>
          );
        })}

        {/* Bars */}
        {model.bars.map((bar, idx) => {
          const x = padLeft + idx * slotW + (slotW - barW) / 2;
          const h = (bar.heightPct / 100) * plotH;
          const y = padTop + plotH - h;
          const showTopValue = !isDense && bar.totalCents > 0;
          const showLabel = !isDense || idx % Math.ceil(model.bars.length / 6) === 0 || idx === model.bars.length - 1;
          return (
            <g key={bar.date}>
              <rect
                x={x}
                y={bar.totalCents > 0 ? y : padTop + plotH - 2}
                width={barW}
                height={bar.totalCents > 0 ? h : 2}
                rx="6"
                ry="6"
                fill={bar.totalCents > 0 ? "var(--primary-brand)" : "var(--border)"}
              >
                <title>
                  {bar.dayShort} {bar.dateShort}: {money(bar.totalCents)} ({bar.ordersCount} pedidos)
                </title>
              </rect>
              {showTopValue && (
                <text
                  x={x + barW / 2}
                  y={Math.max(12, y - 6)}
                  textAnchor="middle"
                  fontSize="9.5"
                  fontWeight="700"
                  fill="var(--ink)"
                >
                  {money(bar.totalCents).replace("R$\u00a0", "R$")}
                </text>
              )}
              {showLabel && (
                <>
                  <text
                    x={x + barW / 2}
                    y={padTop + plotH + 16}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="600"
                    fill="var(--ink-secondary)"
                  >
                    {bar.dayShort}
                  </text>
                  <text
                    x={x + barW / 2}
                    y={padTop + plotH + 29}
                    textAnchor="middle"
                    fontSize="9.5"
                    fill="var(--muted)"
                  >
                    {bar.dateShort}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** Sales screen: real data from /orders/dashboard + real direct payment method breakdown from /payments. */
export function Sales() {
  const can = useCan();
  const navigate = useNavigate();
  const { scope } = useSession();
  const [period, setPeriod] = useState<DashboardPeriod>("today");
  const allowed =
    can(Permissions.ORDERS_VIEW) && can(Permissions.STORE_SETTINGS_MANAGE);
  const q = useResource<CommercialDashboardResponse>(
    "dashboard",
    `/orders/dashboard?period=${period}`,
    allowed,
  );
  const entitlements = useResource<{ activeModules: string[] }>(
    "sales-entitlements",
    "/entitlements",
    Boolean(scope) && allowed,
    false,
  );
  const canQueryPayments =
    allowed &&
    can(Permissions.CASH_VIEW) &&
    hasEntitledModule(
      entitlements.status,
      entitlements.data?.activeModules,
      "catalog",
    );
  const paymentsQ = useResource<PaymentsListResponse>(
    "payments-breakdown",
    `/payments?limit=1&offset=0&period=${period}`,
    canQueryPayments,
  );

  if (!allowed) {
    return (
      <div className="stack">
        <PageHeader title="Vendas" onBack={() => navigate(-1)} />
        <EmptyState
          title="Acesso restrito"
          hint="Seu papel não possui permissão para visualizar os indicadores de vendas."
        />
      </div>
    );
  }

  const d = q.data;
  const paymentMetrics = paymentsQ.data?.metrics;
  const paymentBars = paymentMetrics
    ? buildPaymentBreakdownBars(paymentMetrics)
    : null;
  const hasAnyDirectPaid = Boolean(
    paymentBars && paymentBars.some((b) => b.amountCents > 0),
  );

  return (
    <div className="stack">
      <PageHeader title="Vendas" onBack={() => navigate(-1)} />

      <SegmentedControl
        items={PERIOD_ITEMS}
        value={period}
        onChange={setPeriod}
        ariaLabel="Período de vendas"
      />

      <DataState query={q} rows={4}>
        {d && (
          <>
            <HeroMetricCard
              label="Faturamento"
              value={money(d.summary.eligibleTotalCents)}
              caption={`${d.summary.eligibleOrders} pedido(s) válidos · não cancelados`}
              icon={<Store size={58} strokeWidth={1.5} />}
            />

            <div className="sales-kpi-pair">
              <MetricCard
                label="Pedidos"
                value={d.summary.totalOrders}
                caption={`${d.summary.completedOrders} concluídos · ${d.summary.canceledOrders} cancelados`}
                icon={<ShoppingBag size={18} />}
              />
              <MetricCard
                label="Ticket médio"
                value={money(d.summary.averageTicketCents)}
                caption={`${d.fulfillment.deliveryOrders} entrega · ${d.fulfillment.pickupOrders} retirada`}
                icon={<Tag size={18} />}
              />
            </div>

            {/* Real direct payment method breakdown from existing /api/payments endpoint */}
            {canQueryPayments && paymentMetrics && (
              <section className="section-card">
                <SectionHeader
                  title="Pagamentos diretos confirmados"
                  className="mt-0 mb-0"
                />
                {hasAnyDirectPaid && paymentBars ? (
                  <div className="sales-bar-list">
                    {paymentBars.map((bar) => (
                      <div className="sales-bar-row" key={bar.key}>
                        <span>{bar.label}</span>
                        <div className="sales-bar-track" aria-hidden="true">
                          <div
                            className="sales-bar-fill"
                            style={{
                              width: `${bar.widthPct}%`,
                              opacity: bar.opacity,
                            }}
                          />
                        </div>
                        <strong className="sales-value">
                          {money(bar.amountCents)}
                        </strong>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="muted" style={{ fontSize: 13 }}>
                    Nenhum pagamento direto confirmado pela loja neste período.
                  </p>
                )}
                <small className="muted">
                  Refere-se apenas a recebimentos diretos já pagos (exclui
                  pendentes e pagamentos online de marketplaces). Total pago
                  direto: {money(paymentMetrics.paidTotalCents)}. O
                  faturamento acima considera pedidos válidos no fuso da loja.
                </small>
              </section>
            )}

            {/* Honest fallback when user lacks CASH_VIEW or payments endpoint is unavailable */}
            {(!canQueryPayments || paymentsQ.isError) &&
              d.financial.hasOnlinePaymentConfirmation && (
                <section className="section-card">
                  <div className="detail-payment-left">
                    <Receipt size={18} color="var(--accent)" />
                    <h2>Status financeiro dos pedidos</h2>
                  </div>
                  <div className="toggle-row">
                    <span>Recebido ({d.financial.paidOrdersCount})</span>
                    <strong className="tabular">
                      {money(d.financial.paidTotalCents)}
                    </strong>
                  </div>
                  <div className="toggle-row">
                    <span>Pendente ({d.financial.pendingPaymentOrdersCount})</span>
                    <strong className="tabular">
                      {money(d.financial.pendingPaymentTotalCents)}
                    </strong>
                  </div>
                  {d.financial.refundedTotalCents > 0 && (
                    <div className="toggle-row">
                      <span>Estornado</span>
                      <strong className="tabular">
                        {money(d.financial.refundedTotalCents)}
                      </strong>
                    </div>
                  )}
                </section>
              )}

            {/* Daily evolution chart strictly from real dailySeries */}
            {period !== "today" && d.dailySeries.length > 0 && (
              <section className="section-card">
                <h2>Por dia</h2>
                <SalesDailyBarChart dailySeries={d.dailySeries} />
                <small className="muted">
                  Valores em reais de pedidos válidos por dia (fuso:{" "}
                  {d.timezone}).
                </small>
              </section>
            )}

            {period === "today" && (
              <section className="section-card">
                <h2>Pedidos de hoje por etapa</h2>
                <div className="sales-bar-list">
                  {STATUS_BREAKDOWN_LABELS.map(({ key, label }) => {
                    const count = d.byStatus[key] ?? 0;
                    const max = Math.max(
                      1,
                      ...Object.values(d.byStatus).map((v) => v || 0),
                    );
                    return (
                      <div className="sales-bar-row" key={key}>
                        <span>{label}</span>
                        <div className="sales-bar-track" aria-hidden="true">
                          <div
                            className="sales-bar-fill"
                            style={{
                              width: count > 0 ? `${Math.max(4, Math.round((count / max) * 100))}%` : "0%",
                              opacity: key === "canceled" ? 0.45 : 1,
                              background:
                                key === "canceled"
                                  ? "var(--danger-solid)"
                                  : "var(--primary-brand)",
                            }}
                          />
                        </div>
                        <strong className="sales-value tabular">{count}</strong>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            <p className="muted" style={{ fontSize: 12.5, textAlign: "center" }}>
              Caixa detalhado, PDV e relatórios gerenciais completos estão
              disponíveis no Painel Web.
            </p>
          </>
        )}
      </DataState>
    </div>
  );
}

/** "Mais": central de acesso agrupada conforme design system. */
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
    const built = tryBuildMerchantWebUrl(
      path,
      undefined,
      undefined,
      expectedContext,
    );
    return () => {
      if (!built.ok || !scope) return;
      setPendingWebShortcut({ label, url: built.url });
    };
  };

  const operationItems = [
    {
      key: "sales",
      to: "/sales",
      label: "Vendas e resumo",
      hint: "Faturamento, ticket médio e pagamentos",
      icon: <BarChart3 size={18} />,
      show: can(Permissions.ORDERS_VIEW),
    },
    {
      key: "employees",
      to: "/employees",
      label: "Funcionários",
      hint: "Equipe, diárias, vales e acertos",
      icon: <UserCheck size={18} />,
      show: hasModule("employees") && can(Permissions.EMPLOYEES_VIEW),
    },
    {
      key: "printing",
      to: "/printing",
      label: "Central de impressão",
      hint: "Impressoras Bluetooth, configurações e atividade",
      icon: <Printer size={18} />,
      show: can(Permissions.PRINTING_VIEW),
    },
    {
      key: "settings-home",
      to: "/settings",
      label: "Configurações da loja",
      hint: "Horários, entrega, áreas, visual e QR Code",
      icon: <Settings size={18} />,
      show:
        can(Permissions.STORE_SETTINGS_MANAGE) ||
        can(Permissions.STORE_VIEW) ||
        can(Permissions.TENANT_VIEW),
    },
  ].filter((item) => item.show);

  const accountItems = [
    {
      key: "company",
      to: "/settings/company",
      label: "Dados da empresa",
      hint: scope?.tenantName || "Nome comercial e CPF/CNPJ",
      icon: <Building2 size={18} />,
      show: can(Permissions.TENANT_VIEW),
    },
    {
      key: "store",
      to: "/settings/store",
      label: "Dados da unidade",
      hint: scope?.storeName || "Endereço, telefone e unidades",
      icon: <Store size={18} />,
      show: can(Permissions.STORE_VIEW),
    },
    {
      key: "switch-unit",
      onClick: () => void chooseContext(),
      label: "Trocar empresa ou unidade",
      hint: `${scope?.tenantName || "Empresa"} · ${scope?.storeName || "Unidade"}`,
      icon: <ArrowLeftRight size={18} />,
      show: hasMultipleUnits,
    },
    {
      key: "account",
      to: "/account",
      label: "Conta, tema e preferências",
      hint: "Claro, escuro ou automático, alertas e sessão",
      icon: <UserRound size={18} />,
      show: true,
    },
  ].filter((item) => item.show);

  const webItems = webOrigin.ok
    ? [
        {
          key: "web-pos",
          onClick: webShortcut("/pos", "PDV de Balcão"),
          label: "PDV de Balcão",
          hint: "Vendas presenciais no navegador seguro",
          icon: <Calculator size={18} />,
          show:
            can(Permissions.POS_ACCESS) &&
            hasModule("pos") &&
            hasModule("orders"),
        },
        {
          key: "web-cash",
          onClick: webShortcut("/cash", "Caixa e Pagamentos"),
          label: "Caixa e Pagamentos",
          hint: "Abertura, sangrias, suprimentos e fechamento",
          icon: <Wallet size={18} />,
          show: can(Permissions.CASH_VIEW) && hasModule("catalog"),
        },
        {
          key: "web-kds",
          onClick: webShortcut("/kds", "KDS Cozinha"),
          label: "KDS Cozinha",
          hint: "Fila de preparo e status de produção",
          icon: <ChefHat size={18} />,
          show:
            can(Permissions.KDS_VIEW) &&
            hasModule("kds") &&
            hasModule("orders"),
        },
        {
          key: "web-team",
          onClick: webShortcut("/settings/team", "Equipe e Permissões"),
          label: "Equipe e Permissões",
          hint: "Convites, papéis RBAC e vínculo por unidade",
          icon: <Users size={18} />,
          show: can(Permissions.TENANT_MEMBERS_MANAGE),
        },
        {
          key: "web-integrations",
          onClick: webShortcut("/integrations", "Integrações"),
          label: "Integrações",
          hint: "Hub de integrações e mapeamentos",
          icon: <Plug size={18} />,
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
          icon: <LifeBuoy size={18} />,
          show: can(Permissions.STORE_VIEW),
        },
      ].filter((item) => item.show)
    : [];

  return (
    <div className="stack">
      <div className="more-context-card">
        <span className="more-context-icon" aria-hidden="true">
          <Store size={22} />
        </span>
        <div className="more-context-body">
          <strong>{scope?.tenantName || "PedeHub"}</strong>
          <span>{scope?.storeName || "Unidade selecionada"}</span>
        </div>
        {hasMultipleUnits && (
          <button
            type="button"
            className="more-switch-btn"
            onClick={() => void chooseContext()}
          >
            Trocar unidade <ChevronRight size={15} />
          </button>
        )}
      </div>

      {operationItems.length > 0 && (
        <SettingsGroup title="Operação">
          {operationItems.map((item) => (
            <SettingsItem
              key={item.key}
              to={item.to}
              icon={item.icon}
              label={item.label}
              hint={item.hint}
            />
          ))}
        </SettingsGroup>
      )}

      <SettingsGroup title="Empresa e conta">
        {accountItems.map((item) => (
          <SettingsItem
            key={item.key}
            to={item.to}
            onClick={item.onClick}
            icon={item.icon}
            label={item.label}
            hint={item.hint}
          />
        ))}
      </SettingsGroup>

      {webItems.length > 0 && (
        <SettingsGroup
          title="Painel Web"
          footer="Estes recursos abrem o PedeHub Web no navegador seguro do celular (sessão independente, sem envio de tokens na URL)."
        >
          {webItems.map((item) => (
            <SettingsItem
              key={item.key}
              onClick={item.onClick}
              icon={item.icon}
              label={item.label}
              hint={item.hint}
              external
              trailingBadge="Web"
            />
          ))}
        </SettingsGroup>
      )}

      {!webOrigin.ok && (
        <SettingsGroup title="Painel Web">
          <div style={{ padding: 14 }}>
            <Message>{webOrigin.reason}</Message>
          </div>
        </SettingsGroup>
      )}

      {webOrigin.ok && entitlements.status === "error" && (
        <p className="muted" style={{ fontSize: 12 }}>
          Alguns atalhos dependentes do plano estão temporariamente ocultos até
          a confirmação de entitlements.
        </p>
      )}

      <Sheet
        open={Boolean(pendingWebShortcut)}
        onClose={() => setPendingWebShortcut(null)}
        title="Abrir Painel Web no navegador"
        footer={
          pendingWebShortcut && (
            <>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setPendingWebShortcut(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  const target = pendingWebShortcut.url;
                  setPendingWebShortcut(null);
                  window.open(target, "_blank", "noopener,noreferrer");
                }}
              >
                <ExternalLink size={16} />
                Abrir no navegador
              </button>
            </>
          )
        }
      >
        {pendingWebShortcut && (
          <div className="stack">
            <div className="section-card">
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
              O navegador usa uma sessão independente. Antes de realizar
              operações críticas, confira no topo do Painel Web se a empresa e a
              unidade acima estão selecionadas. Nenhuma credencial é enviada na
              URL.
            </Message>
          </div>
        )}
      </Sheet>
    </div>
  );
}

export const navIcons = { Store, BarChart3, UtensilsCrossed };

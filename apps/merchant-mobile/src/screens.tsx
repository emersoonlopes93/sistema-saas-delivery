import { useCallback, useEffect, useState } from "react";
import {
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  Banknote,
  BarChart3,
  Bike,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Clock,
  CreditCard,
  History,
  Home,
  Loader2,
  Lock,
  LogOut,
  Mail,
  MapPin,
  MoreHorizontal,
  Phone,
  Printer,
  QrCode,
  ShoppingBag,
  Store,
  UserRound,
  UtensilsCrossed,
} from "lucide-react";
import { CatalogRoutes } from "./catalog";
import { EmployeesRoutes } from "./employees";
import { SettingsRoutes } from "./settings";
import { DeliveriesScreen } from "./deliveries/DeliveriesScreen";
import { FleetRadarMap } from "./deliveries/FleetRadarMap";
import { runFirstLoginPermissionsOnboarding } from "./permissions-onboarding";
import {
  AlertBell,
  More,
  Sales,
  StoreStatusControls,
  ThemeQuickToggle,
  UnitSwitcher,
} from "./shell-screens";
import { DispatchDialog } from "@saas/ui";
import {
  canAssignDriverToOrder,
  DELIVERY_AVAILABILITY_LABELS,
  getNextOrderStatus,
  isValidOrderTransition,
  parseComboCompositionSnapshot,
  pizzaHistoricalDescription,
  resolveOrderDeliveryOwnership,
  type CommercialDashboardResponse,
  type DeliveriesOverviewResponse,
  type DeliveryDriverSummary,
  type FleetOverviewResponse,
  type OperationalNotificationsFeedResponse,
  type OrderOperationalStatus,
  type StorePrinterSummary,
  type UserOperationalAlertPreferences,
} from "@saas/contracts";
import { Capacitor } from "@capacitor/core";
import { Permissions } from "@saas/permissions";
import { api, auth, authActions, configured, epoch, queries } from "./client";
import { useSession } from "./session";
import {
  BluetoothPrintNative,
  browserTest,
  Native,
  permitSessionWrites,
  secureStorage,
} from "./native";
import {
  buildBluetoothOrderPrintPayload,
  resolveTargetBluetoothPrinter,
} from "./printing";
import {
  disableLocalPush,
  enablePush,
  getDevicePreferences,
  reconcilePush,
  recoverPendingRevocations,
  revokePush,
  updateDevicePreferences,
} from "./push";
import { OperationalAlerts, testAlertSound, testAlertVoice } from "./alerts";
import { applyTheme } from "./theme";
import type { Order } from "./order-types";
import { formatOrderDeliveryAddressLines } from "./order-address";
import { App } from "@capacitor/app";
import { PrintingScreen } from "./printing-screen";
import loginHeroImg from "./assets/login-hero.jpg";
import { PedeHubLogo } from "./ui/brand";
import { AnimatedSplash } from "./ui/AnimatedSplash";
import {
  ChannelBadge,
  HeroMetricCard,
  MetricCard,
  OrderProgressStepper,
  SectionHeader,
  SettingsGroup,
} from "./ui/domain";
import {
  formatDashboardTodayLabel,
  getOrderChannelMeta,
} from "./ui/redesign-helpers";
import {
  Button,
  ConfirmationDialog,
  DataState,
  EmptyState,
  FilterChip,
  IconButton,
  Message,
  OfflineState,
  PageHeader,
  PasswordInput,
  SearchInput,
  SegmentedControl,
  StatusBadge,
  TabBar,
  money,
  useCan,
  useKeyboardOpen,
  useOnline,
  useResource,
} from "./ui/kit";
import { useToast } from "./ui/toast";
import {
  collectActiveOrders,
  countActiveOrdersByTab,
  filterOrdersForTab,
  type OrderManagerTab,
} from "./order-list";

const singular: Record<OrderOperationalStatus, string> = {
  pending: "Novo",
  accepted: "Aceito",
  preparing: "Em preparo",
  ready: "Pronto",
  dispatched: "Em entrega",
  delivered: "Concluído",
  canceled: "Cancelado",
};

const statusTone: Record<
  OrderOperationalStatus,
  "pending" | "info" | "preparing" | "success" | "danger"
> = {
  pending: "pending",
  accepted: "info",
  preparing: "preparing",
  ready: "success",
  dispatched: "info",
  delivered: "success",
  canceled: "danger",
};

const payments: Record<string, string> = {
  pix: "Pix",
  cash: "Dinheiro",
  credit_card: "Cartão de crédito",
  debit_card: "Cartão de débito",
  card: "Cartão",
  online: "Pagamento online",
  voucher: "Vale",
  meal_voucher: "Vale-refeição",
  food_voucher: "Vale-alimentação",
  other: "Outro",
  pending: "Pendente",
  paid: "Pago",
  approved: "Aprovado",
  authorized: "Autorizado",
  refunded: "Estornado",
  failed: "Falhou",
  canceled: "Cancelado",
  unpaid: "Não pago",
};

const translated = (
  value: string | null | undefined,
  map: Record<string, string>,
) => (value ? map[value] || "Não informado" : "Não informado");

const actions: Partial<Record<OrderOperationalStatus, string>> = {
  accepted: "Aceitar pedido",
  preparing: "Iniciar preparo",
  ready: "Marcar pronto",
  dispatched: "Despachar pedido",
  delivered: "Concluir pedido",
};

const APP_ENV = (import.meta.env.VITE_APP_ENV || "dev").trim().toLowerCase();
const IS_PROD_ENV = APP_ENV === "production" || APP_ENV === "prod";

export function MobileApp() {
  const { session, loading, scope, error } = useSession();
  const [bootSplash, setBootSplash] = useState(() => !browserTest);

  useEffect(() => {
    if (!bootSplash) return;
    const timer = window.setTimeout(() => setBootSplash(false), 1200);
    return () => window.clearTimeout(timer);
  }, [bootSplash]);
  const navigate = useNavigate();
  const location = useLocation();
  useKeyboardOpen();

  const isMoreRoute = [
    "/more",
    "/sales",
    "/settings",
    "/printing",
    "/alerts",
    "/account",
  ].some(
    (prefix) =>
      location.pathname === prefix ||
      location.pathname.startsWith(`${prefix}/`),
  );
  const [online, setOnline] = useState(navigator.onLine);
  const [reconnecting, setReconnecting] = useState(false);

  // Solicita automaticamente as permissões necessárias no primeiro login do tenant
  useEffect(() => {
    if (!session?.user?.id || !scope) return;
    void runFirstLoginPermissionsOnboarding(session.user.id, scope);
  }, [session?.user?.id, scope?.tenantId, scope?.storeId]);

  useEffect(() => {
    let active = true;
    const changed = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) {
        setReconnecting(true);
        void queries.invalidateQueries().finally(() => {
          if (active) setReconnecting(false);
        });
        if (scope) void reconcilePush(scope).catch(() => undefined);
        void recoverPendingRevocations();
      }
    };
    window.addEventListener("online", changed);
    window.addEventListener("offline", changed);
    const listener = browserTest
      ? null
      : App.addListener("backButton", ({ canGoBack }) => {
          if (window.location.hash !== "#/" && canGoBack) navigate(-1);
          else void App.minimizeApp();
        });
    const foreground = browserTest
      ? null
      : App.addListener("appStateChange", ({ isActive }) => {
          if (isActive && scope) {
            void queries.invalidateQueries();
            void reconcilePush(scope).catch(() => undefined);
          }
        });
    const push = browserTest
      ? null
      : Native.addListener("pushEvent", (e) => {
          void secureStorage.getItem("installation").then((raw) => {
            if (!active || !raw || !scope) return;
            const i = JSON.parse(raw);
            if (
              !i.consent ||
              i.installationId !== e.installationId ||
              String(i.expectedGeneration) !== e.generation
            )
              return;
            void queries.invalidateQueries();
            if (e.tapped) navigate("/alerts");
          });
        });
    const rotated = browserTest
      ? null
      : Native.addListener("pushTokenRotated", () => {
          if (scope) void reconcilePush(scope).catch(() => undefined);
        });
    return () => {
      active = false;
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
      void listener?.then((l) => l.remove());
      void foreground?.then((l) => l.remove());
      void push?.then((l) => l.remove());
      void rotated?.then((l) => l.remove());
    };
  }, [navigate, scope]);

  // Share pending badge query with bottom nav (reuses cached query key from Dashboard)
  const canOrders = Boolean(scope);
  const navOrdersQ = useResource<{ items: Order[]; total: number }>(
    "active",
    "/orders?active=true&limit=100",
    canOrders,
    false,
  );
  const pendingBadgeCount =
    navOrdersQ.data?.items.filter((o) => o.operational_status === "pending")
      .length ?? 0;

  if (loading || bootSplash) {
    return <AnimatedSplash error={error} />;
  }
  if (!session) return <Login />;
  if (window.location.hash === "#/recover") return <PasswordRecovery />;
  if (!scope) return <ContextPicker />;

  const navItems = [
    { path: "/", title: "Início", Icon: Home, badge: 0 },
    {
      path: "/orders",
      title: "Pedidos",
      Icon: ClipboardList,
      badge: pendingBadgeCount,
    },
    { path: "/deliveries", title: "Entregas", Icon: Bike, badge: 0 },
    { path: "/catalog", title: "Cardápio", Icon: UtensilsCrossed, badge: 0 },
    { path: "/more", title: "Mais", Icon: MoreHorizontal, badge: 0 },
  ];

  return (
    <>
      <header className="topbar">
        <div className="topbar-row-main">
          <NavLink to="/" className="topbar-brand-link" aria-label="PedeHub Gestor">
            <PedeHubLogo size="sm" showEnvBadge />
          </NavLink>
          <div className="topbar-actions">
            <ThemeQuickToggle />
            <AlertBell />
          </div>
        </div>
        <div className="topbar-row-context">
          <UnitSwitcher />
          <StoreStatusControls />
        </div>
      </header>
      <OperationalAlerts
        key={`${session.user.id}:${scope.tenantId}:${scope.storeId}`}
      />
      {!online && <OfflineState />}
      {online && reconnecting && (
        <div className="ds-banner" role="status" style={{ background: "var(--info-bg)", color: "var(--info-ink)" }}>
          <Loader2 size={15} />
          <span>Reconectando… Atualizando a operação com o servidor.</span>
        </div>
      )}
      {error && (
        <div style={{ padding: "10px 14px 0" }}>
          <Message error>{error}</Message>
        </div>
      )}
      <main key={`${scope.tenantId}:${scope.storeId}`}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/orders" element={<Orders />} />
          <Route path="/orders/:id" element={<OrderDetail />} />
          <Route path="/deliveries" element={<DeliveriesScreen />} />
          <Route path="/catalog/*" element={<CatalogRoutes />} />
          <Route path="/employees/*" element={<EmployeesRoutes />} />
          <Route path="/sales" element={<Sales />} />
          <Route path="/more" element={<More />} />
          <Route path="/settings/*" element={<SettingsRoutes />} />
          <Route path="/alerts" element={<Alerts />} />
          <Route path="/account" element={<Account />} />
          <Route path="/printing" element={<PrintingScreen />} />
          <Route path="*" element={<Dashboard />} />
        </Routes>
      </main>
      <nav className="bottom-nav" aria-label="Navegação principal">
        {navItems.map(({ path, title, Icon, badge }) => (
          <NavLink
            key={path}
            to={path}
            end={path === "/"}
            className={({ isActive }) =>
              isActive || (path === "/more" && isMoreRoute)
                ? "active"
                : undefined
            }
          >
            <span className="nav-icon-wrap">
              <Icon size={21} strokeWidth={2.1} />
              {badge > 0 && (
                <span className="nav-badge" aria-label={`${badge} novos`}>
                  {badge > 99 ? "99+" : badge}
                </span>
              )}
            </span>
            <span className="nav-label">{title}</span>
          </NavLink>
        ))}
      </nav>
    </>
  );
}

function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [isSuccessMsg, setIsSuccessMsg] = useState(false);
  const { error } = useSession();

  async function submit(reset = false) {
    if (reset && !email.trim()) {
      setIsSuccessMsg(false);
      setMessage("Informe seu e-mail acima para receber o link de redefinição.");
      return;
    }
    setBusy(true);
    setMessage("");
    setIsSuccessMsg(false);
    try {
      if (!configured)
        throw new Error("Chave pública Supabase não configurada.");
      permitSessionWrites(true);
      const r = await authActions.run(async () => {
        permitSessionWrites(true);
        return reset
          ? await auth.auth.resetPasswordForEmail(email.trim(), {
              redirectTo: "https://pedehub.vercel.app/mobile/auth/callback",
            })
          : await auth.auth.signInWithPassword({ email: email.trim(), password });
      });
      if (r.error) throw r.error;
      if (reset) {
        setIsSuccessMsg(true);
        setMessage("Se a conta existir, enviaremos instruções para o e-mail.");
      }
    } catch (e) {
      setIsSuccessMsg(false);
      setMessage(e instanceof Error ? e.message : "Não foi possível entrar.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-left-panel">
        <div className="auth-hero-band">
          <svg
            className="auth-hero-waves"
            viewBox="0 0 400 180"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path
              d="M-20,60 C80,10 180,110 320,30 C370,0 410,40 430,20"
              fill="none"
              stroke="var(--primary-soft-border)"
              strokeWidth="1.5"
            />
            <path
              d="M-20,100 C90,40 200,150 350,60 C390,35 420,70 440,55"
              fill="none"
              stroke="var(--primary-soft-border)"
              strokeWidth="1.2"
            />
          </svg>
          <PedeHubLogo size="lg" />
        </div>
        <div className="auth-hero-photo-wrap">
          <img
            src={loginHeroImg}
            alt="Gestor de restaurante sorrindo em ambiente operacional"
            className="auth-hero-photo"
          />
        </div>
      </div>

      <div className="auth-card">
        <div className="auth-card-inner">
          <h1>Bem-vindo ao PedeHub</h1>
          <p className="auth-subtitle">Entre para gerenciar sua operação.</p>

          <form
            className="auth-form"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <label className="auth-field">
              <span>E-mail</span>
              <div className="ds-input-wrap">
                <span className="ds-input-icon" aria-hidden="true">
                  <Mail size={18} />
                </span>
                <input
                  type="email"
                  inputMode="email"
                  autoComplete="username"
                  placeholder="seu@email.com"
                  required
                  className="ds-input has-leading"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </label>

            <label className="auth-field">
              <span>Senha</span>
              <PasswordInput
                leadingIcon={<Lock size={18} />}
                autoComplete="current-password"
                placeholder="Sua senha"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>

            <div className="auth-forgot-row">
              <button
                className="auth-forgot-btn"
                type="button"
                disabled={busy || !configured}
                onClick={() => void submit(true)}
              >
                Esqueci minha senha
              </button>
            </div>

            {(message || error) && (
              <Message error={!isSuccessMsg}>{message || error}</Message>
            )}

            <Button
              variant="primary"
              fullWidth
              className="auth-submit-btn"
              disabled={busy || !configured}
              type="submit"
            >
              {busy ? (
                <>
                  <Loader2 size={18} className="animate-spin" />
                  Entrando…
                </>
              ) : (
                "Entrar"
              )}
            </Button>
          </form>

          <div className="auth-secure-footer">
            <Lock size={14} aria-hidden="true" />
            <span>Conexão segura</span>
            {!IS_PROD_ENV && (
              <span className="ds-env-pill">{APP_ENV.toUpperCase()}</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function PasswordRecovery() {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [isErr, setIsErr] = useState(false);

  return (
    <div className="welcome">
      <div className="context-picker-head">
        <PedeHubLogo size="md" showEnvBadge />
        <h1>Nova senha</h1>
        <p className="muted">Defina uma nova senha segura para sua conta.</p>
      </div>
      <section className="panel">
        <form
          className="auth-form"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setMessage("");
            void authActions
              .run(() => auth.auth.updateUser({ password }))
              .then(({ error }) => {
                if (error) {
                  setIsErr(true);
                  setMessage("Não foi possível atualizar a senha.");
                } else {
                  setIsErr(false);
                  setMessage("Senha atualizada.");
                  window.location.hash = "/";
                }
              })
              .finally(() => setBusy(false));
          }}
        >
          <label className="auth-field">
            <span>Nova senha (mínimo 12 caracteres)</span>
            <PasswordInput
              leadingIcon={<Lock size={18} />}
              minLength={12}
              required
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {message && <Message error={isErr}>{message}</Message>}
          <Button variant="primary" fullWidth type="submit" disabled={busy}>
            {busy ? "Salvando…" : "Salvar nova senha"}
          </Button>
        </form>
      </section>
    </div>
  );
}

function ContextPicker() {
  const online = useOnline();
  const { memberships, error, select, logout, reload } = useSession();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  return (
    <div className="context-picker">
      <div className="context-picker-head">
        <PedeHubLogo size="md" showEnvBadge />
        <h1>Onde vamos operar?</h1>
        <p className="muted">Selecione a empresa e a unidade.</p>
      </div>
      {error && <Message error>{error}</Message>}
      {memberships.map((m) => (
        <SettingsGroup key={m.tenantId} title={m.tenantName}>
          {m.stores.map((s) => (
            <button
              type="button"
              className="store-option"
              disabled={busy || !online}
              key={s.storeId}
              onClick={() => {
                setBusy(true);
                void select(m, s.storeId)
                  .then(() => navigate("/"))
                  .catch(() => undefined)
                  .finally(() => setBusy(false));
              }}
            >
              <span className="store-option-icon" aria-hidden="true">
                <Store size={18} />
              </span>
              <span>{s.storeName}</span>
              <ChevronRight size={18} color="var(--muted)" />
            </button>
          ))}
        </SettingsGroup>
      ))}
      {!memberships.length && (
        <EmptyState
          title="Nenhum vínculo disponível"
          hint="Peça ao administrador para liberar acesso à sua unidade."
          action={
            <button type="button" onClick={() => void reload()}>
              Atualizar vínculos
            </button>
          }
        />
      )}
      <button type="button" className="logout" onClick={() => void logout()}>
        <LogOut size={18} />
        Sair da conta
      </button>
    </div>
  );
}

function Dashboard() {
  const can = useCan();
  const orders = useResource<{ items: Order[]; total: number }>(
    "active",
    "/orders?active=true&limit=100",
    can(Permissions.ORDERS_VIEW),
    true,
  );
  const canFinancial =
    can(Permissions.ORDERS_VIEW) && can(Permissions.STORE_SETTINGS_MANAGE);
  const dashboard = useResource<CommercialDashboardResponse>(
    "dashboard",
    "/orders/dashboard?period=today",
    canFinancial,
    true,
  );
  const pendingCount =
    orders.data?.items.filter((o) => o.operational_status === "pending")
      .length ?? 0;

  return (
    <div className="stack">
      <PageHeader
        title="Visão da operação"
        subtitle={formatDashboardTodayLabel()}
      />

      {can(Permissions.ORDERS_VIEW) ? (
        <DataState query={orders} rows={3}>
          {canFinancial && dashboard.data && (
            <HeroMetricCard
              label="Faturamento hoje"
              value={money(dashboard.data.summary.eligibleTotalCents)}
              caption={`${dashboard.data.summary.eligibleOrders} pedido(s) válidos`}
              icon={<BarChart3 size={56} strokeWidth={1.6} />}
            />
          )}

          <div className="dash-metrics-grid">
            <MetricCard
              label="Pedidos ativos"
              value={orders.data?.total ?? 0}
              caption="na unidade"
              icon={<ShoppingBag size={18} />}
            />
            <MetricCard
              label="Aguardando aceite"
              value={pendingCount}
              caption={pendingCount > 0 ? "ação necessária" : "tudo em dia"}
              icon={<Clock size={18} />}
              highlight={pendingCount > 0}
            />
            {canFinancial && dashboard.data && (
              <>
                <MetricCard
                  label="Pedidos hoje"
                  value={dashboard.data.summary.totalOrders}
                  caption={`${dashboard.data.summary.completedOrders} concluídos`}
                  icon={<ClipboardList size={18} />}
                />
                <MetricCard
                  label="Ticket médio"
                  value={money(dashboard.data.summary.averageTicketCents)}
                  caption="hoje"
                  icon={<CreditCard size={18} />}
                />
              </>
            )}
          </div>

          <div className="quick-actions-grid" aria-label="Ações rápidas">
            <NavLink className="quick-action-tile" to="/orders">
              <ShoppingBag size={21} />
              <span>Pedidos</span>
            </NavLink>
            {can(Permissions.CATALOG_VIEW) && (
              <NavLink className="quick-action-tile" to="/catalog">
                <UtensilsCrossed size={21} />
                <span>Cardápio</span>
              </NavLink>
            )}
            {can(Permissions.STORE_SETTINGS_MANAGE) && (
              <NavLink className="quick-action-tile" to="/sales">
                <BarChart3 size={21} />
                <span>Vendas</span>
              </NavLink>
            )}
            {can(Permissions.PRINTING_VIEW) && (
              <NavLink className="quick-action-tile is-accent" to="/printing">
                <Printer size={21} />
                <span>Impressão</span>
              </NavLink>
            )}
          </div>

          <SectionHeader
            title="Pedidos recentes"
            action={
              <NavLink to="/orders">
                Ver todos <ChevronRight size={15} />
              </NavLink>
            }
          />
          {orders.data?.items.length ? (
            <div className="recent-orders-list">
              {orders.data.items.slice(0, 4).map((o) => (
                <NavLink
                  key={o.id}
                  to={`/orders/${o.id}`}
                  className="recent-order-row"
                >
                  <span className="recent-order-icon" aria-hidden="true">
                    <ShoppingBag size={19} />
                  </span>
                  <div className="recent-order-body">
                    <strong className="tabular">#{o.order_number}</strong>
                    <span>{o.customer_name}</span>
                  </div>
                  <div className="recent-order-right">
                    <strong className="tabular">{money(o.total_cents)}</strong>
                    <ChevronRight size={16} color="var(--muted)" />
                  </div>
                </NavLink>
              ))}
            </div>
          ) : (
            <EmptyState
              title="Tudo em dia"
              hint="Novos pedidos aparecerão aqui automaticamente."
              icon={<CheckCircle2 size={24} />}
            />
          )}
          {(orders.data?.total ?? 0) > 100 && (
            <p className="muted" style={{ fontSize: 12 }}>
              Contagens por etapa limitadas aos 100 pedidos consultados.
            </p>
          )}
        </DataState>
      ) : (
        <EmptyState
          title="Acesso restrito"
          hint="Seu papel não possui acesso à listagem de pedidos."
        />
      )}
    </div>
  );
}

function formatOrderElapsed(createdAt: string): string {
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs)) return "";
  const diffMin = Math.max(0, Math.floor((Date.now() - createdMs) / 60_000));
  if (diffMin < 1) return "agora";
  if (diffMin < 60) return `há ${diffMin} min`;
  const hours = Math.floor(diffMin / 60);
  if (hours < 24) return `há ${hours}h`;
  return new Date(createdMs).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function OrderCard({
  order: o,
  showQuickAction = false,
  onChanged,
}: {
  order: Order;
  showQuickAction?: boolean;
  onChanged?: () => void;
}) {
  const can = useCan();
  const online = useOnline();
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const itemCount = (o.order_items ?? []).reduce(
    (sum, item) => sum + (item.quantity || 1),
    0,
  );
  const next = showQuickAction
    ? getNextOrderStatus(o.operational_status, o.fulfillment_type)
    : null;
  const canAdvance =
    Boolean(next) &&
    can(Permissions.ORDERS_UPDATE_STATUS) &&
    (!o.assigned_driver_id ||
      !["dispatched", "delivered"].includes(next!) ||
      (can(Permissions.DELIVERIES_VIEW) &&
        (can(Permissions.DELIVERIES_DISPATCH) ||
          can(Permissions.DELIVERIES_COMPLETE))));
  const ownershipUnknown =
    next === "dispatched" && resolveOrderDeliveryOwnership(o) === "unknown";

  async function advanceOrder() {
    if (!next || !navigator.onLine || busy || ownershipUnknown) return;
    setBusy(true);
    setActionError("");
    const captured = epoch.generation;
    try {
      const path =
        o.assigned_driver_id &&
        o.fulfillment_type === "delivery" &&
        ["dispatched", "delivered"].includes(next)
          ? `/deliveries/orders/${o.id}/status`
          : `/orders/${o.id}/status`;
      await api(path, {
        method: "PATCH",
        body: {
          expectedStatus: o.operational_status,
          nextStatus: next,
        },
      });
      epoch.assert(captured);
      await queries.invalidateQueries();
      showToast({
        title: `Pedido #${o.order_number}: ${singular[next]}`,
        tone: "success",
      });
      onChanged?.();
    } catch (e) {
      if (captured === epoch.generation) {
        setActionError(
          e instanceof Error
            ? e.message
            : "Não foi possível atualizar o pedido.",
        );
      }
    } finally {
      if (captured === epoch.generation) setBusy(false);
    }
  }

  return (
    <article className="order-card">
      <NavLink className="order-card-link" to={`/orders/${o.id}`}>
        <div className="order-card-top">
          <div className="order-card-id">
            <strong>#{o.order_number}</strong>
            <ChannelBadge
              source={o.source}
              externalProvider={o.external_provider}
            />
          </div>
          <StatusBadge tone={statusTone[o.operational_status]}>
            {singular[o.operational_status]}
          </StatusBadge>
        </div>
        <div className="order-card-meta-row">
          <div className="order-card-customer">
            <UserRound size={14} aria-hidden="true" />
            <span>{o.customer_name}</span>
          </div>
          <small className="order-time">
            {formatOrderElapsed(o.created_at)}
          </small>
        </div>
        <div className="order-items-preview">
          <ShoppingBag size={14} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            {o.order_items
              ?.map((i) => `${i.quantity}× ${i.product_name}`)
              .join(" · ") || "Ver detalhes do pedido"}
          </span>
        </div>
        <div className="order-card-footer">
          <span className="order-card-fulfillment">
            {o.fulfillment_type === "delivery" ? (
              <Bike size={14} aria-hidden="true" />
            ) : (
              <Store size={14} aria-hidden="true" />
            )}
            <span>
              {o.fulfillment_type === "delivery" ? "Entrega" : "Retirada"}
              {itemCount > 0
                ? ` · ${itemCount} ${itemCount === 1 ? "item" : "itens"}`
                : ""}
            </span>
          </span>
          <strong className="order-card-total tabular">
            {money(o.total_cents)}
          </strong>
        </div>
      </NavLink>
      {actionError && <Message error>{actionError}</Message>}
      {canAdvance && next && actions[next] && (
        <button
          type="button"
          className="ds-btn ds-btn-primary order-quick-btn"
          disabled={busy || !online || ownershipUnknown}
          title={
            ownershipUnknown
              ? "Abra o pedido para definir a responsabilidade da entrega"
              : undefined
          }
          onClick={() => void advanceOrder()}
        >
          {busy ? "Atualizando…" : actions[next]}
        </button>
      )}
    </article>
  );
}

const ACTIVE_ORDER_TABS: ReadonlyArray<{
  id: Exclude<OrderManagerTab, "history">;
  label: string;
  empty: string;
}> = [
  {
    id: "new",
    label: "Novos",
    empty: "Nenhum pedido novo aguardando aceite.",
  },
  {
    id: "in_progress",
    label: "Em andamento",
    empty: "Nenhum pedido aceito, em preparo ou pronto.",
  },
  {
    id: "dispatched",
    label: "Em entrega",
    empty: "Nenhum pedido em entrega no momento.",
  },
];

function Orders() {
  const [tab, setTab] = useState<OrderManagerTab>("new");
  const [search, setSearch] = useState("");
  const [fulfillment, setFulfillment] = useState("");
  const [source, setSource] = useState("");
  const [historyStatus, setHistoryStatus] = useState<
    "delivered" | "canceled" | ""
  >("delivered");
  const [offset, setOffset] = useState(0);
  const can = useCan();
  const { scope } = useSession();
  const [dispatchOpen, setDispatchOpen] = useState(false);
  useEffect(() => setDispatchOpen(false), [scope?.tenantId, scope?.storeId]);

  const loadDispatch = useCallback(
    async (signal: AbortSignal) => {
      const [overview, fleet] = await Promise.all([
        api<DeliveriesOverviewResponse>("/deliveries/overview", { signal }),
        api<FleetOverviewResponse>("/deliveries/fleet/overview", { signal }),
      ]);
      return {
        orders: overview.awaitingAssignment,
        drivers: fleet.drivers,
        storeOrigin: fleet.storeOrigin,
      };
    },
    [scope?.tenantId, scope?.storeId],
  );

  const submitDispatch = useCallback(
    (payload: unknown) =>
      api("/deliveries/fleet/batch-assign", { method: "POST", body: payload }),
    [scope?.tenantId, scope?.storeId],
  );

  const filters = {
    ...(fulfillment ? { fulfillment } : {}),
    ...(source ? { source } : {}),
    ...(search ? { search } : {}),
  };
  const isHistory = tab === "history";
  const historyParams = new URLSearchParams({
    limit: "30",
    offset: String(offset),
    ...(historyStatus ? { status: historyStatus } : {}),
    ...filters,
  });
  const historyQuery = useResource<{ items: Order[]; total: number }>(
    "orders-history",
    `/orders?${historyParams}`,
    can(Permissions.ORDERS_VIEW) && isHistory,
    true,
  );
  const activeKey = new URLSearchParams(filters).toString();
  const activeQuery = useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, "orders-active", activeKey],
    queryFn: ({ signal }) =>
      collectActiveOrders<Order>((cursor, l) =>
        api<{ items: Order[]; total: number }>(
          `/orders?${new URLSearchParams({
            limit: String(l),
            active: "true",
            ...filters,
            ...(cursor
              ? { beforeCreatedAt: cursor.createdAt, beforeId: cursor.id }
              : {}),
          })}`,
          { signal },
        ),
      ),
    enabled: !isHistory && can(Permissions.ORDERS_VIEW) && Boolean(scope),
    refetchInterval: (q) =>
      Math.min(30_000, 5000 * 2 ** q.state.fetchFailureCount),
    refetchIntervalInBackground: false,
  });

  const activeItems = activeQuery.data?.items ?? [];
  const activeCounts = countActiveOrdersByTab(activeItems);
  const visibleActive = isHistory ? [] : filterOrdersForTab(activeItems, tab);
  const activeTabMeta = ACTIVE_ORDER_TABS.find((t) => t.id === tab);

  const q = (isHistory ? historyQuery : activeQuery) as {
    data?: { items: Order[]; total: number; truncated?: boolean };
    isPending: boolean;
    isError: boolean;
    error: Error | null;
    refetch: () => unknown;
  };
  const displayedItems = isHistory
    ? (historyQuery.data?.items ?? [])
    : visibleActive;

  return (
    <>
      {can(Permissions.DELIVERIES_DISPATCH) && (
        <DispatchDialog
          open={dispatchOpen}
          onClose={() => setDispatchOpen(false)}
          load={loadDispatch}
          submit={submitDispatch}
          onDone={() => void activeQuery.refetch()}
          renderPreview={(snapshot, orders) => (
            <FleetRadarMap
              drivers={[]}
              runs={[]}
              storeOrigin={snapshot.storeOrigin}
              ordersById={new Map(orders.map((o) => [o.id, o]))}
            />
          )}
        />
      )}

      <PageHeader
        title={isHistory ? "Histórico" : "Pedidos"}
        onBack={isHistory ? () => setTab("new") : undefined}
        backLabel="Voltar aos pedidos ativos"
        actions={
          <>
            {can(Permissions.DELIVERIES_DISPATCH) && !isHistory && (
              <button
                type="button"
                className="compact-btn"
                onClick={() => setDispatchOpen(true)}
              >
                <Bike size={15} />
                <span>Rota</span>
              </button>
            )}
            <button
              type="button"
              className={`compact-btn ${isHistory ? "primary" : "ghost"}`}
              aria-pressed={isHistory}
              onClick={() => {
                setTab(isHistory ? "new" : "history");
                setOffset(0);
              }}
            >
              <History size={16} />
              <span>{isHistory ? "Ativos" : "Histórico"}</span>
            </button>
          </>
        }
      />

      <SearchInput
        ariaLabel="Buscar pedido ou cliente"
        placeholder="Buscar pedido ou cliente"
        value={search}
        onChange={(v) => {
          setSearch(v);
          setOffset(0);
        }}
      />

      <div className="orders-filters-row">
        <select
          aria-label="Origem do pedido"
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setOffset(0);
          }}
        >
          <option value="">Todos os canais</option>
          <option value="storefront">Cardápio digital</option>
          <option value="pos">PDV</option>
          <option value="marketplace">Marketplaces</option>
          <option value="ifood">iFood</option>
          <option value="99food">99Food</option>
        </select>
        <select
          aria-label="Modalidade do pedido"
          value={fulfillment}
          onChange={(e) => {
            setFulfillment(e.target.value);
            setOffset(0);
          }}
        >
          <option value="">Entrega e retirada</option>
          <option value="delivery">Entrega</option>
          <option value="pickup">Retirada</option>
        </select>
      </div>

      {!isHistory ? (
        <TabBar
          ariaLabel="Etapas dos pedidos"
          activeId={tab as Exclude<OrderManagerTab, "history">}
          onChange={(nextTab) => setTab(nextTab)}
          items={ACTIVE_ORDER_TABS.map((t) => ({
            id: t.id,
            label: t.label,
            count: activeQuery.data ? activeCounts[t.id] : "–",
          }))}
        />
      ) : (
        <div className="chip-row" role="group" aria-label="Filtro do histórico">
          {(
            [
              ["delivered", "Concluídos"],
              ["canceled", "Cancelados"],
              ["", "Todos"],
            ] as const
          ).map(([value, label]) => (
            <FilterChip
              key={value || "all"}
              active={historyStatus === value}
              onClick={() => {
                setHistoryStatus(value);
                setOffset(0);
              }}
            >
              {label}
            </FilterChip>
          ))}
        </div>
      )}

      {!can(Permissions.ORDERS_VIEW) ? (
        <EmptyState title="Acesso restrito" hint="Acesso a pedidos não permitido." />
      ) : (
        <DataState
          query={q}
          empty={!displayedItems.length}
          emptyText={
            activeTabMeta?.empty ||
            "Nenhum pedido encontrado para os filtros atuais."
          }
        >
          <div className="order-grid">
            {displayedItems.map((o) => (
              <OrderCard
                key={o.id}
                order={o}
                showQuickAction={!isHistory}
                onChanged={() => void q.refetch()}
              />
            ))}
          </div>
        </DataState>
      )}

      {!isHistory && activeQuery.data?.truncated && (
        <Message>
          Exibindo {activeQuery.data.items.length} de {activeQuery.data.total}{" "}
          pedidos ativos. Use os filtros para ver os demais.
        </Message>
      )}
      {isHistory && (historyQuery.data?.total ?? 0) > 0 && (
        <div className="pagination">
          <button
            type="button"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - 30))}
          >
            Anterior
          </button>
          <span className="tabular">
            {offset + 1}–{Math.min(offset + 30, historyQuery.data?.total ?? 0)}{" "}
            de {historyQuery.data?.total ?? 0}
          </span>
          <button
            type="button"
            disabled={offset + 30 >= (historyQuery.data?.total ?? 0)}
            onClick={() => setOffset(offset + 30)}
          >
            Próxima
          </button>
        </div>
      )}
    </>
  );
}

function PaymentIcon({ method }: { method?: string | null }) {
  if (method === "pix") return <QrCode size={18} />;
  if (method === "cash") return <Banknote size={18} />;
  return <CreditCard size={18} />;
}

function OrderDetail() {
  const online = useOnline();
  const { id } = useParams();
  const can = useCan();
  const q = useResource<Order>(
    "detail",
    `/orders/${id}`,
    can(Permissions.ORDERS_VIEW),
    true,
  );
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [missingBtPrinter, setMissingBtPrinter] = useState(false);
  const o = q.data;
  const printersQ = useResource<{ items: StorePrinterSummary[] }>(
    "printing-printers",
    "/printing/printers",
    can(Permissions.PRINTING_PRINT),
  );

  async function mutate(path: string, body: unknown, method = "PATCH") {
    if (!navigator.onLine || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setMissingBtPrinter(false);
    const captured = epoch.generation;
    try {
      const result = await api<{ replayed?: boolean }>(path, { method, body });
      epoch.assert(captured);
      if (path.startsWith("/printing/")) {
        if (!browserTest && Capacitor.isNativePlatform()) {
          await BluetoothPrintNative.wakeWorker().catch(() => undefined);
        }
        setNotice(
          result.replayed
            ? "Este pedido já possui impressão Bluetooth registrada. Consulte a atividade para acompanhar ou reimprimir."
            : "Impressão enviada para a fila Bluetooth.",
        );
      } else {
        showToast({ title: "Pedido atualizado.", tone: "success" });
      }
      setCancelOpen(false);
      setReason("");
    } catch (e) {
      if (captured === epoch.generation)
        setError(
          e instanceof Error
            ? e.message
            : "Resposta incerta. Consulte o estado atualizado antes de repetir.",
        );
    } finally {
      if (captured === epoch.generation) {
        await queries.invalidateQueries();
        await q.refetch();
        setBusy(false);
      }
    }
  }

  const next = o
    ? getNextOrderStatus(o.operational_status, o.fulfillment_type)
    : null;
  const canAssignDriver = Boolean(o && canAssignDriverToOrder(o));
  const drivers = useResource<DeliveryDriverSummary[]>(
    "drivers",
    "/deliveries/drivers",
    canAssignDriver && can(Permissions.DELIVERIES_DISPATCH),
  );
  const [driver, setDriver] = useState("");
  const [assignReason, setAssignReason] = useState("");

  const canAdvance =
    Boolean(o && next) &&
    can(Permissions.ORDERS_UPDATE_STATUS) &&
    (!o?.assigned_driver_id ||
      !["dispatched", "delivered"].includes(next!) ||
      (can(Permissions.DELIVERIES_VIEW) &&
        (can(Permissions.DELIVERIES_DISPATCH) ||
          can(Permissions.DELIVERIES_COMPLETE))));

  const handlePrint = async () => {
    if (!id || busy) return;
    setError("");
    setNotice("");
    setMissingBtPrinter(false);
    let selectedPrinterId: string | null = null;
    if (!browserTest && Capacitor.isNativePlatform()) {
      try {
        const status = await BluetoothPrintNative.getServiceStatus();
        selectedPrinterId = status.selectedPrinterId;
      } catch {
        selectedPrinterId = null;
      }
    }
    const target = resolveTargetBluetoothPrinter(
      printersQ.data?.items ?? [],
      selectedPrinterId,
    );
    if (!target) {
      setMissingBtPrinter(true);
      setNotice(
        "Nenhuma impressora Bluetooth ativa configurada neste aparelho. Configure uma impressora Bluetooth para imprimir pedidos.",
      );
      showToast({
        title: "Configure uma impressora Bluetooth para imprimir.",
        tone: "error",
      });
      return;
    }
    void mutate(
      `/printing/orders/${id}/enqueue`,
      buildBluetoothOrderPrintPayload(id, target),
      "POST",
    );
  };

  const payStatusRaw = (
    o?.external_payment_status ||
    o?.payment_status ||
    ""
  ).toLowerCase();
  const payBadgeTone =
    payStatusRaw === "paid" || payStatusRaw === "approved"
      ? "success"
      : payStatusRaw === "refunded" || payStatusRaw === "failed" || payStatusRaw === "canceled"
        ? "danger"
        : "warn";

  return (
    <div className="detail-stack">
      <PageHeader
        title={o ? `Pedido #${o.order_number}` : "Detalhes do pedido"}
        onBack={() => navigate(-1)}
        backLabel="Voltar aos pedidos"
        actions={
          can(Permissions.PRINTING_PRINT) && o ? (
            <IconButton
              label="Imprimir pedido"
              variant="outline"
              disabled={busy || !online}
              onClick={handlePrint}
            >
              <Printer size={18} />
            </IconButton>
          ) : undefined
        }
      />

      {error && <Message error>{error}</Message>}
      {notice && (
        <Message>
          <span>{notice}</span>
          {missingBtPrinter && (
            <button
              type="button"
              className="compact-btn primary"
              onClick={() => navigate("/printing")}
            >
              Configurar Bluetooth
            </button>
          )}
        </Message>
      )}

      <DataState query={q}>
        {o && (
          <>
            <section className="section-card">
              <div className="detail-status-meta">
                <StatusBadge tone={statusTone[o.operational_status]}>
                  {singular[o.operational_status]}
                </StatusBadge>
                <span>
                  {getOrderChannelMeta(o.source, o.external_provider).label} ·{" "}
                  {new Date(o.created_at).toLocaleTimeString("pt-BR", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              </div>
              <OrderProgressStepper
                status={o.operational_status}
                fulfillmentType={o.fulfillment_type}
              />
            </section>

            {/* Consumer & Address */}
            <section className="section-card">
              <div className="detail-customer-card">
                <div className="detail-customer-info">
                  <div className="detail-customer-row">
                    <UserRound size={17} />
                    <strong>{o.customer_name}</strong>
                  </div>
                  <div className="detail-customer-row">
                    {o.fulfillment_type === "delivery" ? (
                      <MapPin size={17} />
                    ) : (
                      <Store size={17} />
                    )}
                    <div>
                      <strong>
                        {o.fulfillment_type === "delivery"
                          ? "Entrega"
                          : "Retirada na loja"}
                      </strong>
                      {o.fulfillment_type === "delivery" && (() => {
                        const addr = formatOrderDeliveryAddressLines(o.delivery_address);
                        return (
                          <div className="detail-address-block">
                            <p className="detail-address-primary">{addr.primaryLine}</p>
                            {addr.complementLine && (
                              <p className="detail-address-line">{addr.complementLine}</p>
                            )}
                            {addr.secondaryLine && (
                              <p className="detail-address-line">{addr.secondaryLine}</p>
                            )}
                            {addr.cepLine && (
                              <p className="detail-address-line">{addr.cepLine}</p>
                            )}
                            {addr.referenceLine && (
                              <p className="detail-address-line">{addr.referenceLine}</p>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>
                {o.customer_phone && (
                  <a
                    href={`tel:${o.customer_phone}`}
                    className="ds-icon-btn ds-icon-btn-soft"
                    aria-label={`Ligar para ${o.customer_name}`}
                  >
                    <Phone size={18} />
                  </a>
                )}
              </div>
            </section>

            {/* Items & Totals */}
            <section className="section-card">
              <h2>Itens do pedido</h2>
              <div className="detail-items-list">
                {o.order_items?.map((item) => {
                  const combo =
                    item.item_kind === "combo"
                      ? parseComboCompositionSnapshot(item.composition_snapshot)
                      : null;
                  return (
                    <article className="item" key={item.id}>
                      <div className="detail-item-head">
                        <strong>
                          {item.quantity}× {item.product_name}
                        </strong>
                        {item.total_cents !== undefined && (
                          <strong className="tabular">
                            {money(item.total_cents)}
                          </strong>
                        )}
                      </div>
                      {(item.item_kind === "pizza" || item.variant_name) && (
                        <p className="muted" style={{ fontSize: 13 }}>
                          {item.item_kind === "pizza"
                            ? pizzaHistoricalDescription(item.composition_snapshot)
                            : item.variant_name}
                        </p>
                      )}
                      {combo?.components.map((c, i) => (
                        <p key={i} className="muted" style={{ fontSize: 12.5 }}>
                          • {c.productName} {c.variantName}{" "}
                          {c.modifiers
                            .map((m) => `${m.quantity}× ${m.optionName}`)
                            .join(", ")}
                        </p>
                      ))}
                      {item.order_item_modifiers?.map((m) => (
                        <p key={m.id} className="muted" style={{ fontSize: 12.5 }}>
                          + {m.quantity}× {m.modifier_name || m.option_name}
                        </p>
                      ))}
                      {item.notes && <p className="note">Obs.: {item.notes}</p>}
                    </article>
                  );
                })}
              </div>
              {o.notes && <Message>Observações: {o.notes}</Message>}

              <dl className="detail-totals">
                {[
                  ["Subtotal", o.subtotal_cents],
                  ["Entrega", o.delivery_fee_cents],
                  ["Descontos", o.discount_cents],
                  ["Total", o.total_cents],
                  ["Pago pelo cliente", o.customer_paid_cents],
                  ["A cobrar", o.amount_to_collect_cents],
                ].map(
                  ([label, value]) =>
                    typeof value === "number" && (
                      <div
                        key={String(label)}
                        className={label === "Total" ? "is-total" : undefined}
                      >
                        <dt>{label}</dt>
                        <dd className="tabular">{money(value)}</dd>
                      </div>
                    ),
                )}
              </dl>
            </section>

            {/* Payment Card */}
            <section className="section-card">
              <div className="detail-payment-bar">
                <div className="detail-payment-left">
                  <span className="detail-payment-icon" aria-hidden="true">
                    <PaymentIcon method={o.payment_method} />
                  </span>
                  <span>{translated(o.payment_method, payments)}</span>
                </div>
                <StatusBadge tone={payBadgeTone}>
                  {translated(
                    o.external_payment_status || o.payment_status,
                    payments,
                  )}
                </StatusBadge>
              </div>
            </section>

            {/* Actions Hierarchy */}
            <div className="detail-actions-stack" id="order-actions">
              {canAdvance && next && actions[next] && (
                <Button
                  variant="primary"
                  fullWidth
                  disabled={
                    busy ||
                    !online ||
                    (next === "dispatched" &&
                      resolveOrderDeliveryOwnership(o) === "unknown")
                  }
                  onClick={() =>
                    void mutate(
                      o.assigned_driver_id &&
                        o.fulfillment_type === "delivery" &&
                        ["dispatched", "delivered"].includes(next)
                        ? `/deliveries/orders/${id}/status`
                        : `/orders/${id}/status`,
                      {
                        expectedStatus: o.operational_status,
                        nextStatus: next,
                      },
                    )
                  }
                >
                  {busy ? "Atualizando…" : actions[next]}
                </Button>
              )}

              {can(Permissions.PRINTING_PRINT) && (
                <Button
                  variant="outline"
                  fullWidth
                  disabled={busy || !online}
                  onClick={handlePrint}
                >
                  <Printer size={18} />
                  Imprimir pedido
                </Button>
              )}

              {missingBtPrinter && (
                <Message error>
                  <span>
                    Nenhuma impressora Bluetooth ativa configurada neste
                    aparelho.
                  </span>
                  <button
                    type="button"
                    className="compact-btn primary"
                    onClick={() => navigate("/printing")}
                  >
                    Configurar Bluetooth
                  </button>
                </Message>
              )}

              {can(Permissions.PRINTING_VIEW) && (
                <NavLink
                  className="text-button"
                  to="/printing"
                  style={{ textAlign: "center", fontSize: 13 }}
                >
                  Central de impressão Bluetooth
                </NavLink>
              )}

              {can(Permissions.ORDERS_CANCEL) &&
                isValidOrderTransition(
                  o.operational_status,
                  "canceled",
                  o.fulfillment_type,
                ) && (
                  <button
                    type="button"
                    className="detail-cancel-btn"
                    disabled={busy || !online}
                    onClick={() => setCancelOpen(true)}
                  >
                    Cancelar pedido
                  </button>
                )}
            </div>

            {/* Logistics & Driver Assignment */}
            <section className="section-card">
              <h2>Entregador e logística</h2>
              <p className="muted" style={{ fontSize: 13.5 }}>
                Responsabilidade:{" "}
                <strong style={{ color: "var(--ink)" }}>
                  {resolveOrderDeliveryOwnership(o) === "merchant"
                    ? "Loja"
                    : resolveOrderDeliveryOwnership(o) === "marketplace"
                      ? "Parceira"
                      : "Não definida"}
                </strong>
              </p>
              {o.assigned_driver && (
                <p style={{ fontSize: 13.5 }}>
                  Entregador: <strong>{o.assigned_driver.full_name}</strong>
                </p>
              )}
              {can(Permissions.ORDERS_UPDATE_STATUS) &&
                resolveOrderDeliveryOwnership(o) === "unknown" && (
                  <div className="actions">
                    <button
                      type="button"
                      disabled={busy || !online}
                      onClick={() =>
                        void mutate(`/orders/${id}/delivery-ownership`, {
                          deliveryOwnership: "merchant",
                        })
                      }
                    >
                      Definir entrega própria
                    </button>
                    <button
                      type="button"
                      disabled={busy || !online}
                      onClick={() =>
                        void mutate(`/orders/${id}/delivery-ownership`, {
                          deliveryOwnership: "marketplace",
                        })
                      }
                    >
                      Definir entrega parceira
                    </button>
                  </div>
                )}
              {canAssignDriver && can(Permissions.DELIVERIES_DISPATCH) && (
                <div className="stack" style={{ marginTop: 4 }}>
                  <label style={{ marginBottom: 0 }}>
                    {o.assigned_driver_id
                      ? "Reatribuir entregador"
                      : "Atribuir entregador"}
                    <select
                      value={driver}
                      onChange={(e) => setDriver(e.target.value)}
                    >
                      <option value="">Selecione um entregador</option>
                      {drivers.data?.map((d) => (
                        <option key={d.userId} value={d.userId}>
                          {d.fullName} ·{" "}
                          {DELIVERY_AVAILABILITY_LABELS[d.availability]} (
                          {d.activeAssignedCount} ativa(s))
                        </option>
                      ))}
                    </select>
                  </label>
                  {o.assigned_driver_id && (
                    <label style={{ marginBottom: 0 }}>
                      Motivo da reatribuição (opcional)
                      <input
                        type="text"
                        maxLength={500}
                        placeholder="Ex.: Entregador mais próximo"
                        value={assignReason}
                        onChange={(e) => setAssignReason(e.target.value)}
                      />
                    </label>
                  )}
                  <Button
                    variant="primary"
                    fullWidth
                    disabled={!driver || busy || !online}
                    onClick={() =>
                      void mutate(
                        `/deliveries/orders/${id}/assign`,
                        {
                          driverId: driver,
                          expectedAssignmentVersion: o.assignment_version ?? 0,
                          ...(assignReason.trim()
                            ? { reason: assignReason.trim() }
                            : {}),
                        },
                        "POST",
                      )
                    }
                  >
                    {o.assigned_driver_id
                      ? "Confirmar reatribuição"
                      : "Atribuir entregador"}
                  </Button>
                </div>
              )}
            </section>

            {/* History Timeline */}
            <section className="section-card">
              <h2>Histórico</h2>
              {!o.order_status_history?.length ? (
                <p className="muted" style={{ fontSize: 13 }}>
                  Nenhuma alteração de situação registrada.
                </p>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  {o.order_status_history.map((h) => (
                    <div key={h.id} style={{ fontSize: 13 }}>
                      <strong>{singular[h.new_status]}</strong>{" "}
                      <span className="muted">
                        · {new Date(h.created_at).toLocaleString("pt-BR")}
                      </span>
                      {h.reason && <p className="muted">{h.reason}</p>}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <ConfirmationDialog
              open={cancelOpen}
              title={`Cancelar pedido #${o.order_number}`}
              description="Esta ação encerra o pedido e exige um motivo registrado no histórico."
              confirmLabel="Confirmar cancelamento"
              danger
              busy={busy}
              confirmDisabled={!online}
              onCancel={() => setCancelOpen(false)}
              onConfirm={() => {
                if (reason.trim().length < 3 || !online) return;
                void mutate(`/orders/${id}/cancel`, {
                  expectedStatus: o.operational_status,
                  nextStatus: "canceled",
                  reason: reason.trim(),
                });
              }}
            >
              <label style={{ marginBottom: 0 }}>
                Motivo do cancelamento (mín. 3 caracteres)
                <textarea
                  minLength={3}
                  maxLength={500}
                  required
                  placeholder="Informe o motivo do cancelamento…"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            </ConfirmationDialog>
          </>
        )}
      </DataState>
    </div>
  );
}

function Alerts() {
  const online = useOnline();
  const navigate = useNavigate();
  const q = useResource<OperationalNotificationsFeedResponse>(
    "notifications",
    "/notifications?limit=50",
    true,
    true,
  );
  const [error, setError] = useState("");
  const mark = async (path: string) => {
    try {
      await api(path, { method: "POST" });
      await q.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível confirmar");
    }
  };
  return (
    <div className="stack">
      <PageHeader
        title="Notificações"
        subtitle="Central de alertas"
        onBack={() => navigate(-1)}
        actions={
          <button
            type="button"
            className="compact-btn"
            disabled={!online || !q.data?.unreadCount}
            onClick={() => void mark("/notifications/read-all")}
          >
            Ler todos
          </button>
        }
      />
      {error && <Message error>{error}</Message>}
      <DataState
        query={q}
        empty={!q.data?.items.length}
        emptyText="Nenhuma notificação por enquanto."
      >
        {q.data?.items.map((n) => (
          <article
            className={`panel notification ${n.isRead ? "" : "unread"}`}
            key={n.id}
            style={{ marginBottom: 0 }}
          >
            <div className="order-card-top" style={{ marginBottom: 6 }}>
              <StatusBadge
                tone={n.priority === "critical" ? "danger" : "info"}
              >
                {n.priority === "critical" ? "Atenção" : "Operação"}
              </StatusBadge>
              <small>
                {new Date(n.createdAt).toLocaleString("pt-BR")}
              </small>
            </div>
            <h2 style={{ marginBottom: 4 }}>{n.title}</h2>
            <p className="muted" style={{ fontSize: 13.5 }}>
              {n.message}
            </p>
            <div className="actions">
              {n.orderId && (
                <NavLink
                  className="compact-btn primary"
                  to={`/orders/${n.orderId}`}
                  style={{ display: "inline-flex", alignItems: "center" }}
                >
                  Ver pedido
                </NavLink>
              )}
              {!n.isRead && (
                <button
                  type="button"
                  className="compact-btn"
                  disabled={!online}
                  onClick={() => void mark(`/notifications/${n.id}/read`)}
                >
                  Marcar lido
                </button>
              )}
              {n.requiresAcknowledgment && n.operationalState === "active" && (
                <button
                  type="button"
                  className="compact-btn"
                  disabled={!online}
                  onClick={() =>
                    void mark(`/notifications/${n.id}/acknowledge`)
                  }
                >
                  Confirmar ciência
                </button>
              )}
            </div>
          </article>
        ))}
      </DataState>
    </div>
  );
}

const THEME_OPTIONS = [
  { id: "light", label: "Claro" },
  { id: "dark", label: "Escuro" },
  { id: "auto", label: "Automático" },
] as const;

function Account() {
  const { scope, session, logout, chooseContext } = useSession();
  const navigate = useNavigate();
  const online = useOnline();
  const [theme, setTheme] = useState(
    localStorage.getItem("pedehub-theme") || "auto",
  );
  const [sound, setSound] = useState(false);
  const [vibration, setVibration] = useState(true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [pushConsent, setPushConsent] = useState(false);
  const prefs = useResource<UserOperationalAlertPreferences>(
    "preferences",
    "/notifications/preferences",
  );

  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyTheme(theme);
    apply();
    media.addEventListener("change", apply);
    localStorage.setItem("pedehub-theme", theme);
    window.dispatchEvent(new Event("pedehub:theme-changed"));
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    let active = true;
    void getDevicePreferences(session!.user.id)
      .then((p) => {
        if (active) {
          setSound(p.sound);
          setVibration(p.vibration);
          setAlertsEnabled(p.alertsEnabled);
          setPushConsent(p.consent);
        }
      })
      .catch(() => setMessage("Armazenamento seguro indisponível."));
    return () => {
      active = false;
    };
  }, [session?.user.id]);

  const saveAlerts = async () => {
    setBusy(true);
    try {
      await api("/notifications/preferences", {
        method: "PUT",
        body: { soundEnabled: sound },
      });
      await updateDevicePreferences(session!.user.id, {
        alertsEnabled,
        sound,
        vibration,
      });
      await prefs.refetch();
      await reconcilePush(scope!).catch(() => undefined);
      setMessage("Preferências salvas neste aparelho.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Não foi possível salvar.");
    } finally {
      setBusy(false);
    }
  };

  const saveServerPreference = async (body: Record<string, unknown>) => {
    try {
      await api("/notifications/preferences", { method: "PUT", body });
      await prefs.refetch();
      await queries.invalidateQueries({
        queryKey: [scope!.tenantId, scope!.storeId, "operational-alert-feed"],
      });
    } catch (e) {
      setMessage(
        e instanceof Error
          ? e.message
          : "Não foi possível salvar a preferência.",
      );
    }
  };

  const push = async (enable: boolean) => {
    setBusy(true);
    try {
      if (enable && scope) {
        await api("/notifications/preferences", {
          method: "PUT",
          body: { soundEnabled: sound },
        });
        await enablePush(scope, sound, vibration, true, session!.user.id);
        setPushConsent(true);
        setMessage("Notificações ativadas para esta unidade.");
      } else {
        await disableLocalPush();
        await revokePush(true, session!.user.id);
        window.dispatchEvent(new Event("device-preferences-changed"));
        setMessage("Notificações desativadas neste aparelho.");
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Configuração indisponível");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <PageHeader title="Minha conta" onBack={() => navigate(-1)} />

      <section className="section-card">
        <div>
          <strong style={{ fontSize: 16 }}>{session?.user.email}</strong>
          <p className="muted" style={{ fontSize: 13 }}>
            {scope?.tenantName} · {scope?.storeName}
          </p>
          <p className="muted" style={{ fontSize: 12 }}>
            Papel: {scope?.role}
          </p>
        </div>
        <Button variant="outline" onClick={() => void chooseContext()}>
          Trocar empresa ou unidade
        </Button>
      </section>

      <section className="section-card">
        <h2>Aparência</h2>
        <SegmentedControl
          ariaLabel="Tema"
          value={theme as "light" | "dark" | "auto"}
          items={THEME_OPTIONS}
          onChange={setTheme}
        />
      </section>

      <section className="section-card">
        <h2>Alertas e notificações</h2>
        <p className="muted" style={{ fontSize: 13 }}>
          Autorize alertas para a unidade selecionada. Você controla som e
          vibração nos canais Android.
        </p>
        <div className="adv-toggle-list">
          <label className="adv-toggle-row">
            <span>Alertas com o aplicativo aberto</span>
            <input
              type="checkbox"
              checked={alertsEnabled}
              onChange={(e) => setAlertsEnabled(e.target.checked)}
            />
          </label>
          <label className="adv-toggle-row">
            <span>Som de novos pedidos</span>
            <input
              type="checkbox"
              checked={sound}
              onChange={(e) => setSound(e.target.checked)}
            />
          </label>
          <label className="adv-toggle-row">
            <span>Vibração</span>
            <input
              type="checkbox"
              checked={vibration}
              onChange={(e) => setVibration(e.target.checked)}
            />
          </label>
          <label className="adv-toggle-row">
            <span>Avisos por voz</span>
            <input
              type="checkbox"
              checked={prefs.data?.voiceEnabled ?? false}
              disabled={!online || !prefs.data}
              onChange={(e) =>
                void saveServerPreference({ voiceEnabled: e.target.checked })
              }
            />
          </label>
        </div>

        <div className="actions">
          <Button
            variant="primary"
            disabled={busy || !online}
            onClick={() => void saveAlerts()}
          >
            Salvar alertas
          </Button>
          <button
            type="button"
            className="compact-btn"
            onClick={() => {
              if (browserTest) testAlertSound(prefs.data?.soundVolume);
              else
                void Native.playOperationalAlert({
                  contextKey: `${session!.user.id}:${scope!.tenantId}:${scope!.storeId}`,
                  revision: epoch.generation,
                  preview: true,
                  sound: true,
                  soundVolume: prefs.data?.soundVolume ?? 0.8,
                  phrase: "",
                  voiceVolume: 0.9,
                }).catch(() => setMessage("Não foi possível tocar o alerta."));
            }}
          >
            Testar som
          </button>
          <button
            type="button"
            className="compact-btn"
            onClick={() => {
              if (browserTest)
                testAlertVoice("Novo pedido recebido.", prefs.data?.voiceVolume);
              else
                void Native.playOperationalAlert({
                  contextKey: `${session!.user.id}:${scope!.tenantId}:${scope!.storeId}`,
                  revision: epoch.generation,
                  preview: true,
                  sound: false,
                  soundVolume: 0,
                  phrase: "Novo pedido recebido.",
                  voiceVolume: prefs.data?.voiceVolume ?? 0.9,
                  eventType: "order.created",
                }).catch(() =>
                  setMessage("Não foi possível reproduzir a voz."),
                );
            }}
          >
            Testar voz
          </button>
        </div>

        <label style={{ marginBottom: 0 }}>
          Volume do alerta
          <input
            type="range"
            min="0"
            max="1"
            step="0.1"
            value={prefs.data?.soundVolume ?? 0.8}
            disabled={!online}
            onChange={(e) =>
              void saveServerPreference({ soundVolume: Number(e.target.value) })
            }
          />
        </label>

        <div className="adv-toggle-list">
          {(
            [
              ["newOrderSoundEnabled", "Novos pedidos"],
              ["orderCanceledSoundEnabled", "Cancelamentos"],
              ["orderReadySoundEnabled", "Pedidos prontos"],
              ["courierArrivedSoundEnabled", "Chegada de entregador"],
              ["integrationDegradedSoundEnabled", "Integrações"],
            ] as const
          ).map(([key, label]) => (
            <label className="adv-toggle-row" key={key}>
              <span>{label}</span>
              <input
                type="checkbox"
                checked={prefs.data?.[key] ?? true}
                disabled={!online}
                onChange={(e) =>
                  void saveServerPreference({ [key]: e.target.checked })
                }
              />
            </label>
          ))}
        </div>

        <div className="actions">
          {!Capacitor.isNativePlatform() ? (
            <p className="muted" style={{ fontSize: 12.5, width: "100%", margin: 0 }}>
              Alertas em segundo plano funcionam no aplicativo Android instalado. No navegador, mantenha esta página aberta.
            </p>
          ) : !pushConsent ? (
            <button
              type="button"
              className="compact-btn primary"
              disabled={busy || !online}
              onClick={() => void push(true)}
            >
              Permitir notificações neste aparelho
            </button>
          ) : (
            <p className="muted" style={{ fontSize: 12.5, width: "100%", margin: 0 }}>
              Notificações ativas neste aparelho.
            </p>
          )}
          <button
            type="button"
            className="compact-btn"
            disabled={!online}
            onClick={() =>
              void saveServerPreference({
                snoozedUntil: new Date(Date.now() + 15 * 60_000).toISOString(),
              })
            }
          >
            Silenciar 15 min
          </button>
          <button
            type="button"
            className="compact-btn"
            disabled={!online}
            onClick={() => void saveServerPreference({ snoozedUntil: null })}
          >
            Retomar alertas
          </button>
        </div>

        {message && <Message>{message}</Message>}
      </section>

      <section className="section-card">
        <h2>PedeHub Gestor</h2>
        <p className="muted" style={{ fontSize: 13 }}>
          Versão 0.1.0 · {import.meta.env.VITE_APP_ENV || "DEV"}
        </p>
        <p className="muted" style={{ fontSize: 12.5 }}>
          Impressão térmica Bluetooth (ESC/POS) nativa no Android.
        </p>
      </section>

      <button type="button" className="logout" onClick={() => void logout()}>
        <LogOut size={18} />
        Sair da conta
      </button>
    </div>
  );
}

// Keep unused imports clean: ArrowLeft is re-exported cleanly via PageHeader
export { ArrowLeft };

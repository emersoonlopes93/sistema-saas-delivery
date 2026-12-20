import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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
  Home,
  ClipboardList,
  Bell,
  UserRound,
  ArrowLeft,
  Printer,
  Store,
  LogOut,
  ChevronRight,
  WifiOff,
  Search,
  UtensilsCrossed,
  BarChart3,
  Menu,
  Settings,
  Eye,
  EyeOff,
  Truck,
} from "lucide-react";
import { CatalogRoutes } from "./catalog";
import { SettingsRoutes } from "./settings";
import { DeliveriesScreen } from "./deliveries/DeliveriesScreen";
import { FleetRadarMap } from "./deliveries/FleetRadarMap";
import { runFirstLoginPermissionsOnboarding } from "./permissions-onboarding";
import { StoreStatusControls, ThemeQuickToggle, AlertBell, More, Sales, UnitSwitcher } from "./shell-screens";
import { Button, DispatchDialog } from "@saas/ui";
import {
  canAssignDriverToOrder,
  DELIVERY_AVAILABILITY_LABELS,
  getNextOrderStatus,
  isValidOrderTransition,
  describeStoreOperatingState,
  parseComboCompositionSnapshot,
  pizzaHistoricalDescription,
  resolveOrderDeliveryOwnership,
  type CommercialDashboardResponse,
  type OperationalNotificationsFeedResponse,
  type StoreOperatingState,
  type OrderOperationalStatus,
  type DeliveryDriverSummary,
  type DeliveriesOverviewResponse,
  type FleetOverviewResponse,
  type PrintJobSummary,
  type UserOperationalAlertPreferences,
} from "@saas/contracts";
import {
  hasPermission,
  Permissions,
  type PermissionCode,
} from "@saas/permissions";
import { api, auth, authActions, configured, epoch, queries } from "./client";
import { useSession } from "./session";
import {
  browserTest,
  Native,
  secureStorage,
  permitSessionWrites,
} from "./native";
import {
  enablePush,
  reconcilePush,
  revokePush,
  disableLocalPush,
  recoverPendingRevocations,
  getDevicePreferences,
  updateDevicePreferences,
} from "./push";
import { OperationalAlerts, testAlertSound, testAlertVoice } from "./alerts";
import { randomId } from "./runtime";
import { applyTheme } from "./theme";
import type { Order } from "./order-types";
import { App } from "@capacitor/app";
import { printAgentGateway } from "./printing";
import { PrintingScreen } from "./printing-screen";
import {
  DataState,
  Message,
  money,
  useCan,
  useOnline,
  useResource,
} from "./ui/kit";
import {
  collectActiveOrders,
  countActiveOrdersByTab,
  filterOrdersForTab,
  type OrderManagerTab,
} from "./order-list";

const labels: Record<OrderOperationalStatus, string> = {
  pending: "Novos",
  accepted: "Aceitos",
  preparing: "Em preparo",
  ready: "Prontos",
  dispatched: "Em entrega",
  delivered: "Concluídos",
  canceled: "Cancelados",
};
const singular: Record<OrderOperationalStatus, string> = {
  pending: "Novo",
  accepted: "Aceito",
  preparing: "Em preparo",
  ready: "Pronto",
  dispatched: "Em entrega",
  delivered: "Concluído",
  canceled: "Cancelado",
};
const sources: Record<string, string> = {
  storefront: "Cardápio digital",
  pos: "PDV",
  manual: "Manual",
  whatsapp: "WhatsApp",
  ifood: "iFood",
  "99food": "99Food",
  nine9food: "99Food",
  merchant: "Loja",
  web: "Cardápio digital",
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
const printStatuses: Record<string, string> = {
  pending: "Na fila",
  processing: "Imprimindo",
  completed: "Concluído",
  failed: "Falha",
  canceled: "Cancelado",
  uncertain: "Resultado incerto",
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
export function MobileApp() {
  const { session, loading, scope, error } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const isMoreRoute = ["/more", "/sales", "/settings", "/printing", "/alerts", "/account"].some(
    (prefix) =>
      location.pathname === prefix || location.pathname.startsWith(`${prefix}/`),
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
  if (loading)
    return (
      <div className="welcome">
        <span className="brand-mark">P</span>
        <h1>PedeHub Gestor</h1>
        <Message error={Boolean(error)}>
          {error || "Validando sessão segura…"}
        </Message>
      </div>
    );
  if (!session) return <Login />;
  if (window.location.hash === "#/recover") return <PasswordRecovery />;
  if (!scope) return <ContextPicker />;
  return (
    <>
      <header className="topbar">
        <div className="topbar-left">
          <span className="brand-mark small" aria-hidden="true">P</span>
          <UnitSwitcher />
        </div>
        <div className="topbar-right">
          <StoreStatusControls />
          <ThemeQuickToggle />
          <AlertBell />
        </div>
      </header>
      <OperationalAlerts
        key={`${session.user.id}:${scope.tenantId}:${scope.storeId}`}
      />
      {!online && (
        <Message>
          <WifiOff size={18} />
          Sem conexão. As ações serão liberadas ao reconectar.
        </Message>
      )}
      {online && reconnecting && (
        <Message>Reconectando… Atualizando a operação com o servidor.</Message>
      )}
      {error && <Message error>{error}</Message>}
      <main key={`${scope.tenantId}:${scope.storeId}`}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/orders" element={<Orders />} />
          <Route path="/orders/:id" element={<OrderDetail />} />
          <Route path="/deliveries" element={<DeliveriesScreen />} />
          <Route path="/catalog/*" element={<CatalogRoutes />} />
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
        {[
          ["/", "Início", Home],
          ["/orders", "Pedidos", ClipboardList],
          ["/deliveries", "Entregas", Truck],
          ["/catalog", "Cardápio", UtensilsCrossed],
          ["/more", "Mais", Menu],
        ].map(([path, title, Icon]) => {
          const I = Icon as typeof Home;
          const target = String(path);
          return (
            <NavLink
              key={target}
              to={target}
              end={target === "/"}
              className={({ isActive }) =>
                isActive || (target === "/more" && isMoreRoute)
                  ? "active"
                  : undefined
              }
            >
              <I size={22} />
              <span>{String(title)}</span>
            </NavLink>
          );
        })}
      </nav>
    </>
  );
}
function Login() {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [showPassword, setShowPassword] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const { error } = useSession();
  async function submit(reset = false) {
    setBusy(true);
    setMessage("");
    try {
      if (!configured)
        throw new Error("Chave pública Supabase não configurada.");
      permitSessionWrites(true);
      const r = await authActions.run(async () => {
        permitSessionWrites(true);
        return reset
          ? await auth.auth.resetPasswordForEmail(email, {
              redirectTo: "https://pedehub.vercel.app/mobile/auth/callback",
            })
          : await auth.auth.signInWithPassword({ email, password });
      });
      if (r.error) throw r.error;
      if (reset)
        setMessage("Se a conta existir, enviaremos instruções para o e-mail.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Não foi possível entrar.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login">
      <div className="login-brand">
        <span className="brand-mark">P</span>
        <h1>
          Seu restaurante.
          <br />
          <em>Na palma da mão.</em>
        </h1>
        <p>Pedidos, operação e alertas em um só lugar.</p>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="eyebrow">PEDEHUB GESTOR</p>
        <h2>Boas-vindas</h2>
        <p className="muted">Entre com sua conta da equipe.</p>
        <label>
          E-mail
          <input
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label>
          Senha
          <div className="password-field">
            <input
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button
              type="button"
              className="ghost-btn"
              aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
              onClick={() => setShowPassword((v) => !v)}
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
        </label>
        {(message || error) && <Message error>{message || error}</Message>}
        <Button
          className="primary"
          disabled={busy || !configured}
          type="submit"
        >
          {busy ? "Entrando…" : "Entrar na minha conta"}
          <ChevronRight size={18} />
        </Button>
        <button
          className="text-button"
          type="button"
          disabled={busy || !email || !configured}
          onClick={() => void submit(true)}
        >
          Esqueci minha senha
        </button>
        <small>
          Conexão segura · Ambiente {import.meta.env.VITE_APP_ENV || "DEV"}
        </small>
      </form>
    </div>
  );
}
function PasswordRecovery() {
  const [password, setPassword] = useState(""),
    [message, setMessage] = useState("");
  return (
    <div className="welcome">
      <h1>Nova senha</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void authActions
            .run(() => auth.auth.updateUser({ password }))
            .then(({ error }) => {
              setMessage(
                error
                  ? "Não foi possível atualizar a senha."
                  : "Senha atualizada.",
              );
              if (!error) window.location.hash = "/";
            });
        }}
      >
        <label>
          Senha com pelo menos 12 caracteres
          <input
            type="password"
            minLength={12}
            required
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <button>Salvar nova senha</button>
        {message && <Message>{message}</Message>}
      </form>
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
      <span className="brand-mark">P</span>
      <h1>Onde vamos operar?</h1>
      <p className="muted">Selecione a empresa e a unidade.</p>
      {error && <Message error>{error}</Message>}
      {memberships.map((m) => (
        <section className="panel" key={m.tenantId}>
          <h2>{m.tenantName}</h2>
          {m.stores.map((s) => (
            <button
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
              <Store />
              <span>{s.storeName}</span>
              <ChevronRight />
            </button>
          ))}
        </section>
      ))}
      {!memberships.length && (
        <Message>
          Nenhum vínculo operacional disponível.
          <button onClick={() => void reload()}>Atualizar vínculos</button>
        </Message>
      )}
      <button onClick={() => void logout()}>Sair da conta</button>
    </div>
  );
}
function PageTitle({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children?: ReactNode;
}) {
  return (
    <div className="page-title">
      <div>
        {subtitle && <p className="eyebrow">{subtitle}</p>}
        <h1>{title}</h1>
      </div>
      {children}
    </div>
  );
}
function Dashboard() {
  const { scope } = useSession();
  const can = useCan();
  const orders = useResource<{ items: Order[]; total: number }>(
    "active",
    "/orders?active=true&limit=100",
    can(Permissions.ORDERS_VIEW),
    true,
  );
  const dashboard = useResource<CommercialDashboardResponse>(
    "dashboard",
    "/orders/dashboard?period=today",
    can(Permissions.ORDERS_VIEW) && can(Permissions.STORE_SETTINGS_MANAGE),
    true,
  );
  const pendingCount =
    orders.data?.items.filter((o) => o.operational_status === "pending").length ?? 0;

  return (
    <>
      <PageTitle title="Visão da operação" subtitle={`${scope?.tenantName ?? ""} · ${scope?.storeName ?? ""}`} />

      {can(Permissions.ORDERS_VIEW) ? (
        <DataState query={orders}>
          <div className="section-title compact-section-title">
            <h2>Resumo do dia</h2>
          </div>
          <div className="metrics home-metrics">
            <article>
              <span>Pedidos ativos</span>
              <strong>{orders.data?.total ?? 0}</strong>
              <small>na unidade</small>
            </article>
            <article className={pendingCount > 0 ? "metric-highlight" : undefined}>
              <span>Aguardando aceite</span>
              <strong>{pendingCount}</strong>
              <small>nesta consulta</small>
            </article>
            {dashboard.data && (
              <>
                <article>
                  <span>Pedidos hoje</span>
                  <strong>{dashboard.data.summary.totalOrders}</strong>
                  <small>{dashboard.data.summary.completedOrders} concluídos</small>
                </article>
                <article>
                  <span>Faturamento hoje</span>
                  <strong>{money(dashboard.data.summary.eligibleTotalCents)}</strong>
                  <small>{dashboard.data.summary.eligibleOrders} pedidos válidos</small>
                </article>
                <article>
                  <span>Ticket médio</span>
                  <strong>{money(dashboard.data.summary.averageTicketCents)}</strong>
                  <small>hoje</small>
                </article>
              </>
            )}
          </div>

          <div className="quick-actions-grid" aria-label="Ações rápidas">
            <NavLink className="quick-action-chip" to="/orders">
              <ClipboardList size={18} />
              <span>Pedidos</span>
            </NavLink>
            {can(Permissions.CATALOG_VIEW) && (
              <NavLink className="quick-action-chip" to="/catalog">
                <UtensilsCrossed size={18} />
                <span>Cardápio</span>
              </NavLink>
            )}
            {can(Permissions.STORE_SETTINGS_MANAGE) && (
              <NavLink className="quick-action-chip" to="/sales">
                <BarChart3 size={18} />
                <span>Vendas</span>
              </NavLink>
            )}
            {can(Permissions.PRINTING_VIEW) && (
              <NavLink className="quick-action-chip accent" to="/printing">
                <Printer size={18} />
                <span>Impressão</span>
              </NavLink>
            )}
          </div>

          <div className="section-title">
            <h2>Pedidos recentes</h2>
            <NavLink to="/orders">
              Ver todos <ChevronRight size={16} />
            </NavLink>
          </div>
          <div className="order-grid">
            {orders.data?.items.slice(0, 4).map((o) => (
              <OrderCard key={o.id} order={o} />
            ))}
          </div>
          {!orders.data?.items.length && (
            <Message>Tudo em dia. Novos pedidos aparecerão aqui.</Message>
          )}
          {(orders.data?.total ?? 0) > 100 && (
            <p className="muted">
              Contagens por etapa limitadas aos 100 pedidos consultados.
            </p>
          )}
        </DataState>
      ) : (
        <Message>Seu papel não possui acesso a pedidos.</Message>
      )}
    </>
  );
}
function formatOrderElapsed(createdAt: string): string {
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs)) return "";
  const diffMin = Math.max(0, Math.floor((Date.now() - createdMs) / 60_000));
  const time = new Date(createdMs).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (diffMin < 1) return `${time} · agora`;
  if (diffMin < 60) return `${time} · há ${diffMin} min`;
  const hours = Math.floor(diffMin / 60);
  if (hours < 24) return `${time} · há ${hours}h`;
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
    <article className="order-card order-card-compact">
      <NavLink className="order-card-link" to={`/orders/${o.id}`}>
        <div className="card-top">
          <div className="order-card-id">
            <strong>#{o.order_number}</strong>
            <span className="order-source-pill">
              {translated(o.external_provider || o.source, sources)}
            </span>
          </div>
          <span className={`badge status-${o.operational_status}`}>
            {singular[o.operational_status]}
          </span>
        </div>
        <div className="order-card-main">
          <h3>{o.customer_name}</h3>
          <small className="order-time">{formatOrderElapsed(o.created_at)}</small>
        </div>
        <p className="order-items-preview">
          {o.order_items
            ?.map((i) => `${i.quantity}× ${i.product_name}`)
            .join(" · ") || "Ver detalhes do pedido"}
        </p>
        <div className="card-bottom">
          <span>
            {o.fulfillment_type === "delivery" ? "Entrega" : "Retirada"}
            {itemCount > 0
              ? ` · ${itemCount} ${itemCount === 1 ? "item" : "itens"}`
              : ""}
          </span>
          <strong>{money(o.total_cents)}</strong>
        </div>
      </NavLink>
      {actionError && <Message error>{actionError}</Message>}
      {canAdvance && next && actions[next] && (
        <div className="order-card-actions">
          <button
            type="button"
            className="primary order-quick-btn"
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
        </div>
      )}
    </article>
  );
}

const ORDER_TABS: { id: Exclude<OrderManagerTab, "history">; label: string; empty: string }[] = [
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
  const [tab, setTab] = useState<OrderManagerTab>("new"),
    [search, setSearch] = useState(""),
    [fulfillment, setFulfillment] = useState(""),
    [source, setSource] = useState(""),
    [historyStatus, setHistoryStatus] = useState<"delivered" | "canceled" | "">("delivered"),
    [offset, setOffset] = useState(0);
  const can = useCan();
  const { scope } = useSession();
  const [dispatchOpen,setDispatchOpen]=useState(false);
  useEffect(()=>setDispatchOpen(false),[scope?.tenantId,scope?.storeId]);
  const loadDispatch=useCallback(async(signal:AbortSignal)=>{const [overview,fleet]=await Promise.all([api<DeliveriesOverviewResponse>('/deliveries/overview',{signal}),api<FleetOverviewResponse>('/deliveries/fleet/overview',{signal})]);return {orders:overview.awaitingAssignment,drivers:fleet.drivers,storeOrigin:fleet.storeOrigin}},[scope?.tenantId,scope?.storeId]);
  const submitDispatch=useCallback((payload:unknown)=>api('/deliveries/fleet/batch-assign',{method:'POST',body:payload}),[scope?.tenantId,scope?.storeId]);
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
          `/orders?${new URLSearchParams({ limit: String(l), active: "true", ...filters, ...(cursor ? { beforeCreatedAt: cursor.createdAt, beforeId: cursor.id } : {}) })}`,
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
  const visibleActive = isHistory
    ? []
    : filterOrdersForTab(activeItems, tab);
  const activeTabMeta = ORDER_TABS.find((t) => t.id === tab);

  const q = (isHistory ? historyQuery : activeQuery) as {
    data?: { items: Order[]; total: number; truncated?: boolean };
    isPending: boolean;
    isError: boolean;
    error: Error | null;
    refetch: () => unknown;
  };
  const displayedItems = isHistory ? (historyQuery.data?.items ?? []) : visibleActive;

  return (
    <>
      {can(Permissions.DELIVERIES_DISPATCH)&&<DispatchDialog open={dispatchOpen} onClose={()=>setDispatchOpen(false)} load={loadDispatch} submit={submitDispatch} onDone={()=>void activeQuery.refetch()} renderPreview={(snapshot,orders)=><FleetRadarMap drivers={[]} runs={[]} storeOrigin={snapshot.storeOrigin} ordersById={new Map(orders.map(o=>[o.id,o]))}/>}/>}
      <div className="orders-header-row">
        <PageTitle title="Pedidos" />
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {can(Permissions.DELIVERIES_DISPATCH)&&<button type="button" className="ghost-btn" onClick={()=>setDispatchOpen(true)}>Montar rota</button>}

        </div>
      </div>

      <div className="order-tabs" role="tablist" aria-label="Etapas dos pedidos">
        {ORDER_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? "order-tab active" : "order-tab"}
            onClick={() => setTab(t.id)}
          >
            <span>{t.label}</span>
            <span className="order-tab-count">
              {activeQuery.data ? activeCounts[t.id] : "–"}
            </span>
          </button>
        ))}
        <button
          type="button"
          role="tab"
          aria-selected={isHistory}
          className={isHistory ? "order-tab active" : "order-tab"}
          onClick={() => {
            setTab("history");
            setOffset(0);
          }}
        >
          <span>Histórico</span>
          {isHistory && historyQuery.data && (
            <span className="order-tab-count">{historyQuery.data.total}</span>
          )}
        </button>
      </div>

      <div className="filters orders-filters-compact">
        <label className="search">
          <Search size={19} />
          <input
            aria-label="Buscar pedido ou cliente"
            placeholder="Buscar número ou cliente"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setOffset(0);
            }}
          />
        </label>
        <label>
          Origem
          <select
            aria-label="Origem do pedido"
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">Todas</option>
            <option value="storefront">Cardápio digital</option>
            <option value="pos">PDV</option>
            <option value="marketplace">Marketplaces</option>
            <option value="ifood">iFood</option>
            <option value="99food">99Food</option>
          </select>
        </label>
        <label>
          Modalidade
          <select
            value={fulfillment}
            onChange={(e) => {
              setFulfillment(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">Todas</option>
            <option value="delivery">Entrega</option>
            <option value="pickup">Retirada</option>
          </select>
        </label>
      </div>

      {isHistory && (
        <div className="chip-row" role="group" aria-label="Filtro do histórico">
          {[
            ["delivered", "Concluídos"],
            ["canceled", "Cancelados"],
            ["", "Todos"],
          ].map(([value, label]) => (
            <button
              key={value || "all"}
              type="button"
              aria-pressed={historyStatus === value}
              onClick={() => {
                setHistoryStatus(value as "delivered" | "canceled" | "");
                setOffset(0);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {!can(Permissions.ORDERS_VIEW) ? (
        <Message>Acesso a pedidos não permitido.</Message>
      ) : (
        <DataState query={q} empty={!displayedItems.length}>
          {displayedItems.length === 0 ? (
            <Message>
              {activeTabMeta?.empty || "Nenhum pedido encontrado para os filtros atuais."}
            </Message>
          ) : (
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
          )}
        </DataState>
      )}

      {!isHistory && activeQuery.data?.truncated && (
        <Message>
          Exibindo {activeQuery.data.items.length} de {activeQuery.data.total} pedidos ativos. Use
          os filtros para ver os demais.
        </Message>
      )}
      {isHistory && (historyQuery.data?.total ?? 0) > 0 && (
        <div className="pagination">
          <button
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - 30))}
          >
            Anterior
          </button>
          <span>
            {offset + 1}–{Math.min(offset + 30, historyQuery.data?.total ?? 0)} de{" "}
            {historyQuery.data?.total ?? 0}
          </span>
          <button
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
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [reason, setReason] = useState(""),
    [cancel, setCancel] = useState(false);
  const o = q.data;
  const [notice, setNotice] = useState("");
  async function mutate(path: string, body: unknown, method = "PATCH") {
    if (!navigator.onLine || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const captured = epoch.generation;
    try {
      const result = await api<{ replayed?: boolean }>(path, { method, body });
      epoch.assert(captured);
      if (path.startsWith("/printing/"))
        setNotice(
          result.replayed
            ? "Este pedido já tem trabalho de impressão. Consulte a fila para acompanhar, tentar novamente ou reimprimir."
            : "Impressão solicitada. Acompanhe na fila do Print Agent.",
        );
      setCancel(false);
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
  return (
    <>
      <button className="text-button back" onClick={() => navigate(-1)}>
        <ArrowLeft size={18} />
        Voltar aos pedidos
      </button>
      <PageTitle
        title={o ? `Pedido #${o.order_number}` : "Detalhes do pedido"}
      />
      <DataState query={q}>
        {o && (
          <>
            <section className="panel order-actions" id="order-actions">
              <h2>Ações do pedido</h2>
              {error && <Message error>{error}</Message>}
              {notice && <Message>{notice}</Message>}
              <div className="actions">
                {next &&
                  can(Permissions.ORDERS_UPDATE_STATUS) &&
                  (!o.assigned_driver_id ||
                    !["dispatched", "delivered"].includes(next) ||
                    (can(Permissions.DELIVERIES_VIEW) &&
                      (can(Permissions.DELIVERIES_DISPATCH) ||
                        can(Permissions.DELIVERIES_COMPLETE)))) && (
                    <button
                      className="primary"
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
                      {actions[next]}
                    </button>
                  )}
                {can(Permissions.ORDERS_CANCEL) &&
                  isValidOrderTransition(
                    o.operational_status,
                    "canceled",
                    o.fulfillment_type,
                  ) && (
                    <button
                      disabled={busy || !online}
                      onClick={() => setCancel(!cancel)}
                    >
                      Cancelar pedido
                    </button>
                  )}
                {can(Permissions.PRINTING_PRINT) && (
                  <button
                    disabled={busy || !online}
                    onClick={() =>
                      void mutate(
                        `/printing/orders/${id}/enqueue`,
                        // Retry the same logical print; intentional copies use the queue's reprint action.
                        { idempotencyKey: `mobile-order-${id}` },
                        "POST",
                      )
                    }
                  >
                    <Printer size={18} />
                    Imprimir via Print Agent
                  </button>
                )}
              </div>
              {can(Permissions.PRINTING_VIEW) && (
                <NavLink className="text-button" to="/printing">
                  Acompanhar fila de impressão
                </NavLink>
              )}
              {cancel && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void mutate(`/orders/${id}/cancel`, {
                      expectedStatus: o.operational_status,
                      nextStatus: "canceled",
                      reason,
                    });
                  }}
                >
                  <label>
                    Motivo do cancelamento
                    <textarea
                      minLength={3}
                      maxLength={500}
                      required
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                  <button disabled={busy || !online}>
                    Confirmar cancelamento
                  </button>
                </form>
              )}
            </section>
            <section className="panel">
              <div className="card-top">
                <h2>{o.customer_name}</h2>
                <span className="badge">{singular[o.operational_status]}</span>
              </div>
              <p>{o.customer_phone}</p>
              <p>
                {o.fulfillment_type === "delivery" ? "Entrega" : "Retirada"} ·{" "}
                {translated(o.external_provider || o.source, sources)}
              </p>
              <p>{new Date(o.created_at).toLocaleString("pt-BR")}</p>
            </section>
            <section className="panel">
              <h2>Itens do pedido</h2>
              {o.order_items?.map((item) => {
                const combo =
                  item.item_kind === "combo"
                    ? parseComboCompositionSnapshot(item.composition_snapshot)
                    : null;
                return (
                  <article className="item" key={item.id}>
                    <strong>
                      {item.quantity}× {item.product_name}
                    </strong>
                    <p>
                      {item.item_kind === "pizza"
                        ? pizzaHistoricalDescription(item.composition_snapshot)
                        : item.variant_name}
                    </p>
                    {combo?.components.map((c, i) => (
                      <p key={i}>
                        • {c.productName} {c.variantName}{" "}
                        {c.modifiers
                          .map((m) => `${m.quantity}× ${m.optionName}`)
                          .join(", ")}
                      </p>
                    ))}
                    {item.order_item_modifiers?.map((m) => (
                      <p key={m.id}>
                        + {m.quantity}× {m.modifier_name || m.option_name}
                      </p>
                    ))}
                    {item.notes && <p className="note">{item.notes}</p>}
                    {item.total_cents !== undefined && (
                      <strong>{money(item.total_cents)}</strong>
                    )}
                  </article>
                );
              })}
              {o.notes && <Message>Observações: {o.notes}</Message>}
            </section>
            <section className="panel">
              <h2>
                {o.fulfillment_type === "delivery"
                  ? "Entrega"
                  : "Retirada na loja"}
              </h2>
              {o.delivery_address && (
                <p>
                  {Object.entries(o.delivery_address)
                    .filter(
                      ([k, v]) =>
                        typeof v === "string" && !["source"].includes(k),
                    )
                    .map(([, v]) => v)
                    .join(" · ")}
                </p>
              )}
              <p>
                Responsabilidade:{" "}
                {resolveOrderDeliveryOwnership(o) === "merchant"
                  ? "Loja"
                  : resolveOrderDeliveryOwnership(o) === "marketplace"
                    ? "Parceira"
                    : "Não definida"}
              </p>
              {o.assigned_driver && (
                <p>Entregador: {o.assigned_driver.full_name}</p>
              )}
              {can(Permissions.ORDERS_UPDATE_STATUS) &&
                resolveOrderDeliveryOwnership(o) === "unknown" && (
                  <div className="actions">
                    <button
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
                <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
                  <label>
                    {o.assigned_driver_id ? "Reatribuir entregador" : "Atribuir entregador"}
                    <select
                      value={driver}
                      onChange={(e) => setDriver(e.target.value)}
                    >
                      <option value="">Selecione um entregador</option>
                      {drivers.data?.map((d) => (
                        <option key={d.userId} value={d.userId}>
                          {d.fullName} · {DELIVERY_AVAILABILITY_LABELS[d.availability]} ({d.activeAssignedCount} ativa(s))
                        </option>
                      ))}
                    </select>
                  </label>
                  {o.assigned_driver_id && (
                    <label>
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
                  <button
                    className="primary"
                    disabled={!driver || busy || !online}
                    onClick={() =>
                      void mutate(
                        `/deliveries/orders/${id}/assign`,
                        {
                          driverId: driver,
                          expectedAssignmentVersion: o.assignment_version ?? 0,
                          ...(assignReason.trim() ? { reason: assignReason.trim() } : {}),
                        },
                        "POST",
                      )
                    }
                  >
                    {o.assigned_driver_id ? "Confirmar reatribuição" : "Atribuir entregador"}
                  </button>
                </div>
              )}
            </section>
            <section className="panel">
              <h2>Pagamento</h2>
              <p>
                {translated(o.payment_method, payments)} ·{" "}
                {translated(
                  o.external_payment_status || o.payment_status,
                  payments,
                )}
              </p>
              <dl>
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
                      <div key={String(label)}>
                        <dt>{label}</dt>
                        <dd>{money(value)}</dd>
                      </div>
                    ),
                )}
              </dl>
            </section>
            <section className="panel">
              <h2>Histórico</h2>
              {!o.order_status_history?.length && (
                <p className="muted">
                  Nenhuma alteração de situação registrada.
                </p>
              )}
              {o.order_status_history?.map((h) => (
                <p key={h.id}>
                  {singular[h.new_status]} ·{" "}
                  {new Date(h.created_at).toLocaleString("pt-BR")}
                  {h.reason && ` · ${h.reason}`}
                </p>
              ))}
            </section>
          </>
        )}
      </DataState>
    </>
  );
}
function Alerts() {
  const online = useOnline();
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
    <>
      <PageTitle title="Alertas" subtitle="CENTRAL DE NOTIFICAÇÕES">
        <button
          disabled={!online}
          onClick={() => void mark("/notifications/read-all")}
        >
          Ler todos
        </button>
      </PageTitle>
      {error && <Message error>{error}</Message>}
      <DataState query={q} empty={!q.data?.items.length}>
        {q.data?.items.map((n) => (
          <article
            className={`panel notification ${n.isRead ? "" : "unread"}`}
            key={n.id}
          >
            <span className="eyebrow">
              {n.priority === "critical" ? "ATENÇÃO" : "OPERAÇÃO"}
            </span>
            <h2>{n.title}</h2>
            <p>{n.message}</p>
            <small>{new Date(n.createdAt).toLocaleString("pt-BR")}</small>
            <div className="actions">
              {n.orderId && (
                <NavLink to={`/orders/${n.orderId}`}>Ver pedido</NavLink>
              )}
              {!n.isRead && (
                <button
                  disabled={!online}
                  onClick={() => void mark(`/notifications/${n.id}/read`)}
                >
                  Marcar lido
                </button>
              )}
              {n.requiresAcknowledgment && n.operationalState === "active" && (
                <button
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
    </>
  );
}
function Account() {
  const { scope, session, logout, chooseContext } = useSession();
  const online = useOnline();
  const [theme, setTheme] = useState(
      localStorage.getItem("pedehub-theme") || "auto",
    ),
    [sound, setSound] = useState(false),
    [vibration, setVibration] = useState(true),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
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
    <>
      <PageTitle title="Minha conta" />
      <section className="panel">
        <h2>{session?.user.email}</h2>
        <p>
          {scope?.tenantName} · {scope?.storeName}
        </p>
        <p className="muted">Papel: {scope?.role}</p>
        <button
          onClick={() => {
            void chooseContext();
          }}
        >
          Trocar empresa ou unidade
        </button>
      </section>
      <section className="panel">
        <h2>Aparência</h2>
        <label>
          Tema
          <select
            aria-label="Tema"
            value={theme}
            onChange={(e) => setTheme(e.target.value)}
          >
            <option value="auto">Automático</option>
            <option value="light">Claro</option>
            <option value="dark">Escuro</option>
          </select>
        </label>
      </section>
      <section className="panel">
        <h2>Notificações neste aparelho</h2>
        <p className="muted">
          Autorize alertas para a unidade selecionada. Você controla som e
          vibração nos canais Android.
        </p>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={alertsEnabled}
            onChange={(e) => setAlertsEnabled(e.target.checked)}
          />
          Alertas enquanto o aplicativo está aberto
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={sound}
            onChange={(e) => setSound(e.target.checked)}
          />
          Som de novos pedidos
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={vibration}
            onChange={(e) => setVibration(e.target.checked)}
          />
          Vibração
        </label>
        <div className="actions">
          <button disabled={busy || !online} onClick={() => void saveAlerts()}>
            Salvar alertas
          </button>
          <button onClick={() => {
            if(browserTest) testAlertSound(prefs.data?.soundVolume);
            else void Native.playOperationalAlert({contextKey:`${session!.user.id}:${scope!.tenantId}:${scope!.storeId}`,revision:epoch.generation,preview:true,sound:true,soundVolume:prefs.data?.soundVolume??0.8,phrase:"",voiceVolume:0.9}).catch(()=>setMessage("Não foi possível tocar o alerta."));
          }}>
            Testar som
          </button>
          <button disabled={busy || !online} onClick={() => void push(true)}>
            Ativar notificações
          </button>
          <button disabled={busy} onClick={() => void push(false)}>
            Desativar notificações
          </button>
        </div>
        <label className="checkbox">
          <input type="checkbox" checked={prefs.data?.voiceEnabled ?? false} disabled={!online || !prefs.data}
            onChange={(e) => void saveServerPreference({voiceEnabled:e.target.checked})} />
          Avisos por voz
        </label>
        <button type="button" className="ghost-btn" onClick={() => {
          if(browserTest) testAlertVoice("Novo pedido recebido.",prefs.data?.voiceVolume);
          else void Native.playOperationalAlert({contextKey:`${session!.user.id}:${scope!.tenantId}:${scope!.storeId}`,revision:epoch.generation,preview:true,sound:false,soundVolume:0,phrase:"Novo pedido recebido.",voiceVolume:prefs.data?.voiceVolume??0.9}).catch(()=>setMessage("Não foi possível reproduzir a voz."));
        }}>Testar voz</button>
        <label>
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
        {(
          [
            ["newOrderSoundEnabled", "Novos pedidos"],
            ["orderCanceledSoundEnabled", "Cancelamentos"],
            ["orderReadySoundEnabled", "Pedidos prontos"],
            ["courierArrivedSoundEnabled", "Chegada de entregador"],
            ["integrationDegradedSoundEnabled", "Integrações"],
          ] as const
        ).map(([key, label]) => (
          <label className="checkbox" key={key}>
            <input
              type="checkbox"
              checked={prefs.data?.[key] ?? true}
              disabled={!online}
              onChange={(e) =>
                void saveServerPreference({ [key]: e.target.checked })
              }
            />
            {label}
          </label>
        ))}
        <div className="actions">
          <button
            disabled={!online}
            onClick={() =>
              void saveServerPreference({
                snoozedUntil: new Date(Date.now() + 15 * 60_000).toISOString(),
              })
            }
          >
            Silenciar por 15 minutos
          </button>
          <button
            disabled={!online}
            onClick={() => void saveServerPreference({ snoozedUntil: null })}
          >
            Retomar alertas
          </button>
        </div>
        {message && <Message>{message}</Message>}
      </section>
      <section className="panel">
        <h2>PedeHub Gestor</h2>
        <p>Versão 0.1.0 · {import.meta.env.VITE_APP_ENV || "DEV"}</p>
        <p className="muted">Impressão térmica via Print Agent Windows ou Bluetooth Android.</p>
      </section>
      <button className="logout" onClick={() => void logout()}>
        <LogOut size={18} />
        Sair da conta
      </button>
    </>
  );
}

'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AlertCircle, ArrowDownCircle, ArrowUpCircle, Award, BarChart3, Boxes, Building2, Calculator, CheckCircle2, ChefHat, ChevronDown, ChevronLeft, ChevronRight, CreditCard, FileSpreadsheet, FolderOpen, Layers, LayoutDashboard, LifeBuoy, LogOut, Megaphone, Menu, Package, PauseCircle, Plug, Printer, Scale, Settings2, ShoppingBag, Sparkles, TicketPercent, TrendingUp, Truck, UserCheck, Users, UtensilsCrossed, Wallet, X, XCircle } from 'lucide-react';
import { hasPermission, Permissions, type PermissionCode } from '@saas/permissions';
import { describeStoreOperatingState, type RoleCode, type StoreOperatingState } from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { getDefaultHomeForRole, isDriverOnlyAccount, isRouteAllowedForRole, resolveDriverAppUrl } from '@/lib/route-guard';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import { ThemeToggle } from './theme-provider';
import { NotificationCenter } from './notifications/notification-center';
import { clearPwaOnLogout } from './pwa/pwa-runtime-manager';
import { getSessionContext, invalidateSessionContext, sessionContextVersion, sessionCredentialVersion, noteSessionCredentialsChanged, PERMISSION_DENIED_EVENT } from '@/lib/session-context';
import { MerchantQueryProvider } from './merchant-query-provider';
import { authRevalidationAction, createRevalidationGate } from '@/lib/admin-revalidation';

type Store = { id: string; name: string; slug: string; status: string; publicSlug?: string | null };
type Membership = { tenantId: string; tenantName: string; tenantSlug: string; tenantStatus: string; role: RoleCode; stores: { storeId: string; storeName: string; storeSlug: string; storePublicSlug?: string | null }[] };
type OperatingStatusLoadState = 'idle' | 'loading' | 'ready' | 'error';
type AssistedContext = {
  identity: 'assisted_platform_actor'; sessionId: string; tenantId: string;
  tenantName: string; tenantSlug: string; storeId: string; actorPlatformUserId: string;
  scope: 'read_only'; expiresAt: string;
};
type AssistedEditContext = {
  identity: 'assisted_catalog_editor'; sessionId: string; requestId: string; tenantId: string;
  tenantName: string; tenantSlug: string; storeId: string; actorPlatformUserId: string;
  approvedByTenantUserId?: string | null;
  grantedActions: string[]; expiresAt: string;
};
type AdminContext = { assisted: AssistedContext | null; assistedEdit: AssistedEditContext | null; tenantName: string; tenantSlug: string; tenantId: string; storeId: string; userId: string; stores: Store[]; role: RoleCode | null; catalogEnabled: boolean; posEnabled: boolean; kdsEnabled: boolean; inventoryEnabled: boolean; financeEnabled: boolean; employeesEnabled: boolean; crmLoyaltyEnabled: boolean; integrationsEnabled: boolean; loading: boolean; error: string; operatingState: StoreOperatingState | null; operatingStatusState: OperatingStatusLoadState; refreshOperatingStatus: () => Promise<void>; can: (permission: PermissionCode) => boolean; changeStore: (id: string) => void; reload: () => Promise<void> };
const Context = React.createContext<AdminContext | null>(null);
export function useMerchantAdmin() { const value = React.useContext(Context); if (!value) throw new Error('Contexto administrativo indisponível'); return value; }

const PAGE_BREADCRUMBS: { href: string; label: string }[] = [
  { href: '/support', label: 'Ajuda e Suporte' },
  { href: '/settings/billing', label: 'Plano e assinatura' },
  { href: '/settings/team', label: 'Equipe' },
  { href: '/settings/delivery-areas', label: 'Áreas de entrega' },
  { href: '/settings/printing', label: 'Impressão térmica' },
  { href: '/settings/company', label: 'Empresa' },
  { href: '/settings/store', label: 'Unidade' },
  { href: '/settings/whatsapp', label: 'WhatsApp' },
  { href: '/settings/orders', label: 'Atendimento e entrega' },
  { href: '/settings', label: 'Configurações' },
  { href: '/deliveries', label: 'Entregas e entregadores' },
  { href: '/customers', label: 'Clientes' },
  { href: '/payments', label: 'Central de pagamentos' },
  { href: '/cash', label: 'Operação de caixa' },
  { href: '/integrations/mappings', label: 'Mapeamento de produtos' },
  { href: '/integrations/events', label: 'Histórico de sincronização' },
  { href: '/integrations/99food', label: '99Food' },
  { href: '/integrations', label: 'Hub de integrações' },
  { href: '/marketing/segments', label: 'Segmentos e campanhas' },
  { href: '/marketing/loyalty', label: 'Cashback e pontos' },
  { href: '/marketing/coupons', label: 'Cupons' },
  { href: '/marketing/conversion', label: 'Conversão e recomendações' },
  { href: '/marketing', label: 'Marketing e fidelidade' },
  { href: '/finance/profitability', label: 'Rentabilidade multicanal' },
  { href: '/finance/dre', label: 'DRE gerencial' },
  { href: '/finance/cash-flow', label: 'Fluxo de caixa' },
  { href: '/finance/reconciliation/marketplaces/99food', label: 'Conciliação 99Food' },
  { href: '/finance/reconciliation/marketplaces/ifood', label: 'Conciliação iFood' },
  { href: '/finance/reconciliation/gateways/mercadopago', label: 'Mercado Pago Pix' },
  { href: '/finance/reconciliation/own-sales', label: 'Vendas próprias' },
  { href: '/finance/reconciliation/statements', label: 'Demonstrativos XLSX' },
  { href: '/finance/reconciliation/settlements', label: 'Repasses e confirmações' },
  { href: '/finance/reconciliation/issues', label: 'Pendências e divergências' },
  { href: '/finance/reconciliation', label: 'Conciliação' },
  { href: '/finance/receivables', label: 'Contas a receber' },
  { href: '/finance/payables', label: 'Contas a pagar' },
  { href: '/finance/accounts', label: 'Contas e caixas' },
  { href: '/finance', label: 'Visão geral financeira' },
  { href: '/employees/settlements', label: 'Fechamentos e acertos' },
  { href: '/employees', label: 'Funcionários' },
  { href: '/inventory/pricing', label: 'Precificação inteligente & CMV' },
  { href: '/inventory', label: 'Estoque e fichas técnicas' },
  { href: '/pos', label: 'PDV de balcão' },
  { href: '/kds', label: 'KDS cozinha' },
  { href: '/orders', label: 'Central de pedidos' },
  { href: '/catalog/products/new', label: 'Novo produto' },
  { href: '/catalog/products', label: 'Produtos' },
  { href: '/catalog/import', label: 'Importar cardápio' },
  { href: '/catalog/combos', label: 'Combos' },
  { href: '/catalog/pizzas', label: 'Pizzas' },
  { href: '/catalog/showcases', label: 'Vitrines e destaques' },
  { href: '/catalog/categories', label: 'Categorias' },
  { href: '/catalog/modifiers', label: 'Complementos' },
  { href: '/catalog/maintenance', label: 'Manutenção' },
  { href: '/dashboard', label: 'Visão geral' },
];

function getBreadcrumbLabel(pathname: string): string {
  const match = [...PAGE_BREADCRUMBS]
    .sort((a, b) => b.href.length - a.href.length)
    .find(item => pathname === item.href || pathname.startsWith(`${item.href}/`));
  return match?.label ?? 'Catálogo';
}

const CONTEXT_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ExpectedWebContext = {
  tenantId: string | null;
  storeId: string | null;
  userId: string | null;
  invalid: boolean;
};

function readExpectedContextFromLocation(): ExpectedWebContext | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const rawTenant = params.get('expectedTenantId');
  const rawStore = params.get('expectedStoreId');
  const rawUser = params.get('expectedUserId');
  if (rawTenant === null && rawStore === null && rawUser === null) return null;
  const tenantValid = rawTenant !== null && CONTEXT_UUID_PATTERN.test(rawTenant);
  const storeValid = rawStore !== null && CONTEXT_UUID_PATTERN.test(rawStore);
  const userValid = rawUser === null || CONTEXT_UUID_PATTERN.test(rawUser);
  return {
    tenantId: tenantValid ? rawTenant : null,
    storeId: storeValid ? rawStore : null,
    userId: rawUser && userValid ? rawUser : null,
    invalid: !tenantValid || !storeValid || !userValid,
  };
}

function stripExpectedContextParams(pathname: string) {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  let changed = false;
  for (const key of ['expectedTenantId', 'expectedStoreId', 'expectedUserId']) {
    if (params.has(key)) {
      params.delete(key);
      changed = true;
    }
  }
  if (changed) {
    const qs = params.toString();
    window.history.replaceState(null, '', qs ? `${pathname}?${qs}` : pathname);
  }
}

export function MerchantAdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname(); const router = useRouter();
  const [expectedContext, setExpectedContext] = React.useState<ExpectedWebContext | null>(null);
  const [memberships, setMemberships] = React.useState<Membership[]>([]);
  const [assisted, setAssisted] = React.useState<AssistedContext | null>(null);
  const [assistedEdit, setAssistedEdit] = React.useState<AssistedEditContext | null>(null);
  const [tenantId, setTenantId] = React.useState(''); const [tenantName, setTenantName] = React.useState('');
  const [tenantSlug, setTenantSlug] = React.useState('');
  const [storeId, setStoreId] = React.useState(''); const [stores, setStores] = React.useState<Store[]>([]);
  const [userId, setUserId] = React.useState('');
  const [role, setRole] = React.useState<RoleCode | null>(null); const [catalogEnabled, setCatalogEnabled] = React.useState(false);
  const [posEnabled, setPosEnabled] = React.useState(false); const [kdsEnabled, setKdsEnabled] = React.useState(false);
  const [inventoryEnabled, setInventoryEnabled] = React.useState(false);
  const [financeEnabled, setFinanceEnabled] = React.useState(false);
  const [employeesEnabled, setEmployeesEnabled] = React.useState(false);
  const [crmLoyaltyEnabled, setCrmLoyaltyEnabled] = React.useState(false);
  const [integrationsEnabled, setIntegrationsEnabled] = React.useState(false);
  const [loading, setLoading] = React.useState(true); const [error, setError] = React.useState('');
  const [revalidationError, setRevalidationError] = React.useState('');
  const [hasFinishedInitialLoad, setHasFinishedInitialLoad] = React.useState(false);
  React.useEffect(() => {
    if (!loading) setHasFinishedInitialLoad(true);
  }, [loading]);
  const authIdentity = React.useRef<string | null>(null);
  const authToken = React.useRef<string | null>(null);
  const verifiedContext = React.useRef(false);
  const [collapsed, setCollapsed] = React.useState(false); const [drawer, setDrawer] = React.useState(false);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [navigationPending, setNavigationPending] = React.useState(false);
  const [openGroups, setOpenGroups] = React.useState<Record<string, boolean>>({
    overview: true,
    catalog: true,
    operations: true,
    inventory: true,
    finance: false,
    employees: true,
    marketing: false,
    integrations: true,
    settings: true,
    support: true,
    advanced: false,
  });
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const [contextEpoch, setContextEpoch] = React.useState(0);
  const reloadSequence = React.useRef(0);
  const revalidationGate = React.useMemo(createRevalidationGate, []);
  const reload = React.useCallback(async (background = false) => {
    const seq = ++reloadSequence.current;
    let version = sessionContextVersion();
    const isCurrentReload = () => seq === reloadSequence.current && version === sessionContextVersion();
    if (!background) setLoading(true);
    try {
      const session = await getSessionContext();
      version = sessionContextVersion();
      if (session.mode === 'read') {
        const access = session.context as unknown as AssistedContext;
        if (access.identity !== 'assisted_platform_actor' || access.scope !== 'read_only' ||
            !access.tenantId || !access.storeId) throw new Error('Sessão assistida inválida.');
        const [entitlements, store] = await Promise.all([
          apiClient<{ activeModules: string[] }>('/entitlements'),
          apiClient<Store>('/assisted/store'),
        ]);
        if (!isCurrentReload()) return;
        if (store.id !== access.storeId) throw new Error('Loja do acesso assistido divergente.');
        verifiedContext.current = true;
        setError(''); setRevalidationError('');
        setAssisted(access);
        setAssistedEdit(null);
        setMemberships([]);
        setTenantId(access.tenantId); setTenantName(access.tenantName); setTenantSlug(access.tenantSlug);
        setStoreId(store.id); setStores([store]); setRole(null);
        setUserId(access.actorPlatformUserId);
        const keys = entitlements.activeModules;
        setCatalogEnabled(keys.includes('catalog'));
        // The assisted gateway currently exposes ONLY core catalog/orders reads.
        setPosEnabled(false); setKdsEnabled(false); setInventoryEnabled(false);
        setFinanceEnabled(false); setEmployeesEnabled(false); setCrmLoyaltyEnabled(false); setIntegrationsEnabled(false);
        return;
      }
      setAssisted(null);
      if (session.mode === 'edit') {
        const editAccess = session.context as unknown as AssistedEditContext;
        if (editAccess.identity !== 'assisted_catalog_editor' || !editAccess.tenantId || !editAccess.storeId) {
          throw new Error('Sessão de edição assistida inválida.');
        }
        const [entitlements, store] = await Promise.all([
          apiClient<{ activeModules: string[] }>('/entitlements'),
          apiClient<Store>('/assisted/store'),
        ]);
        if (!isCurrentReload()) return;
        if (store.id !== editAccess.storeId) throw new Error('Loja da edição assistida divergente.');
        verifiedContext.current = true;
        setError(''); setRevalidationError('');
        setAssistedEdit(editAccess);
        setMemberships([]);
        setTenantId(editAccess.tenantId); setTenantName(editAccess.tenantName); setTenantSlug(editAccess.tenantSlug);
        setStoreId(store.id); setStores([store]); setRole(null);
        setUserId(editAccess.actorPlatformUserId);
        setCatalogEnabled(entitlements.activeModules.includes('catalog'));
        setPosEnabled(false); setKdsEnabled(false); setInventoryEnabled(false);
        setFinanceEnabled(false); setEmployeesEnabled(false); setCrmLoyaltyEnabled(false); setIntegrationsEnabled(false);
        return;
      }
      setAssistedEdit(null);
      const list = await apiClient<Membership[]>('/onboarding/user-tenants');
      if (!isCurrentReload()) return;
      const wanted = localStorage.getItem('saas_tenant_id');
      const membership = list.find(item => item.tenantId === wanted && item.tenantStatus === 'active') ?? list.find(item => item.tenantStatus === 'active');
      if (!membership) {
        verifiedContext.current = false;
        setError('Você não possui acesso a uma empresa ativa.'); setUserId(''); setLoading(false);
        invalidateSessionContext(true, 'denied'); router.replace('/onboarding'); return;
      }
      localStorage.setItem('saas_tenant_id', membership.tenantId); localStorage.setItem('saas_tenant_name', membership.tenantName);
      const entitlements = await apiClient<{ activeModules: string[] }>('/entitlements', { tenantId: membership.tenantId });
      if (!isCurrentReload()) return;
      const activeStores = membership.stores.map(store => ({ id: store.storeId, name: store.storeName, slug: store.storeSlug, publicSlug: store.storePublicSlug ?? null, status: 'active' }));
      const wantedStore = localStorage.getItem('saas_store_id');
      const current = activeStores.find(store => store.id === wantedStore) ?? activeStores[0];
      if (current) { localStorage.setItem('saas_store_id', current.id); localStorage.setItem('saas_store_name', current.name); }
      else { localStorage.removeItem('saas_store_id'); localStorage.removeItem('saas_store_name'); }
      const supabase = getSupabaseBrowserClient();
      if (supabase) {
        const { data: userData, error: userError } = await supabase.auth.getUser();
        if (!isCurrentReload()) return;
        if (userError) throw Object.assign(new Error('Não foi possível validar a sessão.'), {
          status: !userError.status || userError.status >= 500 ? 503 : 401,
        });
        if (!userData.user) throw Object.assign(new Error('Sessão expirada. Entre novamente.'), { status: 401 });
        if (authIdentity.current !== null && authIdentity.current !== userData.user.id) {
          invalidateSessionContext();
          version = sessionContextVersion();
        }
        authIdentity.current = userData.user.id;
        setUserId(userData.user.id);
      }
      verifiedContext.current = true;
      setError(''); setRevalidationError('');
      setMemberships(list); setTenantSlug(membership.tenantSlug); setTenantId(membership.tenantId); setTenantName(membership.tenantName); setRole(membership.role);
      setStores(activeStores); setStoreId(current?.id ?? ''); setCatalogEnabled(entitlements.activeModules.includes('catalog'));
      setPosEnabled(entitlements.activeModules.includes('pos') && entitlements.activeModules.includes('orders'));
      setKdsEnabled(entitlements.activeModules.includes('kds') && entitlements.activeModules.includes('orders'));
      setInventoryEnabled(entitlements.activeModules.includes('inventory') && entitlements.activeModules.includes('catalog'));
      setFinanceEnabled(entitlements.activeModules.includes('finance') && entitlements.activeModules.includes('orders'));
      setEmployeesEnabled(entitlements.activeModules.includes('employees'));
      setCrmLoyaltyEnabled(entitlements.activeModules.includes('crm_loyalty') && entitlements.activeModules.includes('orders'));
      setIntegrationsEnabled(entitlements.activeModules.includes('integrations') && entitlements.activeModules.includes('orders'));
    } catch (err) {
      if (!isCurrentReload() || (err as Error)?.name === 'AbortError') return;
      const denied = [401, 403].includes((err as { status?: number })?.status ?? 0);
      const transient = ((err as { status?: number })?.status ?? 0) >= 500 ||
        (err instanceof TypeError && /fetch|network/i.test(err.message));
      if (background && verifiedContext.current && transient && !denied) setRevalidationError('Não foi possível revalidar o acesso agora. Tentaremos novamente ao reconectar.');
      else {
        setError(err instanceof Error ? err.message : 'Não foi possível carregar sua empresa.');
        if (denied) { verifiedContext.current = false; setUserId(''); setLoading(false); invalidateSessionContext(true, 'denied'); }
      }
    }
    finally { if (isCurrentReload()) setLoading(false); }
  }, [router]);
  React.useEffect(() => { void reload(); }, [reload]);
  React.useEffect(() => {
    const reset = () => setContextEpoch(value => value + 1);
    const denied = () => {
      verifiedContext.current = false;
      reloadSequence.current += 1;
      setLoading(false);
      setError('Acesso expirado ou não autorizado. Recarregue o contexto ou entre novamente.');
    };
    const revalidate = () => {
      const key = `${sessionContextVersion()}:${sessionCredentialVersion()}:${localStorage.getItem('saas_tenant_id')}:${localStorage.getItem('saas_store_id')}`;
      return revalidationGate.run(key, () => reload(true));
    };
    const refresh = () => { if (!document.hidden) void revalidate(); };
    const permissions = () => { void revalidate(); };
    const storage = (event: StorageEvent) => {
      if (event.key === 'pedehub_context_changed' || event.key === 'saas_tenant_id' || event.key === 'saas_store_id') {
        invalidateSessionContext(false);
        let accessDenied = false;
        try { accessDenied = event.key === 'pedehub_context_changed' && JSON.parse(event.newValue ?? 'null')?.reason === 'denied'; } catch { /* Legacy nonce means context change. */ }
        // An authorization rejection clears other tabs without causing them to
        // revalidate and broadcast the same rejection back in a loop.
        if (accessDenied) denied();
        else void reload();
      }
    };
    const auth = getSupabaseBrowserClient()?.auth.onAuthStateChange((event, session) => {
      const identity = session?.user?.id;
      const token = session?.access_token ?? null;
      const renewed = authToken.current !== null && token !== null && authToken.current !== token;
      authToken.current = token;
      const action = authRevalidationAction(event, authIdentity.current, identity);
      if (action === 'clear') {
        verifiedContext.current = false;
        authIdentity.current = identity ?? null;
        reloadSequence.current += 1;
        setUserId(''); setLoading(true);
        invalidateSessionContext();
        // Never await Auth while its notification lock is held.
        window.setTimeout(() => { void reload(); }, 0);
      } else if (action === 'revalidate') {
        authIdentity.current = identity ?? null;
        if (renewed) {
          noteSessionCredentialsChanged();
          reloadSequence.current += 1;
        }
        window.setTimeout(() => { void revalidate(); }, 0);
      }
    });
    const timer = window.setInterval(refresh, assisted || assistedEdit ? 15000 : 60000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('storage', storage);
    window.addEventListener('pedehub:access-denied', denied);
    window.addEventListener(PERMISSION_DENIED_EVENT, permissions);
    window.addEventListener('pedehub:session-context', reset);
    return () => {
      auth?.data.subscription.unsubscribe(); window.clearInterval(timer);
      window.removeEventListener('focus', refresh); window.removeEventListener('storage', storage);
      document.removeEventListener('visibilitychange', refresh); window.removeEventListener('pageshow', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('pedehub:access-denied', denied); window.removeEventListener('pedehub:session-context', reset);
      window.removeEventListener(PERMISSION_DENIED_EVENT, permissions);
    };
  }, [reload, assisted, assistedEdit, revalidationGate]);
  React.useEffect(() => {
    const expiresAt = assisted?.expiresAt ?? assistedEdit?.expiresAt;
    if (!expiresAt) return;
    const timer = window.setTimeout(() => {
      setError('Sessão assistida expirada. Encerre o acesso e inicie novamente.');
      invalidateSessionContext(false);
    }, Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [assisted?.expiresAt, assistedEdit?.expiresAt]);
  React.useEffect(() => { setDrawer(false); setMenuOpen(false); setNavigationPending(false); setExpectedContext(readExpectedContextFromLocation()); }, [pathname]);
  React.useEffect(() => { const dialog = dialogRef.current; if (!dialog) return; if (drawer && !dialog.open) dialog.showModal(); if (!drawer && dialog.open) dialog.close(); }, [drawer]);
  React.useEffect(() => { if (!menuOpen) return; const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false); }; document.addEventListener('keydown', close); return () => document.removeEventListener('keydown', close); }, [menuOpen]);
  const can = React.useCallback((permission: PermissionCode) => {
    if (assisted) {
      return permission === Permissions.CATALOG_VIEW ||
        permission === Permissions.ORDERS_VIEW ||
        permission === Permissions.STORE_VIEW;
    }
    if (assistedEdit) {
      const actions = assistedEdit.grantedActions;
      if (
        permission === Permissions.CATALOG_VIEW ||
        permission === Permissions.STORE_VIEW ||
        permission === Permissions.STORE_SETTINGS_MANAGE ||
        permission === Permissions.ORDERS_VIEW ||
        permission === Permissions.CRM_VIEW ||
        permission === Permissions.CRM_MANAGE ||
        permission === Permissions.LOYALTY_VIEW ||
        permission === Permissions.LOYALTY_MANAGE ||
        permission === Permissions.CATALOG_COMMERCIAL_MANAGE ||
        permission === Permissions.CATALOG_STORE_COMMERCIAL_MANAGE ||
        (permission === Permissions.CATALOG_STORAGE_MAINTAIN && assistedEdit.approvedByTenantUserId == null)
      ) return true;
      if (permission === Permissions.CATALOG_CREATE) return actions.some(a => a.endsWith('.create'));
      if (permission === Permissions.CATALOG_UPDATE) return actions.some(a => a.endsWith('.update') || a.startsWith('catalog.image.'));
      if (permission === Permissions.CATALOG_MANAGE_MODIFIERS) return actions.some(a => a.startsWith('catalog.modifier_'));
      return false;
    }
    return !!role && hasPermission(role, permission);
  }, [role, assisted, assistedEdit]);
  const [operatingState, setOperatingState] = React.useState<StoreOperatingState | null>(null);
  const [operatingStatusState, setOperatingStatusState] = React.useState<OperatingStatusLoadState>('idle');
  const operatingSeqRef = React.useRef(0);
  const operatingContextRef = React.useRef({ tenantId: '', storeId: '' });
  const operatingAbortRef = React.useRef<AbortController | null>(null);

  const refreshOperatingStatus = React.useCallback(async () => {
    operatingAbortRef.current?.abort();
    if (!tenantId || !storeId || !can(Permissions.STORE_VIEW)) {
      operatingSeqRef.current += 1;
      setOperatingState(null);
      setOperatingStatusState('idle');
      return;
    }
    const seq = ++operatingSeqRef.current;
    const targetTenantId = tenantId;
    const targetStoreId = storeId;
    const controller = new AbortController();
    operatingAbortRef.current = controller;
    setOperatingStatusState((prev) =>
      operatingContextRef.current.tenantId === targetTenantId &&
      operatingContextRef.current.storeId === targetStoreId &&
      prev === 'ready'
        ? 'ready'
        : 'loading',
    );
    try {
      const next = await apiClient<StoreOperatingState>('/operating-hours/status', {
        tenantId: targetTenantId,
        storeId: targetStoreId,
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        operatingSeqRef.current !== seq ||
        operatingContextRef.current.tenantId !== targetTenantId ||
        operatingContextRef.current.storeId !== targetStoreId
      ) {
        return;
      }
      setOperatingState(next);
      setOperatingStatusState('ready');
    } catch {
      if (
        controller.signal.aborted ||
        operatingSeqRef.current !== seq ||
        operatingContextRef.current.tenantId !== targetTenantId ||
        operatingContextRef.current.storeId !== targetStoreId
      ) {
        return;
      }
      setOperatingState(null);
      setOperatingStatusState('error');
    }
  }, [tenantId, storeId, can]);

  React.useEffect(() => {
    operatingContextRef.current = { tenantId, storeId };
    operatingSeqRef.current += 1;
    setOperatingState(null);
    void refreshOperatingStatus();
    return () => {
      operatingAbortRef.current?.abort();
    };
  }, [tenantId, storeId, refreshOperatingStatus]);

  React.useEffect(() => {
    if (!tenantId || !storeId || !can(Permissions.STORE_VIEW)) return;
    const timer = window.setInterval(() => {
      void refreshOperatingStatus();
    }, 30000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshOperatingStatus();
      }
    };
    const onFocus = () => {
      void refreshOperatingStatus();
    };
    const onChanged = () => {
      void refreshOperatingStatus();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    window.addEventListener('saas:operating-status-changed', onChanged);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('saas:operating-status-changed', onChanged);
    };
  }, [tenantId, storeId, can, refreshOperatingStatus]);
  const changeStore = React.useCallback((id: string) => {
    if (assisted || assistedEdit) return;
    const store = stores.find(item => item.id === id); if (!store) return;
    if (id !== storeId && !window.dispatchEvent(new Event('saas:before-context-change',{cancelable:true}))) return;
    invalidateSessionContext();
    operatingAbortRef.current?.abort();
    operatingSeqRef.current += 1;
    setOperatingState(null);
    setOperatingStatusState('loading');
    localStorage.setItem('saas_store_id', store.id); localStorage.setItem('saas_store_name', store.name); setStoreId(store.id);
    window.dispatchEvent(new Event('saas:store-change'));
  }, [stores,storeId,assisted,assistedEdit]);
  async function changeTenant(id: string) {
    const membership = memberships.find(item => item.tenantId === id && item.tenantStatus === 'active'); if (!membership) return;
    if (id !== tenantId && !window.dispatchEvent(new Event('saas:before-context-change',{cancelable:true}))) return;
    invalidateSessionContext();
    operatingAbortRef.current?.abort();
    operatingSeqRef.current += 1;
    setOperatingState(null);
    setOperatingStatusState('loading');
    localStorage.setItem('saas_tenant_id', id); localStorage.setItem('saas_tenant_name', membership.tenantName); localStorage.removeItem('saas_store_id');
    await reload();
    const targetMembership = memberships.find(item => item.tenantId === id);
    router.push(getDefaultHomeForRole(targetMembership?.role ?? null));
  }
  async function logout() { if (assisted) { document.getElementById('assisted-exit-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); return; } if (assistedEdit) { document.getElementById('assisted-edit-exit-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); return; } invalidateSessionContext(); setLoading(true); setUserId(''); await clearPwaOnLogout(tenantId, storeId); await getSupabaseBrowserClient()?.auth.signOut(); for (const key of ['saas_tenant_id','saas_tenant_name','saas_tenant_slug','saas_store_id','saas_store_name','saas_store_slug']) localStorage.removeItem(key); try { for (let i = sessionStorage.length - 1; i >= 0; i -= 1) { const k = sessionStorage.key(i); if (k?.startsWith('pedehub_onboarding_draft_v1')) sessionStorage.removeItem(k); } } catch { /* ignore */ } router.replace('/login'); router.refresh(); }
  const navGroups = [
    {
      id: 'overview',
      title: 'Visão geral',
      items: [{ href: '/dashboard', label: 'Visão geral', icon: LayoutDashboard, show: role !== 'driver' }],
    },
    {
      id: 'catalog',
      title: 'Cardápio',
      items: [
        { href: '/catalog/products', label: 'Produtos', icon: Package, show: catalogEnabled && can(Permissions.CATALOG_VIEW) },
        { href: '/catalog/categories', label: 'Categorias', icon: FolderOpen, show: catalogEnabled && !assisted && !assistedEdit && can(Permissions.CATALOG_VIEW) },
        { href: '/catalog/combos', label: 'Combos', icon: Layers, show: catalogEnabled && can(Permissions.CATALOG_VIEW) },
        { href: '/catalog/import', label: 'Importar cardápio', icon: FileSpreadsheet, show: catalogEnabled && !assisted && can(Permissions.CATALOG_CREATE) && can(Permissions.CATALOG_UPDATE) },
        { href: '/catalog/modifiers', label: 'Complementos', icon: ShoppingBag, show: catalogEnabled && can(Permissions.CATALOG_VIEW) },
        { href: '/catalog/showcases', label: 'Vitrines e destaques', icon: Sparkles, show: catalogEnabled && can(Permissions.CATALOG_VIEW) },
      ],
    },
    {
      id: 'operations',
      title: 'Operação',
      items: [
        { href: '/orders', label: 'Central de pedidos', icon: ShoppingBag, show: catalogEnabled && can(Permissions.ORDERS_VIEW) },
        { href: '/pos', label: 'PDV', icon: Calculator, show: posEnabled && can(Permissions.POS_ACCESS) },
        { href: '/kds', label: 'KDS', icon: ChefHat, show: kdsEnabled && can(Permissions.KDS_VIEW) },
        { href: '/deliveries', label: 'Entregas', icon: Truck, show: catalogEnabled && can(Permissions.DELIVERIES_VIEW) },
        { href: '/customers', label: 'Clientes', icon: Users, show: catalogEnabled && can(Permissions.CUSTOMERS_VIEW) },
        { href: '/payments', label: 'Pagamentos', icon: CreditCard, show: catalogEnabled && can(Permissions.CASH_VIEW) },
        { href: '/cash', label: 'Caixa', icon: Wallet, show: catalogEnabled && can(Permissions.CASH_VIEW) },
        { href: '/settings/printing', label: 'Impressão ESC/POS', icon: Printer, show: catalogEnabled && can(Permissions.PRINTING_VIEW) },
      ],
    },
    {
      id: 'inventory',
      title: 'Estoque',
      items: [
        { href: '/inventory', label: 'Estoque', icon: Boxes, show: inventoryEnabled && can(Permissions.INVENTORY_VIEW) },
        { href: '/inventory/pricing', label: 'Precificação & CMV', icon: Calculator, show: inventoryEnabled && can(Permissions.INVENTORY_VIEW) },
      ],
    },
    {
      id: 'finance',
      title: 'Financeiro',
      items: [
        { href: '/finance', label: 'Visão geral', icon: BarChart3, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
        { href: '/finance/accounts', label: 'Contas e caixas', icon: Wallet, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
        { href: '/finance/cash-flow', label: 'Fluxo de caixa', icon: TrendingUp, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
        { href: '/finance/payables', label: 'Contas a pagar', icon: ArrowUpCircle, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
        { href: '/finance/receivables', label: 'Contas a receber', icon: ArrowDownCircle, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
        { href: '/finance/dre', label: 'DRE gerencial', icon: FileSpreadsheet, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
        { href: '/finance/profitability', label: 'Rentabilidade', icon: Layers, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
        { href: '/finance/reconciliation', label: 'Conciliação', icon: Scale, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
      ],
    },
    {
      id: 'employees',
      title: 'Equipe & Pessoas',
      items: [
        { href: '/employees', label: 'Funcionários', icon: UserCheck, show: !assisted && !assistedEdit && employeesEnabled && can(Permissions.EMPLOYEES_VIEW) },
        { href: '/employees/settlements', label: 'Acertos e fechamentos', icon: FileSpreadsheet, show: !assisted && !assistedEdit && employeesEnabled && can(Permissions.EMPLOYEES_COMPENSATION_VIEW) },
      ],
    },
    {
      id: 'marketing',
      title: 'Marketing & Fidelidade',
      items: [
        { href: '/marketing/conversion', label: 'Conversão', icon: TrendingUp, show: catalogEnabled && can(Permissions.CATALOG_VIEW) },
        { href: '/marketing', label: 'Visão geral', icon: Sparkles, show: crmLoyaltyEnabled && can(Permissions.CRM_VIEW) },
        { href: '/marketing/coupons', label: 'Cupons', icon: TicketPercent, show: crmLoyaltyEnabled && can(Permissions.CRM_VIEW) },
        { href: '/marketing/loyalty', label: 'Cashback e pontos', icon: Award, show: crmLoyaltyEnabled && can(Permissions.LOYALTY_VIEW) },
        { href: '/marketing/segments', label: 'Segmentos e campanhas', icon: Megaphone, show: crmLoyaltyEnabled && can(Permissions.CRM_VIEW) },
      ],
    },
    {
      id: 'integrations',
      title: 'Integrações',
      items: [{ href: '/integrations', label: 'Hub de Integrações', icon: Plug, show: integrationsEnabled && can(Permissions.INTEGRATIONS_VIEW) }],
    },
    {
      id: 'settings',
      title: 'Configurações',
      topBorder: true,
      items: [
        {
          href: '/settings/billing',
          label: 'Plano e assinatura',
          icon: CreditCard,
          show: can(Permissions.TENANT_VIEW),
        },
        {
          href: '/settings/delivery-areas',
          label: 'Áreas de entrega',
          icon: Truck,
          show: Boolean(assistedEdit) && catalogEnabled && can(Permissions.STORE_SETTINGS_MANAGE),
        },
        {
          href: '/settings',
          label: 'Configurações',
          icon: Settings2,
          show: catalogEnabled && !assistedEdit && (can(Permissions.STORE_SETTINGS_MANAGE) || can(Permissions.STORE_UPDATE) || can(Permissions.TENANT_UPDATE) || can(Permissions.TENANT_VIEW) || can(Permissions.STORE_VIEW) || can(Permissions.TENANT_MEMBERS_MANAGE)),
        },
      ],
    },
    {
      id: 'support',
      title: 'Ajuda e Suporte',
      topBorder: true,
      items: [
        {
          href: '/support',
          label: 'Ajuda e Suporte',
          icon: LifeBuoy,
          show: !assistedEdit && can(Permissions.STORE_VIEW),
        },
      ],
    },
    {
      id: 'advanced',
      title: 'Ferramentas avançadas',
      topBorder: true,
      items: [{ href: '/catalog/maintenance', label: 'Manutenção e diagnósticos', icon: Settings2, show: catalogEnabled && can(Permissions.CATALOG_STORAGE_MAINTAIN) }],
    },
  ];
  const visibleGroups = navGroups
    .map(group => ({ ...group, items: group.items.filter(item => item.show) }))
    .filter(group => group.items.length > 0);
  const visibleNav = visibleGroups.flatMap(group => group.items);
  const activeNav = visibleNav.find(item => item.href === pathname)
    ?? [...visibleNav]
        .filter(item => pathname.startsWith(`${item.href}/`))
        .sort((a, b) => b.href.length - a.href.length)[0]
    ?? null;
  const activeGroupId = visibleGroups.find(group => group.items.some(item => item.href === activeNav?.href))?.id ?? null;
  React.useEffect(() => {
    if (!activeGroupId) return;
    setOpenGroups(prev => (prev[activeGroupId] ? prev : { ...prev, [activeGroupId]: true }));
  }, [activeGroupId]);
  const toggleGroup = (groupId: string) => setOpenGroups(prev => ({ ...prev, [groupId]: !prev[groupId] }));
  const breadcrumb = getBreadcrumbLabel(pathname);
  const sidebar = (compact: boolean) => <div className="flex h-full flex-col bg-card">
    <div className={`flex h-20 items-center border-b border-border px-5 ${compact ? 'justify-center' : 'gap-3'}`}><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground"><UtensilsCrossed className="h-5 w-5" /></span>{!compact && <div className="min-w-0"><p className="truncate text-sm font-bold tracking-tight">{tenantName || 'Gestão Delivery'}</p><p className="truncate text-xs text-muted-foreground">{stores.find(s => s.id === storeId)?.name || 'Painel do estabelecimento'}</p></div>}</div>
    <nav aria-label="Navegação principal" className="flex-1 overflow-y-auto px-3 py-5 space-y-4">
      {visibleGroups.map(group => {
        const isGroupActive = group.id === activeGroupId;
        const isGroupOpen = openGroups[group.id] ?? true;
        return (
          <div key={group.id} data-sidebar-group={group.id} className={group.topBorder ? 'border-t border-border pt-4' : ''}>
            <button
              type="button"
              onClick={() => toggleGroup(group.id)}
              aria-expanded={isGroupOpen}
              aria-label={isGroupActive && !isGroupOpen ? `${group.title} (seção ativa recolhida)` : `Alternar navegação de ${group.title.toLowerCase()}`}
              data-active-section={isGroupActive ? 'true' : undefined}
              className={`flex w-full items-center px-3 py-1 text-left text-[11px] font-semibold uppercase tracking-widest transition-colors ${compact ? 'justify-center' : 'justify-between'} ${isGroupActive && !isGroupOpen ? 'font-bold text-primary' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {compact ? (
                <span className={isGroupActive && !isGroupOpen ? 'font-bold text-primary' : ''}>•••</span>
              ) : (
                <>
                  <span className="flex items-center gap-1.5">
                    <span>{group.title}</span>
                    {isGroupActive && !isGroupOpen && <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />}
                  </span>
                  <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${isGroupOpen ? '' : '-rotate-90'}`} />
                </>
              )}
            </button>
            {isGroupOpen && (
              <div className="mt-1.5 space-y-1">
                {group.items.map(item => (
                  <NavLink key={item.href} {...item} active={activeNav?.href === item.href} compact={compact} onNavigate={() => { setDrawer(false); if (pathname !== item.href) setNavigationPending(true); }} />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </nav>
    <div className="hidden border-t border-border p-3 lg:block"><button type="button" onClick={() => setCollapsed(v => !v)} className="flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm text-muted-foreground hover:bg-muted" aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}>{collapsed ? <ChevronRight className="h-4 w-4" /> : <><ChevronLeft className="h-4 w-4" /> Recolher menu</>}</button></div>
  </div>;
  const operatingPresentation = operatingState ? describeStoreOperatingState(operatingState) : null;
  const operatingBadgeNode = !storeId || !can(Permissions.STORE_VIEW) ? null : (() => {
    const label =
      operatingStatusState === 'error'
        ? 'Indisponível'
        : operatingStatusState === 'loading' && !operatingState
          ? 'Consultando'
          : operatingPresentation?.panelLabel ?? 'Consultando';
    const title =
      operatingStatusState === 'error'
        ? 'Não foi possível consultar o estado operacional da loja'
        : operatingPresentation?.reasonText ?? 'Consultando estado operacional da loja';
    const toneClass =
      operatingStatusState === 'error' || (operatingStatusState === 'loading' && !operatingState)
        ? 'border-border bg-muted text-muted-foreground'
        : operatingState?.status === 'open'
          ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
          : operatingState?.status === 'paused'
            ? 'border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-300'
            : 'border-destructive/30 bg-destructive/15 text-destructive';
    const Icon =
      operatingStatusState === 'error' || (operatingStatusState === 'loading' && !operatingState)
        ? AlertCircle
        : operatingState?.status === 'open'
          ? CheckCircle2
          : operatingState?.status === 'paused'
            ? PauseCircle
            : XCircle;
    const inner = (
      <span
        data-testid="shell-operating-status"
        role="status"
        aria-label={`Estado da loja: ${label}. ${title}`}
        title={title}
        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs font-medium whitespace-nowrap ${toneClass}`}
      >
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="max-[379px]:sr-only">{label}</span>
      </span>
    );
    return can(Permissions.STORE_SETTINGS_MANAGE) ? (
      <Link href="/settings/hours" className="shrink-0 hover:opacity-85 transition-opacity">
        {inner}
      </Link>
    ) : inner;
  })();

  const expectedContextResolution = React.useMemo(() => {
    if (!expectedContext || loading || error || assisted || assistedEdit) return null;
    if (expectedContext.userId && userId && expectedContext.userId !== userId) {
      return { kind: 'account_mismatch' as const };
    }
    if (expectedContext.invalid || !expectedContext.tenantId || !expectedContext.storeId) {
      return { kind: 'unauthorized' as const };
    }
    const targetMembership = memberships.find(
      (item) => item.tenantId === expectedContext.tenantId && item.tenantStatus === 'active',
    );
    const targetStore = targetMembership?.stores.find(
      (s) => s.storeId === expectedContext.storeId,
    );
    if (!targetMembership || !targetStore) {
      return { kind: 'unauthorized' as const };
    }
    if (targetMembership.tenantId !== tenantId || targetStore.storeId !== storeId) {
      return {
        kind: 'context_mismatch' as const,
        targetMembership,
        targetStore,
      };
    }
    return { kind: 'matched' as const };
  }, [expectedContext, loading, error, assisted, assistedEdit, userId, memberships, tenantId, storeId]);

  React.useEffect(() => {
    if (expectedContextResolution?.kind === 'matched') {
      stripExpectedContextParams(pathname);
      setExpectedContext(null);
    }
  }, [expectedContextResolution, pathname]);

  const currentStoreName = stores.find((s) => s.id === storeId)?.name ?? 'Unidade atual';

  const confirmExpectedContextSwitch = () => {
    if (expectedContextResolution?.kind !== 'context_mismatch') return;
    const { targetMembership, targetStore } = expectedContextResolution;
    if (targetMembership.tenantId !== tenantId) {
      invalidateSessionContext();
      operatingAbortRef.current?.abort();
      operatingSeqRef.current += 1;
      setOperatingState(null);
      setOperatingStatusState('loading');
      localStorage.setItem('saas_tenant_id', targetMembership.tenantId);
      localStorage.setItem('saas_tenant_name', targetMembership.tenantName);
      localStorage.setItem('saas_store_id', targetStore.storeId);
      localStorage.setItem('saas_store_name', targetStore.storeName);
      void reload();
    } else {
      changeStore(targetStore.storeId);
    }
  };

  const dismissExpectedContextToDashboard = () => {
    stripExpectedContextParams(pathname);
    setExpectedContext(null);
    router.replace(getDefaultHomeForRole(role));
  };

  const isRoleRouteAllowed = isRouteAllowedForRole(pathname, role, { assisted: Boolean(assisted || assistedEdit) });
  // Conta exclusivamente de entregador: nunca renderiza o painel administrativo; orienta/redireciona ao app oficial.
  const driverOnly = !assisted && !assistedEdit && !loading && !error && isDriverOnlyAccount(memberships);
  const driverAppUrl = resolveDriverAppUrl(process.env.NEXT_PUBLIC_DRIVER_APP_URL);
  React.useEffect(() => {
    if (!driverOnly || !driverAppUrl) return;
    window.location.replace(driverAppUrl);
  }, [driverOnly, driverAppUrl]);
  React.useEffect(() => {
    if (loading || !role || isRoleRouteAllowed || driverOnly) return;
    router.replace(getDefaultHomeForRole(role));
  }, [loading, role, isRoleRouteAllowed, driverOnly, router]);

  return <Context.Provider value={{ assisted, assistedEdit, tenantName, tenantSlug, tenantId, storeId, userId, stores, role, catalogEnabled, posEnabled, kdsEnabled, inventoryEnabled, financeEnabled, employeesEnabled, crmLoyaltyEnabled, integrationsEnabled, loading, error, operatingState, operatingStatusState, refreshOperatingStatus, can, changeStore, reload }}>
    {loading && !hasFinishedInitialLoad && <p role="status" className="pwa-launch-status">Carregando contexto administrativo…</p>}
    <div className="pwa-admin-shell min-h-screen bg-muted/30 text-foreground">
      <aside className={`fixed inset-y-0 left-0 z-40 hidden border-r border-border transition-[width] md:block ${collapsed ? 'w-20' : 'w-20 lg:w-64'}`}><div className="hidden h-full lg:block">{sidebar(collapsed)}</div><div className="h-full lg:hidden">{sidebar(true)}</div></aside>
      <dialog ref={dialogRef} onClose={() => setDrawer(false)} onCancel={() => setDrawer(false)} onClick={event => { if (event.target === event.currentTarget) setDrawer(false); }} className="m-0 h-full max-h-none w-72 max-w-[85vw] border-0 bg-transparent p-0 shadow-2xl backdrop:bg-black/50 md:hidden"><div className="relative h-full">{sidebar(false)}<button aria-label="Fechar navegação" onClick={() => setDrawer(false)} className="absolute right-4 top-7 rounded-md p-1 text-muted-foreground"><X className="h-5 w-5" /></button></div></dialog>
      <div className={`min-w-0 overflow-x-clip md:pl-20 ${collapsed ? '' : 'lg:pl-64'} transition-[padding]`}>
        {assisted && (
          <div role="status" className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-3 border-b border-red-700 bg-red-700 px-4 py-2 text-sm font-semibold text-white sm:px-7">
            <span>MODO DE ACESSO: Visualizando como o cliente — {assisted.tenantName} · Somente leitura</span>
            <form id="assisted-exit-form" method="POST" action="/api/assistance/exit">
              <button type="submit" className="rounded-md border border-white/70 px-3 py-1.5 text-white hover:bg-white/15">
                Sair do acesso
              </button>
            </form>
          </div>
        )}
        {assistedEdit && (
          <div role="status" className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-3 border-b border-amber-800 bg-amber-700 px-4 py-2 text-sm font-semibold text-white sm:px-7">
            <div className="min-w-0">
              <span>MODO DE EDIÇÃO ASSISTIDA — {assistedEdit.tenantName}</span>
              <span className="ml-2 font-normal text-amber-100">
                · Ações: {assistedEdit.grantedActions.join(', ')} · Expira às {new Date(assistedEdit.expiresAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
            <form id="assisted-edit-exit-form" method="POST" action="/api/assistance/edit-exit">
              <button type="submit" className="rounded-md border border-white/70 px-3 py-1.5 text-white hover:bg-white/15">
                Sair da edição
              </button>
            </form>
          </div>
        )}
        <header className="sticky top-0 z-30 flex min-h-16 items-center justify-between gap-1.5 border-b border-border bg-background px-2 sm:gap-3 sm:px-7">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-3"><button type="button" className="grid h-10 w-10 shrink-0 place-items-center rounded-lg hover:bg-muted md:hidden" onClick={() => setDrawer(true)} aria-label="Abrir navegação"><Menu className="h-5 w-5" /></button><div className="hidden min-w-0 text-sm text-muted-foreground sm:block"><span>Painel</span><span className="px-2">/</span><span className="truncate font-medium text-foreground">{breadcrumb}</span></div></div>
          <div className="flex min-w-0 flex-1 items-center gap-1 sm:flex-none sm:gap-3">
            <div className="mr-2 flex min-w-0 flex-1 flex-col gap-0.5 sm:contents">
              {memberships.length > 1 && <label className="sr-only" htmlFor="shell-tenant">Empresa</label>}
              {memberships.length > 1 && <select id="shell-tenant" className="h-6 w-full min-w-0 max-w-[132px] truncate rounded-md border border-border bg-card px-1.5 text-[10px] sm:h-10 sm:w-auto sm:max-w-40 sm:rounded-lg sm:px-2 sm:text-sm" value={tenantId} onChange={e => void changeTenant(e.target.value)}>{memberships.filter(item => item.tenantStatus === 'active').map(item => <option key={item.tenantId} value={item.tenantId}>{item.tenantName}</option>)}</select>}
              <div className="hidden text-right sm:block"><p className="max-w-40 truncate text-xs text-muted-foreground">{tenantName || 'Empresa'}</p><p className="text-xs font-medium">Loja ativa</p></div>
              <div className="flex min-w-0 flex-col sm:block">
                {memberships.length <= 1 && <span className="max-w-[132px] truncate text-[10px] leading-tight text-muted-foreground sm:hidden">{tenantName || 'Empresa'}</span>}
                <label htmlFor="shell-store" className="sr-only">Loja ativa</label>
                <select id="shell-store" value={storeId} onChange={e => changeStore(e.target.value)} className="h-8 w-full min-w-0 max-w-[132px] truncate rounded-lg border border-border bg-card px-1.5 text-xs sm:h-10 sm:w-auto sm:max-w-44 sm:px-2 sm:text-sm" disabled={!stores.length || !!assisted || !!assistedEdit}><option value="" disabled>Selecione</option>{stores.map(store => <option value={store.id} key={store.id}>{store.name}</option>)}</select>
              </div>
            </div>
            {operatingBadgeNode}{!assisted && !assistedEdit && <NotificationCenter tenantId={tenantId} storeId={storeId} userId={userId} role={role} catalogEnabled={catalogEnabled} can={can} />}<div className="shrink-0"><ThemeToggle /></div>
            <div className="relative shrink-0"><button type="button" aria-label="Menu do usuário" aria-expanded={menuOpen} onClick={() => setMenuOpen(v => !v)} className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-border bg-card text-primary"><Building2 className="h-4 w-4" /></button>{menuOpen && <div className="absolute right-0 top-11 w-48 rounded-xl border border-border bg-popover p-1 shadow-lg">{!assisted && !assistedEdit && <button type="button" title="Sair do sistema" onClick={() => void logout()} className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-muted"><LogOut className="h-4 w-4" /> Sair da conta</button>}
            {assisted && <button type="submit" form="assisted-exit-form" className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-muted"><LogOut className="h-4 w-4" /> Sair do acesso</button>}
            {assistedEdit && <button type="submit" form="assisted-edit-exit-form" className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-muted"><LogOut className="h-4 w-4" /> Sair da edição</button>}</div>}</div>
          </div>
        </header>
        <main
          aria-busy={navigationPending}
          className={
            pathname === '/catalog' || pathname.startsWith('/catalog/')
              ? 'mx-auto w-full max-w-[1840px] px-3 py-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:px-5 lg:px-6 lg:py-7'
              : 'mx-auto w-full px-3 py-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:px-6 sm:py-7 lg:px-6 lg:py-9'
          }
        >
          {revalidationError && !error && !loading && <p role="status" className="mb-3 text-sm text-muted-foreground">{revalidationError}</p>}
          {navigationPending && <p role="status" className="mb-3 text-sm text-muted-foreground">Abrindo página…</p>}
          {loading ? <p role="status">Carregando contexto administrativo…</p> : error ? <p role="alert">{error}</p> :
            driverOnly ? (
              <div role="status" data-testid="driver-only-guidance" className="mx-auto max-w-lg space-y-3 rounded-2xl border border-border bg-card p-6 shadow-sm">
                <h2 className="text-lg font-bold">Acesso do entregador</h2>
                <p className="text-sm text-muted-foreground">
                  Sua conta é de entregador. As corridas são operadas no aplicativo PedeHub Entregador (Android ou navegador), não neste painel administrativo.
                </p>
                {driverAppUrl ? (
                  <a href={driverAppUrl} rel="noopener noreferrer" className="inline-flex rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">Abrir PedeHub Entregador</a>
                ) : (
                  <p className="text-sm text-muted-foreground">Peça à loja o endereço do aplicativo do entregador ou instale o app Android PedeHub Entregador.</p>
                )}
                <p className="text-xs text-muted-foreground">Use o menu da conta para sair. Faça login no aplicativo do entregador com o mesmo e-mail e senha.</p>
              </div>
            ) :
            !isRoleRouteAllowed ? (
              <p role="status" data-testid="driver-route-redirect">Redirecionando para entregas…</p>
            ) :
            expectedContextResolution && expectedContextResolution.kind !== 'matched' ? (
              <div role="alert" data-testid="web-context-guard" className="mx-auto max-w-lg rounded-2xl border border-border bg-card p-6 shadow-sm space-y-4">
                <div className="space-y-1">
                  <p className="text-xs font-semibold uppercase tracking-wide text-primary">
                    Verificação de contexto · Gestor Android
                  </p>
                  <h2 className="text-lg font-bold text-foreground">
                    {expectedContextResolution.kind === 'account_mismatch'
                      ? 'Conta diferente da esperada no Gestor Android'
                      : expectedContextResolution.kind === 'unauthorized'
                        ? 'Empresa ou unidade não autorizada nesta conta'
                        : 'Confirmar troca de empresa ou unidade'}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {expectedContextResolution.kind === 'account_mismatch'
                      ? 'O navegador está autenticado em outra conta. Entre com a mesma conta usada no Gestor Android ou volte para a visão geral.'
                      : expectedContextResolution.kind === 'unauthorized'
                        ? 'A empresa ou unidade informada pelo atalho não existe ou não está autorizada para a conta autenticada no navegador.'
                        : 'A unidade aberta no navegador é diferente da unidade selecionada no Gestor Android. Confirme qual contexto deseja operar antes de continuar.'}
                  </p>
                </div>
                {expectedContextResolution.kind === 'context_mismatch' && (
                  <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">Atual no navegador:</span>
                      <strong className="text-right text-foreground">{tenantName} · {currentStoreName}</strong>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">Solicitado pelo Android:</span>
                      <strong className="text-right text-primary">
                        {expectedContextResolution.targetMembership.tenantName} · {expectedContextResolution.targetStore.storeName}
                      </strong>
                    </div>
                  </div>
                )}
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  {expectedContextResolution.kind === 'context_mismatch' && (
                    <button
                      type="button"
                      data-testid="web-context-confirm-switch"
                      onClick={confirmExpectedContextSwitch}
                      className="inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"
                    >
                      Alternar para {expectedContextResolution.targetMembership.tenantName} · {expectedContextResolution.targetStore.storeName}
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="web-context-return-dashboard"
                    onClick={dismissExpectedContextToDashboard}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium text-foreground hover:bg-muted"
                  >
                    {expectedContextResolution.kind === 'context_mismatch' ? 'Manter atual e ir para Visão geral' : 'Voltar para Visão geral'}
                  </button>
                  {expectedContextResolution.kind !== 'context_mismatch' && (
                    <button
                      type="button"
                      data-testid="web-context-logout"
                      onClick={() => void logout()}
                      className="inline-flex min-h-11 items-center justify-center rounded-lg border border-destructive/40 px-4 py-2 text-sm font-medium text-destructive hover:bg-destructive/10"
                    >
                      Sair da conta
                    </button>
                  )}
                </div>
              </div>
            ) : (
            <MerchantQueryProvider epoch={contextEpoch} key={JSON.stringify([userId, tenantId, role, assisted?.sessionId, assistedEdit?.sessionId, assistedEdit?.grantedActions, catalogEnabled, posEnabled, kdsEnabled, inventoryEnabled, financeEnabled, employeesEnabled, crmLoyaltyEnabled, integrationsEnabled])}
              scope={{ identity: userId, tenantId, storeId, mode: assisted ? 'read' : assistedEdit ? 'edit' : 'normal', sessionId: assisted?.sessionId ?? assistedEdit?.sessionId ?? '', permissions: JSON.stringify([role, assistedEdit?.grantedActions, catalogEnabled, posEnabled, kdsEnabled, inventoryEnabled, financeEnabled, employeesEnabled, crmLoyaltyEnabled, integrationsEnabled]) }}>
              {children}
            </MerchantQueryProvider>)}
        </main>
      </div>
    </div>
  </Context.Provider>;
}

function NavLink({ href, label, icon: Icon, active, compact, onNavigate }: { href: string; label: string; icon: typeof Package; active: boolean; compact: boolean; onNavigate: () => void }) {
  const router = useRouter();
  const intent = () => { router.prefetch(href); window.dispatchEvent(new CustomEvent('pedehub:navigation-intent', { detail: href })); };
  return <Link href={href} prefetch={false} onMouseEnter={intent} onFocus={intent} onClick={event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0) onNavigate(); }} title={compact ? label : undefined} aria-label={compact ? label : undefined} aria-current={active ? 'page' : undefined} className={`flex min-h-11 items-center rounded-lg px-3 text-sm font-medium transition-colors ${compact ? 'justify-center' : 'gap-3'} ${active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}><Icon className="h-[18px] w-[18px] shrink-0" />{!compact && <span>{label}</span>}</Link>;
}

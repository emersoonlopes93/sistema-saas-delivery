'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Activity, ArrowDownCircle, ArrowUpCircle, Award, BarChart3, Boxes, Building2, Calculator, ChefHat, ChevronDown, ChevronLeft, ChevronRight, CreditCard, FileSpreadsheet, GitMerge, LayoutDashboard, Link2, LogOut, Megaphone, Menu, Package, Plug, Scale, Settings2, ShoppingBag, Sparkles, Tags, TicketPercent, TrendingUp, Truck, Users, UtensilsCrossed, Wallet, X } from 'lucide-react';
import { hasPermission, Permissions, type PermissionCode } from '@saas/permissions';
import type { RoleCode } from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import { ThemeToggle } from './theme-provider';

type Store = { id: string; name: string; slug: string; status: string };
type Membership = { tenantId: string; tenantName: string; tenantSlug: string; tenantStatus: string; role: RoleCode; stores: { storeId: string; storeName: string; storeSlug: string }[] };
type AdminContext = { tenantName: string; tenantSlug: string; tenantId: string; storeId: string; userId: string; stores: Store[]; role: RoleCode | null; catalogEnabled: boolean; posEnabled: boolean; kdsEnabled: boolean; inventoryEnabled: boolean; financeEnabled: boolean; crmLoyaltyEnabled: boolean; integrationsEnabled: boolean; loading: boolean; error: string; can: (permission: PermissionCode) => boolean; changeStore: (id: string) => void; reload: () => Promise<void> };
const Context = React.createContext<AdminContext | null>(null);
export function useMerchantAdmin() { const value = React.useContext(Context); if (!value) throw new Error('Contexto administrativo indisponível'); return value; }

const PAGE_BREADCRUMBS: { href: string; label: string }[] = [
  { href: '/settings/team', label: 'Equipe' },
  { href: '/settings/delivery-areas', label: 'Áreas de entrega' },
  { href: '/settings/company', label: 'Empresa' },
  { href: '/settings/store', label: 'Unidade' },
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
  { href: '/marketing', label: 'Marketing e fidelidade' },
  { href: '/finance/dre', label: 'DRE operacional' },
  { href: '/finance/cash-flow', label: 'Fluxo de caixa' },
  { href: '/finance/reconciliation', label: 'Conciliação' },
  { href: '/finance/receivables', label: 'Contas a receber' },
  { href: '/finance/payables', label: 'Contas a pagar' },
  { href: '/finance', label: 'Resumo financeiro' },
  { href: '/inventory', label: 'Estoque e fichas técnicas' },
  { href: '/pos', label: 'PDV de balcão' },
  { href: '/kds', label: 'KDS cozinha' },
  { href: '/orders', label: 'Central de pedidos' },
  { href: '/catalog/products/new', label: 'Novo produto' },
  { href: '/catalog/products', label: 'Produtos' },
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

export function MerchantAdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname(); const router = useRouter();
  const [memberships, setMemberships] = React.useState<Membership[]>([]);
  const [tenantId, setTenantId] = React.useState(''); const [tenantName, setTenantName] = React.useState('');
  const [tenantSlug, setTenantSlug] = React.useState('');
  const [storeId, setStoreId] = React.useState(''); const [stores, setStores] = React.useState<Store[]>([]);
  const [userId, setUserId] = React.useState('');
  const [role, setRole] = React.useState<RoleCode | null>(null); const [catalogEnabled, setCatalogEnabled] = React.useState(false);
  const [posEnabled, setPosEnabled] = React.useState(false); const [kdsEnabled, setKdsEnabled] = React.useState(false);
  const [inventoryEnabled, setInventoryEnabled] = React.useState(false);
  const [financeEnabled, setFinanceEnabled] = React.useState(false);
  const [crmLoyaltyEnabled, setCrmLoyaltyEnabled] = React.useState(false);
  const [integrationsEnabled, setIntegrationsEnabled] = React.useState(false);
  const [loading, setLoading] = React.useState(true); const [error, setError] = React.useState('');
  const [collapsed, setCollapsed] = React.useState(false); const [drawer, setDrawer] = React.useState(false);
  const [menuOpen, setMenuOpen] = React.useState(false); const [catalogOpen, setCatalogOpen] = React.useState(true);
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const reload = React.useCallback(async () => {
    setLoading(true); setError('');
    try {
      const list = await apiClient<Membership[]>('/onboarding/user-tenants');
      const wanted = localStorage.getItem('saas_tenant_id');
      const membership = list.find(item => item.tenantId === wanted && item.tenantStatus === 'active') ?? list.find(item => item.tenantStatus === 'active');
      if (!membership) { router.replace('/onboarding'); return; }
      localStorage.setItem('saas_tenant_id', membership.tenantId); localStorage.setItem('saas_tenant_name', membership.tenantName);
      const entitlements = await apiClient<{ activeModules: string[] }>('/entitlements', { tenantId: membership.tenantId });
      const activeStores = membership.stores.map(store => ({ id: store.storeId, name: store.storeName, slug: store.storeSlug, status: 'active' }));
      const wantedStore = localStorage.getItem('saas_store_id');
      const current = activeStores.find(store => store.id === wantedStore) ?? activeStores[0];
      if (current) { localStorage.setItem('saas_store_id', current.id); localStorage.setItem('saas_store_name', current.name); }
      else { localStorage.removeItem('saas_store_id'); localStorage.removeItem('saas_store_name'); }
      const supabase = getSupabaseBrowserClient();
      if (supabase) {
        const { data: userData } = await supabase.auth.getUser();
        if (userData?.user?.id) setUserId(userData.user.id);
      }
      setMemberships(list); setTenantSlug(membership.tenantSlug); setTenantId(membership.tenantId); setTenantName(membership.tenantName); setRole(membership.role);
      setStores(activeStores); setStoreId(current?.id ?? ''); setCatalogEnabled(entitlements.activeModules.includes('catalog'));
      setPosEnabled(entitlements.activeModules.includes('pos') && entitlements.activeModules.includes('orders'));
      setKdsEnabled(entitlements.activeModules.includes('kds') && entitlements.activeModules.includes('orders'));
      setInventoryEnabled(entitlements.activeModules.includes('inventory') && entitlements.activeModules.includes('catalog'));
      setFinanceEnabled(entitlements.activeModules.includes('finance') && entitlements.activeModules.includes('orders'));
      setCrmLoyaltyEnabled(entitlements.activeModules.includes('crm_loyalty') && entitlements.activeModules.includes('orders'));
      setIntegrationsEnabled(entitlements.activeModules.includes('integrations') && entitlements.activeModules.includes('orders'));
    } catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível carregar sua empresa.'); }
    finally { setLoading(false); }
  }, [router]);
  React.useEffect(() => { void reload(); }, [reload]);
  React.useEffect(() => {
    const onOnline = () => { void reload(); };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [reload]);
  React.useEffect(() => { setDrawer(false); setMenuOpen(false); }, [pathname]);
  React.useEffect(() => { const dialog = dialogRef.current; if (!dialog) return; if (drawer && !dialog.open) dialog.showModal(); if (!drawer && dialog.open) dialog.close(); }, [drawer]);
  React.useEffect(() => { if (!menuOpen) return; const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false); }; document.addEventListener('keydown', close); return () => document.removeEventListener('keydown', close); }, [menuOpen]);
  const can = React.useCallback((permission: PermissionCode) => !!role && hasPermission(role, permission), [role]);
  const changeStore = React.useCallback((id: string) => {
    const store = stores.find(item => item.id === id); if (!store) return;
    if (id !== storeId && !window.dispatchEvent(new Event('saas:before-context-change',{cancelable:true}))) return;
    localStorage.setItem('saas_store_id', store.id); localStorage.setItem('saas_store_name', store.name); setStoreId(store.id);
    window.dispatchEvent(new Event('saas:store-change'));
  }, [stores,storeId]);
  async function changeTenant(id: string) {
    const membership = memberships.find(item => item.tenantId === id && item.tenantStatus === 'active'); if (!membership) return;
    if (id !== tenantId && !window.dispatchEvent(new Event('saas:before-context-change',{cancelable:true}))) return;
    localStorage.setItem('saas_tenant_id', id); localStorage.setItem('saas_tenant_name', membership.tenantName); localStorage.removeItem('saas_store_id');
    await reload(); router.push('/dashboard');
  }
  async function logout() { await getSupabaseBrowserClient()?.auth.signOut(); for (const key of ['saas_tenant_id','saas_tenant_name','saas_tenant_slug','saas_store_id','saas_store_name','saas_store_slug']) localStorage.removeItem(key); router.replace('/login'); router.refresh(); }
  const nav = [
    { href: '/dashboard', label: 'Visão geral', icon: LayoutDashboard, show: true },
    { href: '/pos', label: 'PDV de balcão', icon: Calculator, show: posEnabled && can(Permissions.POS_ACCESS) },
    { href: '/kds', label: 'KDS cozinha', icon: ChefHat, show: kdsEnabled && can(Permissions.KDS_VIEW) },
    { href: '/orders', label: 'Central de pedidos', icon: ShoppingBag, show: catalogEnabled && can(Permissions.ORDERS_VIEW) },
    { href: '/deliveries', label: 'Entregas', icon: Truck, show: catalogEnabled && can(Permissions.DELIVERIES_VIEW) },
    { href: '/customers', label: 'Clientes', icon: Users, show: catalogEnabled && can(Permissions.CUSTOMERS_VIEW) },
    { href: '/payments', label: 'Pagamentos', icon: CreditCard, show: catalogEnabled && can(Permissions.CASH_VIEW) },
    { href: '/cash', label: 'Caixa', icon: Wallet, show: catalogEnabled && can(Permissions.CASH_VIEW) },
    { href: '/inventory', label: 'Estoque', icon: Boxes, show: inventoryEnabled && can(Permissions.INVENTORY_VIEW) },
    { href: '/finance', label: 'Resumo financeiro', icon: BarChart3, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
    { href: '/finance/payables', label: 'Contas a pagar', icon: ArrowUpCircle, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
    { href: '/finance/receivables', label: 'Contas a receber', icon: ArrowDownCircle, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
    { href: '/finance/reconciliation', label: 'Conciliação', icon: Scale, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
    { href: '/finance/cash-flow', label: 'Fluxo de caixa', icon: TrendingUp, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
    { href: '/finance/dre', label: 'DRE operacional', icon: FileSpreadsheet, show: financeEnabled && can(Permissions.FINANCE_VIEW) },
    { href: '/marketing', label: 'Visão geral', icon: Sparkles, show: crmLoyaltyEnabled && can(Permissions.CRM_VIEW) },
    { href: '/marketing/coupons', label: 'Cupons', icon: TicketPercent, show: crmLoyaltyEnabled && can(Permissions.CRM_VIEW) },
    { href: '/marketing/loyalty', label: 'Cashback e pontos', icon: Award, show: crmLoyaltyEnabled && can(Permissions.LOYALTY_VIEW) },
    { href: '/marketing/segments', label: 'Segmentos e campanhas', icon: Megaphone, show: crmLoyaltyEnabled && can(Permissions.CRM_VIEW) },
    { href: '/integrations', label: 'Hub de integrações', icon: Plug, show: integrationsEnabled && can(Permissions.INTEGRATIONS_VIEW) },
    { href: '/integrations/99food', label: '99Food', icon: Link2, show: integrationsEnabled && can(Permissions.INTEGRATIONS_VIEW) },
    { href: '/integrations/events', label: 'Sincronizações', icon: Activity, show: integrationsEnabled && can(Permissions.INTEGRATIONS_VIEW) },
    { href: '/integrations/mappings', label: 'Mapeamentos', icon: GitMerge, show: integrationsEnabled && can(Permissions.INTEGRATIONS_VIEW) },
    { href: '/catalog/products', label: 'Produtos', icon: Package, show: catalogEnabled && can(Permissions.CATALOG_VIEW) },
    { href: '/catalog/categories', label: 'Categorias', icon: Tags, show: catalogEnabled && can(Permissions.CATALOG_VIEW) },
    { href: '/catalog/modifiers', label: 'Complementos', icon: ShoppingBag, show: catalogEnabled && can(Permissions.CATALOG_VIEW) },
    { href: '/settings', label: 'Configurações', icon: Settings2, show: catalogEnabled && (can(Permissions.STORE_SETTINGS_MANAGE) || can(Permissions.STORE_UPDATE) || can(Permissions.TENANT_UPDATE) || can(Permissions.TENANT_VIEW) || can(Permissions.STORE_VIEW) || can(Permissions.TENANT_MEMBERS_MANAGE)) },
    { href: '/catalog/maintenance', label: 'Manutenção', icon: Settings2, show: catalogEnabled && can(Permissions.CATALOG_STORAGE_MAINTAIN) },
  ];
  const visibleNav = nav.filter(item => item.show);
  const activeNav = visibleNav.find(item => item.href === pathname)
    ?? [...visibleNav]
        .filter(item => pathname.startsWith(`${item.href}/`))
        .sort((a, b) => b.href.length - a.href.length)[0]
    ?? null;
  const isCatalogActive = !!activeNav && activeNav.href.startsWith('/catalog/') && activeNav.href !== '/catalog/maintenance';
  const breadcrumb = getBreadcrumbLabel(pathname);
  const sidebar = (compact: boolean) => <div className="flex h-full flex-col bg-card">
    <div className={`flex h-20 items-center border-b border-border px-5 ${compact ? 'justify-center' : 'gap-3'}`}><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground"><UtensilsCrossed className="h-5 w-5" /></span>{!compact && <div className="min-w-0"><p className="text-sm font-bold tracking-tight">Gestão Delivery</p><p className="text-xs text-muted-foreground">Painel do estabelecimento</p></div>}</div>
    <nav aria-label="Navegação principal" className="flex-1 overflow-y-auto px-3 py-6">
      {!compact && <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Visão geral</p>}
      {nav.filter(item => item.show && item.href === '/dashboard').map(item => <NavLink key={item.href} {...item} active={activeNav?.href === item.href} compact={compact} onNavigate={() => setDrawer(false)} />)}
      {nav.some(item => item.show && (item.href === '/pos' || item.href === '/kds' || item.href === '/orders' || item.href === '/deliveries' || item.href === '/customers' || item.href === '/payments' || item.href === '/cash' || item.href === '/inventory')) && <div className="mt-7">{!compact && <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Operação</p>}{nav.filter(item => item.show && (item.href === '/pos' || item.href === '/kds' || item.href === '/orders' || item.href === '/deliveries' || item.href === '/customers' || item.href === '/payments' || item.href === '/cash' || item.href === '/inventory')).map(item => <NavLink key={item.href} {...item} active={activeNav?.href === item.href} compact={compact} onNavigate={() => setDrawer(false)} />)}</div>}
      {nav.some(item => item.show && (item.href === '/finance' || item.href.startsWith('/finance/'))) && <div className="mt-7">{!compact && <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Financeiro</p>}{nav.filter(item => item.show && (item.href === '/finance' || item.href.startsWith('/finance/'))).map(item => <NavLink key={item.href} {...item} active={activeNav?.href === item.href} compact={compact} onNavigate={() => setDrawer(false)} />)}</div>}
      {nav.some(item => item.show && (item.href === '/marketing' || item.href.startsWith('/marketing/'))) && <div className="mt-7">{!compact && <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Marketing & Fidelidade</p>}{nav.filter(item => item.show && (item.href === '/marketing' || item.href.startsWith('/marketing/'))).map(item => <NavLink key={item.href} {...item} active={activeNav?.href === item.href} compact={compact} onNavigate={() => setDrawer(false)} />)}</div>}
      {nav.some(item => item.show && (item.href === '/integrations' || item.href.startsWith('/integrations/'))) && <div className="mt-7">{!compact && <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Integrações</p>}{nav.filter(item => item.show && (item.href === '/integrations' || item.href.startsWith('/integrations/'))).map(item => <NavLink key={item.href} {...item} active={activeNav?.href === item.href} compact={compact} onNavigate={() => setDrawer(false)} />)}</div>}
      {catalogEnabled && can(Permissions.CATALOG_VIEW) && <><button type="button" className={`mt-7 flex w-full items-center justify-between px-3 text-left text-[11px] font-semibold uppercase tracking-widest transition-colors ${compact ? 'justify-center' : ''} ${isCatalogActive && !catalogOpen ? 'text-primary font-bold' : 'text-muted-foreground'}`} onClick={() => setCatalogOpen(v => !v)} aria-expanded={catalogOpen} aria-label={isCatalogActive && !catalogOpen ? 'Cardápio (seção ativa recolhida)' : 'Alternar navegação do cardápio'} data-active-section={isCatalogActive ? 'true' : undefined}>{compact ? <span className={isCatalogActive && !catalogOpen ? 'text-primary font-bold' : ''}>•••</span> : <><span className="flex items-center gap-1.5"><span>Cardápio</span>{isCatalogActive && !catalogOpen && <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />}</span><ChevronDown className={`h-4 w-4 transition-transform ${catalogOpen ? '' : '-rotate-90'}`} /></>}</button>{catalogOpen && <div className="mt-2 space-y-1">{nav.filter(item => item.show && item.href.startsWith('/catalog/') && item.href !== '/catalog/maintenance').map(item => <NavLink key={item.href} {...item} active={activeNav?.href === item.href} compact={compact} onNavigate={() => setDrawer(false)} />)}</div>}</>}
      {nav.some(item => item.show && item.href.startsWith('/settings')) && <div className="mt-7 border-t border-border pt-4">{!compact && <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Configurações</p>}{nav.filter(item => item.show && item.href.startsWith('/settings')).map(item => <NavLink key={item.href} {...item} active={activeNav?.href === item.href} compact={compact} onNavigate={() => setDrawer(false)} />)}</div>}
      {nav.some(item => item.show && item.href === '/catalog/maintenance') && <div className="mt-7 border-t border-border pt-4">{!compact && <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Ferramentas avançadas</p>}{nav.filter(item => item.show && item.href === '/catalog/maintenance').map(item => <NavLink key={item.href} {...item} active={activeNav?.href === item.href} compact={compact} onNavigate={() => setDrawer(false)} />)}</div>}
    </nav>
    <div className="hidden border-t border-border p-3 lg:block"><button type="button" onClick={() => setCollapsed(v => !v)} className="flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm text-muted-foreground hover:bg-muted" aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}>{collapsed ? <ChevronRight className="h-4 w-4" /> : <><ChevronLeft className="h-4 w-4" /> Recolher menu</>}</button></div>
  </div>;
  return <Context.Provider value={{ tenantName, tenantSlug, tenantId, storeId, userId, stores, role, catalogEnabled, posEnabled, kdsEnabled, inventoryEnabled, financeEnabled, crmLoyaltyEnabled, integrationsEnabled, loading, error, can, changeStore, reload }}>
    <div className="min-h-screen bg-muted/30 text-foreground">
      <aside className={`fixed inset-y-0 left-0 z-40 hidden border-r border-border transition-[width] md:block ${collapsed ? 'w-20' : 'w-20 lg:w-64'}`}><div className="hidden h-full lg:block">{sidebar(collapsed)}</div><div className="h-full lg:hidden">{sidebar(true)}</div></aside>
      <dialog ref={dialogRef} onClose={() => setDrawer(false)} onCancel={() => setDrawer(false)} onClick={event => { if (event.target === event.currentTarget) setDrawer(false); }} className="m-0 h-full max-h-none w-72 max-w-[85vw] border-0 bg-transparent p-0 shadow-2xl backdrop:bg-black/50 md:hidden"><div className="relative h-full">{sidebar(false)}<button aria-label="Fechar navegação" onClick={() => setDrawer(false)} className="absolute right-4 top-7 rounded-md p-1 text-muted-foreground"><X className="h-5 w-5" /></button></div></dialog>
      <div className={`min-w-0 md:pl-20 ${collapsed ? '' : 'lg:pl-64'} transition-[padding]`}>
        <header className="sticky top-0 z-30 flex min-h-16 items-center justify-between gap-3 border-b border-border bg-background/95 px-4 backdrop-blur sm:px-7">
          <div className="flex min-w-0 items-center gap-3"><button type="button" className="rounded-lg p-2 hover:bg-muted md:hidden" onClick={() => setDrawer(true)} aria-label="Abrir navegação"><Menu className="h-5 w-5" /></button><div className="hidden min-w-0 text-sm text-muted-foreground sm:block"><span>Painel</span><span className="px-2">/</span><span className="font-medium text-foreground">{breadcrumb}</span></div></div>
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">{memberships.length > 1 && <label className="sr-only" htmlFor="shell-tenant">Empresa</label>}{memberships.length > 1 && <select id="shell-tenant" className="max-w-28 rounded-lg border border-border bg-card px-2 py-2 text-sm sm:max-w-40" value={tenantId} onChange={e => void changeTenant(e.target.value)}>{memberships.filter(item => item.tenantStatus === 'active').map(item => <option key={item.tenantId} value={item.tenantId}>{item.tenantName}</option>)}</select>}
            <div className="hidden text-right sm:block"><p className="max-w-40 truncate text-xs text-muted-foreground">{tenantName || 'Empresa'}</p><p className="text-xs font-medium">Loja ativa</p></div><label htmlFor="shell-store" className="sr-only">Loja ativa</label><select id="shell-store" value={storeId} onChange={e => changeStore(e.target.value)} className="max-w-32 rounded-lg border border-border bg-card px-2 py-2 text-sm sm:max-w-44" disabled={!stores.length}><option value="" disabled>Selecione</option>{stores.map(store => <option value={store.id} key={store.id}>{store.name}</option>)}</select><ThemeToggle />
            <div className="relative"><button type="button" aria-label="Menu do usuário" aria-expanded={menuOpen} onClick={() => setMenuOpen(v => !v)} className="grid h-9 w-9 place-items-center rounded-full border border-border bg-card text-primary"><Building2 className="h-4 w-4" /></button>{menuOpen && <div className="absolute right-0 top-11 w-48 rounded-xl border border-border bg-popover p-1 shadow-lg"><button type="button" title="Sair do sistema" onClick={() => void logout()} className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-muted"><LogOut className="h-4 w-4" /> Sair da conta</button></div>}</div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1440px] px-4 py-7 sm:px-7 lg:px-10 lg:py-9">{children}</main>
      </div>
    </div>
  </Context.Provider>;
}

function NavLink({ href, label, icon: Icon, active, compact, onNavigate }: { href: string; label: string; icon: typeof Package; active: boolean; compact: boolean; onNavigate: () => void }) {
  return <Link href={href} onClick={onNavigate} title={compact ? label : undefined} aria-label={compact ? label : undefined} aria-current={active ? 'page' : undefined} className={`flex min-h-11 items-center rounded-lg px-3 text-sm font-medium transition-colors ${compact ? 'justify-center' : 'gap-3'} ${active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}><Icon className="h-[18px] w-[18px] shrink-0" />{!compact && <span>{label}</span>}</Link>;
}

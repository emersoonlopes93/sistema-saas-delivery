'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  Building2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  FileText,
  Layers,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Menu,
  Settings,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import {
  PLATFORM_ROLE_LABELS,
  PlatformPermissions,
  type PlatformPermission,
  type PlatformRole,
} from '@saas/contracts';
import { Badge, Button, ErrorState, LoadingState } from '@saas/ui';
import { platformApiClient } from '@/lib/api-client';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import { ThemeToggle } from './theme-provider';

export interface PlatformSessionProfile {
  platformUserId: string;
  userId: string;
  email: string;
  fullName: string;
  role: PlatformRole;
  mfaEnforced: boolean;
  aal: 'aal1' | 'aal2' | 'unknown';
  isMfaVerified: boolean;
  permissions: readonly PlatformPermission[];
  activeSupportGrantsCount: number;
}

type PlatformContextValue = {
  profile: PlatformSessionProfile | null;
  loading: boolean;
  error: string;
  can: (perm: PlatformPermission) => boolean;
  reload: () => Promise<void>;
};

const PlatformContext = React.createContext<PlatformContextValue | null>(null);

export function usePlatformAdmin() {
  const value = React.useContext(PlatformContext);
  if (!value) throw new Error('Contexto administrativo do Control Plane indisponível');
  return value;
}

export function PlatformShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [profile, setProfile] = React.useState<PlatformSessionProfile | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [collapsed, setCollapsed] = React.useState(false);
  const [drawer, setDrawer] = React.useState(false);
  const dialogRef = React.useRef<HTMLDialogElement>(null);

  const reload = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const me = await platformApiClient<PlatformSessionProfile>('/platform/me');
      setProfile(me);
    } catch (err: any) {
      if (err?.status === 401) {
        router.replace('/login');
        return;
      }
      setError(err?.message || 'Não foi possível carregar o perfil do Control Plane.');
    } finally {
      setLoading(false);
    }
  }, [router]);

  React.useEffect(() => {
    void reload();
  }, [reload]);

  React.useEffect(() => {
    setDrawer(false);
  }, [pathname]);

  React.useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (drawer && !dialog.open) dialog.showModal();
    if (!drawer && dialog.open) dialog.close();
  }, [drawer]);

  const can = React.useCallback(
    (perm: PlatformPermission) => Boolean(profile?.permissions.includes(perm)),
    [profile],
  );

  async function logout() {
    await getSupabaseBrowserClient()?.auth.signOut();
    router.replace('/login');
    router.refresh();
  }

  const navItems = [
    { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, show: can(PlatformPermissions.TENANTS_VIEW) },
    { href: '/tenants', label: 'Tenants e Lojas', icon: Building2, show: can(PlatformPermissions.TENANTS_VIEW) },
    { href: '/leads', label: 'Novos cadastros', icon: Users, show: can(PlatformPermissions.TENANTS_MANAGE) },
    { href: '/plans', label: 'Planos e Versões', icon: Layers, show: can(PlatformPermissions.PLANS_VIEW) },
    { href: '/billing', label: 'Faturas e Billing', icon: FileText, show: can(PlatformPermissions.BILLING_VIEW) },
    { href: '/finance', label: 'Financeiro SaaS', icon: TrendingUp, show: can(PlatformPermissions.REVENUE_VIEW) },
    { href: '/support', label: 'Central de Suporte', icon: LifeBuoy, show: can(PlatformPermissions.SUPPORT_TICKETS_VIEW) },
    { href: '/team', label: 'Equipe Interna', icon: Users, show: can(PlatformPermissions.PLATFORM_USERS_MANAGE) },
    { href: '/audit', label: 'Auditoria', icon: Activity, show: can(PlatformPermissions.AUDIT_VIEW) },
    { href: '/settings', label: 'Configurações', icon: Settings, show: can(PlatformPermissions.TENANTS_VIEW) },
  ].filter((item) => item.show);

  const sidebar = (compact: boolean) => (
    <div className="flex h-full flex-col bg-card">
      <div className={`flex h-20 items-center border-b border-border px-4 ${compact ? 'justify-center' : 'gap-3'}`}>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
          <ShieldCheck className="h-5 w-5" />
        </span>
        {!compact && (
          <div className="min-w-0">
            <p className="text-sm font-bold tracking-tight">PedeHub Admin</p>
            <p className="text-xs text-muted-foreground">Control Plane SaaS</p>
          </div>
        )}
      </div>

      <nav aria-label="Navegação administrativa" className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        {navItems.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              title={compact ? item.label : undefined}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-11 items-center rounded-lg px-3 text-sm font-medium transition-colors ${
                compact ? 'justify-center' : 'gap-3'
              } ${
                active
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Icon className="h-[18px] w-[18px] shrink-0" />
              {!compact && <span>{item.label}</span>}
            </Link>
          );
        })}
      </nav>

      <div className="hidden border-t border-border p-3 lg:block">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm text-muted-foreground hover:bg-muted"
          aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}
        >
          {collapsed ? <ChevronRight className="h-4 w-4" /> : <><ChevronLeft className="h-4 w-4" /> Recolher menu</>}
        </button>
      </div>
    </div>
  );

  return (
    <PlatformContext.Provider value={{ profile, loading, error, can, reload }}>
      <div className="min-h-screen bg-muted/30 text-foreground">
        <aside
          className={`fixed inset-y-0 left-0 z-40 hidden border-r border-border transition-[width] md:block ${
            collapsed ? 'w-20' : 'w-20 lg:w-64'
          }`}
        >
          <div className="hidden h-full lg:block">{sidebar(collapsed)}</div>
          <div className="h-full lg:hidden">{sidebar(true)}</div>
        </aside>

        <dialog
          ref={dialogRef}
          onClose={() => setDrawer(false)}
          onCancel={() => setDrawer(false)}
          onClick={(event) => {
            if (event.target === event.currentTarget) setDrawer(false);
          }}
          className="m-0 h-full max-h-none w-72 max-w-[85vw] border-0 bg-transparent p-0 shadow-2xl backdrop:bg-black/50 md:hidden"
        >
          <div className="relative h-full">
            {sidebar(false)}
            <button
              type="button"
              aria-label="Fechar navegação"
              onClick={() => setDrawer(false)}
              className="absolute right-4 top-7 rounded-md p-1 text-muted-foreground"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </dialog>

        <div className={`min-w-0 overflow-x-clip md:pl-20 ${collapsed ? '' : 'lg:pl-64'} transition-[padding]`}>
          <header className="sticky top-0 z-30 flex min-h-16 items-center justify-between gap-3 border-b border-border bg-background px-4 sm:px-7">
            <div className="flex items-center gap-3">
              <button
                type="button"
                className="rounded-lg p-2 hover:bg-muted md:hidden"
                onClick={() => setDrawer(true)}
                aria-label="Abrir navegação"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="flex items-center gap-2 text-sm">
                <CreditCard className="h-4 w-4 text-primary" />
                <span className="font-semibold">Control Plane</span>
                <Badge variant="outline" className="hidden sm:inline-flex">
                  Cobrança externa desativada
                </Badge>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3">
              {profile && (
                <>
                  <Link href="/mfa">
                    <Badge variant={profile.isMfaVerified ? 'success' : 'destructive'}>
                      {profile.isMfaVerified ? 'MFA AAL2' : 'MFA Pendente'}
                    </Badge>
                  </Link>
                  <div className="hidden text-right sm:block">
                    <p className="text-xs font-medium text-foreground">{profile.fullName}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {PLATFORM_ROLE_LABELS[profile.role]}
                    </p>
                  </div>
                </>
              )}
              <ThemeToggle />
              <Button variant="ghost" size="icon" onClick={() => void logout()} aria-label="Sair" title="Sair">
                <LogOut className="h-4 w-4" />
              </Button>
            </div>
          </header>

          <main className="mx-auto w-full max-w-[1440px] px-4 py-7 sm:px-7 lg:px-10 lg:py-9">
            {loading ? (
              <LoadingState message="Validando credenciais do Control Plane..." />
            ) : error ? (
              <div className="space-y-4">
                <ErrorState message={error} onRetry={() => void reload()} />
                <div className="flex justify-center">
                  <Button variant="outline" onClick={() => router.replace('/login')}>
                    Voltar ao login
                  </Button>
                </div>
              </div>
            ) : !profile ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-6 text-center">
                <ShieldAlert className="mx-auto mb-2 h-8 w-8 text-destructive" />
                <p className="text-sm font-medium">Acesso administrativo não autorizado.</p>
              </div>
            ) : (
              <>
                {profile.mfaEnforced && !profile.isMfaVerified && (
                  <div
                    role="status"
                    className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm"
                  >
                    <span>
                      Operações administrativas privilegiadas exigem verificação MFA (AAL2).
                    </span>
                    <Link href="/mfa">
                      <Button size="sm" variant="outline">
                        Configurar / Verificar MFA
                      </Button>
                    </Link>
                  </div>
                )}
                {children}
              </>
            )}
          </main>
        </div>
      </div>
    </PlatformContext.Provider>
  );
}

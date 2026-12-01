'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, LogOut, Utensils } from 'lucide-react';
import { Button, Card, CardContent, LoadingState } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { apiClient } from '@/lib/api-client';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import { clearPwaOnLogout } from '@/components/pwa/pwa-runtime-manager';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';

interface InvitePreview {
  valid: boolean;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  tenantName: string;
  roleCode: string;
  roleName: string;
  expiresAt: string;
}

export default function AcceptInvitePage() {
  const router = useRouter();
  const [token, setToken] = React.useState('');
  const [hydrated, setHydrated] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [preview, setPreview] = React.useState<InvitePreview | null>(null);
  const [userEmail, setUserEmail] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [accepting, setAccepting] = React.useState(false);

  React.useEffect(() => {
    setHydrated(true);
    const params = new URLSearchParams(window.location.search);
    const rawToken = params.get('token')?.trim() || '';
    setToken(rawToken);

    const load = async () => {
      if (!rawToken) {
        setError('Link de convite ausente ou inválido.');
        setLoading(false);
        return;
      }

      try {
        const res = await fetch(
          `${API_URL}/team/invitations/preview?token=${encodeURIComponent(rawToken)}`,
        );
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(data?.message || 'Convite não encontrado ou inválido.');
        }
        setPreview(data as InvitePreview);

        const supabase = getSupabaseBrowserClient();
        if (supabase) {
          const { data: authData } = await supabase.auth.getUser();
          setUserEmail(authData.user?.email || null);
        }
      } catch (caught) {
        setError(
          caught instanceof Error ? caught.message : 'Não foi possível validar o convite.',
        );
      } finally {
        setLoading(false);
      }
    };

    void load();
  }, []);

  const nextInviteUrl = token ? `/invite?token=${encodeURIComponent(token)}` : '/invite';

  const handleAccept = async () => {
    if (!hydrated || !token || accepting) return;
    setAccepting(true);
    setError(null);
    try {
      const result = await apiClient<{ tenantId: string; storeIds: string[] }>(
        '/team/invitations/accept',
        {
          method: 'POST',
          body: JSON.stringify({ token }),
        },
      );
      localStorage.setItem('saas_tenant_id', result.tenantId);
      const firstStoreId = result.storeIds?.[0];
      if (firstStoreId) {
        localStorage.setItem('saas_store_id', firstStoreId);
      } else {
        localStorage.removeItem('saas_store_id');
      }
      router.replace('/dashboard');
      router.refresh();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Não foi possível aceitar este convite.',
      );
    } finally {
      setAccepting(false);
    }
  };

  const handleSwitchAccount = async () => {
    await clearPwaOnLogout();
    await getSupabaseBrowserClient()?.auth.signOut();
    router.replace(`/login?next=${encodeURIComponent(nextInviteUrl)}`);
    router.refresh();
  };

  return (
    <div
      data-hydrated={hydrated ? 'true' : 'false'}
      className="min-h-screen flex flex-col justify-center items-center p-4 bg-background"
    >
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <div className="h-12 w-12 rounded-2xl bg-primary flex items-center justify-center text-primary-foreground shadow-lg shadow-primary/25 mb-3">
            <Utensils className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Convite de Equipe
          </h1>
        </div>

        <Card className="border-border shadow-xl">
          <CardContent className="space-y-4 pt-6">
            {loading ? (
              <LoadingState message="Validando convite..." />
            ) : error ? (
              <div className="space-y-4">
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </p>
                {userEmail && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={() => void handleSwitchAccount()}
                  >
                    <LogOut className="mr-2 h-4 w-4" />
                    Entrar com outro e-mail
                  </Button>
                )}
                <Link
                  href="/login"
                  className="block text-center text-sm font-semibold text-primary hover:underline"
                >
                  Ir para o login
                </Link>
              </div>
            ) : preview && !preview.valid ? (
              <div className="space-y-4">
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive"
                >
                  {preview.status === 'accepted'
                    ? 'Este convite já foi utilizado.'
                    : preview.status === 'revoked'
                      ? 'Este convite foi cancelado pelo administrador.'
                      : 'Este convite expirou. Solicite um novo convite.'}
                </p>
                <Link
                  href="/login"
                  className="block text-center text-sm font-semibold text-primary hover:underline"
                >
                  Voltar ao login
                </Link>
              </div>
            ) : preview ? (
              <div className="space-y-4">
                <div className="rounded-lg border border-primary/20 bg-primary/5 p-4 text-sm space-y-1">
                  <p className="flex items-center gap-2 font-semibold text-foreground">
                    <CheckCircle2 className="h-4 w-4 text-primary" />
                    Convite para {preview.tenantName}
                  </p>
                  <p className="text-muted-foreground">
                    Função atribuída: <strong className="text-foreground">{preview.roleName}</strong>
                  </p>
                </div>

                {userEmail ? (
                  <div className="space-y-3">
                    <p className="text-sm text-muted-foreground">
                      Conectado como <strong className="text-foreground">{userEmail}</strong>.
                    </p>
                    <Button
                      type="button"
                      variant="primary"
                      className="w-full"
                      isLoading={accepting}
                      onClick={() => void handleAccept()}
                    >
                      Aceitar convite e acessar painel
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full"
                      onClick={() => void handleSwitchAccount()}
                    >
                      Usar outro e-mail
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <p className="text-sm text-muted-foreground">
                      Entre ou crie uma conta com o e-mail convidado para aceitar o acesso.
                    </p>
                    <Link href={`/login?next=${encodeURIComponent(nextInviteUrl)}`}>
                      <Button type="button" variant="primary" className="w-full">
                        Entrar para aceitar
                      </Button>
                    </Link>
                    <Link
                      href={`/signup?next=${encodeURIComponent(nextInviteUrl)}`}
                      className="block"
                    >
                      <Button type="button" variant="outline" className="w-full">
                        Criar conta para aceitar
                      </Button>
                    </Link>
                  </div>
                )}
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}


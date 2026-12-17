'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Input, Label, Card, CardContent } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { Utensils, AlertCircle } from 'lucide-react';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import { apiClient } from '@/lib/api-client';
import { isSafeInviteNextPath, isSafeWebContextNextPath } from '@/app/auth/callback/callback-redirect';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [nextPath, setNextPath] = React.useState<string | null>(null);
  const [isLoading, setIsLoading] = React.useState(false);
  const [isHydrated, setIsHydrated] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setIsHydrated(true);
    const params = new URLSearchParams(window.location.search);
    const requestedNext = params.get('next');
    if (isSafeInviteNextPath(requestedNext) || isSafeWebContextNextPath(requestedNext)) {
      setNextPath(requestedNext);
    }
    if (params.get('auth_error') === 'link') {
      setError('O link é inválido ou expirou. Solicite um novo e-mail.');
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isHydrated) {
      return;
    }
    setIsLoading(true);
    setError(null);

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError(
        'Supabase não configurado no ambiente. Configure NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_ANON_KEY no arquivo .env.local.'
      );
      setIsLoading(false);
      return;
    }

    try {
      const { data, error: authError } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (authError || !data.session) {
        throw new Error(authError?.message || 'E-mail ou senha incorretos');
      }

      if (nextPath && (isSafeInviteNextPath(nextPath) || isSafeWebContextNextPath(nextPath))) {
        router.push(nextPath);
        return;
      }

      // Verifica se o usuário já possui tenants cadastrados
      const tenants: any = await apiClient('/onboarding/user-tenants');

      if (tenants && tenants.length > 0) {
        const firstTenant = tenants[0];
        localStorage.setItem('saas_tenant_id', firstTenant.tenantId);
        localStorage.setItem('saas_tenant_name', firstTenant.tenantName);
        if (firstTenant.stores && firstTenant.stores.length > 0) {
          localStorage.setItem('saas_store_id', firstTenant.stores[0].storeId);
          localStorage.setItem('saas_store_name', firstTenant.stores[0].storeName);
        }
        router.push('/dashboard');
      } else {
        for (const key of ['saas_tenant_id', 'saas_tenant_name', 'saas_tenant_slug', 'saas_store_id', 'saas_store_name', 'saas_store_slug']) {
          localStorage.removeItem(key);
        }
        router.push('/onboarding');
      }
    } catch (err: any) {
      setError(err.message || 'Erro ao realizar login');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-dvh flex flex-col justify-center items-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] bg-background">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <div className="h-12 w-12 rounded-2xl bg-primary flex items-center justify-center text-primary-foreground shadow-lg shadow-primary/25 mb-3">
            <Utensils className="h-6 w-6" />
          </div>
          <h2 className="text-2xl font-bold tracking-tight text-foreground">Acessar Painel</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Entre com suas credenciais para gerenciar seu restaurante
          </p>
        </div>

        <Card className="border-border shadow-xl">
          <CardContent className="pt-6">
            {error && (
              <div className="mb-4 p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive text-sm flex items-start gap-2">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form
              onSubmit={handleSubmit}
              data-hydrated={isHydrated ? 'true' : 'false'}
              className="space-y-4"
            >
              <div>
                <Label htmlFor="email" required>
                  E-mail
                </Label>
                <Input
                  id="email"
                  type="email"
                  required
                  placeholder="seu@restaurante.com.br"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={isLoading}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <Label htmlFor="password" required className="mb-0">
                    Senha
                  </Label>
                </div>
                <Input
                  id="password"
                  type="password"
                  required
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={isLoading}
                />
              </div>

              <Button
                type="submit"
                variant="primary"
                className="w-full mt-2"
                isLoading={isLoading}
                disabled={!isHydrated}
              >
                Entrar no Sistema
              </Button>
            </form>
          </CardContent>
        </Card>

        <p className="text-center text-sm text-muted-foreground">
          Ainda não possui uma conta?{' '}
          <Link
            href={nextPath ? `/signup?next=${encodeURIComponent(nextPath)}` : '/signup'}
            className="text-primary font-semibold hover:underline"
          >
            Cadastre-se gratuitamente
          </Link>
        </p>
        <p className="text-center text-sm text-muted-foreground">
          <Link href="/reset-password" className="text-primary font-semibold hover:underline">
            Esqueci minha senha
          </Link>
        </p>
        <p className="text-center text-sm text-muted-foreground">
          <Link href="/resend-confirmation" className="text-primary font-semibold hover:underline">
            Reenviar confirmação de e-mail
          </Link>
        </p>
      </div>
    </div>
  );
}

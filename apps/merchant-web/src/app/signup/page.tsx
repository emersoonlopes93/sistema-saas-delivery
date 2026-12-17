'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Input, Label, Card, CardContent } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { Utensils, AlertCircle, CheckCircle2 } from 'lucide-react';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import { isSafeInviteNextPath } from '@/app/auth/callback/callback-redirect';

export default function SignUpPage() {
  const router = useRouter();
  const [fullName, setFullName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [nextPath, setNextPath] = React.useState<string | null>(null);
  const [isLoading, setIsLoading] = React.useState(false);
  const [isHydrated, setIsHydrated] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    setIsHydrated(true);
    const requestedNext = new URLSearchParams(window.location.search).get('next');
    if (isSafeInviteNextPath(requestedNext)) {
      setNextPath(requestedNext);
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isHydrated || isLoading) return;
    setIsLoading(true);
    setError(null);
    setStatusMessage(null);

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError(
        'Supabase não configurado no ambiente. Configure NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_ANON_KEY no arquivo .env.local.'
      );
      setIsLoading(false);
      return;
    }

    try {
      const targetNext = nextPath && isSafeInviteNextPath(nextPath) ? nextPath : '/onboarding';
      const { data, error: authError } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(targetNext)}`,
          data: {
            full_name: fullName.trim(),
          },
        },
      });

      if (authError || !data.user) {
        if (authError?.status === 429) {
          throw new Error('O limite de envio de e-mails foi atingido. Aguarde antes de tentar novamente.');
        }
        throw new Error('Não foi possível concluir o cadastro. Verifique os dados e tente novamente.');
      }

      if (data.session && data.user.email_confirmed_at) {
        router.push(targetNext);
      } else {
        setStatusMessage(
          'Conta criada! Verifique sua caixa de entrada para confirmar o e-mail antes de acessar o painel.'
        );
      }
    } catch (err: any) {
      setError(err.message || 'Erro ao criar conta');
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
          <h2 className="text-2xl font-bold tracking-tight text-foreground">Criar Nova Conta</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Comece a transformar a gestão do seu delivery agora mesmo
          </p>
        </div>

        <Card className="border-border shadow-xl">
          <CardContent className="pt-6">
            {error && (
              <div role="alert" className="mb-4 p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive text-sm flex items-start gap-2">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {statusMessage && (
              <div role="status" className="mb-4 p-3 rounded-lg bg-primary/10 border border-primary/20 text-foreground text-sm space-y-2">
                <div className="flex items-start gap-2">
                  <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-primary" />
                  <span>{statusMessage}</span>
                </div>
                <Link href="/resend-confirmation" className="inline-block text-xs font-semibold text-primary hover:underline">
                  Não recebeu? Reenviar confirmação
                </Link>
              </div>
            )}

            <form onSubmit={handleSubmit} data-hydrated={isHydrated ? 'true' : 'false'} className="space-y-4">
              <div>
                <Label htmlFor="fullName" required>
                  Seu Nome Completo
                </Label>
                <Input
                  id="fullName"
                  type="text"
                  required
                  placeholder="Ex: João da Silva"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  disabled={isLoading}
                />
              </div>

              <div>
                <Label htmlFor="email" required>
                  E-mail Profissional
                </Label>
                <Input
                  id="email"
                  type="email"
                  required
                  placeholder="joao@restaurante.com.br"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={isLoading}
                />
              </div>

              <div>
                <Label htmlFor="password" required>
                  Senha de Acesso
                </Label>
                <Input
                  id="password"
                  type="password"
                  required
                  placeholder="Mínimo de 6 caracteres"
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
                disabled={!isHydrated || isLoading}
              >
                Cadastrar e Continuar
              </Button>
            </form>
          </CardContent>
        </Card>

        <p className="text-center text-sm text-muted-foreground">
          Já possui uma conta?{' '}
          <Link
            href={nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : '/login'}
            className="text-primary font-semibold hover:underline"
          >
            Faça login
          </Link>
        </p>
      </div>
    </div>
  );
}

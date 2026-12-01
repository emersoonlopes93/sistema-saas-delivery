'use client';

import * as React from 'react';
import Link from 'next/link';
import { Button, Card, CardContent, Input, Label } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import { clearPwaOnLogout } from '@/components/pwa/pwa-runtime-manager';

export default function ResetPasswordPage() {
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [recovery, setRecovery] = React.useState(false);
  const [completed, setCompleted] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [isHydrated, setIsHydrated] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setIsHydrated(true);
    const supabase = getSupabaseBrowserClient();
    const params = new URLSearchParams(window.location.search);
    if (params.get('auth_error') === 'link') {
      setError('O link de recuperação é inválido ou expirou. Solicite um novo e-mail.');
    }

    if (!supabase) return;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setRecovery(true);
        setCompleted(false);
        setError(null);
      }
    });

    const checkRecoverySession = async () => {
      const code = params.get('code');
      if (code) {
        const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
        if (exchangeError) {
          setError('O link de recuperação é inválido ou expirou. Solicite um novo e-mail.');
        } else {
          setRecovery(true);
          setCompleted(false);
          setError(null);
        }
        return;
      }

      if (params.get('recovery') === '1') {
        const { data } = await supabase.auth.getUser();
        if (data.user) {
          setRecovery(true);
          setCompleted(false);
          setError(null);
        } else {
          setError('Sessão de recuperação expirada. Solicite um novo e-mail.');
        }
      }
    };

    void checkRecoverySession();

    return () => subscription.unsubscribe();
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!isHydrated || loading) return;
    setLoading(true);
    setMessage(null);
    setError(null);

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError('Supabase não está configurado neste ambiente.');
      setLoading(false);
      return;
    }

    if (recovery) {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        setError('Não foi possível atualizar a senha. Tente novamente com um link recente.');
      } else {
        await clearPwaOnLogout();
        await supabase.auth.signOut();
        setRecovery(false);
        setCompleted(true);
        setPassword('');
        setMessage('Senha atualizada. Você já pode entrar com a nova senha.');
      }
      setLoading(false);
      return;
    }

    const { error: resetError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/auth/callback?next=/reset-password`,
    });
    if (resetError?.status === 429) {
      setError('O limite de envio de e-mails foi atingido. Aguarde antes de tentar novamente.');
    } else if (resetError && (!resetError.status || resetError.status >= 500)) {
      setError('Não foi possível concluir a solicitação.');
    } else {
      setMessage('Se houver uma conta para este e-mail, enviamos as instruções de recuperação.');
    }
    setLoading(false);
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <Card className="w-full max-w-md">
        <CardContent className="pt-6 space-y-4">
          <h1 className="text-xl font-bold">
            {recovery ? 'Definir nova senha' : 'Recuperar senha'}
          </h1>
          {error && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}
          {message && (
            <p
              role="status"
              className="rounded-lg border border-primary/20 bg-primary/10 p-3 text-sm text-foreground"
            >
              {message}
            </p>
          )}
          {!completed && (
            <form
              onSubmit={submit}
              data-hydrated={isHydrated ? 'true' : 'false'}
              className="space-y-4"
            >
              {recovery ? (
                <>
                  <Label htmlFor="password">Nova senha</Label>
                  <Input
                    id="password"
                    type="password"
                    autoComplete="new-password"
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={loading}
                    required
                  />
                </>
              ) : (
                <>
                  <Label htmlFor="email">E-mail</Label>
                  <Input
                    id="email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={loading}
                    required
                  />
                </>
              )}
              <Button
                type="submit"
                className="w-full"
                isLoading={loading}
                disabled={!isHydrated || loading}
              >
                {recovery ? 'Atualizar senha' : 'Enviar instruções'}
              </Button>
            </form>
          )}
          <div className="pt-1">
            <Link className="text-sm text-primary hover:underline" href="/login">
              Voltar ao login
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

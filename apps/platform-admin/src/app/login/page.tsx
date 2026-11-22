'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, ShieldCheck } from 'lucide-react';
import { Button, Card, CardContent, Input, Label } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import { platformApiClient } from '@/lib/api-client';

export default function PlatformLoginPage() {
  const router = useRouter();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [mfaCode, setMfaCode] = React.useState('');
  const [mfaFactorId, setMfaFactorId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error('Supabase não configurado neste ambiente.');
      }

      const { data, error: authErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (authErr || !data.session) {
        throw new Error(authErr?.message || 'Credenciais inválidas.');
      }

      // Verifica se há fator TOTP configurado para elevar a sessão para AAL2
      const { data: factors } = await supabase.auth.mfa.listFactors();
      const verifiedTotp = factors?.totp?.find((f) => f.status === 'verified');
      if (verifiedTotp) {
        setMfaFactorId(verifiedTotp.id);
        setLoading(false);
        return;
      }

      await platformApiClient('/platform/me');
      router.push('/dashboard');
    } catch (err: any) {
      setError(err?.message || 'Não foi possível autenticar no Control Plane.');
    } finally {
      setLoading(false);
    }
  }

  async function handleMfaVerify(e: React.FormEvent) {
    e.preventDefault();
    if (!mfaFactorId) return;
    setLoading(true);
    setError('');
    try {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) throw new Error('Supabase não configurado.');
      const { data: challenge, error: chErr } = await supabase.auth.mfa.challenge({
        factorId: mfaFactorId,
      });
      if (chErr || !challenge) throw new Error(chErr?.message || 'Erro ao iniciar desafio MFA.');

      const { error: verErr } = await supabase.auth.mfa.verify({
        factorId: mfaFactorId,
        challengeId: challenge.id,
        code: mfaCode.trim(),
      });
      if (verErr) throw new Error(verErr.message || 'Código MFA inválido.');

      await platformApiClient('/platform/me');
      router.push('/dashboard');
    } catch (err: any) {
      setError(err?.message || 'Falha na verificação MFA.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background p-4">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lg">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">Control Plane PedeHub</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Acesso exclusivo para equipe interna autorizada da plataforma
          </p>
        </div>

        <Card className="border-border shadow-xl">
          <CardContent className="pt-6">
            {error && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {!mfaFactorId ? (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <Label htmlFor="platform-email" required>
                    E-mail corporativo
                  </Label>
                  <Input
                    id="platform-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@pedehub.com.br"
                    disabled={loading}
                  />
                </div>
                <div>
                  <Label htmlFor="platform-password" required>
                    Senha
                  </Label>
                  <Input
                    id="platform-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    disabled={loading}
                  />
                </div>
                <Button type="submit" className="w-full" isLoading={loading}>
                  Entrar no Control Plane
                </Button>
              </form>
            ) : (
              <form onSubmit={handleMfaVerify} className="space-y-4">
                <div>
                  <Label htmlFor="mfa-code" required>
                    Código TOTP (MFA)
                  </Label>
                  <Input
                    id="mfa-code"
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={6}
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder="000000"
                    disabled={loading}
                  />
                </div>
                <Button type="submit" className="w-full" isLoading={loading}>
                  Verificar MFA e Acessar
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Input, Label, Card, CardContent } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { AlertCircle, CheckCircle2, Eye, EyeOff, ShoppingBag, ClipboardList, Bike } from 'lucide-react';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import { isSafeInviteNextPath } from '@/app/auth/callback/callback-redirect';

export default function SignUpPage() {
  const router = useRouter();
  const [fullName, setFullName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [contactOptIn, setContactOptIn] = React.useState(false);
  const [showPassword, setShowPassword] = React.useState(false);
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
        'O cadastro está temporariamente indisponível. Tente novamente mais tarde.'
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
            ...(targetNext === '/onboarding' ? { signup_source: 'merchant-web', merchant_contact_opt_in: contactOptIn } : {}),
          },
        },
      });

      if (authError || !data.user) {
        if (authError?.status === 429) {
          throw new Error('O limite de envio de e-mails foi atingido. Aguarde antes de tentar novamente.');
        }
        throw new Error('Não foi possível concluir o cadastro. Verifique os dados informados ou, se já tiver conta, faça login ou recupere sua senha.');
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
    <main className="min-h-dvh bg-background text-foreground">
      <header className="mx-auto flex max-w-7xl items-center justify-between px-5 py-5 sm:px-8">
        <Link href="/" aria-label="PedeHub, início" className="flex items-center gap-2 font-extrabold text-xl">
          <img src="/icons/icon-192.png" alt="" width="40" height="40" className="rounded-xl" />
          <span>Pede<span className="text-primary">Hub</span></span>
        </Link>
        <ThemeToggle />
      </header>
      <div className="mx-auto grid max-w-6xl items-center gap-10 px-5 pb-12 pt-6 md:grid-cols-2 md:px-8 md:pt-12">
        <section className="max-w-lg">
          <p className="text-sm font-semibold text-primary">Sua operação em um só lugar</p>
          <h1 className="mt-3 text-3xl font-extrabold tracking-tight sm:text-4xl">Comece a organizar seu negócio com o PedeHub.</h1>
          <p className="mt-4 text-muted-foreground leading-relaxed">Crie sua conta para configurar sua loja, montar seu cardápio e acompanhar seus pedidos.</p>
          <ul className="mt-7 grid gap-4 text-sm">
            <li className="flex items-center gap-3"><ShoppingBag size={20} className="text-primary" />Seu cardápio digital</li>
            <li className="flex items-center gap-3"><ClipboardList size={20} className="text-primary" />Pedidos organizados em um só lugar</li>
            <li className="flex items-center gap-3"><Bike size={20} className="text-primary" />Acompanhe a operação de entregas</li>
          </ul>
          <p className="mt-5 text-xs text-muted-foreground">Recursos sujeitos ao plano e à configuração da loja.</p>
        </section>
        <section aria-labelledby="signup-title" className="w-full max-w-md md:justify-self-end">
          <Card className="border-border shadow-xl">
            <CardContent className="p-6 sm:p-8">
              <h2 id="signup-title" className="text-2xl font-bold tracking-tight">Criar sua conta</h2>
              <p className="mt-2 mb-6 text-sm text-muted-foreground">Informe seus dados para começar.</p>
              {error && <div role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{error}</span></div>}
              {statusMessage && <div role="status" className="mb-4 rounded-lg border border-primary/20 bg-primary/10 p-3 text-sm"><div className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><span>{statusMessage}</span></div><Link href="/resend-confirmation" className="mt-2 inline-block font-semibold text-primary hover:underline">Não recebeu? Reenviar confirmação</Link></div>}
              <form onSubmit={handleSubmit} data-hydrated={isHydrated ? 'true' : 'false'} className="space-y-4">
                <div><Label htmlFor="fullName" required>Nome completo</Label><Input id="fullName" type="text" autoComplete="name" required placeholder="Como podemos chamar você?" value={fullName} onChange={e => setFullName(e.target.value)} disabled={isLoading} /></div>
                <div><Label htmlFor="email" required>E-mail</Label><Input id="email" type="email" autoComplete="email" required placeholder="voce@exemplo.com" value={email} onChange={e => setEmail(e.target.value)} disabled={isLoading} /></div>
                <div><Label htmlFor="password" required>Senha</Label><div className="relative"><Input id="password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" required minLength={6} aria-describedby="password-help" placeholder="Crie uma senha" value={password} onChange={e => setPassword(e.target.value)} disabled={isLoading} className="pr-12" /><button type="button" onClick={() => setShowPassword(v => !v)} aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'} aria-pressed={showPassword} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-2 text-muted-foreground hover:text-foreground">{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button></div><p id="password-help" className="mt-1 text-xs text-muted-foreground">Use pelo menos 6 caracteres.</p></div>
                {!nextPath && <label className="flex items-start gap-2 text-sm text-muted-foreground"><input type="checkbox" className="mt-1 h-4 w-4 accent-primary" checked={contactOptIn} onChange={e => setContactOptIn(e.target.checked)} /> Quero receber ajuda por e-mail para configurar minha loja (opcional).</label>}
                <Button type="submit" variant="primary" className="w-full mt-2" isLoading={isLoading} disabled={!isHydrated || isLoading}>Criar conta</Button>
              </form>
            </CardContent>
          </Card>
          <p className="mt-6 text-center text-sm text-muted-foreground">Já possui uma conta? <Link href={nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : '/login'} className="font-semibold text-primary hover:underline">Faça login</Link></p>
        </section>
      </div>
    </main>
  );
}

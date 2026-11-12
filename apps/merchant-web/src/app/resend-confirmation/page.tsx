'use client';

import * as React from 'react';
import Link from 'next/link';
import { Button, Card, CardContent, Input, Label } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { getSupabaseBrowserClient } from '@/lib/supabase';

export default function ResendConfirmationPage() {
  const [email, setEmail] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [isHydrated, setIsHydrated] = React.useState(false);
  const [message, setMessage] = React.useState('');

  React.useEffect(() => {
    setIsHydrated(true);
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isHydrated || loading) return;
    setLoading(true);
    setMessage('');
    const client = getSupabaseBrowserClient();
    try {
      if (!client) throw new Error('Supabase não configurado.');
      const { error } = await client.auth.resend({
        type: 'signup',
        email: email.trim(),
        options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=/onboarding` },
      });
      if (error && error.status === 429) {
        setMessage('Aguarde alguns instantes antes de solicitar outro e-mail.');
      } else if (error && (!error.status || error.status >= 500)) {
        setMessage('Não foi possível enviar a solicitação. Tente novamente.');
      } else {
        setMessage('Se houver um cadastro aguardando confirmação para este e-mail, enviaremos um novo link.');
      }
    } catch {
      setMessage('Não foi possível enviar a solicitação. Tente novamente.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <div className="absolute top-4 right-4"><ThemeToggle /></div>
      <Card className="w-full max-w-md"><CardContent className="pt-6 space-y-4">
        <h1 className="text-xl font-bold">Reenviar confirmação</h1>
        <p className="text-sm text-muted-foreground">Abra o novo link no mesmo navegador usado para solicitá-lo.</p>
        {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
        <form onSubmit={submit} data-hydrated={isHydrated ? 'true' : 'false'} className="space-y-4">
          <Label htmlFor="email" required>E-mail</Label>
          <Input id="email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} disabled={loading} />
          <Button type="submit" className="w-full" isLoading={loading} disabled={!isHydrated || loading}>Enviar novo link</Button>
        </form>
        <Link href="/login" className="text-sm text-primary hover:underline">Voltar ao login</Link>
      </CardContent></Card>
    </div>
  );
}

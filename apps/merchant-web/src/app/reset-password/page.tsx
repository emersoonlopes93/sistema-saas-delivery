'use client';

import * as React from 'react';
import Link from 'next/link';
import { Button, Card, CardContent, Input, Label } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { getSupabaseBrowserClient } from '@/lib/supabase';

export default function ResetPasswordPage() {
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [recovery, setRecovery] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') setRecovery(true);
    });
    return () => subscription.unsubscribe();
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true); setMessage(null);
    const supabase = getSupabaseBrowserClient();
    if (!supabase) { setMessage('Supabase não está configurado neste ambiente.'); setLoading(false); return; }
    const result = recovery
      ? await supabase.auth.updateUser({ password })
      : await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/reset-password` });
    setMessage(result.error ? 'Não foi possível concluir a solicitação.' : recovery ? 'Senha atualizada. Você já pode entrar.' : 'Se houver uma conta para este e-mail, enviamos as instruções de recuperação.');
    setLoading(false);
  }

  return <div className="min-h-screen flex items-center justify-center p-4 bg-background"><div className="absolute top-4 right-4"><ThemeToggle /></div><Card className="w-full max-w-md"><CardContent className="pt-6 space-y-4"><h1 className="text-xl font-bold">{recovery ? 'Definir nova senha' : 'Recuperar senha'}</h1>{message && <p className="text-sm text-muted-foreground">{message}</p>}<form onSubmit={submit} className="space-y-4">{recovery ? <><Label htmlFor="password">Nova senha</Label><Input id="password" type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required /></> : <><Label htmlFor="email">E-mail</Label><Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></>}<Button type="submit" className="w-full" isLoading={loading}>{recovery ? 'Atualizar senha' : 'Enviar instruções'}</Button></form><Link className="text-sm text-primary hover:underline" href="/login">Voltar ao login</Link></CardContent></Card></div>;
}

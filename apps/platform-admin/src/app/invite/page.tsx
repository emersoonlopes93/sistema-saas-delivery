'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { Button, Card, CardContent, ErrorState } from '@saas/ui';
import { platformApiClient } from '@/lib/api-client';

export default function AcceptPlatformInvitePage() {
  const router = useRouter();
  const [token, setToken] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setToken(params.get('token') ?? '');
  }, []);

  async function accept() {
    if (!token) {
      setError('Token de convite ausente na URL.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await platformApiClient('/platform/invites/accept', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      setDone(true);
      setTimeout(() => router.push('/dashboard'), 1200);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível aceitar o convite.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardContent className="space-y-4 p-6 text-center">
          <ShieldCheck className="mx-auto h-10 w-10 text-primary" />
          <h1 className="text-xl font-bold">Convite para Equipe da Plataforma</h1>
          <p className="text-sm text-muted-foreground">
            Confirme o vínculo da sua conta autenticada com o Control Plane PedeHub.
          </p>
          {error && <ErrorState message={error} />}
          {done ? (
            <div className="flex items-center justify-center gap-2 text-sm font-medium text-emerald-600">
              <CheckCircle2 className="h-4 w-4" />
              Convite aceito! Redirecionando...
            </div>
          ) : (
            <Button onClick={() => void accept()} isLoading={busy} className="w-full">
              Aceitar Convite Administrativo
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

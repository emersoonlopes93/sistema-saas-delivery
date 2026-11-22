'use client';

import * as React from 'react';
import { CheckCircle2, KeyRound, ShieldCheck } from 'lucide-react';
import { Badge, Button, Card, CardContent, ErrorState, Input, Label } from '@saas/ui';
import { PageHeader } from '@/components/page-header';
import { usePlatformAdmin } from '@/components/platform-shell';
import { getSupabaseBrowserClient } from '@/lib/supabase';

export default function PlatformMfaPage() {
  const { profile, reload } = usePlatformAdmin();
  const [factors, setFactors] = React.useState<any[]>([]);
  const [qrSvg, setQrSvg] = React.useState<string | null>(null);
  const [enrollFactorId, setEnrollFactorId] = React.useState<string | null>(null);
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const loadFactors = React.useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const { data } = await supabase.auth.mfa.listFactors();
    setFactors(data?.totp ?? []);
  }, []);

  React.useEffect(() => {
    void loadFactors();
  }, [loadFactors]);

  async function startEnroll() {
    setBusy(true);
    setError('');
    try {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) throw new Error('Supabase não configurado.');
      const { data, error: err } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: 'PedeHub Control Plane TOTP',
      });
      if (err || !data) throw new Error(err?.message || 'Falha ao iniciar cadastro MFA.');
      setEnrollFactorId(data.id);
      setQrSvg(data.totp.qr_code);
    } catch (err: any) {
      setError(err?.message || 'Erro ao configurar MFA.');
    } finally {
      setBusy(false);
    }
  }

  async function verifyFactor(factorId: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) throw new Error('Supabase não configurado.');
      const { data: challenge, error: chErr } = await supabase.auth.mfa.challenge({ factorId });
      if (chErr || !challenge) throw new Error(chErr?.message || 'Falha ao criar desafio MFA.');
      const { error: verErr } = await supabase.auth.mfa.verify({
        factorId,
        challengeId: challenge.id,
        code: code.trim(),
      });
      if (verErr) throw new Error(verErr.message || 'Código TOTP inválido.');
      setEnrollFactorId(null);
      setQrSvg(null);
      setCode('');
      setNotice('Sessão elevada para MFA AAL2 com sucesso.');
      await loadFactors();
      await reload();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível validar o código MFA.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Segurança do Control Plane"
        title="Autenticação Multifator (MFA / AAL2)"
        description="Operações privilegiadas em planos, faturamento, equipe interna e aprovações de suporte exigem sessão AAL2 verificada via Supabase Auth."
      />

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}
      {error && <ErrorState message={error} />}

      <Card>
        <CardContent className="space-y-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-primary" />
              <h2 className="text-base font-semibold">Estado da Sessão Atual</h2>
            </div>
            <Badge variant={profile?.isMfaVerified ? 'success' : 'destructive'}>
              Nível: {profile?.aal?.toUpperCase() || 'UNKNOWN'}
            </Badge>
          </div>

          {factors.length === 0 && !enrollFactorId && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Nenhum autenticador TOTP configurado para sua conta administrativa.
              </p>
              <Button onClick={() => void startEnroll()} isLoading={busy}>
                <KeyRound className="mr-2 h-4 w-4" />
                Cadastrar TOTP (App Autenticador)
              </Button>
            </div>
          )}

          {enrollFactorId && qrSvg && (
            <div className="space-y-4 rounded-xl border border-border p-4">
              <p className="text-sm font-medium">
                Escaneie o QR Code no aplicativo autenticador e informe o código de 6 dígitos:
              </p>
              <div
                className="inline-block rounded-lg bg-white p-3"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
              <div className="max-w-xs space-y-2">
                <Label htmlFor="enroll-code">Código de confirmação</Label>
                <Input
                  id="enroll-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="000000"
                  maxLength={6}
                />
                <Button onClick={() => void verifyFactor(enrollFactorId)} isLoading={busy}>
                  Confirmar e Ativar MFA
                </Button>
              </div>
            </div>
          )}

          {factors.length > 0 && !enrollFactorId && (
            <div className="space-y-4">
              {factors.map((f) => (
                <div
                  key={f.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4"
                >
                  <div>
                    <p className="text-sm font-medium">{f.friendly_name || 'TOTP Authenticator'}</p>
                    <p className="text-xs text-muted-foreground">Status: {f.status}</p>
                  </div>
                  {!profile?.isMfaVerified && f.status === 'verified' && (
                    <div className="flex items-center gap-2">
                      <Input
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        placeholder="Código 6 dígitos"
                        className="w-36"
                        maxLength={6}
                      />
                      <Button onClick={() => void verifyFactor(f.id)} isLoading={busy}>
                        Elevar para AAL2
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

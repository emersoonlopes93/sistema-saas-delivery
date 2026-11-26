'use client';

import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, AlertTriangle } from 'lucide-react';
import { Button, Card, CardContent, LoadingState } from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

type OAuthCallbackResponse = {
  ok: boolean;
  idempotentReplay?: boolean;
  diagnosticId?: string | null;
  environment?: 'sandbox' | 'production';
  externalAccountId?: string | null;
};

type OAuthErrorPayload = {
  message?: string;
  errorCategory?: string;
  errorCode?: string;
  diagnosticId?: string | null;
  environment?: 'sandbox' | 'production';
};

function MercadoPagoOAuthCallbackContent() {
  const params = useSearchParams();
  const { loading: shellLoading } = useMerchantAdmin();
  const [status, setStatus] = React.useState<'loading' | 'success' | 'error'>('loading');
  const [message, setMessage] = React.useState('Finalizando autorização OAuth com o Mercado Pago...');
  const [resolvedEnv, setResolvedEnv] = React.useState<'sandbox' | 'production' | null>(null);
  const [diagnosticId, setDiagnosticId] = React.useState<string | null>(null);
  const [errorCategory, setErrorCategory] = React.useState<string | null>(null);
  const submittedRef = React.useRef(false);

  React.useEffect(() => {
    if (shellLoading || submittedRef.current) return;

    const oauthError = params.get('error');
    if (oauthError) {
      setStatus('error');
      setMessage(`Autorização cancelada ou recusada pelo Mercado Pago (${oauthError}).`);
      return;
    }

    const code = params.get('code');
    const state = params.get('state');

    if (!code || !state) {
      setStatus('error');
      setMessage('Parâmetros OAuth (code/state) ausentes na URL de retorno.');
      return;
    }

    submittedRef.current = true;
    // Ambiente, tenant e loja são resolvidos exclusivamente pelo registro da tentativa no backend via state_hash.
    apiClient<OAuthCallbackResponse>('/payments/online/providers/mercado_pago/oauth/complete', {
      method: 'POST',
      body: JSON.stringify({ code, state }),
    })
      .then((res) => {
        setStatus('success');
        setResolvedEnv(res?.environment ?? null);
        setDiagnosticId(res?.diagnosticId ?? null);
        setMessage(
          res?.idempotentReplay
            ? `Conta Mercado Pago (${res.environment === 'sandbox' ? 'Sandbox' : 'Produção'}) já estava conectada e verificada.`
            : `Conta Mercado Pago (${res?.environment === 'sandbox' ? 'Sandbox' : 'Produção'}) conectada e verificada com sucesso!`,
        );
      })
      .catch((err: unknown) => {
        setStatus('error');
        const payload =
          (err && typeof err === 'object' && 'data' in err
            ? (err as { data?: OAuthErrorPayload }).data
            : undefined) ?? undefined;
        if (payload?.diagnosticId) setDiagnosticId(payload.diagnosticId);
        if (payload?.errorCategory) setErrorCategory(payload.errorCategory);
        if (payload?.environment) setResolvedEnv(payload.environment);
        setMessage(err instanceof Error ? err.message : 'Falha ao concluir autorização Mercado Pago.');
      });
  }, [shellLoading, params]);

  if (shellLoading || status === 'loading') {
    return <LoadingState message={message} />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Autorização Mercado Pago"
        description="Retorno oficial da conexão OAuth 2.0."
      />
      <Card>
        <CardContent className="space-y-4 p-6">
          <div className="flex items-start gap-3">
            {status === 'success' ? (
              <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-600" />
            ) : (
              <AlertTriangle className="h-6 w-6 shrink-0 text-destructive" />
            )}
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground">
                {status === 'success' ? 'Conexão concluída' : 'Não foi possível concluir a conexão'}
              </p>
              <p className="text-sm text-muted-foreground">{message}</p>
              {(resolvedEnv || errorCategory || diagnosticId) && (
                <p className="text-xs text-muted-foreground">
                  {resolvedEnv ? `Ambiente: ${resolvedEnv === 'sandbox' ? 'Sandbox' : 'Produção'}` : ''}
                  {errorCategory ? `${resolvedEnv ? ' · ' : ''}Categoria: ${errorCategory}` : ''}
                  {diagnosticId ? `${resolvedEnv || errorCategory ? ' · ' : ''}Diagnóstico: ${diagnosticId}` : ''}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/integrations">
              <Button variant="primary" size="sm">Voltar ao Hub de Integrações</Button>
            </Link>
            <Link href="/finance/reconciliation/gateways/mercadopago">
              <Button variant="outline" size="sm">Abrir Conciliação Mercado Pago</Button>
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default function MercadoPagoOAuthCallbackPage() {
  return (
    <React.Suspense fallback={<LoadingState message="Carregando retorno OAuth..." />}>
      <MercadoPagoOAuthCallbackContent />
    </React.Suspense>
  );
}

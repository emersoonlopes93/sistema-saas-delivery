'use client';

import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, AlertTriangle } from 'lucide-react';
import { Button, Card, CardContent, LoadingState } from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

function MercadoPagoOAuthCallbackContent() {
  const params = useSearchParams();
  const { tenantId, storeId, loading: shellLoading } = useMerchantAdmin();
  const [status, setStatus] = React.useState<'loading' | 'success' | 'error'>('loading');
  const [message, setMessage] = React.useState('Finalizando autorização OAuth com o Mercado Pago...');
  const submittedRef = React.useRef(false);

  React.useEffect(() => {
    if (shellLoading || submittedRef.current) return;
    if (!tenantId || !storeId) {
      setStatus('error');
      setMessage('Selecione a empresa e a loja para concluir a autorização.');
      return;
    }

    const oauthError = params.get('error');
    if (oauthError) {
      setStatus('error');
      setMessage(`Autorização cancelada ou recusada pelo Mercado Pago (${oauthError}).`);
      return;
    }

    const code = params.get('code');
    const state = params.get('state');
    const envParam = params.get('environment') === 'production' ? 'production' : 'sandbox';

    if (!code || !state) {
      setStatus('error');
      setMessage('Parâmetros OAuth (code/state) ausentes na URL de retorno.');
      return;
    }

    submittedRef.current = true;
    apiClient('/payments/online/providers/mercado_pago/oauth/complete', {
      method: 'POST',
      tenantId,
      storeId,
      body: JSON.stringify({ code, state, environment: envParam }),
    })
      .then(() => {
        setStatus('success');
        setMessage('Conta Mercado Pago conectada e verificada com sucesso!');
      })
      .catch((err) => {
        setStatus('error');
        setMessage(err instanceof Error ? err.message : 'Falha ao concluir autorização Mercado Pago.');
      });
  }, [shellLoading, tenantId, storeId, params]);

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

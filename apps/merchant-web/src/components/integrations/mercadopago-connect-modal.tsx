'use client';

import * as React from 'react';
import Link from 'next/link';
import { CheckCircle2, ExternalLink, ShieldAlert, Unplug } from 'lucide-react';
import {
  Badge,
  Button,
  ModalForm,
} from '@saas/ui';
import { apiClient } from '@/lib/api-client';

export type MercadoPagoAccountStatus = {
  configured: boolean;
  id?: string;
  providerCode: string;
  environment: 'sandbox' | 'production';
  authStatus: string;
  canEnablePix?: boolean;
  refreshState?: string;
  emergencyBlocked?: boolean;
  emergencyBlockedAt?: string | null;
  emergencyBlockedReason?: string | null;
  externalAccountId: string | null;
  externalPublicKey?: string | null;
  tokenExpiresAt?: string | null;
  authorizedAt?: string | null;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
  latestOAuthAttempt?: {
    diagnosticId: string;
    status: string;
    errorCategory: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: string;
    completedAt: string | null;
  } | null;
  activation: {
    providerEnabled: boolean;
    tenantEnabled: boolean;
    pixEnabled: boolean;
    splitEnabled: boolean;
    requireNativeSplit: boolean;
    allowLedgerReceivable: boolean;
    marketplaceContractEnabled: boolean;
  };
  capabilities: {
    pixCharge: boolean;
    nativeSplit: 'unknown' | 'unsupported' | 'verified';
    partialRefund: boolean;
    webhookSignature: boolean;
    reportsGatewayFee: boolean;
    settlementReport: boolean;
  };
};

export function MercadoPagoConnectModal({
  open,
  onClose,
  tenantId,
  storeId,
  account,
  environment: selectedEnvironment = 'production',
  onEnvironmentChange,
  canManage,
  onUpdated,
}: {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  storeId: string;
  account: MercadoPagoAccountStatus | null;
  environment?: 'sandbox' | 'production';
  onEnvironmentChange?: (env: 'sandbox' | 'production') => void;
  canManage: boolean;
  onUpdated: () => Promise<void> | void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const environment = selectedEnvironment;

  async function handleStartOAuth(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiClient<{ authorizationUrl: string }>(
        '/payments/online/providers/mercado_pago/oauth/start',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({ environment }),
        },
      );
      if (res?.authorizationUrl) {
        window.location.assign(res.authorizationUrl);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao iniciar autorização Mercado Pago.');
      setBusy(false);
    }
  }

  async function handleTogglePix(nextEnabled: boolean) {
    if (!canManage || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiClient('/payments/online/providers/mercado_pago/configure', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({ environment, pixEnabled: nextEnabled }),
      });
      setNotice(nextEnabled ? 'Pix online habilitado para esta loja.' : 'Pix online desativado para esta loja.');
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao configurar Pix online.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke() {
    if (!canManage || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiClient('/payments/online/providers/mercado_pago/revoke', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({ environment }),
      });
      setNotice('Conta Mercado Pago desconectada com segurança.');
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao desconectar conta Mercado Pago.');
    } finally {
      setBusy(false);
    }
  }

  const isAuthorized = account?.environment === environment
    && account.authStatus === 'authorized' && !account.emergencyBlocked;
  const pixEnabled = account?.activation.pixEnabled ?? false;
  const canEnablePix = account?.canEnablePix ?? account?.activation.providerEnabled ?? false;
  const needsReauth =
    account?.refreshState === 'reauthorization_required' ||
    account?.authStatus === 'revoked' ||
    account?.authStatus === 'expired';

  return (
    <ModalForm
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Mercado Pago · Conexão Self-Service e Pix Online"
      description="Conecte sua conta Mercado Pago via OAuth oficial. Nenhum Access Token manual é necessário."
      submitLabel={isAuthorized ? 'Reautorizar OAuth' : 'Conectar com Mercado Pago'}
      isLoading={busy}
      onSubmit={handleStartOAuth}
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
            {error}
          </div>
        )}
        {notice && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        {account?.emergencyBlocked && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">Conta bloqueada emergencialmente pela plataforma</p>
              {account.emergencyBlockedReason && <p>{account.emergencyBlockedReason}</p>}
            </div>
          </div>
        )}

        <div className="rounded-lg border border-border bg-muted/20 p-3 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Status da conexão</span>
            <Badge variant={isAuthorized ? 'success' : needsReauth ? 'destructive' : 'outline'}>
              {account?.emergencyBlocked
                ? 'Bloqueado'
                : isAuthorized
                  ? 'Autorizado'
                  : needsReauth
                    ? 'Reautorização necessária'
                    : account?.authStatus === 'pending'
                      ? 'Aguardando OAuth'
                      : 'Desconectado'}
            </Badge>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Ambiente</span>
            {onEnvironmentChange ? (
              <div className="inline-flex rounded-md border border-border bg-background p-0.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setError('');
                    setNotice('');
                    onEnvironmentChange('production');
                  }}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    environment === 'production'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Produção
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setError('');
                    setNotice('');
                    onEnvironmentChange('sandbox');
                  }}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    environment === 'sandbox'
                      ? 'bg-amber-600 text-white'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Sandbox (Homologação)
                </button>
              </div>
            ) : (
              <span className="font-mono font-medium">{environment}</span>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {environment === 'production'
              ? 'Fluxo comercial padrão: conecte a conta Mercado Pago real da loja.'
              : 'Ambiente Sandbox reservado exclusivamente para homologação autorizada com contas de teste.'}
          </p>
          {account?.externalAccountId && (
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Vendedor (ID)</span>
              <span className="font-mono font-medium">{account.externalAccountId}</span>
            </div>
          )}
          {account?.authorizedAt && (
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Autorizado em</span>
              <span>{new Date(account.authorizedAt).toLocaleString('pt-BR')}</span>
            </div>
          )}
          {(account?.latestOAuthAttempt?.status === 'failed' || account?.lastErrorMessage) && (
            <div className="rounded border border-destructive/30 bg-destructive/10 p-2 text-[11px] text-destructive">
              <p className="font-semibold">
                Última tentativa OAuth falhou
                {account.latestOAuthAttempt?.errorCategory ? ` (${account.latestOAuthAttempt.errorCategory})` : ''}
              </p>
              <p>{account.latestOAuthAttempt?.errorMessage ?? account.lastErrorMessage}</p>
              {account.latestOAuthAttempt?.diagnosticId && (
                <p className="mt-0.5 font-mono text-[10px]">
                  Diagnóstico: {account.latestOAuthAttempt.diagnosticId}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium text-foreground">Capacidades verificadas</p>
          <div className="flex flex-wrap gap-1.5">
            <Badge variant={account?.capabilities.pixCharge ? 'secondary' : 'outline'}>
              Pix: {account?.capabilities.pixCharge ? 'Suportado' : 'Indisponível'}
            </Badge>
            <Badge variant={account?.capabilities.nativeSplit === 'verified' ? 'success' : 'outline'}>
              Split Nativo: {account?.capabilities.nativeSplit ?? 'unknown'}
            </Badge>
            <Badge variant={account?.capabilities.partialRefund ? 'secondary' : 'outline'}>
              Estorno Parcial
            </Badge>
            <Badge variant={account?.capabilities.webhookSignature ? 'secondary' : 'outline'}>
              Webhook HMAC
            </Badge>
            <Badge variant={account?.capabilities.settlementReport ? 'secondary' : 'outline'}>
              Release Report
            </Badge>
          </div>
        </div>

        {canManage && isAuthorized && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
            <div>
              <p className="text-xs font-medium">Pix Online no Cardápio</p>
              {!pixEnabled && !canEnablePix && (
                <p className="text-[11px] text-muted-foreground">
                  Ativação indisponível para esta conta no ambiente selecionado.
                </p>
              )}
            </div>
            <Button
              type="button"
              size="sm"
              variant={pixEnabled ? 'outline' : 'primary'}
              disabled={busy || (!pixEnabled && !canEnablePix)}
              onClick={() => void handleTogglePix(!pixEnabled)}
            >
              {pixEnabled ? 'Pausar Pix' : 'Ativar Pix'}
            </Button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
          <Link href="/finance/reconciliation/gateways/mercadopago" onClick={onClose}>
            <Button type="button" size="sm" variant="outline">
              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
              Abrir Conciliação
            </Button>
          </Link>
          {canManage && account?.configured && account.authStatus !== 'revoked' && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => void handleRevoke()}
            >
              <Unplug className="mr-1.5 h-3.5 w-3.5" />
              Desconectar
            </Button>
          )}
        </div>
      </div>
    </ModalForm>
  );
}

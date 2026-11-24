'use client';

import * as React from 'react';
import {
  PlatformPermissions,
  type PlatformNine9FoodFinancialAuthorizationAuditDto,
  type PlatformNine9FoodFinancialConnectionDto,
} from '@saas/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  Label,
  ModalForm,
} from '@saas/ui';
import { ShieldCheck, ShieldOff, History } from 'lucide-react';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';

export function PlatformFood99FinancialSection({
  tenantIdFilter,
}: {
  tenantIdFilter?: string;
}) {
  const { can, profile } = usePlatformAdmin();
  const canAuthorize = can(PlatformPermissions.INTEGRATIONS_FINANCIAL_MANAGE);
  const canViewAudit = can(PlatformPermissions.AUDIT_VIEW);
  const hasMfaAal2 = Boolean(profile?.isMfaVerified && profile?.aal === 'aal2');

  const [connections, setConnections] = React.useState<PlatformNine9FoodFinancialConnectionDto[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const [authModalConn, setAuthModalConn] =
    React.useState<PlatformNine9FoodFinancialConnectionDto | null>(null);
  const [contractVersion, setContractVersion] = React.useState('v3');
  const [evidenceRef, setEvidenceRef] = React.useState('');
  const [authReason, setAuthReason] = React.useState('');
  const [providerShopId, setProviderShopId] = React.useState('');

  const [revokeModalConn, setRevokeModalConn] =
    React.useState<PlatformNine9FoodFinancialConnectionDto | null>(null);
  const [revokeReason, setRevokeReason] = React.useState('');

  const [auditConnId, setAuditConnId] = React.useState<string | null>(null);
  const [auditItems, setAuditItems] = React.useState<PlatformNine9FoodFinancialAuthorizationAuditDto[]>([]);
  const [auditLoading, setAuditLoading] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = tenantIdFilter ? `?tenantId=${encodeURIComponent(tenantIdFilter)}` : '';
      const rows = await platformApiClient<PlatformNine9FoodFinancialConnectionDto[]>(
        `/platform/integrations/99food/financial/connections${qs}`,
      );
      setConnections(Array.isArray(rows) ? rows : []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar autorizações financeiras 99Food.');
    } finally {
      setLoading(false);
    }
  }, [tenantIdFilter]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function handleAuthorize(e: React.FormEvent) {
    e.preventDefault();
    if (!authModalConn) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await platformApiClient(
        `/platform/integrations/99food/financial/connections/${authModalConn.connectionId}/authorize`,
        {
          method: 'POST',
          body: JSON.stringify({
            contractVersion: contractVersion.trim(),
            externalEvidenceRef: evidenceRef.trim(),
            reason: authReason.trim(),
            providerShopId: providerShopId.trim() || null,
          }),
        },
      );
      setAuthModalConn(null);
      setEvidenceRef('');
      setAuthReason('');
      setProviderShopId('');
      setNotice('Autorização financeira 99Food concedida e auditada para a conexão.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Falha ao autorizar API Financeira 99Food.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(e: React.FormEvent) {
    e.preventDefault();
    if (!revokeModalConn) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await platformApiClient<{ canceledRunsCount?: number }>(
        `/platform/integrations/99food/financial/connections/${revokeModalConn.connectionId}/revoke`,
        {
          method: 'POST',
          body: JSON.stringify({
            reason: revokeReason.trim(),
          }),
        },
      );
      setRevokeModalConn(null);
      setRevokeReason('');
      setNotice(
        `Autorização financeira 99Food revogada imediatamente (${res.canceledRunsCount ?? 0} execução(ões) cancelada(s)). Pedidos operacionais preservados.`,
      );
      await load();
    } catch (err: any) {
      setError(err?.message || 'Falha ao revogar autorização financeira 99Food.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleAudit(connectionId: string) {
    if (auditConnId === connectionId) {
      setAuditConnId(null);
      setAuditItems([]);
      return;
    }
    setAuditConnId(connectionId);
    setAuditLoading(true);
    try {
      const rows = await platformApiClient<PlatformNine9FoodFinancialAuthorizationAuditDto[]>(
        `/platform/integrations/99food/financial/connections/${connectionId}/audit`,
      );
      setAuditItems(Array.isArray(rows) ? rows : []);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível carregar o histórico de autorizações.');
    } finally {
      setAuditLoading(false);
    }
  }

  return (
    <Card>
      <CardContent className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">
              Governança 99Food Financial API v3 (Control Plane)
            </h2>
            <p className="text-xs text-muted-foreground">
              A preferência do lojista nunca libera sincronização financeira. A concessão ou
              revogação exige MFA AAL2 verificada, evidência externa e trilha de auditoria.
            </p>
          </div>
          {!hasMfaAal2 && canAuthorize && (
            <Badge variant="outline">MFA AAL2 obrigatória para autorizar/revogar</Badge>
          )}
        </div>

        {notice && (
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
            {notice}
          </div>
        )}
        {error && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            {error}
          </div>
        )}

        {loading ? (
          <p className="text-xs text-muted-foreground">Carregando conexões 99Food...</p>
        ) : connections.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Nenhuma conexão 99Food localizada neste escopo.
          </p>
        ) : (
          <div className="space-y-3">
            {connections.map((conn) => (
              <div
                key={conn.connectionId}
                className="rounded-lg border border-border p-4 text-xs space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold">
                      {conn.tenantName} · {conn.storeName}
                    </p>
                    <p className="text-muted-foreground">
                      Ambiente: {conn.environment} · Operacional: {conn.operationalStatus} ·
                      appShopId/externalStoreId: {conn.externalStoreId ?? 'não vinculado'}
                      {conn.financialProviderShopId ? ` · shopId: ${conn.financialProviderShopId}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge variant={conn.financialApiAuthorized ? 'success' : 'secondary'}>
                      {conn.financialApiAuthorized ? 'Autorizada (Control Plane)' : 'Não autorizada'}
                    </Badge>
                    <Badge variant={conn.financialApiEnabled ? 'outline' : 'secondary'}>
                      Lojista: {conn.financialApiEnabled ? 'Ativo' : 'Desativado'}
                    </Badge>
                    {conn.activeRunsCount > 0 && (
                      <Badge variant="outline">{conn.activeRunsCount} sync ativa(s)</Badge>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                  <div>
                    {conn.financialApiAuthorized ? (
                      <span>
                        Contrato {conn.financialContractVersion ?? 'v3'} · Vínculo:{' '}
                        <strong>
                          {conn.authorizedEnvironment ?? conn.environment} / loja{' '}
                          {conn.authorizedExternalStoreId ?? conn.externalStoreId ?? '—'}
                          {conn.authorizedAppId ? ` / app ${conn.authorizedAppId}` : ''}
                        </strong>{' '}
                        · Evidência:{' '}
                        <strong>{conn.financialApiAuthorizationEvidenceRef ?? '—'}</strong> · Em{' '}
                        {conn.financialApiAuthorizedAt
                          ? new Date(conn.financialApiAuthorizedAt).toLocaleString('pt-BR')
                          : '—'}
                      </span>
                    ) : conn.financialApiRevokedAt ? (
                      <span>
                        Revogada em{' '}
                        {new Date(conn.financialApiRevokedAt).toLocaleString('pt-BR')} —{' '}
                        {conn.financialApiRevocationReason ?? 'Sem motivo registrado'}
                      </span>
                    ) : (
                      <span>Aguardando aprovação formal de homologação/contrato externo.</span>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {canViewAudit && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void toggleAudit(conn.connectionId)}
                      >
                        <History className="mr-1.5 h-3.5 w-3.5" />
                        Histórico
                      </Button>
                    )}
                    {canAuthorize && !conn.financialApiAuthorized && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          busy ||
                          !hasMfaAal2 ||
                          conn.operationalStatus !== 'connected' ||
                          !conn.operationalEnabled ||
                          !conn.externalStoreId
                        }
                        onClick={() => {
                          setAuthModalConn(conn);
                          setContractVersion(conn.financialContractVersion || 'v3');
                          setProviderShopId(conn.financialProviderShopId || '');
                        }}
                      >
                        <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                        Autorizar Financial API
                      </Button>
                    )}
                    {canAuthorize && conn.financialApiAuthorized && (
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={busy || !hasMfaAal2}
                        onClick={() => setRevokeModalConn(conn)}
                      >
                        <ShieldOff className="mr-1.5 h-3.5 w-3.5" />
                        Revogar Autorização
                      </Button>
                    )}
                  </div>
                </div>

                {auditConnId === conn.connectionId && (
                  <div className="rounded-md bg-muted/40 p-3 space-y-2">
                    <p className="font-semibold">Auditoria Imutável de Governança Financeira</p>
                    {auditLoading ? (
                      <p className="text-muted-foreground">Carregando eventos...</p>
                    ) : auditItems.length === 0 ? (
                      <p className="text-muted-foreground">Nenhum evento registrado ainda.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {auditItems.map((item) => (
                          <div
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-1.5 last:border-0"
                          >
                            <span>
                              <Badge
                                variant={
                                  item.action === 'revoked' ||
                                  item.action === 'auto_invalidated_identity_change'
                                    ? 'destructive'
                                    : 'secondary'
                                }
                              >
                                {item.action}
                              </Badge>{' '}
                              · Contrato {item.contractVersion} · Evidência: {item.externalEvidenceRef} ·{' '}
                              {item.reason}
                            </span>
                            <span className="text-muted-foreground">
                              {new Date(item.createdAt).toLocaleString('pt-BR')}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <ModalForm
        open={Boolean(authModalConn)}
        onOpenChange={(open) => !open && setAuthModalConn(null)}
        title="Autorizar 99Food Financial API v3"
        description="Concede permissão exclusiva à leitura financeira oficial da 99Food para esta loja conectada."
        submitLabel="Confirmar Autorização"
        isLoading={busy}
        onSubmit={handleAuthorize}
      >
        <div className="space-y-3">
          <div>
            <Label htmlFor="f99-auth-version" required>
              Versão do Contrato
            </Label>
            <Input
              id="f99-auth-version"
              required
              value={contractVersion}
              onChange={(e) => setContractVersion(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="f99-auth-evidence" required>
              Referência da Evidência Externa (Ticket/Protocolo 99Food)
            </Label>
            <Input
              id="f99-auth-evidence"
              required
              minLength={3}
              placeholder="Ex.: 99FOOD-TICKET-2026-0412"
              value={evidenceRef}
              onChange={(e) => setEvidenceRef(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="f99-auth-shopid">shop_id Interno da 99Food (opcional)</Label>
            <Input
              id="f99-auth-shopid"
              placeholder="Informar caso diferente do acceptor_code/externalStoreId"
              value={providerShopId}
              onChange={(e) => setProviderShopId(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="f99-auth-reason" required>
              Justificativa / Escopo Homologado
            </Label>
            <Input
              id="f99-auth-reason"
              required
              minLength={5}
              placeholder="Ex.: Acesso read-only validado após aceite comercial"
              value={authReason}
              onChange={(e) => setAuthReason(e.target.value)}
            />
          </div>
        </div>
      </ModalForm>

      <ModalForm
        open={Boolean(revokeModalConn)}
        onOpenChange={(open) => !open && setRevokeModalConn(null)}
        title="Revogar Autorização Financeira 99Food"
        description="Bloqueia novas sincronizações imediatamente e cancela execuções financeiras em andamento sem afetar a operação de pedidos."
        submitLabel="Revogar Imediatamente"
        isLoading={busy}
        onSubmit={handleRevoke}
      >
        <div>
          <Label htmlFor="f99-revoke-reason" required>
            Motivo da Revogação
          </Label>
          <Input
            id="f99-revoke-reason"
            required
            minLength={5}
            placeholder="Ex.: Solicitação de segurança ou revisão contratual"
            value={revokeReason}
            onChange={(e) => setRevokeReason(e.target.value)}
          />
        </div>
      </ModalForm>
    </Card>
  );
}

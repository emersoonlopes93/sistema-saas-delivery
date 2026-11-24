'use client';

import * as React from 'react';
import Link from 'next/link';
import { Badge, Button, Card, CardContent, EmptyState, ErrorState, Input, Label, LoadingState, ModalForm } from '@saas/ui';
import { ShieldCheck } from 'lucide-react';
import { ASSISTED_CATALOG_ACTION_DETAILS, type AssistedCatalogEditAction } from '@saas/contracts';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

type ConsentRequest = {
  id: string; tenant_id: string; store_id: string; ticket_id: string | null;
  requested_actions: AssistedCatalogEditAction[]; requested_duration_minutes: number;
  reason: string; status: string; created_at: string; approved_at?: string | null;
  approved_actions?: AssistedCatalogEditAction[] | null;
  expires_at?: string | null; revoked_at?: string | null;
  tenant_shared_catalog_impact_acknowledged: boolean;
};

export default function AssistedCatalogConsentInbox() {
  const { tenantId, role, assisted, loading: shellLoading } = useMerchantAdmin();
  const allowed = !assisted && (role === 'owner' || role === 'admin');
  const [items, setItems] = React.useState<ConsentRequest[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [selected, setSelected] = React.useState<ConsentRequest | null>(null);
  const [decision, setDecision] = React.useState<'approve' | 'reject' | 'revoke'>('approve');
  const [actions, setActions] = React.useState<AssistedCatalogEditAction[]>([]);
  const [duration, setDuration] = React.useState(15);
  const [acknowledged, setAcknowledged] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [auditByRequest, setAuditByRequest] = React.useState<Record<string, any[]>>({});

  const loadAudit = async (requestId: string) => {
    if (!tenantId) return;
    try {
      const res = await apiClient<{ items: any[] }>(`/support/assistance/catalog-consent/requests/${requestId}/audit`, { tenantId });
      setAuditByRequest(prev => ({ ...prev, [requestId]: res.items ?? [] }));
    } catch (e: any) {
      setError(e?.message || 'Não foi possível carregar o histórico de auditoria.');
    }
  };

  const load = React.useCallback(async () => {
    if (!tenantId || !allowed) {
      setItems([]); setLoading(false); return;
    }
    setLoading(true); setError('');
    try {
      const response = await apiClient<{ items: ConsentRequest[] }>(
        '/support/assistance/catalog-consent/requests',
        { tenantId },
      );
      setItems(response.items ?? []);
    } catch (e: any) {
      setError(e?.message || 'Não foi possível carregar solicitações de assistência.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, allowed]);

  React.useEffect(() => { if (!shellLoading) void load(); }, [shellLoading, load]);

  const open = (item: ConsentRequest, next: 'approve' | 'reject' | 'revoke') => {
    setSelected(item); setDecision(next); setActions([]);
    setDuration(Math.min(15, item.requested_duration_minutes));
    setAcknowledged(false); setReason(''); setError(''); setNotice('');
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!tenantId || !selected || !allowed) return;
    setBusy(true); setError('');
    try {
      const endpoint = `/support/assistance/catalog-consent/requests/${selected.id}`;
      if (decision === 'approve') {
        if (!acknowledged || actions.length === 0) throw new Error('Selecione as ações e reconheça o impacto entre lojas.');
        await apiClient(`${endpoint}/decision`, {
          method: 'POST', tenantId,
          body: JSON.stringify({
            decision: 'approve', approvedActions: actions,
            tenantSharedCatalogImpactAcknowledged: true,
            durationMinutes: Number(duration),
          }),
        });
        setNotice('Consentimento aprovado e auditado. O acesso temporário respeitará apenas as operações aprovadas até expirar ou ser revogado.');
      } else if (decision === 'reject') {
        await apiClient(`${endpoint}/decision`, {
          method: 'POST', tenantId,
          body: JSON.stringify({ decision: 'reject', reason: reason.trim() }),
        });
        setNotice('Solicitação rejeitada.');
      } else {
        await apiClient(`${endpoint}/revoke`, {
          method: 'POST', tenantId,
          body: JSON.stringify({ reason: reason.trim() }),
        });
        setNotice('Autorização revogada.');
      }
      setSelected(null);
      await load();
    } catch (e: any) {
      setError(e?.message || 'Não foi possível registrar a decisão.');
    } finally {
      setBusy(false);
    }
  };

  if (shellLoading) return <LoadingState message="Carregando autorizações..." />;
  if (!allowed) return <ErrorState message="Somente o proprietário ou administrador da empresa pode decidir solicitações de edição assistida. Este recurso não está disponível em sessão de assistência." />;

  return (
    <div className="space-y-6">
      <Link href="/support" className="text-sm text-muted-foreground hover:underline">Voltar para suporte</Link>
      <PageHeader eyebrow="Segurança e suporte" title="Autorizações de assistência"
        description="Analise pedidos de edição de catálogo feitos pela equipe PedeHub. Você decide exatamente quais ações autorizar e pode revogar o consentimento." />
      <Card><CardContent className="space-y-2 p-5">
        <p className="font-semibold">O catálogo pode ser compartilhado entre lojas</p>
        <p className="text-sm text-muted-foreground">
          Categorias, produtos, variantes, preços-base e complementos pertencem à empresa inteira e
          afetam todas as unidades. Alterações em variações ou opções permitem ajustar preços (R$);
          publicação, ativação/desativação de itens existentes e disponibilidade por loja permanecem bloqueadas.
        </p>
      </CardContent></Card>
      {notice && <p role="status" className="text-sm text-green-700">{notice}</p>}
      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {loading ? <LoadingState message="Carregando solicitações..." /> : items.length === 0 ?
        <EmptyState title="Nenhuma solicitação" description="Quando houver pedidos de edição assistida, eles aparecerão aqui." icon={ShieldCheck} /> :
        <div className="space-y-3">
          {items.map(item => {
            const expired = item.expires_at ? Date.parse(item.expires_at) <= Date.now() : false;
            const pendingExpired = item.status === 'pending' && Date.parse(item.created_at) < Date.now() - 24 * 3600000;
            return <Card key={item.id}>
              <CardContent className="space-y-3 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">Solicitação #{item.id.slice(0, 8)}</p>
                  <Badge variant="outline">{expired || pendingExpired ? 'Expirada' : item.status}</Badge>
                </div>
                <p className="text-sm">{item.reason}</p>
                <p className="text-xs text-muted-foreground">
                  Referência de unidade: {item.store_id.slice(0, 8)} · Duração solicitada: {item.requested_duration_minutes} min
                  {' · '}Criada em {new Date(item.created_at).toLocaleString('pt-BR')}
                </p>
                <div className="flex flex-wrap gap-2">{item.requested_actions.map(action => {
                  const detail = ASSISTED_CATALOG_ACTION_DETAILS[action];
                  return (
                    <Badge key={action} variant={detail?.commercialImpact === 'price' ? 'outline' : 'secondary'}>
                      {detail ? `${detail.label} (${action})` : action}
                    </Badge>
                  );
                })}</div>
                {item.status === 'pending' && !pendingExpired && <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => open(item, 'approve')}>Analisar e aprovar</Button>
                  <Button size="sm" variant="outline" onClick={() => open(item, 'reject')}>Rejeitar</Button>
                </div>}
                {(item.status === 'approved' || item.status === 'pending') && !expired && !pendingExpired &&
                  <Button size="sm" variant="outline" onClick={() => open(item, 'revoke')}>Revogar / cancelar solicitação</Button>}
                {(item.status === 'approved' || item.status === 'revoked' || item.status === 'expired') &&
                  <Button size="sm" variant="ghost" onClick={() => void loadAudit(item.id)}>Histórico de alterações</Button>}
                {(() => {
                  const auditRows = auditByRequest[item.id];
                  if (!auditRows) return null;
                  return (
                    <div className="rounded-md border border-border bg-muted/40 p-3 text-xs space-y-1.5">
                      {auditRows.length === 0 ? (
                        <p className="text-muted-foreground">Nenhuma alteração registrada nesta solicitação.</p>
                      ) : auditRows.map((a: any) => (
                        <div key={a.id} className="flex flex-wrap justify-between gap-2 border-b border-border/60 pb-1 last:border-0 last:pb-0">
                          <span className="font-medium">{a.action_code} · {a.resource_type} #{String(a.resource_id).slice(0, 8)}</span>
                          <span className="text-muted-foreground">{new Date(a.created_at).toLocaleString('pt-BR')}</span>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </CardContent>
            </Card>;
          })}
        </div>
      }
      <ModalForm open={!!selected} onOpenChange={isOpen => { if (!isOpen && !busy) setSelected(null); }}
        title={decision === 'approve' ? 'Autorizar ações do catálogo' : decision === 'reject' ? 'Rejeitar assistência' : 'Revogar assistência'}
        description={decision === 'approve'
          ? 'A autorização só vale para as ações marcadas e depende de consentimento explícito para todo o catálogo compartilhado.'
          : 'Informe o motivo. A decisão será registrada e auditada.'}
        submitLabel={decision === 'approve' ? 'Registrar autorização' : decision === 'reject' ? 'Confirmar rejeição' : 'Revogar acesso'}
        isLoading={busy} onSubmit={save}>
        {selected && <div className="space-y-4">
          {decision === 'approve' ? <>
            <fieldset className="space-y-2">
              <legend className="font-medium text-sm">Selecione apenas as operações que autoriza</legend>
              {selected.requested_actions.map(action => {
                const detail = ASSISTED_CATALOG_ACTION_DETAILS[action];
                return (
                  <label key={action} className="flex items-start gap-2 rounded-md border border-border/60 p-2 text-sm">
                    <input type="checkbox" className="mt-1" checked={actions.includes(action)}
                      onChange={e => setActions(prev => e.target.checked
                        ? [...prev, action] : prev.filter(a => a !== action))} />
                    <span className="space-y-0.5">
                      <span className="block font-medium">
                        {detail?.label ?? action} <span className="text-xs font-normal text-muted-foreground">({action})</span>
                      </span>
                      {detail && (
                        <span className={`block text-xs ${detail.commercialImpact === 'price' ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`}>
                          {detail.consequence}
                        </span>
                      )}
                    </span>
                  </label>
                );
              })}
            </fieldset>
            <div><Label htmlFor="consent-duration">Duração autorizada (minutos)</Label>
              <Input id="consent-duration" type="number" min={5} max={selected.requested_duration_minutes}
                value={duration} onChange={e => setDuration(Number(e.target.value))} required />
            </div>
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" checked={acknowledged} required
                onChange={e => setAcknowledged(e.target.checked)} />
              Reconheço que categorias, produtos, preços-base e complementos são compartilhados pela empresa,
              podendo afetar todas as suas unidades.
            </label>
          </> : <div><Label htmlFor="consent-reason">Justificativa</Label>
            <textarea id="consent-reason" required minLength={5} maxLength={500}
              value={reason} onChange={e => setReason(e.target.value)}
              className="mt-1 min-h-24 w-full rounded-md border border-input bg-background p-3 text-sm" />
          </div>}
        </div>}
      </ModalForm>
    </div>
  );
}

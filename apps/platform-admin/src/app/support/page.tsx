'use client';

import * as React from 'react';
import Link from 'next/link';
import { CheckCircle2, LifeBuoy, Search, ShieldCheck } from 'lucide-react';
import { PlatformPermissions } from '@saas/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
} from '@saas/ui';
import { PageHeader } from '@/components/page-header';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';

export default function PlatformSupportPage() {
  const { can } = usePlatformAdmin();
  const canApproveGrants = can(PlatformPermissions.SUPPORT_ACCESS_APPROVE);

  const [tickets, setTickets] = React.useState<any[]>([]);
  const [grants, setGrants] = React.useState<any[]>([]);
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [priorityFilter, setPriorityFilter] = React.useState('all');
  const [search, setSearch] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ status: statusFilter, priority: priorityFilter });
      if (search.trim()) qs.set('search', search.trim());
      const [tRes, gRes] = await Promise.all([
        platformApiClient<{ items: any[] }>(`/platform/support/tickets?${qs.toString()}`),
        platformApiClient<any[]>('/platform/support/access-grants'),
      ]);
      setTickets(tRes.items ?? []);
      setGrants(gRes ?? []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar central de suporte.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, priorityFilter, search]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function decideGrant(grantId: string, decision: 'approve' | 'reject') {
    setError('');
    setNotice('');
    try {
      await platformApiClient(`/platform/support/access-grants/${grantId}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          ...(decision === 'reject' ? { rejectionReason: 'Negado pelo responsável no Control Plane' } : {}),
        }),
      });
      setNotice(`Solicitação ${decision === 'approve' ? 'aprovada' : 'rejeitada'} com sucesso.`);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Falha ao decidir concessão de acesso.');
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Central de Atendimento"
        title="Chamados de Suporte e Acessos Temporários"
        description="Fila de chamados dos estabelecimentos com controle de SLA, respostas públicas, notas internas e aprovação de acesso read-only."
      />

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}
      {error && <ErrorState message={error} onRetry={() => void load()} />}

      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por assunto..."
              className="pl-9"
            />
          </div>
          <select
            aria-label="Filtrar status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="all">Todos os status</option>
            <option value="open">Aberto</option>
            <option value="in_progress">Em atendimento</option>
            <option value="waiting_customer">Aguardando cliente</option>
            <option value="resolved">Resolvido</option>
            <option value="closed">Encerrado</option>
          </select>
          <select
            aria-label="Filtrar prioridade"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="all">Todas as prioridades</option>
            <option value="urgent">Urgente</option>
            <option value="high">Alta</option>
            <option value="normal">Normal</option>
            <option value="low">Baixa</option>
          </select>
        </CardContent>
      </Card>

      {loading ? (
        <LoadingState message="Carregando fila de suporte..." />
      ) : tickets.length === 0 ? (
        <EmptyState
          title="Nenhum chamado na fila"
          description="Não há chamados correspondentes aos filtros selecionados."
          icon={LifeBuoy}
        />
      ) : (
        <div className="space-y-3">
          {tickets.map((t) => (
            <Card key={t.id}>
              <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/support/${t.id}`}
                      className="font-semibold hover:text-primary hover:underline"
                    >
                      #{t.ticket_number} · {t.subject}
                    </Link>
                    <Badge variant="outline">{t.priority}</Badge>
                    <Badge variant="secondary">{t.status}</Badge>
                    {t.isSlaBreached && <Badge variant="destructive">SLA Estourado</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Tenant: {t.tenants?.name || t.tenant_id} · Categoria: {t.category} · SLA: {new Date(t.sla_due_at).toLocaleString('pt-BR')}
                  </p>
                </div>
                <Link href={`/support/${t.id}`}>
                  <Button size="sm" variant="outline">
                    Atender Chamado
                  </Button>
                </Link>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardContent className="space-y-3 p-6">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            <h2 className="text-base font-semibold">Solicitações de Acesso Temporário a Tenants</h2>
          </div>
          {grants.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma solicitação registrada.</p>
          ) : (
            <div className="divide-y divide-border text-sm">
              {grants.map((g) => (
                <div key={g.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="font-medium">
                      {g.tenants?.name || g.tenant_id} · {g.requester?.full_name || 'Suporte'}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Motivo: {g.reason} · Duração: {g.duration_minutes} min · Status: {g.status}
                    </p>
                  </div>
                  {canApproveGrants && g.status === 'pending' && (
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void decideGrant(g.id, 'approve')}>
                        Aprovar
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => void decideGrant(g.id, 'reject')}>
                        Rejeitar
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

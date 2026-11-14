'use client';

import * as React from 'react';
import Link from 'next/link';
import { Activity, RefreshCw, RotateCcw } from 'lucide-react';
import { Badge, Button, Card, CardContent, EmptyState, ErrorState, LoadingState } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { IntegrationEventRecord, IntegrationSyncJobRecord } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

export default function IntegrationsEventsPage() {
  const {
    tenantId,
    storeId,
    integrationsEnabled,
    can,
    loading: shellLoading,
    error: shellError,
  } = useMerchantAdmin();

  const [tab, setTab] = React.useState<'events' | 'jobs'>('events');
  const [events, setEvents] = React.useState<IntegrationEventRecord[]>([]);
  const [jobs, setJobs] = React.useState<IntegrationSyncJobRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');

  const canView = integrationsEnabled && can(Permissions.INTEGRATIONS_VIEW);
  const canSync = integrationsEnabled && can(Permissions.INTEGRATIONS_SYNC);

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId || !canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [evRes, jobRes] = await Promise.all([
        apiClient<{ items: IntegrationEventRecord[] }>('/integrations/events?limit=50', {
          tenantId,
          storeId,
        }),
        apiClient<{ items: IntegrationSyncJobRecord[] }>('/integrations/sync-jobs?limit=50', {
          tenantId,
          storeId,
        }),
      ]);
      setEvents(evRes.items ?? []);
      setJobs(jobRes.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar histórico de sincronização.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, canView]);

  React.useEffect(() => {
    if (!shellLoading) void load();
  }, [shellLoading, load]);

  React.useEffect(() => {
    const onStoreChange = () => void load();
    window.addEventListener('saas:store-change', onStoreChange);
    return () => window.removeEventListener('saas:store-change', onStoreChange);
  }, [load]);

  async function handleRetryJob(jobId: string) {
    if (!canSync) return;
    setBusyId(jobId);
    setError('');
    try {
      await apiClient(`/integrations/sync-jobs/${jobId}/retry`, {
        method: 'POST',
        tenantId,
        storeId,
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao reenviar sincronização.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleReprocessEvent(eventId: string) {
    if (!canSync) return;
    setBusyId(eventId);
    setError('');
    try {
      await apiClient(`/integrations/events/${eventId}/reprocess`, {
        method: 'POST',
        tenantId,
        storeId,
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao reprocessar evento.');
    } finally {
      setBusyId(null);
    }
  }

  if (shellLoading || loading) return <LoadingState message="Carregando histórico e fila..." />;
  if (shellError) return <ErrorState message={shellError} />;
  if (!integrationsEnabled) {
    return (
      <EmptyState
        icon={Activity}
        title="Módulo Integrações não habilitado"
        description="Habilite o módulo integrations para acompanhar eventos e sincronizações."
      />
    );
  }
  if (!canView) return <ErrorState message="Sem permissão para visualizar eventos de integrações." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Eventos & Fila de Sincronização"
        description="Auditoria idempotente de webhooks/polling recebidos e fila transacional de retorno de status para a 99Food."
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void load()}>
              <RefreshCw className="mr-1.5 h-4 w-4" />
              Atualizar
            </Button>
            <Link href="/integrations/99food">
              <Button variant="outline" size="sm">Conector 99Food</Button>
            </Link>
          </div>
        }
      />

      {error && (
        <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      <div className="flex gap-2">
        <Button
          variant={tab === 'events' ? 'primary' : 'outline'}
          size="sm"
          onClick={() => setTab('events')}
        >
          Eventos recebidos ({events.length})
        </Button>
        <Button
          variant={tab === 'jobs' ? 'primary' : 'outline'}
          size="sm"
          onClick={() => setTab('jobs')}
        >
          Sincronizações de saída ({jobs.length})
        </Button>
      </div>

      {tab === 'events' ? (
        events.length === 0 ? (
          <EmptyState
            icon={Activity}
            title="Nenhum evento recebido ainda"
            description="Webhooks assinados, polling e simulações 99Food aparecerão aqui."
          />
        ) : (
          <div className="space-y-3">
            {events.map((ev) => (
              <Card key={ev.id}>
                <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge className="bg-amber-400 text-slate-950 font-bold">{ev.provider}</Badge>
                      <Badge variant="outline">{ev.eventType}</Badge>
                      <Badge variant="secondary">{ev.sourceChannel}</Badge>
                      <Badge
                        variant={
                          ev.status === 'processed'
                            ? 'success'
                            : ev.status === 'failed'
                              ? 'destructive'
                              : ev.status === 'unmapped_pending'
                                ? 'default'
                                : 'secondary'
                        }
                      >
                        {ev.status}
                      </Badge>
                      {ev.orderNumber && <span className="text-xs font-semibold">Pedido #{ev.orderNumber}</span>}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Evento: <code>{ev.externalEventId}</code> · Pedido externo:{' '}
                      <code>{ev.externalOrderId || '-'}</code> · Tentativas: {ev.attemptCount} ·{' '}
                      {new Date(ev.createdAt).toLocaleString('pt-BR')}
                    </p>
                    {ev.errorMessage && <p className="text-xs text-destructive">{ev.errorMessage}</p>}
                  </div>
                  {canSync && (ev.status === 'failed' || ev.status === 'unmapped_pending') && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busyId === ev.id}
                      onClick={() => void handleReprocessEvent(ev.id)}
                    >
                      <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                      Reprocessar
                    </Button>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        )
      ) : jobs.length === 0 ? (
        <EmptyState
          icon={Activity}
          title="Nenhum job de saída registrado"
          description="Transições na Central de Pedidos ou KDS em pedidos da 99Food geram jobs auditáveis aqui."
        />
      ) : (
        <div className="space-y-3">
          {jobs.map((job) => (
            <Card key={job.id}>
              <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge className="bg-amber-400 text-slate-950 font-bold">{job.provider}</Badge>
                    <Badge variant="outline">
                      {job.internalStatus || '-'} → {job.targetExternalStatus || '-'}
                    </Badge>
                    <Badge
                      variant={
                        job.status === 'completed'
                          ? 'success'
                          : job.status === 'failed' || job.status === 'dead_letter'
                            ? 'destructive'
                            : 'secondary'
                      }
                    >
                      {job.status}
                    </Badge>
                    {job.orderNumber && <span className="text-xs font-semibold">Pedido #{job.orderNumber}</span>}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Pedido externo: <code>{job.externalOrderId || '-'}</code> · Tentativas:{' '}
                    {job.attemptCount}/{job.maxAttempts} · {new Date(job.createdAt).toLocaleString('pt-BR')}
                  </p>
                  {job.lastError && <p className="text-xs text-destructive">{job.lastError}</p>}
                </div>
                {canSync && (job.status === 'failed' || job.status === 'pending' || job.status === 'dead_letter') && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busyId === job.id}
                    onClick={() => void handleRetryJob(job.id)}
                  >
                    <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                    Reenviar
                  </Button>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}


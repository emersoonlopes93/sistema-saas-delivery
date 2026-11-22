'use client';

import * as React from 'react';
import { Activity, Search } from 'lucide-react';
import {
  Badge,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
} from '@saas/ui';
import { PageHeader } from '@/components/page-header';
import { platformApiClient } from '@/lib/api-client';

export default function PlatformAuditPage() {
  const [items, setItems] = React.useState<any[]>([]);
  const [actionFilter, setActionFilter] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (actionFilter.trim()) qs.set('action', actionFilter.trim());
      const res = await platformApiClient<{ items: any[] }>(`/platform/audit?${qs.toString()}`);
      setItems(res.items ?? []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar auditoria.');
    } finally {
      setLoading(false);
    }
  }, [actionFilter]);

  React.useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Observabilidade & Conformidade"
        title="Trilha de Auditoria Administrativa"
        description="Registro sanitizado de ações em planos, assinaturas, billing, suporte, permissões e acessos temporários."
      />

      <Card>
        <CardContent className="p-4">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              placeholder="Filtrar por ação (ex: PLAN, INVOICE, SUPPORT)..."
              className="pl-9"
            />
          </div>
        </CardContent>
      </Card>

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {loading ? (
        <LoadingState message="Carregando eventos de auditoria..." />
      ) : items.length === 0 ? (
        <EmptyState
          title="Nenhum evento encontrado"
          description="Os eventos administrativos aparecerão aqui conforme as operações forem executadas."
          icon={Activity}
        />
      ) : (
        <div className="space-y-3">
          {items.map((ev) => (
            <Card key={ev.id}>
              <CardContent className="space-y-2 p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{ev.action}</span>
                    <Badge variant="outline">{ev.entity_type}</Badge>
                    <Badge variant="secondary">{ev.actor_role || 'system'}</Badge>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {new Date(ev.created_at).toLocaleString('pt-BR')}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Correlação: {ev.correlation_id} {ev.reason ? `· Motivo: ${ev.reason}` : ''}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

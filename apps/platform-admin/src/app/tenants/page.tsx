'use client';

import * as React from 'react';
import Link from 'next/link';
import { Building2, Search, Store } from 'lucide-react';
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
import { platformApiClient } from '@/lib/api-client';

interface TenantItem {
  id: string;
  name: string;
  slug: string;
  document: string | null;
  status: string;
  storesCount: number;
  activeStoresCount: number;
  createdAt: string;
  subscription: {
    id: string;
    status: string;
    accessLevel: string;
    planCode: string | null;
    planName: string | null;
    planVersion: number | null;
    model: string | null;
    currentPeriodEnd: string | null;
  } | null;
}

export default function PlatformTenantsPage() {
  const [items, setItems] = React.useState<TenantItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [subFilter, setSubFilter] = React.useState('all');
  const [offset, setOffset] = React.useState(0);
  const limit = 20;
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
        status: statusFilter,
        subscriptionStatus: subFilter,
      });
      if (search.trim()) qs.set('search', search.trim());
      const res = await platformApiClient<{ items: TenantItem[]; total: number }>(
        `/platform/tenants?${qs.toString()}`,
      );
      setItems(res.items);
      setTotal(res.total);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar tenants.');
    } finally {
      setLoading(false);
    }
  }, [offset, search, statusFilter, subFilter]);

  React.useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Carteira SaaS"
        title="Tenants e Estabelecimentos"
        description="Consulte empresas cadastradas, lojas vinculadas, estado de assinatura e módulos ativos."
      />

      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-4">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => {
                setOffset(0);
                setSearch(e.target.value);
              }}
              placeholder="Buscar por nome, slug ou CNPJ..."
              className="pl-9"
            />
          </div>
          <select
            aria-label="Filtrar status do tenant"
            value={statusFilter}
            onChange={(e) => {
              setOffset(0);
              setStatusFilter(e.target.value);
            }}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="all">Todos os status</option>
            <option value="active">Ativo</option>
            <option value="suspended">Suspenso</option>
            <option value="canceled">Cancelado</option>
          </select>
          <select
            aria-label="Filtrar assinatura"
            value={subFilter}
            onChange={(e) => {
              setOffset(0);
              setSubFilter(e.target.value);
            }}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="all">Todas as assinaturas</option>
            <option value="active">Ativa</option>
            <option value="trialing">Trial</option>
            <option value="grace">Carência</option>
            <option value="past_due">Inadimplente</option>
            <option value="suspended">Suspensa</option>
            <option value="canceled">Cancelada</option>
          </select>
        </CardContent>
      </Card>

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {loading ? (
        <LoadingState message="Carregando tenants..." />
      ) : items.length === 0 ? (
        <EmptyState
          title="Nenhum tenant encontrado"
          description="Ajuste os filtros ou a busca para localizar estabelecimentos."
          icon={Building2}
        />
      ) : (
        <div className="space-y-3">
          {items.map((tenant) => (
            <Card key={tenant.id}>
              <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/tenants/${tenant.id}`}
                      className="text-base font-semibold hover:text-primary hover:underline"
                    >
                      {tenant.name}
                    </Link>
                    <Badge variant={tenant.status === 'active' ? 'success' : 'destructive'}>
                      {tenant.status}
                    </Badge>
                    {tenant.subscription && (
                      <Badge variant="outline">
                        {tenant.subscription.planName || tenant.subscription.planCode || 'Plano'} (
                        {tenant.subscription.status})
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    slug: {tenant.slug} · CNPJ: {tenant.document || 'não informado'}
                  </p>
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Store className="h-3.5 w-3.5" />
                    {tenant.activeStoresCount}/{tenant.storesCount} lojas ativas
                  </p>
                </div>

                <Link href={`/tenants/${tenant.id}`}>
                  <Button variant="outline" size="sm">
                    Abrir Detalhes
                  </Button>
                </Link>
              </CardContent>
            </Card>
          ))}

          <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
            <span>
              Exibindo {offset + 1}–{Math.min(offset + items.length, total)} de {total}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0}
                onClick={() => setOffset((o) => Math.max(0, o - limit))}
              >
                Anterior
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={offset + limit >= total}
                onClick={() => setOffset((o) => o + limit)}
              >
                Próxima
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

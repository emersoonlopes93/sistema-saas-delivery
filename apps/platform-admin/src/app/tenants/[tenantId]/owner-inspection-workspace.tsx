'use client';

import * as React from 'react';
import { Badge, Button, Card, CardContent, Input, Label } from '@saas/ui';
import { platformApiClient } from '@/lib/api-client';

type WorkspaceView = 'products' | 'categories' | 'modifiers' | 'coupons' | 'orders';
type WorkspaceRow = {
  id: string;
  name?: string;
  code?: string;
  slug?: string;
  status?: string;
  active?: boolean;
  store_id?: string | null;
  order_number?: number;
  source?: string;
  payment_status?: string;
  operational_status?: string;
  discount_type?: string;
  discount_value?: number;
  min_quantity?: number;
  max_quantity?: number;
  free_quantity?: number;
};
type WorkspacePage = {
  scope: 'read_only';
  view: WorkspaceView;
  items: WorkspaceRow[];
  offset: number;
  limit: number;
  hasMore: boolean;
};

const VIEWS: ReadonlyArray<{ value: WorkspaceView; label: string }> = [
  { value: 'products', label: 'Produtos' },
  { value: 'categories', label: 'Categorias' },
  { value: 'modifiers', label: 'Complementos' },
  { value: 'coupons', label: 'Cupons' },
  { value: 'orders', label: 'Pedidos' },
];
const PAGE_SIZE = 20;

export function OwnerInspectionWorkspace({
  tenantId,
  reason,
  stores,
}: {
  tenantId: string;
  reason: string;
  stores: Array<{ id: string; name: string }>;
}) {
  const [view, setView] = React.useState<WorkspaceView>('products');
  const [storeId, setStoreId] = React.useState('');
  const [searchDraft, setSearchDraft] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [offset, setOffset] = React.useState(0);
  const [page, setPage] = React.useState<WorkspacePage | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [refresh, setRefresh] = React.useState(0);

  React.useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setPage(null);
    void platformApiClient<WorkspacePage>(
      '/platform/support/tenants/' + tenantId + '/owner-workspace',
      {
        method: 'POST',
        body: JSON.stringify({
          reason,
          view,
          ...(storeId ? { storeId } : {}),
          offset,
          limit: PAGE_SIZE,
          ...(view === 'orders' ? {} : { search }),
        }),
        signal: controller.signal,
      },
    ).then((result) => {
      if (!controller.signal.aborted) setPage(result);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Falha ao consultar a área selecionada.');
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [tenantId, reason, view, storeId, search, offset, refresh]);

  function switchView(next: WorkspaceView) {
    setView(next);
    setOffset(0);
    setSearch('');
    setSearchDraft('');
  }

  const selectedStore = stores.find((store) => store.id === storeId);
  return (
    <Card className="border-amber-500/40">
      <CardContent className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold">Explorar operação do estabelecimento</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Consultas reais, isoladas por tenant, com MFA e auditoria a cada página.
              Nenhum dado pode ser modificado nesta área.
            </p>
          </div>
          <Badge variant="outline">Somente leitura</Badge>
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Áreas de inspeção">
          {VIEWS.map((item) => (
            <Button
              key={item.value}
              size="sm"
              variant={item.value === view ? 'primary' : 'outline'}
              onClick={() => switchView(item.value)}
              aria-pressed={item.value === view}
            >
              {item.label}
            </Button>
          ))}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <Label htmlFor="owner-workspace-store">Loja</Label>
            <select
              id="owner-workspace-store"
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={storeId}
              onChange={(e) => { setStoreId(e.target.value); setOffset(0); }}
            >
              <option value="">Todas as lojas</option>
              {stores.map((store) => (
                <option key={store.id} value={store.id}>{store.name}</option>
              ))}
            </select>
            {view !== 'orders' && view !== 'coupons' && (
              <p className="mt-1 text-xs text-muted-foreground">
                O catálogo é compartilhado entre lojas do mesmo tenant.
              </p>
            )}
          </div>
          {view !== 'orders' && (
            <form onSubmit={(e) => { e.preventDefault(); setSearch(searchDraft); setOffset(0); }}>
              <Label htmlFor="owner-workspace-search">Pesquisar por nome</Label>
              <div className="mt-1 flex gap-2">
                <Input
                  id="owner-workspace-search"
                  value={searchDraft}
                  maxLength={100}
                  placeholder="Filtrar resultados"
                  onChange={(e) => setSearchDraft(e.target.value)}
                />
                <Button type="submit" variant="outline">Buscar</Button>
              </div>
            </form>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {selectedStore ? 'Loja: ' + selectedStore.name : 'Todas as lojas'}
            {' · '}Página {Math.floor(offset / PAGE_SIZE) + 1}
          </p>
          <Button size="sm" variant="outline" onClick={() => setRefresh((value) => value + 1)}>
            Atualizar
          </Button>
        </div>

        {error && (
          <p role="alert" className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">
            {error}
          </p>
        )}
        {loading ? (
          <p className="text-sm text-muted-foreground">Consultando dados auditados...</p>
        ) : page && page.items.length === 0 ? (
          <p className="rounded-md border border-border p-4 text-sm text-muted-foreground">
            Nenhum registro encontrado para os filtros selecionados.
          </p>
        ) : page ? (
          <div className="divide-y divide-border rounded-lg border border-border">
            {page.items.map((item) => {
              const title = view === 'orders'
                ? 'Pedido #' + item.order_number
                : view === 'coupons'
                  ? item.name + ' (' + item.code + ')'
                  : item.name || item.slug || item.id;
              const secondary = view === 'orders'
                ? [item.source, item.operational_status, item.payment_status].filter(Boolean).join(' · ')
                : view === 'products'
                  ? 'Status: ' + (item.status ?? '—')
                  : view === 'coupons'
                    ? 'Tipo: ' + (item.discount_type ?? '—') + ' · Valor configurado: ' + (item.discount_value ?? '—')
                    : 'Status: ' + (item.active ? 'ativo' : 'inativo');
              return (
                <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="break-words font-medium">{title}</p>
                    <p className="text-xs text-muted-foreground">{secondary}</p>
                  </div>
                  <Badge variant="outline">{view === 'orders' ? 'Pedido' : 'Consulta'}</Badge>
                </div>
              );
            })}
          </div>
        ) : null}

        <div className="flex justify-between gap-2">
          <Button size="sm" variant="outline" disabled={loading || offset === 0}
            onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}>
            Anterior
          </Button>
          <Button size="sm" variant="outline" disabled={loading || !page?.hasMore}
            onClick={() => setOffset((value) => value + PAGE_SIZE)}>
            Próxima página
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Este módulo ainda não abre a sessão do lojista nem permite editar seu cardápio.
          A assistência com edição dependerá de autorização explícita do estabelecimento.
        </p>
      </CardContent>
    </Card>
  );
}

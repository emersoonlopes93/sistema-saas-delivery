'use client';

import * as React from 'react';
import { Eye, Plus, Search, Sparkles, Tags } from 'lucide-react';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { Permissions } from '@saas/permissions';
import { Button, Input, ModalForm } from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { LabelsManagerModal } from '@/components/catalog/labels-manager-modal';
import { ShowcaseEditorModal } from '@/components/catalog/showcase-editor-modal';
import { apiClient } from '@/lib/api-client';

interface ShowcaseRow {
  id: string;
  name: string;
  kind: string;
  status: 'draft' | 'active' | 'paused' | 'archived';
  maxItems: number;
  sortMode: string;
  revision: number;
  appliesToStore: boolean;
  itemCount: number;
  label: { id: string; name: string; tone: string } | null;
}

interface PreviewResult {
  id: string;
  name: string;
  kind: string;
  items: Array<{
    id: string;
    name: string;
    productKind: 'simple' | 'combo';
    minPriceCents: number;
    originalPriceCents: number | null;
    savingsCents: number;
  }>;
  emptyReason?: string;
}

const KIND_LABELS: Record<string, string> = {
  manual: 'Manual',
  featured: 'Destaques',
  recommended: 'Recomendados',
  custom: 'Personalizada',
  best_sellers: 'Mais vendidos',
  new_arrivals: 'Lançamentos',
  combos: 'Combos',
  offers: 'Ofertas',
};

const selectClass = 'h-10 rounded-lg border border-input bg-background px-3 text-sm text-foreground';

export default function ShowcasesPage() {
  const { storeId, stores, catalogEnabled, loading: contextLoading, error: contextError, can } = useMerchantAdmin();
  const activeStore = stores.find((s) => s.id === storeId);

  const [items, setItems] = React.useState<ShowcaseRow[]>([]);
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [loadedStoreId, setLoadedStoreId] = React.useState('');
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const reqSeq = React.useRef(0);

  const [editorModal, setEditorModal] = React.useState<{ open: boolean; showcaseId?: string }>({ open: false });
  const [labelsOpen, setLabelsOpen] = React.useState(false);
  const [previewModal, setPreviewModal] = React.useState<PreviewResult | null>(null);

  const canGlobal = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const canStore = can(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE);

  const load = React.useCallback(async () => {
    const seq = ++reqSeq.current;
    setError('');
    try {
      const qs = new URLSearchParams({
        ...(search ? { search } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      });
      const res = await apiClient<{ items: ShowcaseRow[] }>(`/catalog/showcases?${qs}`);
      if (seq !== reqSeq.current) return;
      setItems(res.items ?? []);
      setLoadedStoreId(storeId);
    } catch (err) {
      if (seq === reqSeq.current) setError(err instanceof Error ? err.message : 'Não foi possível carregar as vitrines.');
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [storeId, search, statusFilter]);

  React.useEffect(() => {
    setLoading(true);
    setItems([]);
  }, [storeId]);

  React.useEffect(() => {
    if (!contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && storeId) {
      void load();
    }
  }, [contextLoading, catalogEnabled, can, storeId, load]);

  async function toggleStore(row: ShowcaseRow) {
    if (busyId) return;
    setBusyId(row.id);
    setError('');
    try {
      await apiClient(`/catalog/showcases/${row.id}/store`, {
        method: 'PUT',
        body: JSON.stringify({ applies: !row.appliesToStore }),
      });
      setNotice(!row.appliesToStore ? `Vitrine habilitada em ${activeStore?.name || 'esta unidade'}.` : 'Vitrine removida desta unidade.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar unidade.');
    } finally {
      setBusyId(null);
    }
  }

  async function updateStatus(row: ShowcaseRow, nextStatus: 'active' | 'paused' | 'archived') {
    if (busyId) return;
    if (nextStatus === 'archived' && !window.confirm(`Arquivar a vitrine "${row.name}"?`)) return;
    setBusyId(row.id);
    setError('');
    try {
      await apiClient(`/catalog/showcases/${row.id}/status`, {
        method: 'PUT',
        body: JSON.stringify({ status: nextStatus, expectedRevision: row.revision }),
      });
      setNotice('Situação da vitrine atualizada.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar situação.');
    } finally {
      setBusyId(null);
    }
  }

  async function openPreview(row: ShowcaseRow) {
    setError('');
    try {
      const data = await apiClient<PreviewResult>(`/catalog/showcases/${row.id}/preview`);
      setPreviewModal(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível gerar a prévia da vitrine.');
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Cardápio"
        title="Vitrines, Destaques e Etiquetas"
        description="Destaque lançamentos, combos e ofertas reais na loja pública sem duplicar produtos."
        action={
          !contextLoading && catalogEnabled && storeId ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setLabelsOpen(true)} className="gap-2">
                <Tags className="h-4 w-4" /> Etiquetas
              </Button>
              {canGlobal && (
                <Button onClick={() => setEditorModal({ open: true })} className="gap-2">
                  <Plus className="h-4 w-4" /> Nova vitrine
                </Button>
              )}
            </div>
          ) : undefined
        }
      />

      {(error || contextError) && (
        <p role="alert" className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive">
          {error || contextError}
        </p>
      )}
      {notice && <p role="status" className="text-sm text-primary">{notice}</p>}

      {!contextLoading && !catalogEnabled && (
        <p role="status" className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
          O módulo de catálogo não está disponível para esta empresa.
        </p>
      )}

      {!contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && !!storeId && (
        <section className="rounded-2xl border border-border bg-card shadow-sm">
          <div className="flex flex-wrap items-center gap-3 border-b border-border p-4">
            <label className="relative block min-w-0 flex-1 sm:min-w-52">
              <span className="sr-only">Buscar vitrine</span>
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar vitrine por nome"
                className="h-10 pl-9"
              />
            </label>
            <select
              className={selectClass}
              aria-label="Filtrar vitrines"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">Todas as situações</option>
              <option value="draft">Rascunho</option>
              <option value="active">Ativa</option>
              <option value="paused">Pausada</option>
              <option value="archived">Arquivada</option>
            </select>
          </div>

          {loading || loadedStoreId !== storeId ? (
            <p className="p-8 text-center text-sm text-muted-foreground">Carregando vitrines...</p>
          ) : items.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
                <Sparkles className="h-5 w-5" />
              </span>
              <p className="mt-4 text-sm font-medium">Nenhuma vitrine configurada</p>
              <p className="mt-1 text-sm text-muted-foreground">Crie vitrines manuais ou automáticas e vincule à unidade ativa.</p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {items.map((row) => (
                <div key={row.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{row.name}</span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                        {KIND_LABELS[row.kind] ?? row.kind}
                      </span>
                      <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">
                        {row.status}
                      </span>
                      {row.label && (
                        <span className="rounded-full border border-border px-2 py-0.5 text-xs">{row.label.name}</span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Máximo {row.maxItems} itens ·{' '}
                      {row.appliesToStore ? `Visível em ${activeStore?.name || 'loja ativa'}` : 'Desvinculada desta loja'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="ghost" onClick={() => void openPreview(row)}>
                      <Eye className="mr-1 h-3.5 w-3.5" /> Prévia
                    </Button>
                    {canStore && row.status !== 'archived' && (
                      <Button
                        size="sm"
                        variant={row.appliesToStore ? 'outline' : 'secondary'}
                        disabled={busyId === row.id}
                        onClick={() => void toggleStore(row)}
                      >
                        {row.appliesToStore ? 'Remover da loja' : 'Exibir na loja'}
                      </Button>
                    )}
                    {canGlobal && row.status !== 'archived' && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => setEditorModal({ open: true, showcaseId: row.id })}>
                          Editar
                        </Button>
                        {row.status === 'active' ? (
                          <Button size="sm" variant="outline" disabled={busyId === row.id} onClick={() => void updateStatus(row, 'paused')}>
                            Pausar
                          </Button>
                        ) : (
                          <Button size="sm" variant="outline" disabled={busyId === row.id} onClick={() => void updateStatus(row, 'active')}>
                            Ativar
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" disabled={busyId === row.id} onClick={() => void updateStatus(row, 'archived')}>
                          Arquivar
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {storeId && (
        <ShowcaseEditorModal
          open={editorModal.open}
          onOpenChange={(next) => { if (!next) setEditorModal({ open: false }); }}
          storeId={storeId}
          showcaseId={editorModal.showcaseId}
          onSaved={load}
        />
      )}

      <LabelsManagerModal
        open={labelsOpen}
        onOpenChange={setLabelsOpen}
        canManage={canGlobal}
        onChanged={load}
      />

      <ModalForm
        open={previewModal !== null}
        onOpenChange={(next) => { if (!next) setPreviewModal(null); }}
        title={`Prévia na unidade: ${previewModal?.name ?? ''}`}
        description="Resolução em tempo real considerando disponibilidade e preços da loja ativa."
        maxWidth="lg"
        hideFooter
        disableDirtyGuard
      >
        {previewModal?.emptyReason ? (
          <p className="rounded-lg border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
            {previewModal.emptyReason}
          </p>
        ) : (
          <div className="divide-y divide-border rounded-xl border border-border">
            {(previewModal?.items ?? []).map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
                <div>
                  <p className="font-medium">{item.name}</p>
                  <p className="text-xs text-muted-foreground">{item.productKind === 'combo' ? 'Combo' : 'Produto simples'}</p>
                </div>
                <div className="text-right">
                  <p className="font-semibold">{formatCurrencyCentsBRL(item.minPriceCents)}</p>
                  {item.savingsCents > 0 && item.originalPriceCents != null && (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400">
                      De {formatCurrencyCentsBRL(item.originalPriceCents)}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="flex justify-end pt-2">
          <Button type="button" variant="outline" onClick={() => setPreviewModal(null)}>Fechar</Button>
        </div>
      </ModalForm>
    </div>
  );
}

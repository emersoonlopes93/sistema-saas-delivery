'use client';

import * as React from 'react';
import { Copy, Layers, Plus, Search, Settings2 } from 'lucide-react';
import { formatCurrencyCentsBRL, parseBrlReaisToCents } from '@saas/utils';
import { Permissions } from '@saas/permissions';
import { Button, Input, Label, ModalForm } from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { ComboEditorModal } from '@/components/catalog/combo-editor-modal';
import { apiClient } from '@/lib/api-client';

interface ComboListItem {
  productId: string;
  name: string;
  status: 'draft' | 'published' | 'paused' | 'archived';
  pricingMode: string;
  draftRevision: number;
  publishedVersion: number;
  hasUnpublishedChanges: boolean;
  basePriceCents: number;
  store: { available: boolean; priceOverrideCents: number | null };
  sellableNow: boolean;
  minPriceCents: number | null;
  savingsCents: number;
}

const STATUS_LABELS: Record<ComboListItem['status'], string> = {
  draft: 'Rascunho',
  published: 'Publicado',
  paused: 'Pausado',
  archived: 'Arquivado',
};

const selectClass = 'h-10 rounded-lg border border-input bg-background px-3 text-sm text-foreground';

export default function CombosPage() {
  const { storeId, stores, catalogEnabled, loading: contextLoading, error: contextError, can } = useMerchantAdmin();
  const activeStore = stores.find((s) => s.id === storeId);

  const [items, setItems] = React.useState<ComboListItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState('');
  const [offset, setOffset] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [loadedStoreId, setLoadedStoreId] = React.useState('');
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const reqSeq = React.useRef(0);

  const [editorModal, setEditorModal] = React.useState<{ open: boolean; productId?: string }>({ open: false });
  const [storeConfigModal, setStoreConfigModal] = React.useState<ComboListItem | null>(null);
  const [storeAvailable, setStoreAvailable] = React.useState(true);
  const [storePrice, setStorePrice] = React.useState('');
  const [duplicateTarget, setDuplicateTarget] = React.useState<ComboListItem | null>(null);
  const [duplicateName, setDuplicateName] = React.useState('');
  const [modalBusy, setModalBusy] = React.useState(false);

  const canGlobal = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const canStore = can(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE);

  const load = React.useCallback(async () => {
    const seq = ++reqSeq.current;
    setError('');
    try {
      const qs = new URLSearchParams({
        limit: '20',
        offset: String(offset),
        ...(search ? { search } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      });
      const res = await apiClient<{ items: ComboListItem[]; total: number }>(`/catalog/combos?${qs}`);
      if (seq !== reqSeq.current) return;
      setItems(res.items ?? []);
      setTotal(res.total ?? 0);
      setLoadedStoreId(storeId);
    } catch (err) {
      if (seq === reqSeq.current) setError(err instanceof Error ? err.message : 'Não foi possível carregar os combos.');
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [storeId, offset, search, statusFilter]);

  React.useEffect(() => {
    setLoading(true);
    setItems([]);
  }, [storeId]);

  React.useEffect(() => {
    if (!contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && storeId) {
      void load();
    }
  }, [contextLoading, catalogEnabled, can, storeId, load]);

  async function saveStoreConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!storeConfigModal || modalBusy) return;
    setModalBusy(true);
    setError('');
    try {
      let priceOverrideCents: number | null = null;
      if (storePrice.trim()) {
        const parsed = parseBrlReaisToCents(storePrice);
        if (!parsed.ok || parsed.cents == null) throw new Error(!parsed.ok ? parsed.error : 'Informe um valor válido.');
        priceOverrideCents = parsed.cents;
      }
      await apiClient(`/catalog/combos/${storeConfigModal.productId}/store`, {
        method: 'PUT',
        body: JSON.stringify({ available: storeAvailable, priceOverrideCents }),
      });
      setStoreConfigModal(null);
      setNotice('Configuração da unidade salva.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar unidade.');
    } finally {
      setModalBusy(false);
    }
  }

  async function submitDuplicate(e: React.FormEvent) {
    e.preventDefault();
    if (!duplicateTarget || modalBusy) return;
    setModalBusy(true);
    setError('');
    try {
      await apiClient(`/catalog/combos/${duplicateTarget.productId}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({ name: duplicateName.trim() }),
      });
      setDuplicateTarget(null);
      setNotice('Combo duplicado em rascunho.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao duplicar combo.');
    } finally {
      setModalBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Cardápio"
        title="Combos e Kits"
        description="Monte combinações fixas ou personalizáveis com cálculo de economia real e controle por unidade."
        action={
          !contextLoading && catalogEnabled && storeId && canGlobal ? (
            <Button onClick={() => setEditorModal({ open: true })} className="gap-2">
              <Plus className="h-4 w-4" /> Novo combo
            </Button>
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
      {!contextLoading && catalogEnabled && !can(Permissions.CATALOG_VIEW) && (
        <p role="alert" className="rounded-xl border border-border bg-card p-6 text-sm">
          Você não tem permissão para consultar combos.
        </p>
      )}

      {!contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && !!storeId && (
        <section className="rounded-2xl border border-border bg-card shadow-sm">
          <div className="flex flex-wrap items-center gap-3 border-b border-border p-4">
            <label className="relative block min-w-0 flex-1 sm:min-w-52">
              <span className="sr-only">Buscar combo</span>
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => { setOffset(0); setSearch(e.target.value); }}
                placeholder="Buscar combo por nome"
                className="h-10 pl-9"
              />
            </label>
            <select
              className={selectClass}
              aria-label="Filtrar por situação"
              value={statusFilter}
              onChange={(e) => { setOffset(0); setStatusFilter(e.target.value); }}
            >
              <option value="">Todas as situações</option>
              <option value="draft">Rascunho</option>
              <option value="published">Publicado</option>
              <option value="paused">Pausado</option>
              <option value="archived">Arquivado</option>
            </select>
          </div>

          {loading || loadedStoreId !== storeId ? (
            <p className="p-8 text-center text-sm text-muted-foreground">Carregando combos...</p>
          ) : items.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
                <Layers className="h-5 w-5" />
              </span>
              <p className="mt-4 text-sm font-medium">Nenhum combo encontrado</p>
              <p className="mt-1 text-sm text-muted-foreground">Crie um combo para combinar pratos e bebidas com preço promocional.</p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {items.map((combo) => (
                <div key={combo.productId} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">{combo.name}</span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
                        {STATUS_LABELS[combo.status]}
                      </span>
                      {combo.sellableNow && (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                          Vendável agora
                        </span>
                      )}
                      {combo.hasUnpublishedChanges && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                          Rascunho pendente
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Versão {combo.publishedVersion > 0 ? `v${combo.publishedVersion}` : 'rascunho'} · Preço base{' '}
                      {formatCurrencyCentsBRL(combo.store.priceOverrideCents ?? combo.basePriceCents)}
                      {combo.minPriceCents != null && ` · A partir de ${formatCurrencyCentsBRL(combo.minPriceCents)}`}
                      {combo.savingsCents > 0 && ` · Economia até ${formatCurrencyCentsBRL(combo.savingsCents)}`}
                      {' · '}Unidade: {combo.store.available ? 'disponível' : 'indisponível'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canStore && combo.status !== 'archived' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setStoreConfigModal(combo);
                          setStoreAvailable(combo.store.available);
                          setStorePrice(
                            combo.store.priceOverrideCents == null
                              ? ''
                              : (combo.store.priceOverrideCents / 100).toFixed(2).replace('.', ','),
                          );
                        }}
                      >
                        <Settings2 className="mr-1.5 h-3.5 w-3.5" /> Unidade
                      </Button>
                    )}
                    {canGlobal && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setEditorModal({ open: true, productId: combo.productId })}
                        >
                          Configurar
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setDuplicateTarget(combo);
                            setDuplicateName(`${combo.name} (Cópia)`);
                          }}
                          aria-label={`Duplicar ${combo.name}`}
                        >
                          <Copy className="h-4 w-4" />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between border-t border-border px-5 py-3 text-xs text-muted-foreground">
            <span>{total ? `${offset + 1}–${Math.min(offset + 20, total)} de ${total}` : '0 combos'}</span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 20))}>
                Anterior
              </Button>
              <Button size="sm" variant="outline" disabled={offset + 20 >= total} onClick={() => setOffset(offset + 20)}>
                Próxima
              </Button>
            </div>
          </div>
        </section>
      )}

      {storeId && (
        <ComboEditorModal
          open={editorModal.open}
          onOpenChange={(next) => { if (!next) setEditorModal({ open: false }); }}
          storeId={storeId}
          storeName={activeStore?.name || 'Loja selecionada'}
          productId={editorModal.productId}
          canStoreOnly={canStore}
          onSaved={(msg) => {
            if (msg) setNotice(msg);
            return load();
          }}
        />
      )}

      <ModalForm
        open={storeConfigModal !== null}
        onOpenChange={(next) => { if (!next) setStoreConfigModal(null); }}
        title={`Unidade: ${storeConfigModal?.name ?? ''}`}
        description={`Ajuste imediato somente para ${activeStore?.name || 'a unidade atual'}.`}
        isLoading={modalBusy}
        onSubmit={saveStoreConfig}
      >
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={storeAvailable} onChange={(e) => setStoreAvailable(e.target.checked)} />
          <span>Disponível nesta unidade</span>
        </label>
        <div>
          <Label htmlFor="combo-unit-price">Preço específico da unidade em R$ (opcional)</Label>
          <Input
            id="combo-unit-price"
            inputMode="decimal"
            placeholder="Usar preço global do combo"
            value={storePrice}
            onChange={(e) => setStorePrice(e.target.value)}
          />
        </div>
      </ModalForm>

      <ModalForm
        open={duplicateTarget !== null}
        onOpenChange={(next) => { if (!next) setDuplicateTarget(null); }}
        title="Duplicar combo"
        description={`Será criado um rascunho independente com os mesmos grupos de "${duplicateTarget?.name ?? ''}".`}
        submitLabel="Duplicar"
        isLoading={modalBusy}
        onSubmit={submitDuplicate}
      >
        <div>
          <Label htmlFor="combo-dup-name" required>Nome do novo combo</Label>
          <Input
            id="combo-dup-name"
            value={duplicateName}
            minLength={2}
            maxLength={120}
            required
            onChange={(e) => setDuplicateName(e.target.value)}
          />
        </div>
      </ModalForm>
    </div>
  );
}

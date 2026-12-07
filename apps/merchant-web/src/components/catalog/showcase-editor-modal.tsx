'use client';

import * as React from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { ShowcaseKind } from '@saas/contracts';
import { BrandingContextGuard } from '@saas/utils';
import { Button, Input, Label, ModalForm } from '@saas/ui';
import { apiClient } from '@/lib/api-client';
import {
  CommercialScheduleFields,
  fromApiSchedule,
  toApiSchedule,
  type ScheduleDraft,
} from './commercial-schedule-fields';

interface CatalogCandidate {
  id: string;
  name: string;
  kind: 'simple' | 'combo' | 'pizza';
}

interface LabelOption {
  id: string;
  name: string;
  tone: string;
}

const selectClass = 'h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground';
const MANUAL_KINDS = new Set<ShowcaseKind>(['manual', 'featured', 'recommended', 'custom']);

export function ShowcaseEditorModal({
  open,
  onOpenChange,
  storeId,
  showcaseId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  showcaseId?: string;
  onSaved: () => void | Promise<void>;
}) {
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [openingStoreId, setOpeningStoreId] = React.useState(storeId);
  const [openingEpoch, setOpeningEpoch] = React.useState(0);
  const guardRef = React.useRef(new BrandingContextGuard());
  const wasOpenRef = React.useRef(false);
  const inFlightRef = React.useRef(false);
  const reqSeq = React.useRef(0);

  const [revision, setRevision] = React.useState(1);
  const [name, setName] = React.useState('');
  const [kind, setKind] = React.useState<ShowcaseKind>('manual');
  const [maxItems, setMaxItems] = React.useState(12);
  const [sortMode, setSortMode] = React.useState<'manual' | 'name' | 'price_asc' | 'price_desc'>('manual');
  const [periodDays, setPeriodDays] = React.useState(30);
  const [minEvidence, setMinEvidence] = React.useState(5);
  const [labelId, setLabelId] = React.useState('');
  const [position, setPosition] = React.useState(0);
  const [productIds, setProductIds] = React.useState<string[]>([]);
  const [schedule, setSchedule] = React.useState<ScheduleDraft>(() => fromApiSchedule(null));

  const [candidates, setCandidates] = React.useState<CatalogCandidate[]>([]);
  const [labels, setLabels] = React.useState<LabelOption[]>([]);
  const [pickerId, setPickerId] = React.useState('');

  React.useEffect(() => {
    if (!open) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        guardRef.current.switchContext('', '');
      }
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      const ep = guardRef.current.switchContext('tenant', storeId);
      setOpeningStoreId(storeId);
      setOpeningEpoch(ep);
    } else {
      if (openingStoreId !== storeId) {
        guardRef.current.switchContext('tenant', storeId);
      }
      return;
    }
    const op = guardRef.current.beginOperation('tenant', storeId);
    const seq = ++reqSeq.current;
    setLoading(true);
    setError('');
    setPickerId('');

    Promise.all([
      apiClient<{ items: { id: string; name: string }[] }>('/catalog/products?limit=100'),
      apiClient<{ items: { productId: string; name: string }[] }>('/catalog/combos?limit=100'),
      apiClient<{ items: LabelOption[] }>('/catalog/labels?activeOnly=true'),
      showcaseId ? apiClient<any>(`/catalog/showcases/${showcaseId}`) : Promise.resolve(null),
      apiClient<{items:Array<{product_id:string;status:string;product:{name:string}}>}>('/catalog/pizzas'),
    ])
      .then(([prods, combos, lbls, detail, pizzas]) => {
        if (seq !== reqSeq.current || !guardRef.current.isOperationActive(op)) return;
        const merged: CatalogCandidate[] = [
          ...(prods.items ?? []).map((p) => ({ id: p.id, name: p.name, kind: 'simple' as const })),
          ...(combos.items ?? []).map((c) => ({ id: c.productId, name: `${c.name} (Combo)`, kind: 'combo' as const })),
          ...(pizzas.items??[]).filter((p)=>p.status==='published').map((p)=>({id:p.product_id,name:`${p.product.name} (Pizza)`,kind:'pizza' as const})),
        ];
        setCandidates(merged);
        setLabels(lbls.items ?? []);

        if (detail) {
          setRevision(Number(detail.revision ?? 1));
          setName(detail.name ?? '');
          setKind(detail.kind ?? 'manual');
          setMaxItems(Number(detail.maxItems ?? 12));
          setSortMode(detail.sortMode ?? 'manual');
          setPeriodDays(Number(detail.periodDays ?? 30));
          setMinEvidence(Number(detail.minEvidence ?? 5));
          setLabelId(detail.labelId ?? '');
          setPosition(Number(detail.position ?? 0));
          setProductIds(Array.isArray(detail.productIds) ? detail.productIds : []);
          setSchedule(fromApiSchedule(detail.schedule));
        } else {
          setRevision(1);
          setName('');
          setKind('manual');
          setMaxItems(12);
          setSortMode('manual');
          setPeriodDays(30);
          setMinEvidence(5);
          setLabelId('');
          setPosition(0);
          setProductIds([]);
          setSchedule(fromApiSchedule(null));
        }
      })
      .catch((err) => {
        if (seq === reqSeq.current) setError(err instanceof Error ? err.message : 'Falha ao carregar vitrine.');
      })
      .finally(() => {
        if (seq === reqSeq.current) setLoading(false);
      });
  }, [open, storeId, showcaseId, openingStoreId]);

  const storeMismatch = open && !guardRef.current.isContextActive(openingEpoch, `tenant:${openingStoreId}`);

  const candidateMap = React.useMemo(() => new Map(candidates.map((c) => [c.id, c])), [candidates]);
  const isManual = MANUAL_KINDS.has(kind);

  function addProduct() {
    if (!pickerId || productIds.includes(pickerId) || productIds.length >= maxItems) return;
    setProductIds((prev) => [...prev, pickerId]);
    setPickerId('');
  }

  function moveProduct(idx: number, delta: -1 | 1) {
    const next = idx + delta;
    if (next < 0 || next >= productIds.length) return;
    setProductIds((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      if (moved) copy.splice(next, 0, moved);
      return copy;
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || inFlightRef.current) return;
    if (storeMismatch) {
      setError('A unidade ativa mudou. Feche este modal e tente novamente.');
      return;
    }
    const op = guardRef.current.beginOperation('tenant', openingStoreId);
    inFlightRef.current = true;
    setSaving(true);
    setError('');
    try {
      const payload = {
        name: name.trim(),
        kind,
        maxItems: Number(maxItems),
        sortMode,
        periodDays: Number(periodDays),
        minEvidence: Number(minEvidence),
        labelId: labelId || null,
        position: Number(position),
        productIds: isManual ? productIds.slice(0, Number(maxItems)) : [],
        schedule: toApiSchedule(schedule),
        ...(showcaseId ? { expectedRevision: revision } : {}),
      };
      await apiClient(showcaseId ? `/catalog/showcases/${showcaseId}` : '/catalog/showcases', {
        method: showcaseId ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      if (!guardRef.current.isOperationActive(op)) return;
      onOpenChange(false);
      await onSaved();
    } catch (err) {
      if (guardRef.current.isOperationActive(op)) {
        setError(err instanceof Error ? err.message : 'Falha ao salvar vitrine.');
      }
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  }

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      onBeforeClose={() => !saving}
      title={showcaseId ? 'Editar vitrine comercial' : 'Nova vitrine ou destaque'}
      description="Configure o critério de exibição, ordenação, etiqueta opcional e agendamento."
      submitLabel={showcaseId ? 'Salvar vitrine' : 'Criar vitrine'}
      maxWidth="2xl"
      isLoading={saving}
      onSubmit={handleSubmit}
    >
      {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {loading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">Carregando configuração...</p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="sh-name" required>Título da vitrine</Label>
              <Input id="sh-name" value={name} required minLength={2} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Destaques do chef" />
            </div>
            <div>
              <Label htmlFor="sh-kind" required>Tipo de vitrine</Label>
              <select id="sh-kind" className={selectClass} value={kind} onChange={(e) => setKind(e.target.value as ShowcaseKind)}>
                <option value="manual">Manual (seleção curada)</option>
                <option value="featured">Destaques</option>
                <option value="recommended">Recomendados da casa</option>
                <option value="custom">Coleção personalizada</option>
                <option value="best_sellers">Automática: Mais vendidos (evidência real)</option>
                <option value="new_arrivals">Automática: Lançamentos recentes</option>
                <option value="combos">Automática: Combos publicados</option>
                <option value="offers">Automática: Ofertas reais da loja</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <Label htmlFor="sh-max">Máx. itens</Label>
              <Input id="sh-max" type="number" min={1} max={50} value={maxItems} onChange={(e) => setMaxItems(Number(e.target.value))} />
            </div>
            <div>
              <Label htmlFor="sh-sort">Ordenação</Label>
              <select id="sh-sort" className={selectClass} value={sortMode} onChange={(e) => setSortMode(e.target.value as any)}>
                <option value="manual">Ordem configurada</option>
                <option value="name">Nome (A-Z)</option>
                <option value="price_asc">Menor preço</option>
                <option value="price_desc">Maior preço</option>
              </select>
            </div>
            <div>
              <Label htmlFor="sh-pos">Posição</Label>
              <Input id="sh-pos" type="number" min={0} max={10000} value={position} onChange={(e) => setPosition(Number(e.target.value))} />
            </div>
            <div>
              <Label htmlFor="sh-label">Etiqueta padrão</Label>
              <select id="sh-label" className={selectClass} value={labelId} onChange={(e) => setLabelId(e.target.value)}>
                <option value="">Sem etiqueta</option>
                {labels.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </div>
          </div>

          {kind === 'best_sellers' && (
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-muted/20 p-3">
              <div>
                <Label htmlFor="sh-period">Janela de pedidos (dias)</Label>
                <Input id="sh-period" type="number" min={1} max={365} value={periodDays} onChange={(e) => setPeriodDays(Number(e.target.value))} />
              </div>
              <div>
                <Label htmlFor="sh-evidence">Unidades mínimas vendidas</Label>
                <Input id="sh-evidence" type="number" min={1} max={1000} value={minEvidence} onChange={(e) => setMinEvidence(Number(e.target.value))} />
              </div>
            </div>
          )}

          {isManual && (
            <div className="space-y-3 rounded-xl border border-border p-4">
              <div>
                <p className="text-sm font-semibold">Itens da vitrine (referência sem duplicar produtos)</p>
                <p className="text-xs text-muted-foreground">Selecione produtos, combos ou pizzas publicados ({productIds.length}/{maxItems}).</p>
              </div>
              <div className="flex gap-2">
                <select className={selectClass} aria-label="Adicionar item na vitrine" value={pickerId} onChange={(e) => setPickerId(e.target.value)}>
                  <option value="">Selecione um produto ou combo</option>
                  {candidates
                    .filter((c) => !productIds.includes(c.id))
                    .map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                </select>
                <Button type="button" variant="outline" onClick={addProduct} disabled={!pickerId || productIds.length >= maxItems}>
                  <Plus className="mr-1 h-4 w-4" /> Incluir
                </Button>
              </div>
              {productIds.length > 0 && (
                <div className="divide-y divide-border rounded-lg border border-border">
                  {productIds.map((pid, idx) => (
                    <div key={pid} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                      <span className="truncate">{idx + 1}. {candidateMap.get(pid)?.name ?? pid}</span>
                      <div className="flex items-center gap-1">
                        <Button type="button" size="sm" variant="ghost" disabled={idx === 0} onClick={() => moveProduct(idx, -1)} aria-label="Subir item">
                          <ArrowUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button type="button" size="sm" variant="ghost" disabled={idx === productIds.length - 1} onClick={() => moveProduct(idx, 1)} aria-label="Descer item">
                          <ArrowDown className="h-3.5 w-3.5" />
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setProductIds((prev) => prev.filter((id) => id !== pid))} aria-label="Remover item">
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <CommercialScheduleFields idPrefix="sh-sched" value={schedule} onChange={setSchedule} />
        </div>
      )}
    </ModalForm>
  );
}

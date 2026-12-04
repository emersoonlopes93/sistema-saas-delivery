'use client';

import * as React from 'react';
import { ArrowDown, ArrowUp, Plus, RefreshCw, Save, Trash2, Upload } from 'lucide-react';
import type { ComboPricingMode } from '@saas/contracts';
import { BrandingContextGuard, formatCurrencyCentsBRL, parseBrlReaisToCents } from '@saas/utils';
import { Button, Input, Label, ModalForm } from '@saas/ui';
import { apiClient } from '@/lib/api-client';
import {
  CommercialScheduleFields,
  fromApiSchedule,
  toApiSchedule,
  type ScheduleDraft,
} from './commercial-schedule-fields';

type ComboTab = 'general' | 'groups' | 'schedule' | 'publish';
type CategoryOption = { id: string; name: string; active: boolean };
type ProductOption = { id: string; name: string; status: string };
type VariantOption = { id: string; name: string; price_cents: number; active: boolean };
type LabelOption = { id: string; name: string; tone: string };

interface GroupItemDraft {
  key: string;
  componentProductId: string;
  componentVariantId: string;
  quantity: number;
  surchargeReais: string;
  maxPicks: string;
  isDefault: boolean;
  modifiersIncluded: boolean;
}

interface GroupDraft {
  key: string;
  name: string;
  kind: 'fixed' | 'choice';
  minQuantity: number;
  maxQuantity: number;
  items: GroupItemDraft[];
}

interface ComboDetailResponse {
  productId: string;
  name: string;
  description: string | null;
  categoryId: string;
  imagePath: string | null;
  status: 'draft' | 'published' | 'paused' | 'archived';
  pricingMode: ComboPricingMode;
  discountValue: number;
  draftRevision: number;
  publishedVersion: number;
  hasUnpublishedChanges: boolean;
  basePriceCents: number;
  store: { available: boolean; priceOverrideCents: number | null };
  schedule: {
    validFrom: string | null;
    validUntil: string | null;
    daysOfWeek: number[] | null;
    timeStart: string | null;
    timeEnd: string | null;
  };
  groups: Array<{
    id: string;
    name: string;
    kind: 'fixed' | 'choice';
    minQuantity: number;
    maxQuantity: number;
    items: Array<{
      id: string;
      componentProductId: string;
      componentVariantId: string;
      quantity: number;
      surchargeCents: number;
      maxPicks: number | null;
      isDefault: boolean;
      modifiersIncluded: boolean;
    }>;
  }>;
}

const selectClass = 'h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground';
const centsToInput = (c: number) => (c / 100).toFixed(2).replace('.', ',');

function newKey() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `k-${Math.random().toString(36).slice(2, 10)}`;
}

export function ComboEditorModal({
  open,
  onOpenChange,
  storeId,
  storeName,
  productId: initialProductId,
  canStoreOnly,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  storeName: string;
  productId?: string;
  canStoreOnly: boolean;
  onSaved: () => void | Promise<void>;
}) {
  const [comboId, setComboId] = React.useState<string | undefined>(initialProductId);
  const [tab, setTab] = React.useState<ComboTab>('general');
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [dirty, setDirty] = React.useState(false);
  const [openingStoreId, setOpeningStoreId] = React.useState(storeId);
  const [openingEpoch, setOpeningEpoch] = React.useState(0);
  const guardRef = React.useRef(new BrandingContextGuard());
  const wasOpenRef = React.useRef(false);
  const inFlightRef = React.useRef(false);
  const loadSeqRef = React.useRef(0);

  const [categories, setCategories] = React.useState<CategoryOption[]>([]);
  const [simpleProducts, setSimpleProducts] = React.useState<ProductOption[]>([]);
  const [variantsCache, setVariantsCache] = React.useState<Record<string, VariantOption[]>>({});
  const [labels, setLabels] = React.useState<LabelOption[]>([]);
  const [selectedLabelIds, setSelectedLabelIds] = React.useState<string[]>([]);

  // Combo state
  const [status, setStatus] = React.useState<ComboDetailResponse['status']>('draft');
  const [draftRevision, setDraftRevision] = React.useState(1);
  const [publishedVersion, setPublishedVersion] = React.useState(0);
  const [hasUnpublishedChanges, setHasUnpublishedChanges] = React.useState(true);
  const [name, setName] = React.useState('');
  const [categoryId, setCategoryId] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [pricingMode, setPricingMode] = React.useState<ComboPricingMode>('fixed_plus_surcharges');
  const [basePriceReais, setBasePriceReais] = React.useState('0,00');
  const [discountInput, setDiscountInput] = React.useState('0');
  const [groups, setGroups] = React.useState<GroupDraft[]>([
    { key: newKey(), name: 'Principais', kind: 'choice', minQuantity: 1, maxQuantity: 1, items: [] },
  ]);
  const [schedule, setSchedule] = React.useState<ScheduleDraft>(() => fromApiSchedule(null));
  const [storeAvailable, setStoreAvailable] = React.useState(true);
  const [storePriceOverride, setStorePriceOverride] = React.useState('');
  const [imageUrl, setImageUrl] = React.useState<string | null>(null);
  const [imageFile, setImageFile] = React.useState<File | null>(null);

  const loadVariantsForProducts = React.useCallback(async (productIds: string[]) => {
    const missing = [...new Set(productIds)].filter((pid) => pid && !variantsCache[pid]);
    if (!missing.length) return;
    const entries = await Promise.all(
      missing.map(async (pid) => {
        try {
          const res = await apiClient<{ items: VariantOption[] }>(`/catalog/products/${pid}/variants?limit=100`);
          return [pid, res.items ?? []] as const;
        } catch {
          return [pid, [] as VariantOption[]] as const;
        }
      }),
    );
    setVariantsCache((prev) => {
      const next = { ...prev };
      for (const [pid, list] of entries) next[pid] = list;
      return next;
    });
  }, [variantsCache]);

  const hydrateFromServer = React.useCallback(async (targetId?: string) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const [catsRes, prodsRes, labelsRes] = await Promise.all([
        apiClient<{ items: CategoryOption[] }>('/catalog/categories?limit=100'),
        apiClient<{ items: ProductOption[] }>('/catalog/products?limit=100'),
        apiClient<{ items: LabelOption[] }>('/catalog/labels?activeOnly=true'),
      ]);
      if (seq !== loadSeqRef.current) return;
      setCategories(catsRes.items ?? []);
      setSimpleProducts(prodsRes.items ?? []);
      setLabels(labelsRes.items ?? []);

      if (targetId) {
        const [detail, prodLabels, imgRes] = await Promise.all([
          apiClient<ComboDetailResponse>(`/catalog/combos/${targetId}`),
          apiClient<{ items: { id: string }[] }>(`/catalog/labels/products/${targetId}`),
          apiClient<{ url: string | null }>(`/catalog/products/${targetId}/image`),
        ]);
        if (seq !== loadSeqRef.current) return;
        setComboId(detail.productId);
        setStatus(detail.status);
        setDraftRevision(detail.draftRevision);
        setPublishedVersion(detail.publishedVersion);
        setHasUnpublishedChanges(detail.hasUnpublishedChanges);
        setName(detail.name);
        setCategoryId(detail.categoryId);
        setDescription(detail.description ?? '');
        setPricingMode(detail.pricingMode);
        setBasePriceReais(centsToInput(detail.basePriceCents));
        setDiscountInput(
          detail.pricingMode === 'sum_discount_percent'
            ? String(detail.discountValue)
            : detail.pricingMode === 'sum_discount_fixed'
              ? centsToInput(detail.discountValue)
              : '0',
        );
        setSchedule(fromApiSchedule(detail.schedule));
        setStoreAvailable(detail.store.available);
        setStorePriceOverride(detail.store.priceOverrideCents == null ? '' : centsToInput(detail.store.priceOverrideCents));
        setSelectedLabelIds((prodLabels.items ?? []).map((l) => l.id));
        setImageUrl(imgRes.url ?? null);

        const mappedGroups: GroupDraft[] = detail.groups.map((g) => ({
          key: g.id,
          name: g.name,
          kind: g.kind,
          minQuantity: g.minQuantity,
          maxQuantity: g.maxQuantity,
          items: g.items.map((i) => ({
            key: i.id,
            componentProductId: i.componentProductId,
            componentVariantId: i.componentVariantId,
            quantity: i.quantity,
            surchargeReais: centsToInput(i.surchargeCents),
            maxPicks: i.maxPicks == null ? '' : String(i.maxPicks),
            isDefault: i.isDefault,
            modifiersIncluded: i.modifiersIncluded,
          })),
        }));
        setGroups(
          mappedGroups.length
            ? mappedGroups
            : [{ key: newKey(), name: 'Principais', kind: 'choice', minQuantity: 1, maxQuantity: 1, items: [] }],
        );
        const compPids = detail.groups.flatMap((g) => g.items.map((i) => i.componentProductId));
        void loadVariantsForProducts(compPids);
      } else {
        setComboId(undefined);
        setStatus('draft');
        setDraftRevision(1);
        setPublishedVersion(0);
        setHasUnpublishedChanges(true);
        setName('');
        setCategoryId(catsRes.items?.[0]?.id ?? '');
        setDescription('');
        setPricingMode('fixed_plus_surcharges');
        setBasePriceReais('0,00');
        setDiscountInput('0');
        setGroups([{ key: newKey(), name: 'Principais', kind: 'choice', minQuantity: 1, maxQuantity: 1, items: [] }]);
        setSchedule(fromApiSchedule(null));
        setStoreAvailable(true);
        setStorePriceOverride('');
        setSelectedLabelIds([]);
        setImageUrl(null);
      }
      setImageFile(null);
      setDirty(false);
    } catch (err) {
      if (seq === loadSeqRef.current) setError(err instanceof Error ? err.message : 'Falha ao carregar combo.');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [loadVariantsForProducts]);

  React.useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      const ep = guardRef.current.switchContext('tenant', storeId);
      setOpeningStoreId(storeId);
      setOpeningEpoch(ep);
      setTab('general');
      setNotice('');
      setError('');
      void hydrateFromServer(initialProductId);
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      guardRef.current.switchContext('', '');
      setDirty(false);
    } else if (open && openingStoreId !== storeId) {
      guardRef.current.switchContext('tenant', storeId);
    }
  }, [open, initialProductId, storeId, openingStoreId, hydrateFromServer]);

  const storeMismatch = open && !guardRef.current.isContextActive(openingEpoch, `tenant:${openingStoreId}`);

  const canClose = () => {
    if (saving) return false;
    if (dirty && !window.confirm('Descartar as alterações não salvas deste combo?')) return false;
    return true;
  };

  const requestClose = () => {
    if (canClose()) onOpenChange(false);
  };

  function parseCentsField(raw: string, label: string): number {
    const res = parseBrlReaisToCents(raw);
    if (!res.ok || res.cents == null) throw new Error(`${label}: ${!res.ok ? res.error : 'informe um valor válido.'}`);
    return res.cents;
  }

  function parseDiscountField(): number {
    if (pricingMode === 'fixed' || pricingMode === 'fixed_plus_surcharges') return 0;
    if (pricingMode === 'sum_discount_percent') {
      const pct = Number(discountInput);
      if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
        throw new Error('Desconto percentual deve ser inteiro entre 0 e 100.');
      }
      return pct;
    }
    return parseCentsField(discountInput || '0,00', 'Desconto em reais');
  }

  async function saveGeneralTab() {
    if (saving || inFlightRef.current) return;
    if (storeMismatch) {
      setError('A unidade ativa mudou. Feche este modal e abra novamente.');
      return;
    }
    const op = guardRef.current.beginOperation('tenant', openingStoreId);
    inFlightRef.current = true;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const basePriceCents = parseCentsField(basePriceReais, 'Preço base');
      const discountValue = parseDiscountField();
      if (!comboId) {
        const created = await apiClient<{ productId: string }>('/catalog/combos', {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            categoryId,
            description: description.trim() || null,
            basePriceCents,
            pricingMode,
            discountValue,
          }),
        });
        setComboId(created.productId);
        setNotice('Rascunho do combo criado. Continue configurando grupos e publicação.');
        setDirty(false);
        await hydrateFromServer(created.productId);
        await onSaved();
        return;
      }

      await Promise.all([
        apiClient(`/catalog/combos/${comboId}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: name.trim(),
            categoryId,
            description: description.trim() || null,
          }),
        }),
        apiClient(`/catalog/combos/${comboId}/base-price`, {
          method: 'PUT',
          body: JSON.stringify({ basePriceCents }),
        }),
        apiClient(`/catalog/labels/products/${comboId}`, {
          method: 'PUT',
          body: JSON.stringify({ labelIds: selectedLabelIds }),
        }),
      ]);

      if (imageFile) {
        const fd = new FormData();
        fd.append('image', imageFile);
        await apiClient(`/catalog/combos/${comboId}/image`, { method: 'POST', body: fd });
        if (!guardRef.current.isOperationActive(op)) return;
        setImageFile(null);
      }

      if (!guardRef.current.isOperationActive(op)) return;
      setNotice('Dados gerais do combo salvos.');
      setDirty(false);
      await hydrateFromServer(comboId);
      await onSaved();
    } catch (err) {
      if (guardRef.current.isOperationActive(op)) {
        setError(err instanceof Error ? err.message : 'Falha ao salvar dados gerais.');
      }
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  }

  async function saveDefinitionTab() {
    if (!comboId || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const discountValue = parseDiscountField();
      const payload = {
        expectedRevision: draftRevision,
        pricingMode,
        discountValue,
        groups: groups.map((g) => ({
          name: g.name.trim(),
          kind: g.kind,
          minQuantity: Number(g.minQuantity),
          maxQuantity: Number(g.maxQuantity),
          items: g.items.map((it) => ({
            componentProductId: it.componentProductId,
            componentVariantId: it.componentVariantId,
            quantity: g.kind === 'choice' ? 1 : Number(it.quantity),
            surchargeCents: pricingMode === 'fixed' ? 0 : parseCentsField(it.surchargeReais || '0,00', 'Acréscimo'),
            maxPicks: it.maxPicks.trim() ? Number(it.maxPicks) : null,
            isDefault: Boolean(it.isDefault),
            modifiersIncluded: Boolean(it.modifiersIncluded),
          })),
        })),
      };
      await apiClient(`/catalog/combos/${comboId}/definition`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setNotice('Composição salva no rascunho. Publique na aba “Publicação” para refletir nas vendas.');
      setDirty(false);
      await hydrateFromServer(comboId);
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar composição do combo.');
    } finally {
      setSaving(false);
    }
  }

  async function saveScheduleAndStoreTab() {
    if (!comboId || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const apiSched = toApiSchedule(schedule);
      const overrideCents = storePriceOverride.trim()
        ? parseCentsField(storePriceOverride, 'Preço da unidade')
        : null;
      await Promise.all([
        apiClient(`/catalog/combos/${comboId}/schedule`, {
          method: 'PUT',
          body: JSON.stringify(apiSched),
        }),
        canStoreOnly
          ? apiClient(`/catalog/combos/${comboId}/store`, {
              method: 'PUT',
              body: JSON.stringify({ available: storeAvailable, priceOverrideCents: overrideCents }),
            })
          : Promise.resolve(),
      ]);
      setNotice('Agendamento e configuração da unidade aplicados imediatamente.');
      setDirty(false);
      await hydrateFromServer(comboId);
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar agendamento ou disponibilidade.');
    } finally {
      setSaving(false);
    }
  }

  async function publishNow() {
    if (!comboId || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await apiClient(`/catalog/combos/${comboId}/publish`, {
        method: 'POST',
        body: JSON.stringify({ expectedRevision: draftRevision }),
      });
      setNotice('Combo publicado! Uma nova versão imutável está ativa para vendas.');
      await hydrateFromServer(comboId);
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao publicar combo.');
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(nextStatus: 'published' | 'paused' | 'archived') {
    if (!comboId || saving) return;
    if (nextStatus === 'archived' && !window.confirm('Arquivar este combo? Pedidos históricos serão preservados.')) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await apiClient(`/catalog/combos/${comboId}/status`, {
        method: 'PUT',
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice('Status do combo atualizado.');
      await hydrateFromServer(comboId);
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao alterar status.');
    } finally {
      setSaving(false);
    }
  }

  function addGroup() {
    setDirty(true);
    setGroups((prev) => [
      ...prev,
      { key: newKey(), name: `Grupo ${prev.length + 1}`, kind: 'choice', minQuantity: 1, maxQuantity: 1, items: [] },
    ]);
  }

  function moveGroup(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= groups.length) return;
    setDirty(true);
    setGroups((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      if (moved) copy.splice(target, 0, moved);
      return copy;
    });
  }

  function addItemToGroup(gIdx: number) {
    const firstProd = simpleProducts[0]?.id ?? '';
    setDirty(true);
    setGroups((prev) =>
      prev.map((g, idx) =>
        idx === gIdx
          ? {
              ...g,
              items: [
                ...g.items,
                {
                  key: newKey(),
                  componentProductId: firstProd,
                  componentVariantId: variantsCache[firstProd]?.[0]?.id ?? '',
                  quantity: 1,
                  surchargeReais: '0,00',
                  maxPicks: '',
                  isDefault: false,
                  modifiersIncluded: false,
                },
              ],
            }
          : g,
      ),
    );
    if (firstProd) void loadVariantsForProducts([firstProd]);
  }

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      title={comboId ? `Combo: ${name || 'Configurar'}` : 'Novo combo comercial'}
      description={`Unidade ativa: ${storeName} · Revisão ${draftRevision} · Versão publicada ${publishedVersion > 0 ? `v${publishedVersion}` : 'ainda não publicado'}`}
      maxWidth="5xl"
      isLoading={saving}
      disableDirtyGuard
      onBeforeClose={canClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="outline" onClick={requestClose} disabled={saving}>
            Fechar
          </Button>
          {tab === 'general' && (
            <Button type="button" isLoading={saving} disabled={saving || storeMismatch} onClick={() => void saveGeneralTab()}>
              <Save className="mr-1.5 h-4 w-4" />
              {comboId ? 'Salvar dados gerais' : 'Criar rascunho'}
            </Button>
          )}
          {tab === 'groups' && comboId && (
            <Button type="button" isLoading={saving} disabled={saving || storeMismatch} onClick={() => void saveDefinitionTab()}>
              <Save className="mr-1.5 h-4 w-4" />
              Salvar composição (rascunho)
            </Button>
          )}
          {tab === 'schedule' && comboId && (
            <Button type="button" isLoading={saving} disabled={saving || storeMismatch} onClick={() => void saveScheduleAndStoreTab()}>
              <Save className="mr-1.5 h-4 w-4" />
              Aplicar agendamento e unidade
            </Button>
          )}
        </div>
      }
    >
      {/* Tabs */}
      <div className="-mx-4 -mt-4 mb-2 flex flex-wrap gap-1 border-b border-border bg-muted/30 px-4 py-2 sm:-mx-6 sm:px-6">
        {(
          [
            ['general', '1. Dados & Preço'],
            ['groups', '2. Grupos & Componentes'],
            ['schedule', '3. Agendamento & Loja'],
            ['publish', '4. Publicação'],
          ] as const
        ).map(([id, label]) => {
          const disabledTab = id !== 'general' && !comboId;
          return (
            <button
              key={id}
              type="button"
              disabled={disabledTab}
              onClick={() => setTab(id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                tab === id
                  ? 'bg-primary text-primary-foreground'
                  : disabledTab
                    ? 'cursor-not-allowed text-muted-foreground/50'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      <div className="space-y-4">
              {storeMismatch && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                  A unidade ativa mudou. Feche este modal e abra novamente na loja desejada.
                </div>
              )}
              {error && (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                  <span>{error}</span>
                  {comboId && (
                    <Button type="button" size="sm" variant="outline" onClick={() => void hydrateFromServer(comboId)}>
                      <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Recarregar do servidor
                    </Button>
                  )}
                </div>
              )}
              {notice && (
                <p role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-300">
                  {notice}
                </p>
              )}

              {loading ? (
                <p className="py-10 text-center text-sm text-muted-foreground">Carregando dados do combo...</p>
              ) : (
                <>
                  {tab === 'general' && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <Label htmlFor="combo-name" required>Nome do combo</Label>
                          <Input
                            id="combo-name"
                            value={name}
                            onChange={(e) => { setDirty(true); setName(e.target.value); }}
                            placeholder="Ex.: Combo Casal Smash"
                            required
                          />
                        </div>
                        <div>
                          <Label htmlFor="combo-category" required>Categoria</Label>
                          <select
                            id="combo-category"
                            className={selectClass}
                            value={categoryId}
                            onChange={(e) => { setDirty(true); setCategoryId(e.target.value); }}
                          >
                            <option value="">Selecione uma categoria</option>
                            {categories.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}{!c.active ? ' (inativa)' : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div>
                        <Label htmlFor="combo-desc">Descrição comercial</Label>
                        <Input
                          id="combo-desc"
                          value={description}
                          onChange={(e) => { setDirty(true); setDescription(e.target.value); }}
                          placeholder="Descreva os itens incluídos e diferenciais do combo"
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                        <div>
                          <Label htmlFor="combo-pricing-mode" required>Modalidade de preço</Label>
                          <select
                            id="combo-pricing-mode"
                            className={selectClass}
                            value={pricingMode}
                            onChange={(e) => { setDirty(true); setPricingMode(e.target.value as ComboPricingMode); }}
                          >
                            <option value="fixed">Preço fixo (sem acréscimos)</option>
                            <option value="fixed_plus_surcharges">Preço base + acréscimos das escolhas</option>
                            <option value="sum_discount_fixed">Soma dos itens − desconto fixo (R$)</option>
                            <option value="sum_discount_percent">Soma dos itens − desconto (%)</option>
                          </select>
                        </div>
                        <div>
                          <Label htmlFor="combo-base-price" required>Preço base (R$)</Label>
                          <Input
                            id="combo-base-price"
                            inputMode="decimal"
                            value={basePriceReais}
                            onChange={(e) => { setDirty(true); setBasePriceReais(e.target.value); }}
                          />
                        </div>
                        {(pricingMode === 'sum_discount_fixed' || pricingMode === 'sum_discount_percent') && (
                          <div>
                            <Label htmlFor="combo-discount">
                              {pricingMode === 'sum_discount_percent' ? 'Desconto (%)' : 'Desconto fixo (R$)'}
                            </Label>
                            <Input
                              id="combo-discount"
                              inputMode="decimal"
                              value={discountInput}
                              onChange={(e) => { setDirty(true); setDiscountInput(e.target.value); }}
                            />
                          </div>
                        )}
                      </div>

                      {comboId && (
                        <div className="grid grid-cols-1 gap-4 rounded-xl border border-border p-4 sm:grid-cols-2">
                          <div className="space-y-2">
                            <Label htmlFor="combo-image">Imagem do combo (PNG, JPEG ou WebP)</Label>
                            {imageUrl && (
                              <img src={imageUrl} alt={name} className="h-28 w-28 rounded-lg border border-border object-cover" />
                            )}
                            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted">
                              <Upload className="h-3.5 w-3.5" />
                              <span>{imageFile ? imageFile.name : 'Selecionar nova imagem'}</span>
                              <input
                                id="combo-image"
                                type="file"
                                className="sr-only"
                                accept="image/png,image/jpeg,image/webp"
                                onChange={(e) => {
                                  setDirty(true);
                                  setImageFile(e.target.files?.[0] ?? null);
                                }}
                              />
                            </label>
                          </div>

                          <div className="space-y-2">
                            <span className="block text-sm font-medium">Etiquetas comerciais</span>
                            {labels.length === 0 ? (
                              <p className="text-xs text-muted-foreground">Crie etiquetas em Cardápio → Vitrines e destaques.</p>
                            ) : (
                              <div className="flex flex-wrap gap-2">
                                {labels.map((lbl) => {
                                  const checked = selectedLabelIds.includes(lbl.id);
                                  return (
                                    <button
                                      key={lbl.id}
                                      type="button"
                                      onClick={() => {
                                        setDirty(true);
                                        setSelectedLabelIds((prev) =>
                                          checked ? prev.filter((id) => id !== lbl.id) : [...prev, lbl.id].slice(0, 5),
                                        );
                                      }}
                                      className={`rounded-full border px-3 py-1 text-xs font-medium ${
                                        checked
                                          ? 'border-primary bg-primary text-primary-foreground'
                                          : 'border-border bg-background text-foreground hover:bg-muted'
                                      }`}
                                    >
                                      {lbl.name}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {tab === 'groups' && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-muted-foreground">
                          Monte grupos fixos (componentes incluídos) ou de escolha do cliente. Combos não podem conter outros combos.
                        </p>
                        <Button type="button" size="sm" variant="outline" onClick={addGroup}>
                          <Plus className="mr-1.5 h-3.5 w-3.5" /> Adicionar grupo
                        </Button>
                      </div>

                      {groups.map((group, gIdx) => (
                        <div key={group.key} className="space-y-3 rounded-xl border border-border bg-muted/15 p-4">
                          <div className="flex flex-wrap items-end gap-2">
                            <div className="min-w-40 flex-1">
                              <Label htmlFor={`g-name-${group.key}`}>Nome do grupo</Label>
                              <Input
                                id={`g-name-${group.key}`}
                                value={group.name}
                                onChange={(e) => {
                                  setDirty(true);
                                  setGroups((prev) => prev.map((g, i) => (i === gIdx ? { ...g, name: e.target.value } : g)));
                                }}
                              />
                            </div>
                            <div className="w-32">
                              <Label htmlFor={`g-kind-${group.key}`}>Tipo</Label>
                              <select
                                id={`g-kind-${group.key}`}
                                className={selectClass}
                                value={group.kind}
                                onChange={(e) => {
                                  setDirty(true);
                                  const kind = e.target.value as 'fixed' | 'choice';
                                  setGroups((prev) =>
                                    prev.map((g, i) =>
                                      i === gIdx
                                        ? { ...g, kind, items: kind === 'choice' ? g.items.map((it) => ({ ...it, quantity: 1 })) : g.items }
                                        : g,
                                    ),
                                  );
                                }}
                              >
                                <option value="choice">Escolha</option>
                                <option value="fixed">Fixo</option>
                              </select>
                            </div>
                            <div className="w-20">
                              <Label htmlFor={`g-min-${group.key}`}>Mín</Label>
                              <Input
                                id={`g-min-${group.key}`}
                                type="number"
                                min={0}
                                max={30}
                                value={group.minQuantity}
                                onChange={(e) => {
                                  setDirty(true);
                                  const val = Number(e.target.value);
                                  setGroups((prev) => prev.map((g, i) => (i === gIdx ? { ...g, minQuantity: val } : g)));
                                }}
                              />
                            </div>
                            <div className="w-20">
                              <Label htmlFor={`g-max-${group.key}`}>Máx</Label>
                              <Input
                                id={`g-max-${group.key}`}
                                type="number"
                                min={1}
                                max={30}
                                value={group.maxQuantity}
                                onChange={(e) => {
                                  setDirty(true);
                                  const val = Number(e.target.value);
                                  setGroups((prev) => prev.map((g, i) => (i === gIdx ? { ...g, maxQuantity: val } : g)));
                                }}
                              />
                            </div>
                            <div className="flex gap-1">
                              <Button type="button" size="sm" variant="ghost" disabled={gIdx === 0} onClick={() => moveGroup(gIdx, -1)} aria-label="Mover grupo para cima">
                                <ArrowUp className="h-4 w-4" />
                              </Button>
                              <Button type="button" size="sm" variant="ghost" disabled={gIdx === groups.length - 1} onClick={() => moveGroup(gIdx, 1)} aria-label="Mover grupo para baixo">
                                <ArrowDown className="h-4 w-4" />
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={groups.length <= 1}
                                onClick={() => {
                                  setDirty(true);
                                  setGroups((prev) => prev.filter((_, i) => i !== gIdx));
                                }}
                                aria-label="Remover grupo"
                              >
                                <Trash2 className="h-4 w-4 text-destructive" />
                              </Button>
                            </div>
                          </div>

                          <div className="space-y-2">
                            {group.items.map((item, iIdx) => {
                              const vars = variantsCache[item.componentProductId] ?? [];
                              return (
                                <div key={item.key} className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-card p-3 sm:grid-cols-12 sm:items-end">
                                  <div className="sm:col-span-3">
                                    <Label>Produto</Label>
                                    <select
                                      className={selectClass}
                                      value={item.componentProductId}
                                      onChange={(e) => {
                                        const pid = e.target.value;
                                        setDirty(true);
                                        void loadVariantsForProducts([pid]);
                                        setGroups((prev) =>
                                          prev.map((g, gi) =>
                                            gi === gIdx
                                              ? {
                                                  ...g,
                                                  items: g.items.map((it, ii) =>
                                                    ii === iIdx
                                                      ? {
                                                          ...it,
                                                          componentProductId: pid,
                                                          componentVariantId: variantsCache[pid]?.[0]?.id ?? '',
                                                        }
                                                      : it,
                                                  ),
                                                }
                                              : g,
                                          ),
                                        );
                                      }}
                                    >
                                      <option value="">Selecione</option>
                                      {simpleProducts.map((p) => (
                                        <option key={p.id} value={p.id}>{p.name}</option>
                                      ))}
                                    </select>
                                  </div>
                                  <div className="sm:col-span-3">
                                    <Label>Variante</Label>
                                    <select
                                      className={selectClass}
                                      value={item.componentVariantId}
                                      onChange={(e) => {
                                        const vid = e.target.value;
                                        setDirty(true);
                                        setGroups((prev) =>
                                          prev.map((g, gi) =>
                                            gi === gIdx
                                              ? {
                                                  ...g,
                                                  items: g.items.map((it, ii) =>
                                                    ii === iIdx ? { ...it, componentVariantId: vid } : it,
                                                  ),
                                                }
                                              : g,
                                          ),
                                        );
                                      }}
                                    >
                                      <option value="">Selecione</option>
                                      {vars.map((v) => (
                                        <option key={v.id} value={v.id}>
                                          {v.name} ({formatCurrencyCentsBRL(v.price_cents)})
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div className="sm:col-span-2">
                                    <Label>{group.kind === 'fixed' ? 'Qtd' : 'Máx rep.'}</Label>
                                    {group.kind === 'fixed' ? (
                                      <Input
                                        type="number"
                                        min={1}
                                        max={30}
                                        value={item.quantity}
                                        onChange={(e) => {
                                          const q = Number(e.target.value);
                                          setDirty(true);
                                          setGroups((prev) =>
                                            prev.map((g, gi) =>
                                              gi === gIdx
                                                ? { ...g, items: g.items.map((it, ii) => (ii === iIdx ? { ...it, quantity: q } : it)) }
                                                : g,
                                            ),
                                          );
                                        }}
                                      />
                                    ) : (
                                      <Input
                                        type="number"
                                        min={1}
                                        max={30}
                                        placeholder="Livre"
                                        value={item.maxPicks}
                                        onChange={(e) => {
                                          const mp = e.target.value;
                                          setDirty(true);
                                          setGroups((prev) =>
                                            prev.map((g, gi) =>
                                              gi === gIdx
                                                ? { ...g, items: g.items.map((it, ii) => (ii === iIdx ? { ...it, maxPicks: mp } : it)) }
                                                : g,
                                            ),
                                          );
                                        }}
                                      />
                                    )}
                                  </div>
                                  <div className="sm:col-span-2">
                                    <Label>Acréscimo (R$)</Label>
                                    <Input
                                      inputMode="decimal"
                                      disabled={pricingMode === 'fixed'}
                                      value={pricingMode === 'fixed' ? '0,00' : item.surchargeReais}
                                      onChange={(e) => {
                                        const sur = e.target.value;
                                        setDirty(true);
                                        setGroups((prev) =>
                                          prev.map((g, gi) =>
                                            gi === gIdx
                                              ? { ...g, items: g.items.map((it, ii) => (ii === iIdx ? { ...it, surchargeReais: sur } : it)) }
                                              : g,
                                          ),
                                        );
                                      }}
                                    />
                                  </div>
                                  <div className="flex items-center justify-between gap-2 sm:col-span-2">
                                    <label className="flex items-center gap-1.5 text-xs" title="Complementos do componente cobertos pelo preço do combo">
                                      <input
                                        type="checkbox"
                                        checked={item.modifiersIncluded}
                                        onChange={(e) => {
                                          const checked = e.target.checked;
                                          setDirty(true);
                                          setGroups((prev) =>
                                            prev.map((g, gi) =>
                                              gi === gIdx
                                                ? { ...g, items: g.items.map((it, ii) => (ii === iIdx ? { ...it, modifiersIncluded: checked } : it)) }
                                                : g,
                                            ),
                                          );
                                        }}
                                      />
                                      <span>Compl. inclusos</span>
                                    </label>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setDirty(true);
                                        setGroups((prev) =>
                                          prev.map((g, gi) =>
                                            gi === gIdx ? { ...g, items: g.items.filter((_, ii) => ii !== iIdx) } : g,
                                          ),
                                        );
                                      }}
                                      className="p-1 text-destructive hover:opacity-80"
                                      aria-label="Remover componente"
                                    >
                                      <Trash2 className="h-4 w-4" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                            <Button type="button" size="sm" variant="outline" onClick={() => addItemToGroup(gIdx)}>
                              <Plus className="mr-1.5 h-3.5 w-3.5" /> Adicionar componente ao grupo
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {tab === 'schedule' && (
                    <div className="space-y-4">
                      <CommercialScheduleFields
                        idPrefix="combo-sched"
                        value={schedule}
                        onChange={(next) => {
                          setDirty(true);
                          setSchedule(next);
                        }}
                      />

                      <div className="space-y-3 rounded-xl border border-border p-4">
                        <p className="text-sm font-semibold">Disponibilidade e preço na unidade ({storeName})</p>
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            disabled={!canStoreOnly}
                            checked={storeAvailable}
                            onChange={(e) => {
                              setDirty(true);
                              setStoreAvailable(e.target.checked);
                            }}
                          />
                          <span>Combo disponível para venda nesta unidade</span>
                        </label>
                        <div>
                          <Label htmlFor="combo-store-override">Preço específico desta unidade em reais (opcional)</Label>
                          <Input
                            id="combo-store-override"
                            inputMode="decimal"
                            disabled={!canStoreOnly}
                            value={storePriceOverride}
                            placeholder={`Padrão global: R$ ${basePriceReais}`}
                            onChange={(e) => {
                              setDirty(true);
                              setStorePriceOverride(e.target.value);
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {tab === 'publish' && (
                    <div className="space-y-4">
                      <div className="rounded-xl border border-border bg-muted/20 p-4 text-sm space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold">Situação comercial</span>
                          <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
                            {status}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Alterações em grupos, limites, modalidade de preço, desconto, acréscimos ou inclusão de complementos geram nova versão publicada. Preço base, pausa, agendamento e disponibilidade da unidade têm efeito imediato.
                        </p>
                        {hasUnpublishedChanges && (
                          <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-700 dark:text-amber-300">
                            Há alterações de rascunho ainda não publicadas (revisão {draftRevision}). Publique para aplicar ao cardápio.
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <Button type="button" onClick={() => void publishNow()} disabled={saving || dirty || status === 'archived'}>
                          Publicar nova versão
                        </Button>
                        {publishedVersion > 0 && status === 'paused' && (
                          <Button type="button" variant="outline" onClick={() => void changeStatus('published')} disabled={saving}>
                            Reativar combo
                          </Button>
                        )}
                        {status === 'published' && (
                          <Button type="button" variant="outline" onClick={() => void changeStatus('paused')} disabled={saving}>
                            Pausar vendas
                          </Button>
                        )}
                        {status !== 'archived' && (
                          <Button type="button" variant="destructive" onClick={() => void changeStatus('archived')} disabled={saving}>
                            Arquivar combo
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </>
          )}
      </div>
    </ModalForm>
  );
}

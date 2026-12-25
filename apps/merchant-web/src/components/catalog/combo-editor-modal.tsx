'use client';

import * as React from 'react';
import { ArrowDown, ArrowUp, Plus, RefreshCw, Trash2, Upload } from 'lucide-react';
import type { ComboPricingMode } from '@saas/contracts';
import { comboDefinitionInputSchema } from '@saas/contracts';
import { BrandingContextGuard, formatCurrencyCentsBRL, parseBrlReaisToCents } from '@saas/utils';
import { Button, Input, Label, ModalForm } from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { ProductCombobox } from './product-combobox';
import { apiClient } from '@/lib/api-client';
import {
  CommercialScheduleFields,
  fromApiSchedule,
  toApiSchedule,
  type ScheduleDraft,
} from './commercial-schedule-fields';

type ComboTab = 'general' | 'groups' | 'price' | 'publish';
type CategoryOption = { id: string; name: string; active: boolean };
type ProductOption = { id: string; name: string; status: string };
type VariantOption = { id: string; name: string; price_cents: number; active: boolean };
type LabelOption = { id: string; name: string; tone: string };

interface PizzaSizeMeta {
  id: string;
  variantId: string;
  name: string;
  slices?: number | null;
  divisions: number[];
  flavors: Array<{ flavorId: string; priceCents: number }>;
}

interface PizzaDetailCache {
  productId: string;
  sizes: PizzaSizeMeta[];
  flavorNames: Record<string, string>;
}

interface GroupItemDraft {
  key: string;
  componentProductId: string;
  componentVariantId: string;
  componentKind: 'simple' | 'pizza';
  pizzaSizeId: string | null;
  pizzaMaxParts: string;
  pizzaAllowedFlavorIds: string[];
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
      componentKind?: 'simple' | 'pizza';
      pizzaSizeId?: string | null;
      pizzaMaxParts?: number | null;
      pizzaAllowedFlavorIds?: string[] | null;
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
  initialCategoryId,
  canStoreOnly,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  storeName: string;
  productId?: string;
  initialCategoryId?: string;
  canStoreOnly: boolean;
  onSaved: (message?: string) => void | Promise<void>;
}) {
  const { tenantId } = useMerchantAdmin();
  const [singleStore, setSingleStore] = React.useState(false);
  const [preview, setPreview] = React.useState<{ minPriceCents: number; referenceCents: number; savingsCents: number; priceFrom?: boolean; minSurchargesCents?: number; minModifiersCents?: number } | null>(null);
  const createRequestRef = React.useRef(newKey());
  const persistedIdRef = React.useRef(initialProductId);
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
  const [pizzaCache, setPizzaCache] = React.useState<Record<string, PizzaDetailCache>>({});
  const [salesModeByProduct, setSalesModeByProduct] = React.useState<Record<string, 'single' | 'options'>>({});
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
  const [basePriceReais, setBasePriceReais] = React.useState('');
  const [discountInput, setDiscountInput] = React.useState('');
  const [groups, setGroups] = React.useState<GroupDraft[]>([
    { key: newKey(), name: 'Principais', kind: 'choice', minQuantity: 1, maxQuantity: 1, items: [] },
  ]);
  const [schedule, setSchedule] = React.useState<ScheduleDraft>(() => fromApiSchedule(null));
  const [storeAvailable, setStoreAvailable] = React.useState(true);
  const [storePriceOverride, setStorePriceOverride] = React.useState('');
  const [imageUrl, setImageUrl] = React.useState<string | null>(null);
  const [imageFile, setImageFile] = React.useState<File | null>(null);
  const [localImageUrl, setLocalImageUrl] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!imageFile) { setLocalImageUrl(null); return; }
    const url = URL.createObjectURL(imageFile); setLocalImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  const loadPizzaMeta = React.useCallback(async (productIds: string[]) => {
    const missing = [...new Set(productIds)].filter((pid) => pid && !pizzaCache[pid]);
    if (!missing.length) return;
    let flavorNames: Record<string, string> = {};
    try {
      const flRes = await apiClient<{ items: Array<{ id: string; name: string }> }>('/catalog/pizzas/flavors?limit=200');
      flavorNames = Object.fromEntries((flRes.items ?? []).map((f) => [f.id, f.name]));
    } catch {
      // ignore
    }
    const entries = await Promise.all(
      missing.map(async (pid) => {
        try {
          const res = await apiClient<{
            draft?: { sizes?: PizzaSizeMeta[] };
            publishedSnapshot?: { sizes?: PizzaSizeMeta[] };
          }>(`/catalog/pizzas/${pid}`);
          const sizes: PizzaSizeMeta[] = res.publishedSnapshot?.sizes ?? res.draft?.sizes ?? [];
          return [pid, { productId: pid, sizes, flavorNames } as PizzaDetailCache] as const;
        } catch {
          return [pid, { productId: pid, sizes: [] as PizzaSizeMeta[], flavorNames } as PizzaDetailCache] as const;
        }
      }),
    );
    setPizzaCache((prev) => {
      const next = { ...prev };
      for (const [pid, meta] of entries) next[pid] = meta;
      return next;
    });
    const firstSizeByProd = new Map(
      entries
        .filter(([, meta]) => meta.sizes.length > 0)
        .map(([pid, meta]) => [pid, meta.sizes[0]!] as const),
    );
    if (firstSizeByProd.size > 0) {
      setGroups((prev) =>
        prev.map((g) => ({
          ...g,
          items: g.items.map((it) => {
            if (it.componentKind !== 'pizza' || it.pizzaSizeId) return it;
            const first = firstSizeByProd.get(it.componentProductId);
            return first
              ? { ...it, pizzaSizeId: first.id, componentVariantId: first.variantId }
              : it;
          }),
        })),
      );
    }
  }, [pizzaCache]);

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
    const firstByProd = new Map(entries.filter(([, list]) => list.length > 0).map(([pid, list]) => [pid, list[0]!.id]));
    if (firstByProd.size > 0) {
      setGroups((prev) =>
        prev.map((g) => ({
          ...g,
          items: g.items.map((it) =>
            !it.componentVariantId && firstByProd.has(it.componentProductId)
              ? { ...it, componentVariantId: firstByProd.get(it.componentProductId)! }
              : it,
          ),
        })),
      );
    }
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
      const creation = await apiClient<{ singleStore: boolean }>('/catalog/creation-context');
      if (seq !== loadSeqRef.current) return;
      setSingleStore(creation.singleStore);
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
            componentKind: i.componentKind ?? 'simple',
            pizzaSizeId: i.pizzaSizeId ?? null,
            pizzaMaxParts: i.pizzaMaxParts == null ? '' : String(i.pizzaMaxParts),
            pizzaAllowedFlavorIds: i.pizzaAllowedFlavorIds ?? [],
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
        const simpleCompPids = detail.groups.flatMap((g) =>
          g.items.filter((i) => (i.componentKind ?? 'simple') === 'simple').map((i) => i.componentProductId),
        );
        const pizzaCompPids = detail.groups.flatMap((g) =>
          g.items.filter((i) => i.componentKind === 'pizza').map((i) => i.componentProductId),
        );
        if (simpleCompPids.length) void loadVariantsForProducts(simpleCompPids);
        if (pizzaCompPids.length) void loadPizzaMeta(pizzaCompPids);
      } else {
        setComboId(undefined);
        setStatus('draft');
        setDraftRevision(1);
        setPublishedVersion(0);
        setHasUnpublishedChanges(true);
        setName('');
        const preferredCat =
          initialCategoryId && (catsRes.items ?? []).some((c) => c.id === initialCategoryId)
            ? initialCategoryId
            : (catsRes.items?.[0]?.id ?? '');
        setCategoryId(preferredCat);
        setDescription('');
        setPricingMode('fixed_plus_surcharges');
        setBasePriceReais('');
        setDiscountInput('');
        setGroups([{ key: newKey(), name: 'Principais', kind: 'choice', minQuantity: 1, maxQuantity: 1, items: [] }]);
        setSchedule(fromApiSchedule(null));
        setStoreAvailable(creation.singleStore);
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
  }, [loadVariantsForProducts, initialCategoryId]);

  React.useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      const ep = guardRef.current.switchContext(tenantId, storeId);
      createRequestRef.current = newKey();
      persistedIdRef.current = initialProductId;
      setOpeningStoreId(storeId);
      setOpeningEpoch(ep);
      setTab('general');
      setPreview(null);
      setNotice('');
      setError('');
      void hydrateFromServer(initialProductId);
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      guardRef.current.switchContext('', '');
      setDirty(false);
    } else if (open && openingStoreId !== storeId) {
      guardRef.current.switchContext(tenantId, storeId);
    }
  }, [open, initialProductId, tenantId, storeId, openingStoreId, hydrateFromServer]);

  const storeMismatch = open && !guardRef.current.isContextActive(openingEpoch, `${tenantId}:${openingStoreId}`);

  React.useEffect(() => {
    if (!open) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty || saving) { event.preventDefault(); event.returnValue = ''; }
    };
    const beforeContext = (event: Event) => {
      if (saving || (dirty && !window.confirm('Descartar as alterações não salvas antes de trocar de unidade ou empresa?'))) event.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('saas:before-context-change', beforeContext);
    return () => { window.removeEventListener('beforeunload', beforeUnload); window.removeEventListener('saas:before-context-change', beforeContext); };
  }, [open, dirty, saving]);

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

  function definitionPayload() {
    return { expectedRevision: draftRevision, pricingMode, discountValue: parseDiscountField(),
      groups: groups.map(g => ({ name: g.name.trim(), kind: g.kind,
        minQuantity: g.kind === 'fixed' ? 0 : Number(g.minQuantity),
        maxQuantity: g.kind === 'fixed' ? 1 : Number(g.maxQuantity),
        items: g.items.map(it => ({
          componentProductId: it.componentProductId,
          componentVariantId: it.componentVariantId,
          componentKind: it.componentKind,
          ...(it.componentKind === 'pizza'
            ? {
                pizzaSizeId: it.pizzaSizeId,
                pizzaMaxParts: it.pizzaMaxParts.trim() ? Number(it.pizzaMaxParts) : null,
                pizzaAllowedFlavorIds: it.pizzaAllowedFlavorIds.length > 0 ? it.pizzaAllowedFlavorIds : null,
              }
            : {}),
          quantity: g.kind === 'choice' ? 1 : Number(it.quantity),
          surchargeCents: pricingMode === 'fixed' ? 0 : parseCentsField(it.surchargeReais || '0,00', 'Acréscimo'),
          maxPicks: it.maxPicks.trim() ? Number(it.maxPicks) : null,
          isDefault: it.isDefault,
          modifiersIncluded: it.modifiersIncluded,
        })) })) };
  }
  async function saveWizard(publish = false, showReview = false) {
    if (inFlightRef.current || storeMismatch) return;
    const op = guardRef.current.beginOperation(tenantId, openingStoreId);
    const active = () => guardRef.current.isOperationActive(op);
    const context = { tenantId, storeId: openingStoreId };
    const request = async <T,>(url: string, method: string, body: unknown): Promise<T> => {
      if (!active()) throw new Error('A empresa ou unidade ativa mudou. Reabra o editor.');
      const result = await apiClient<T>(url, { ...context, method, body: JSON.stringify(body) });
      if (!active()) throw new Error('A empresa ou unidade ativa mudou. Reabra o editor.');
      return result;
    };
    inFlightRef.current = true; setSaving(true); setPreview(null); setError(''); setNotice('');
    try {
      if (name.trim().length < 2 || !categoryId) throw new Error('Informe o nome e a categoria do combo.');
      const validated = comboDefinitionInputSchema.safeParse(definitionPayload());
      if (!validated.success) throw new Error('Adicione um produto em cada conjunto e confira as opções e os limites de escolha.');
      const payload = validated.data;
      const apiSchedule = toApiSchedule(schedule);
      const basePriceCents =
        pricingMode === 'sum_discount_fixed' || pricingMode === 'sum_discount_percent'
          ? 0
          : parseCentsField(basePriceReais, 'Preço do combo');
      let id = persistedIdRef.current;
      if (!id) {
        const created = await request<{ productId: string }>('/catalog/combos', 'POST', {
          requestId: createRequestRef.current, name: name.trim(), categoryId, description: description.trim() || null,
          basePriceCents, pricingMode, discountValue: parseDiscountField() });
        id = created.productId; persistedIdRef.current = id; setComboId(id);
      } else {
        await request(`/catalog/combos/${id}`, 'PUT', { name: name.trim(), categoryId, description: description.trim() || null });
        await request(`/catalog/combos/${id}/base-price`, 'PUT', { basePriceCents });
      }
      const result = await request<{ draftRevision: number }>(`/catalog/combos/${id}/definition`, 'PUT', payload);
      const revision = result.draftRevision;
      setDraftRevision(revision); setHasUnpublishedChanges(true);
      await request(`/catalog/labels/products/${id}`, 'PUT', { labelIds: selectedLabelIds });
      await request(`/catalog/combos/${id}/schedule`, 'PUT', apiSchedule);
      if (canStoreOnly) await request(`/catalog/combos/${id}/store`, 'PUT', {
        available: storeAvailable, priceOverrideCents: storePriceOverride.trim() ? parseCentsField(storePriceOverride, 'Preço na unidade') : null });
      if (imageFile) {
        const body = new FormData(); body.append('image', imageFile);
        await apiClient(`/catalog/combos/${id}/image`, { ...context, method: 'POST', body });
        if (!active()) return;
        const image = await apiClient<{ url: string | null }>(`/catalog/products/${id}/image`, context);
        if (!active()) return;
        setImageUrl(image.url);
        setImageFile(null);
      }
      setDirty(false);
      if (publish) {
        await request(`/catalog/combos/${id}/publish`, 'POST', { expectedRevision: revision });
        if (!active()) return;
        setStatus('published');
        setPublishedVersion((v) => v + 1);
        setHasUnpublishedChanges(false);
        setPreview(null);
        setTab('general');
        setError('');
        setNotice('');
        await onSaved('Combo publicado com sucesso no cardápio!');
        onOpenChange(false);
        return;
      }
      setNotice('Combo salvo para continuar depois.');
      if (showReview) {
        const commercial = await request<NonNullable<typeof preview> | null>(`/catalog/combos/${id}/preview`, 'POST', { expectedRevision: revision });
        setPreview(commercial);
        setTab('publish');
      }
      if (active()) await onSaved();
    } catch (err) { if (active()) setError(err instanceof Error ? err.message : 'Não foi possível salvar o combo.'); }
    finally { inFlightRef.current = false; setSaving(false); }
  }

  async function changeStatus(nextStatus: 'published' | 'paused' | 'archived') {
    if (!comboId || saving || inFlightRef.current || storeMismatch) return;
    if (nextStatus === 'archived' && !window.confirm('Arquivar este combo? Pedidos históricos serão preservados.')) return;
    const op = guardRef.current.beginOperation(tenantId, openingStoreId);
    inFlightRef.current = true;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await apiClient(`/catalog/combos/${comboId}/status`, {
        tenantId, storeId: openingStoreId,
        method: 'PUT',
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!guardRef.current.isOperationActive(op)) return;
      setNotice('Status do combo atualizado.');
      await hydrateFromServer(comboId);
      await onSaved();
    } catch (err) {
      if (guardRef.current.isOperationActive(op)) setError(err instanceof Error ? err.message : 'Falha ao alterar status.');
    } finally {
      inFlightRef.current = false;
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
                  componentKind: 'simple',
                  pizzaSizeId: null,
                  pizzaMaxParts: '',
                  pizzaAllowedFlavorIds: [],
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
      description={`Unidade ativa: ${storeName}`}
      maxWidth="5xl"
      isLoading={saving}
      disableDirtyGuard
      onBeforeClose={canClose}
      footer={
        <div className="flex w-full flex-wrap justify-between gap-2">
          <Button type="button" variant="outline" onClick={() => tab === 'general' ? requestClose() : setTab(tab === 'groups' ? 'general' : tab === 'price' ? 'groups' : 'price')} disabled={saving}>Voltar</Button>
          {tab === 'publish' ? <>
            <Button type="button" variant="outline" onClick={() => void saveWizard()} disabled={saving || storeMismatch}>Salvar para depois</Button>
            <Button type="button" isLoading={saving} onClick={() => void saveWizard(true)} disabled={saving || storeMismatch || status === 'archived'}>Publicar combo</Button>
          </> : <Button type="button" disabled={saving || loading || storeMismatch} isLoading={saving} onClick={() => {
            if (tab === 'general' && (name.trim().length < 2 || !categoryId)) { setError('Informe nome e categoria para continuar.'); return; }
            setError('');
            if (tab === 'price') void saveWizard(false, true);
            else setTab(tab === 'general' ? 'groups' : 'price');
          }}>Continuar</Button>}
        </div>
      }
    >
      {/* Tabs */}
      <div className="-mx-4 -mt-4 mb-2 flex flex-wrap gap-1 border-b border-border bg-muted/30 px-4 py-2 sm:-mx-6 sm:px-6">
        {(
          [
            ['general', '1. Informações'],
            ['groups', '2. Itens do combo'],
            ['price', '3. Preço'],
            ['publish', '4. Revisão e publicação'],
          ] as const
        ).map(([id, label]) => {
          const disabledTab = saving || (id === 'publish' && !preview);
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

      <fieldset disabled={saving || loading || storeMismatch} className="min-w-0 space-y-4 border-0 p-0">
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

                      {(
                        <div className="grid grid-cols-1 gap-4 rounded-xl border border-border p-4 sm:grid-cols-2">
                          <div className="space-y-2">
                            <Label htmlFor="combo-image">Imagem do combo (PNG, JPEG ou WebP)</Label>
                            {(localImageUrl || imageUrl) && (
                              <img src={localImageUrl || imageUrl!} alt={name} className="h-28 w-28 rounded-lg border border-border object-contain" />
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
                          <Plus className="mr-1.5 h-3.5 w-3.5" /> Adicionar conjunto de itens
                        </Button>
                      </div>

                      {groups.map((group, gIdx) => (
                        <div key={group.key} className="space-y-3 rounded-xl border border-border bg-muted/15 p-4">
                          <div className="flex flex-wrap items-end gap-2">
                            <div className="min-w-40 flex-1">
                              <Label htmlFor={`g-name-${group.key}`}>Título para o cliente</Label>
                              <Input
                                id={`g-name-${group.key}`}
                                value={group.name}
                                onChange={(e) => {
                                  setDirty(true);
                                  setGroups((prev) => prev.map((g, i) => (i === gIdx ? { ...g, name: e.target.value } : g)));
                                }}
                              />
                            </div>
                            <div className="w-full sm:w-48">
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
                                <option value="choice">Cliente escolhe</option>
                                <option value="fixed">Itens definidos por você</option>
                              </select>
                            </div>
                            <div className={group.kind === 'fixed' ? 'hidden' : 'w-20'}>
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
                            <div className={group.kind === 'fixed' ? 'hidden' : 'w-20'}>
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

                          <div className="space-y-3">
                            {group.items.map((item, iIdx) => {
                              const vars = variantsCache[item.componentProductId] ?? [];
                              const isSingleDefaultVariant =
                                vars.length === 1 &&
                                (salesModeByProduct[item.componentProductId] === 'single' ||
                                  vars[0]!.name === 'Padrão' ||
                                  vars[0]!.name === 'Padrao');
                              return (
                                <div key={item.key} className="space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-sm">
                                  {/* Cabeçalho do componente */}
                                  <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2">
                                    <span className="text-xs font-semibold text-muted-foreground">
                                      Componente #{iIdx + 1}
                                    </span>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => {
                                        setDirty(true);
                                        setGroups((prev) =>
                                          prev.map((g, gi) =>
                                            gi === gIdx ? { ...g, items: g.items.filter((_, ii) => ii !== iIdx) } : g,
                                          ),
                                        );
                                      }}
                                      className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive"
                                      aria-label={`Remover componente ${iIdx + 1}`}
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      <span>Remover</span>
                                    </Button>
                                  </div>

                                  {/* Linha 1: Seletor pesquisável de produto (tradicionais e pizzas) */}
                                  <div>
                                    <div className="flex items-center justify-between gap-2">
                                      <Label htmlFor={`combo-product-${item.key}`}>Produto ou Pizza</Label>
                                      {item.componentKind === 'pizza' && (
                                        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                                          Pizza
                                        </span>
                                      )}
                                    </div>
                                    <div className="mt-1">
                                      <ProductCombobox
                                        id={`combo-product-${item.key}`}
                                        value={item.componentProductId}
                                        includePizzas
                                        disabled={saving}
                                        placeholder="Selecionar produto ou pizza..."
                                        onChange={(pid, opt) => {
                                          setDirty(true);
                                          const isPizza = opt?.product_kind === 'pizza';
                                          if (opt?.sales_mode) {
                                            setSalesModeByProduct((prev) => ({ ...prev, [pid]: opt.sales_mode! }));
                                          }
                                          if (isPizza) {
                                            void loadPizzaMeta([pid]);
                                          } else {
                                            void loadVariantsForProducts([pid]);
                                          }
                                          const cachedFirstSize = pizzaCache[pid]?.sizes?.[0];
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
                                                            componentKind: isPizza ? 'pizza' : 'simple',
                                                            componentVariantId: isPizza
                                                              ? (cachedFirstSize?.variantId ?? '')
                                                              : (variantsCache[pid]?.[0]?.id ?? ''),
                                                            pizzaSizeId: isPizza ? (cachedFirstSize?.id ?? null) : null,
                                                            pizzaMaxParts: '',
                                                            pizzaAllowedFlavorIds: [],
                                                          }
                                                        : it,
                                                    ),
                                                  }
                                                : g,
                                            ),
                                          );
                                        }}
                                      />
                                    </div>
                                  </div>

                                  {/* Linha 2: Tamanho/opção + Qtd/Limite + Acréscimo */}
                                  <div className={`grid grid-cols-1 gap-3 ${pricingMode === 'fixed' ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
                                    <div>
                                      <Label htmlFor={`combo-variant-${item.key}`}>
                                        {item.componentKind === 'pizza' ? 'Tamanho da pizza' : 'Tamanho ou opção'}
                                      </Label>
                                      {item.componentKind === 'pizza' ? (
                                        <select
                                          id={`combo-variant-${item.key}`}
                                          className={`${selectClass} mt-1`}
                                          value={item.pizzaSizeId ?? ''}
                                          onChange={(e) => {
                                            const sid = e.target.value;
                                            const meta = pizzaCache[item.componentProductId];
                                            const sz = meta?.sizes.find((s) => s.id === sid);
                                            setDirty(true);
                                            setGroups((prev) =>
                                              prev.map((g, gi) =>
                                                gi === gIdx
                                                  ? {
                                                      ...g,
                                                      items: g.items.map((it, ii) =>
                                                        ii === iIdx
                                                          ? {
                                                              ...it,
                                                              pizzaSizeId: sid || null,
                                                              componentVariantId: sz?.variantId ?? '',
                                                              pizzaAllowedFlavorIds: [],
                                                            }
                                                          : it,
                                                      ),
                                                    }
                                                  : g,
                                              ),
                                            );
                                          }}
                                        >
                                          <option value="">Selecione o tamanho</option>
                                          {(pizzaCache[item.componentProductId]?.sizes ?? []).map((sz) => (
                                            <option key={sz.id} value={sz.id}>
                                              {sz.name}{sz.slices ? ` (${sz.slices} fatias)` : ''}
                                            </option>
                                          ))}
                                        </select>
                                      ) : isSingleDefaultVariant ? (
                                        <div
                                          id={`combo-variant-${item.key}`}
                                          className="mt-1 flex h-10 items-center rounded-lg border border-border bg-muted/40 px-3 text-sm text-foreground"
                                        >
                                          Preço único ({formatCurrencyCentsBRL(vars[0]!.price_cents)})
                                        </div>
                                      ) : (
                                        <select
                                          id={`combo-variant-${item.key}`}
                                          className={`${selectClass} mt-1`}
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
                                      )}
                                    </div>

                                    <div>
                                      <Label htmlFor={`combo-qty-${item.key}`}>
                                        {group.kind === 'fixed' ? 'Quantidade' : 'Limite por item'}
                                      </Label>
                                      {group.kind === 'fixed' ? (
                                        <Input
                                          id={`combo-qty-${item.key}`}
                                          type="number"
                                          min={1}
                                          max={30}
                                          className="mt-1"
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
                                          id={`combo-qty-${item.key}`}
                                          type="number"
                                          min={1}
                                          max={30}
                                          className="mt-1"
                                          placeholder="Sem limite"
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

                                    {pricingMode !== 'fixed' && (
                                      <div>
                                        <Label htmlFor={`combo-surcharge-${item.key}`}>Acréscimo (R$)</Label>
                                        <Input
                                          id={`combo-surcharge-${item.key}`}
                                          inputMode="decimal"
                                          className="mt-1"
                                          value={item.surchargeReais}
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
                                    )}
                                  </div>

                                  {/* Linha 3: Inclusão de complementos em largura total */}
                                  <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
                                    <label className="flex items-start gap-2.5 text-xs cursor-pointer">
                                      <input
                                        type="checkbox"
                                        className="mt-0.5 h-4 w-4 shrink-0"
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
                                      <span className="min-w-0 leading-relaxed">
                                        <strong className="font-medium text-foreground">
                                          Incluir complementos permitidos no preço do combo
                                        </strong>
                                        <span className="block text-[11px] text-muted-foreground">
                                          {item.modifiersIncluded
                                            ? 'Todos os adicionais permitidos ficam cobertos pelo combo, respeitando os limites do produto.'
                                            : 'Mantém as regras do produto: gratuitos nos limites e adicionais pagos cobrados à parte.'}
                                        </span>
                                      </span>
                                    </label>
                                  </div>
                                  {/* Linha 4 (Pizza): Regras opcionais de sabores e divisões no combo */}
                                  {item.componentKind === 'pizza' && (() => {
                                    const meta = pizzaCache[item.componentProductId];
                                    const sz = meta?.sizes.find((s) => s.id === item.pizzaSizeId);
                                    if (!sz) return null;
                                    return (
                                      <details className="rounded-lg border border-primary/25 bg-primary/[0.03] px-3 py-2.5 text-xs">
                                        <summary className="cursor-pointer font-semibold text-foreground">
                                          Regras desta pizza no combo (opcional)
                                          <span className="ml-2 font-normal text-muted-foreground">
                                            {item.pizzaMaxParts ? `Até ${item.pizzaMaxParts} sabor(es)` : 'Divisões padrão'}
                                            {' · '}
                                            {item.pizzaAllowedFlavorIds.length > 0
                                              ? `${item.pizzaAllowedFlavorIds.length} sabor(es) selecionado(s)`
                                              : 'Todos os sabores ativos'}
                                          </span>
                                        </summary>
                                        <div className="mt-3 space-y-3">
                                          <div>
                                            <Label htmlFor={`combo-pizza-parts-${item.key}`} className="text-xs">
                                              Máximo de sabores neste combo
                                            </Label>
                                            <select
                                              id={`combo-pizza-parts-${item.key}`}
                                              className={`${selectClass} mt-1 h-9 text-xs`}
                                              value={item.pizzaMaxParts}
                                              onChange={(e) => {
                                                const v = e.target.value;
                                                setDirty(true);
                                                setGroups((prev) =>
                                                  prev.map((g, gi) =>
                                                    gi === gIdx
                                                      ? { ...g, items: g.items.map((it, ii) => (ii === iIdx ? { ...it, pizzaMaxParts: v } : it)) }
                                                      : g,
                                                  ),
                                                );
                                              }}
                                            >
                                              <option value="">Usar limite padrão do tamanho ({Math.max(...(sz.divisions.length ? sz.divisions : [1]))} sabores)</option>
                                              {sz.divisions.map((d) => (
                                                <option key={d} value={String(d)}>
                                                  {d === 1 ? 'Apenas 1 sabor (inteira)' : `Até ${d} sabores`}
                                                </option>
                                              ))}
                                            </select>
                                          </div>

                                          {sz.flavors.length > 0 && (
                                            <div className="space-y-1.5">
                                              <p className="font-medium text-foreground">
                                                Sabores permitidos neste combo
                                              </p>
                                              <p className="text-[11px] text-muted-foreground">
                                                Deixe todos desmarcados para liberar todos os sabores ativos deste tamanho, ou marque apenas os que entram na promoção.
                                              </p>
                                              <div className="grid max-h-40 grid-cols-1 gap-1.5 overflow-y-auto rounded-lg border border-border bg-background p-2 sm:grid-cols-2">
                                                {sz.flavors.map((fl) => {
                                                  const checked = item.pizzaAllowedFlavorIds.includes(fl.flavorId);
                                                  const flName = meta?.flavorNames[fl.flavorId] ?? 'Sabor';
                                                  return (
                                                    <label key={fl.flavorId} className="flex items-center gap-2 text-xs cursor-pointer">
                                                      <input
                                                        type="checkbox"
                                                        checked={checked}
                                                        onChange={(e) => {
                                                          const on = e.target.checked;
                                                          setDirty(true);
                                                          setGroups((prev) =>
                                                            prev.map((g, gi) =>
                                                              gi === gIdx
                                                                ? {
                                                                    ...g,
                                                                    items: g.items.map((it, ii) => {
                                                                      if (ii !== iIdx) return it;
                                                                      const nextIds = on
                                                                        ? [...it.pizzaAllowedFlavorIds, fl.flavorId]
                                                                        : it.pizzaAllowedFlavorIds.filter((id) => id !== fl.flavorId);
                                                                      return { ...it, pizzaAllowedFlavorIds: nextIds };
                                                                    }),
                                                                  }
                                                                : g,
                                                            ),
                                                          );
                                                        }}
                                                      />
                                                      <span className="truncate">{flName}</span>
                                                    </label>
                                                  );
                                                })}
                                              </div>
                                            </div>
                                          )}
                                        </div>
                                      </details>
                                    );
                                  })()}
                                </div>
                              );
                            })}
                            <Button type="button" size="sm" variant="outline" onClick={() => addItemToGroup(gIdx)}>
                              <Plus className="mr-1.5 h-3.5 w-3.5" /> Adicionar produto ou pizza
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {tab === 'price' && (() => {
                    const isSumDiscount =
                      pricingMode === 'sum_discount_fixed' || pricingMode === 'sum_discount_percent';
                    const modeExplanation: Record<ComboPricingMode, string> = {
                      fixed:
                        'O cliente paga sempre o preço fixo informado acima pelo combo, independente dos itens escolhidos (complementos pagos seguem a regra de cada item).',
                      fixed_plus_surcharges:
                        'O cliente paga o preço fixo do combo somado aos acréscimos configurados em itens especiais (se houver).',
                      sum_discount_fixed:
                        'O sistema soma automaticamente o preço real de cada item escolhido pelo cliente e subtrai o desconto fixo em reais informado acima.',
                      sum_discount_percent:
                        'O sistema soma automaticamente o preço real de cada item escolhido pelo cliente e aplica o percentual de desconto informado acima.',
                    };

                    // Resumo amigável em tempo real baseado nos itens selecionados na aba 2
                    const summaryLines: Array<{ label: string; minCents: number; varies: boolean; groupKind: 'fixed' | 'choice' }> = [];
                    let totalItemsMinCents = 0;
                    let totalItemsVaries = false;

                    for (const g of groups) {
                      const pricedItems = g.items
                        .map((it) => {
                          if (!it.componentProductId) return null;
                          if (it.componentKind === 'pizza') {
                            const meta = pizzaCache[it.componentProductId];
                            const sz = meta?.sizes.find((s) => s.id === it.pizzaSizeId);
                            const fls = (sz?.flavors ?? []).filter((f) =>
                              it.pizzaAllowedFlavorIds.length > 0
                                ? it.pizzaAllowedFlavorIds.includes(f.flavorId)
                                : true,
                            );
                            const prices = fls.map((f) => f.priceCents);
                            const minCents = prices.length ? Math.min(...prices) : 0;
                            const maxCents = prices.length ? Math.max(...prices) : 0;
                            const prodName =
                              simpleProducts.find((p) => p.id === it.componentProductId)?.name || 'Pizza';
                            return {
                              label: `${sz?.name ? `${prodName} · ${sz.name}` : prodName}`,
                              minCents,
                              maxCents,
                              qty: g.kind === 'fixed' ? Math.max(1, Number(it.quantity) || 1) : 1,
                              maxPicks: it.maxPicks.trim() ? Number(it.maxPicks) : g.maxQuantity,
                            };
                          }
                          const vars = variantsCache[it.componentProductId] ?? [];
                          const v = vars.find((vr) => vr.id === it.componentVariantId) ?? vars[0];
                          const prodName =
                            simpleProducts.find((p) => p.id === it.componentProductId)?.name || 'Produto';
                          const varSuffix =
                            v && v.name && v.name !== 'Padrão' && v.name !== 'Padrao' ? ` · ${v.name}` : '';
                          return {
                            label: `${prodName}${varSuffix}`,
                            minCents: v?.price_cents ?? 0,
                            maxCents: v?.price_cents ?? 0,
                            qty: g.kind === 'fixed' ? Math.max(1, Number(it.quantity) || 1) : 1,
                            maxPicks: it.maxPicks.trim() ? Number(it.maxPicks) : g.maxQuantity,
                          };
                        })
                        .filter((x): x is NonNullable<typeof x> => Boolean(x));

                      if (g.kind === 'fixed') {
                        for (const pi of pricedItems) {
                          const lineMin = pi.minCents * pi.qty;
                          const varies = pi.maxCents > pi.minCents;
                          if (varies) totalItemsVaries = true;
                          totalItemsMinCents += lineMin;
                          summaryLines.push({
                            label: `${pi.qty}× ${pi.label}`,
                            minCents: lineMin,
                            varies,
                            groupKind: 'fixed',
                          });
                        }
                      } else if (pricedItems.length > 0) {
                        const sorted = [...pricedItems].sort((a, b) => a.minCents - b.minCents);
                        let need = Math.max(0, Number(g.minQuantity) || 0);
                        let gMin = 0;
                        const minItemPrice = sorted[0]!.minCents;
                        const maxItemPrice = Math.max(...sorted.map((x) => x.maxCents));
                        const gVaries =
                          maxItemPrice > minItemPrice ||
                          (Number(g.maxQuantity) || 1) > (Number(g.minQuantity) || 0);
                        for (const pi of sorted) {
                          if (need <= 0) break;
                          const take = Math.min(need, Math.max(1, pi.maxPicks || g.maxQuantity || 1));
                          gMin += take * pi.minCents;
                          need -= take;
                        }
                        if (gVaries) totalItemsVaries = true;
                        totalItemsMinCents += gMin;
                        summaryLines.push({
                          label: `${g.name || 'Escolha'} (${g.minQuantity === g.maxQuantity ? `${g.minQuantity} item(ns)` : `${g.minQuantity} a ${g.maxQuantity} itens`})`,
                          minCents: gMin,
                          varies: gVaries,
                          groupKind: 'choice',
                        });
                      }
                    }

                    const parsedBase = parseBrlReaisToCents(basePriceReais || '');
                    const parsedDiscReais = parseBrlReaisToCents(discountInput || '');
                    const parsedDiscPct = Number(discountInput || '0');
                    let finalComboCents: number | null = null;
                    if (pricingMode === 'fixed' || pricingMode === 'fixed_plus_surcharges') {
                      finalComboCents = parsedBase.ok && parsedBase.cents != null ? parsedBase.cents : null;
                    } else if (pricingMode === 'sum_discount_fixed') {
                      const d = parsedDiscReais.ok && parsedDiscReais.cents != null ? parsedDiscReais.cents : 0;
                      finalComboCents = Math.max(0, totalItemsMinCents - d);
                    } else if (pricingMode === 'sum_discount_percent') {
                      const pct = Number.isFinite(parsedDiscPct)
                        ? Math.max(0, Math.min(100, Math.trunc(parsedDiscPct)))
                        : 0;
                      finalComboCents = totalItemsMinCents - Math.floor((totalItemsMinCents * pct) / 100);
                    }
                    const savingsCents =
                      finalComboCents != null ? Math.max(0, totalItemsMinCents - finalComboCents) : 0;
                    const savingsPct =
                      totalItemsMinCents > 0 && savingsCents > 0
                        ? Math.round((savingsCents / totalItemsMinCents) * 100)
                        : 0;

                    return (
                      <div className="space-y-4">
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div>
                            <Label htmlFor="combo-pricing-mode" required>Como calcular o preço</Label>
                            <select
                              id="combo-pricing-mode"
                              className={selectClass}
                              value={pricingMode}
                              onChange={(e) => {
                                setDirty(true);
                                setPricingMode(e.target.value as ComboPricingMode);
                              }}
                            >
                              <option value="fixed">Preço fixo (sem acréscimos)</option>
                              <option value="fixed_plus_surcharges">Preço fixo + acréscimos de itens especiais</option>
                              <option value="sum_discount_fixed">Soma dos itens − desconto fixo (R$)</option>
                              <option value="sum_discount_percent">Soma dos itens − desconto (%)</option>
                            </select>
                          </div>

                          {!isSumDiscount ? (
                            <div>
                              <Label htmlFor="combo-base-price" required>Preço do combo (R$)</Label>
                              <Input
                                id="combo-base-price"
                                inputMode="decimal"
                                placeholder="Ex.: 59,90"
                                value={basePriceReais}
                                onChange={(e) => {
                                  setDirty(true);
                                  setBasePriceReais(e.target.value);
                                }}
                              />
                            </div>
                          ) : (
                            <div>
                              <Label htmlFor="combo-discount" required>
                                {pricingMode === 'sum_discount_percent' ? 'Desconto (%)' : 'Desconto fixo (R$)'}
                              </Label>
                              <Input
                                id="combo-discount"
                                inputMode="decimal"
                                placeholder={pricingMode === 'sum_discount_percent' ? 'Ex.: 10' : 'Ex.: 10,00'}
                                value={discountInput}
                                onChange={(e) => {
                                  setDirty(true);
                                  setDiscountInput(e.target.value);
                                }}
                              />
                            </div>
                          )}
                        </div>

                        {/* Resumo amigável dos itens selecionados e valor pós-desconto */}
                        {summaryLines.length > 0 && (
                          <div className="rounded-xl border border-primary/25 bg-primary/[0.03] p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs font-semibold uppercase tracking-wide text-primary">
                                Resumo estimado do preço
                              </p>
                              {savingsCents > 0 && (
                                <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                                  Economia de {formatCurrencyCentsBRL(savingsCents)}
                                  {savingsPct > 0 ? ` (${savingsPct}%)` : ''}
                                </span>
                              )}
                            </div>

                            <div className="divide-y divide-border/60 rounded-lg border border-border/70 bg-background/80">
                              {summaryLines.map((line, idx) => (
                                <div key={idx} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                                  <span className="truncate font-medium text-foreground">{line.label}</span>
                                  <span className="shrink-0 text-muted-foreground">
                                    {line.varies ? 'a partir de ' : ''}
                                    <strong className="text-foreground">
                                      {formatCurrencyCentsBRL(line.minCents)}
                                    </strong>
                                  </span>
                                </div>
                              ))}
                            </div>

                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              <div className="rounded-lg border border-border bg-background px-3 py-2">
                                <p className="text-[11px] text-muted-foreground">
                                  Valor dos itens separados
                                </p>
                                <p className="text-sm font-semibold text-foreground">
                                  {totalItemsVaries ? 'a partir de ' : ''}
                                  {formatCurrencyCentsBRL(totalItemsMinCents)}
                                </p>
                              </div>
                              <div className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2">
                                <p className="text-[11px] text-primary">
                                  {isSumDiscount ? 'Valor do combo com desconto' : 'Valor final do combo'}
                                </p>
                                <p className="text-base font-bold text-foreground">
                                  {finalComboCents != null ? (
                                    <>
                                      {isSumDiscount && totalItemsVaries ? 'a partir de ' : ''}
                                      {formatCurrencyCentsBRL(finalComboCents)}
                                    </>
                                  ) : (
                                    <span className="text-xs font-normal text-muted-foreground">
                                      Informe o preço acima
                                    </span>
                                  )}
                                </p>
                              </div>
                            </div>
                          </div>
                        )}

                        <div className="rounded-xl border border-border bg-muted/25 p-3.5 text-sm text-muted-foreground space-y-1">
                          <p className="font-medium text-foreground">{modeExplanation[pricingMode]}</p>
                          <p className="text-xs">
                            Estimativa baseada nos preços atuais dos itens. Sabores mais caros, bordas ou adicionais pagos podem alterar o total final.
                          </p>
                        </div>
                      </div>
                    );
                  })()}
                  {tab === 'publish' && (
                    <div className="space-y-4">
                      <Button type="button" variant="outline" onClick={() => void saveWizard(false, true)} disabled={saving || storeMismatch}>Atualizar prévia</Button>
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
                        <div hidden={singleStore}>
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
                      <article className="rounded-xl border border-border bg-card p-4 space-y-2" aria-label="Prévia do combo no cardápio">
                        {imageUrl && <img src={localImageUrl || imageUrl!} alt={name} className="h-32 w-full object-contain" />}
                        <h3 className="text-lg font-semibold">{name}</h3><p>{description}</p>
                        {groups.map(g => <div key={g.key}><strong>{g.name}</strong><p>{g.kind === 'choice' ? `Escolha de ${g.minQuantity} a ${g.maxQuantity}: ` : ''}{g.items.map(i => `${g.kind === 'fixed' ? i.quantity + '? ' : ''}${simpleProducts.find(p => p.id === i.componentProductId)?.name || 'Produto selecionado'}`).join(', ')}</p></div>)}
                        {preview && !dirty ? <><p className="font-semibold">{preview.priceFrom ? 'A partir de ' : ''}{formatCurrencyCentsBRL(preview.minPriceCents)}</p>
                        {preview.minSurchargesCents != null && preview.minSurchargesCents > 0 && <p>Acréscimos nas escolhas incluídos no valor inicial: {formatCurrencyCentsBRL(preview.minSurchargesCents)}</p>}
                        {preview.minModifiersCents != null && preview.minModifiersCents > 0 && <p>Complementos obrigatórios incluídos no valor inicial: {formatCurrencyCentsBRL(preview.minModifiersCents)}</p>}
                        {groups.every(g => g.kind === 'fixed') && preview.savingsCents > 0 && <p>Itens separadamente: {formatCurrencyCentsBRL(preview.referenceCents)} · Economia: {formatCurrencyCentsBRL(preview.savingsCents)}</p>}</> : <p>Atualize a prévia para conferir o preço com as informações atuais. Todos os itens precisam estar disponíveis nesta unidade.</p>}
                        <p>{storeAvailable ? 'Disponível nesta unidade após publicação' : 'Vendas pausadas nesta unidade'}</p>
                      </article>
                      <div className="rounded-xl border border-border bg-muted/20 p-4 text-sm space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold">Situação comercial</span>
                          <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
                            {{ draft: 'Não publicado', published: 'Publicado', paused: 'Pausado', archived: 'Arquivado' }[status]}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Alterações em grupos, limites, modalidade de preço, desconto, acréscimos ou inclusão de complementos geram nova versão publicada. Preço base, pausa, agendamento e disponibilidade da unidade têm efeito imediato.
                        </p>
                        {hasUnpublishedChanges && (
                          <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-700 dark:text-amber-300">
                            As alterações nos itens e descontos ainda não estão no cardápio. A publicação anterior continua disponível até você publicar.
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2">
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
      </fieldset>
    </ModalForm>
  );
}

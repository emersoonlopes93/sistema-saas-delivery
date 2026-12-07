'use client';

import * as React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Globe,
  ImagePlus,
  Layers,
  PauseCircle,
  Plus,
  RefreshCw,
  Search,
  Store,
  Trash2,
  Utensils,
} from 'lucide-react';
import { Badge, Button, Input, Label, ModalForm } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type {
  ModifierGroupOverviewItem,
  PizzaDefinitionInput,
  PizzaStoreInput,
} from '@saas/contracts';
import {
  BrandingContextGuard,
  formatCurrencyCentsBRL,
  parseBrlReaisToCents,
} from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';
import { PizzaFlavorsModal, type PizzaFlavorItem } from './pizza-flavors-modal';

export type PizzaEditorTab = 'info' | 'sizes' | 'complements' | 'store';

type SizeDraft = PizzaDefinitionInput['sizes'][number];

interface CategoryOption {
  id: string;
  name: string;
  active: boolean;
}

interface SimpleProductOption {
  id: string;
  name: string;
}

interface RecipeVariantOption {
  targetId: string;
  label: string;
}

interface PizzaDetailResponse {
  product_id: string;
  revision: number;
  published_version: number;
  status: 'draft' | 'published' | 'paused' | 'archived';
  draft: {
    sizes?: SizeDraft[];
    name?: string;
    description?: string | null;
    categoryId?: string;
  };
  published_snapshot: {
    sizes?: SizeDraft[];
  } | null;
  product: {
    name: string;
    description: string | null;
    category_id: string;
  };
  store: {
    revision: number;
    available: boolean;
    pricing_policy: 'highest' | 'proportional';
    config: Partial<PizzaStoreInput>;
  } | null;
  image_url?: string | null;
}

const selectClass =
  'h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';

const STATUS_LABELS: Record<PizzaDetailResponse['status'], string> = {
  draft: 'Em rascunho',
  published: 'Publicada',
  paused: 'Pausada',
  archived: 'Arquivada',
};

const SIZE_PRESETS: Array<{
  name: string;
  diameterCm: number;
  slices: number;
  divisions: Array<1 | 2 | 3 | 4>;
}> = [
  { name: 'Broto', diameterCm: 25, slices: 4, divisions: [1, 2] },
  { name: 'Média', diameterCm: 30, slices: 6, divisions: [1, 2] },
  { name: 'Grande', diameterCm: 35, slices: 8, divisions: [1, 2, 3, 4] },
  { name: 'Família', diameterCm: 45, slices: 12, divisions: [1, 2, 3, 4] },
];

function newUuid(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;
}

function centsToInput(cents: number): string {
  if (cents % 100 === 0) return String(cents / 100);
  return (cents / 100).toFixed(2).replace('.', ',');
}

function buildPriceTextMap(sizes: SizeDraft[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const s of sizes) {
    for (const f of s.flavors) {
      map[`${s.id}:${f.flavorId}`] = centsToInput(f.priceCents);
    }
  }
  return map;
}

function buildStorePriceTextMap(prices: PizzaStoreInput['prices']): Record<string, string> {
  const map: Record<string, string> = {};
  for (const p of prices) {
    map[`${p.sizeId}:${p.flavorId}`] = centsToInput(p.priceCents);
  }
  return map;
}

function toStoreInput(row: PizzaDetailResponse | null, defaultAvailable = false): PizzaStoreInput {
  return {
    expectedRevision: row?.store?.revision ?? 0,
    available: row?.store?.available ?? defaultAvailable,
    pricingPolicy: row?.store?.pricing_policy ?? 'highest',
    unavailableSizeIds: row?.store?.config?.unavailableSizeIds ?? [],
    unavailableFlavorIds: row?.store?.config?.unavailableFlavorIds ?? [],
    prices: row?.store?.config?.prices ?? [],
  };
}

export function PizzaEditorModal({
  open,
  onOpenChange,
  storeId,
  storeName,
  productId: initialProductId,
  initialCategoryId,
  initialTab = 'info',
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  storeName: string;
  productId?: string;
  initialCategoryId?: string;
  initialTab?: PizzaEditorTab;
  onSaved?: (message?: string) => void | Promise<void>;
}) {
  const { tenantId, can, assistedEdit } = useMerchantAdmin();
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE) && !assistedEdit;
  const canStoreManage = can(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE) && !assistedEdit;
  const canInventoryView = can(Permissions.INVENTORY_VIEW);

  const guardRef = React.useRef(new BrandingContextGuard());
  const wasOpenRef = React.useRef(false);
  const busyRef = React.useRef(false);
  const loadSeqRef = React.useRef(0);
  const createRequestRef = React.useRef(newUuid());

  const [openingCtx, setOpeningCtx] = React.useState({
    tenantId,
    storeId,
    epoch: 0,
  });

  const [tab, setTab] = React.useState<PizzaEditorTab>(initialTab);
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [errorJumpTab, setErrorJumpTab] = React.useState<PizzaEditorTab | null>(null);
  const [storeConflict, setStoreConflict] = React.useState(false);
  const [notice, setNotice] = React.useState('');

  const [persistedId, setPersistedId] = React.useState<string | undefined>(initialProductId);
  const [status, setStatus] = React.useState<PizzaDetailResponse['status']>('draft');
  const [revision, setRevision] = React.useState(1);
  const [publishedVersion, setPublishedVersion] = React.useState(0);
  const [publishedSizes, setPublishedSizes] = React.useState<SizeDraft[] | null>(null);

  // Definition fields (Global)
  const [name, setName] = React.useState('');
  const [categoryId, setCategoryId] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [sizes, setSizes] = React.useState<SizeDraft[]>([]);
  const [collapsedSizeIds, setCollapsedSizeIds] = React.useState<Set<string>>(new Set());
  const [priceTexts, setPriceTexts] = React.useState<Record<string, string>>({});
  const [definitionDirty, setDefinitionDirty] = React.useState(false);

  // Image state
  const [imageUrl, setImageUrl] = React.useState<string | null>(null);
  const [pendingImageFile, setPendingImageFile] = React.useState<File | null>(null);
  const [pendingImagePreview, setPendingImagePreview] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!pendingImageFile) {
      setPendingImagePreview(null);
      return;
    }
    const url = URL.createObjectURL(pendingImageFile);
    setPendingImagePreview(url);
    return () => URL.revokeObjectURL(url);
  }, [pendingImageFile]);

  // Store fields (Unit-specific)
  const [storeConfig, setStoreConfig] = React.useState<PizzaStoreInput>(() =>
    toStoreInput(null, true),
  );
  const [storePriceTexts, setStorePriceTexts] = React.useState<Record<string, string>>({});
  const [storeDirty, setStoreDirty] = React.useState(false);

  // Reference datasets
  const [categories, setCategories] = React.useState<CategoryOption[]>([]);
  const [flavors, setFlavors] = React.useState<PizzaFlavorItem[]>([]);
  const [modifierGroups, setModifierGroups] = React.useState<ModifierGroupOverviewItem[]>([]);
  const [simpleProducts, setSimpleProducts] = React.useState<SimpleProductOption[]>([]);
  const [recipes, setRecipes] = React.useState<RecipeVariantOption[]>([]);

  // Matrix UI controls
  const [matrixSearch, setMatrixSearch] = React.useState('');
  const [matrixFilter, setMatrixFilter] = React.useState<'all' | 'linked' | 'active' | 'paused'>(
    'all',
  );
  const [showRecipes, setShowRecipes] = React.useState(false);
  const [flavorLibraryModal, setFlavorLibraryModal] = React.useState<{
    open: boolean;
    createMode: boolean;
  }>({ open: false, createMode: false });

  const hydrateData = React.useCallback(
    async (targetId?: string) => {
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError('');
      setErrorJumpTab(null);
      setStoreConflict(false);
      try {
        const [catsRes, flavorsRes, groupsRes, prodsRes, creationRes] = await Promise.all([
          apiClient<{ items: CategoryOption[] }>('/catalog/categories?limit=100', {
            tenantId,
            storeId,
          }),
          apiClient<{ items: PizzaFlavorItem[] }>('/catalog/pizzas/flavors', {
            tenantId,
            storeId,
          }),
          apiClient<{ items: ModifierGroupOverviewItem[] }>('/catalog/modifier-groups/overview', {
            tenantId,
            storeId,
          }),
          apiClient<{ items: SimpleProductOption[] }>('/catalog/products?limit=100', {
            tenantId,
            storeId,
          }),
          apiClient<{ singleStore: boolean }>('/catalog/creation-context', {
            tenantId,
            storeId,
          }).catch(() => ({ singleStore: false })),
        ]);
        if (seq !== loadSeqRef.current) return;

        setCategories(catsRes.items ?? []);
        setFlavors(flavorsRes.items ?? []);
        setModifierGroups(groupsRes.items ?? []);
        setSimpleProducts(prodsRes.items ?? []);

        if (canInventoryView) {
          apiClient<{ variants: RecipeVariantOption[] }>('/inventory/recipes', {
            tenantId,
            storeId,
          })
            .then((r) => {
              if (seq === loadSeqRef.current) setRecipes(r.variants ?? []);
            })
            .catch(() => {});
        }

        if (targetId) {
          const row = await apiClient<PizzaDetailResponse>(`/catalog/pizzas/${targetId}`, {
            tenantId,
            storeId,
          });
          if (seq !== loadSeqRef.current) return;

          const draftSizes = structuredClone(row.draft?.sizes ?? []);
          setPersistedId(row.product_id);
          setStatus(row.status);
          setRevision(row.revision);
          setPublishedVersion(row.published_version);
          setPublishedSizes(
            row.published_snapshot?.sizes ? structuredClone(row.published_snapshot.sizes) : null,
          );
          setName(row.draft?.name ?? row.product.name);
          setDescription(
            row.draft?.description === undefined
              ? (row.product.description ?? '')
              : (row.draft.description ?? ''),
          );
          setCategoryId(row.draft?.categoryId ?? row.product.category_id);
          setSizes(draftSizes);
          setCollapsedSizeIds(new Set());
          setPriceTexts(buildPriceTextMap(draftSizes));
          setImageUrl(row.image_url ?? null);
          setPendingImageFile(null);

          const nextStore = toStoreInput(row, false);
          setStoreConfig(nextStore);
          setStorePriceTexts(buildStorePriceTextMap(nextStore.prices));
        } else {
          setPersistedId(undefined);
          setStatus('draft');
          setRevision(1);
          setPublishedVersion(0);
          setPublishedSizes(null);
          setName('');
          setDescription('');
          const preferredCat =
            initialCategoryId && (catsRes.items ?? []).some((c) => c.id === initialCategoryId)
              ? initialCategoryId
              : (catsRes.items?.[0]?.id ?? '');
          setCategoryId(preferredCat);
          setSizes([]);
          setCollapsedSizeIds(new Set());
          setPriceTexts({});
          setImageUrl(null);
          setPendingImageFile(null);

          const nextStore = toStoreInput(null, creationRes.singleStore);
          setStoreConfig(nextStore);
          setStorePriceTexts({});
        }
        setDefinitionDirty(false);
        setStoreDirty(false);
      } catch (err) {
        if (seq === loadSeqRef.current) {
          setError(err instanceof Error ? err.message : 'Não foi possível carregar a pizza.');
        }
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [tenantId, storeId, initialCategoryId, canInventoryView],
  );

  const reloadFlavorsOnly = React.useCallback(async () => {
    try {
      const res = await apiClient<{ items: PizzaFlavorItem[] }>('/catalog/pizzas/flavors', {
        tenantId,
        storeId,
      });
      setFlavors(res.items ?? []);
    } catch {
      // ignore transient reload error
    }
  }, [tenantId, storeId]);

  React.useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      const epoch = guardRef.current.switchContext(tenantId, storeId);
      createRequestRef.current = newUuid();
      setOpeningCtx({ tenantId, storeId, epoch });
      setTab(!canCommercial && canStoreManage ? 'store' : initialTab);
      setNotice('');
      setError('');
      setErrorJumpTab(null);
      setStoreConflict(false);
      setMatrixSearch('');
      setMatrixFilter('all');
      void hydrateData(initialProductId);
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      guardRef.current.switchContext('', '');
      setDefinitionDirty(false);
      setStoreDirty(false);
      setBusy(false);
      busyRef.current = false;
    } else if (
      open &&
      (openingCtx.tenantId !== tenantId || openingCtx.storeId !== storeId)
    ) {
      guardRef.current.switchContext(tenantId, storeId);
    }
  }, [
    open,
    tenantId,
    storeId,
    initialProductId,
    initialTab,
    canCommercial,
    canStoreManage,
    hydrateData,
    openingCtx.tenantId,
    openingCtx.storeId,
  ]);

  const contextMismatch =
    open &&
    !guardRef.current.isContextActive(
      openingCtx.epoch,
      `${openingCtx.tenantId}:${openingCtx.storeId}`,
    );

  const isDirty = definitionDirty || storeDirty;

  const canClose = React.useCallback(() => {
    if (busyRef.current || busy) return false;
    if (isDirty && !window.confirm('Descartar as alterações não salvas desta pizza?')) {
      return false;
    }
    return true;
  }, [busy, isDirty]);

  function addSize(preset?: (typeof SIZE_PRESETS)[number]) {
    const id = newUuid();
    const nextSize: SizeDraft = {
      id,
      variantId: newUuid(),
      name: preset?.name ?? '',
      description: null,
      diameterCm: preset?.diameterCm ?? null,
      slices: preset?.slices ?? null,
      divisions: preset ? [...preset.divisions] : [1, 2],
      flavors: [],
      modifierProductId: null,
      modifierGroupIds: [],
    };
    setSizes((prev) => [...prev, nextSize]);
    setCollapsedSizeIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setDefinitionDirty(true);
  }

  function updateSize(index: number, patch: Partial<SizeDraft>) {
    setSizes((prev) => prev.map((s, idx) => (idx === index ? { ...s, ...patch } : s)));
    setDefinitionDirty(true);
  }

  function removeSize(sizeId: string) {
    setSizes((prev) => prev.filter((s) => s.id !== sizeId));
    setDefinitionDirty(true);
  }

  function toggleFlavorInSize(sizeIndex: number, flavorId: string, enabled: boolean) {
    const targetSize = sizes[sizeIndex];
    if (!targetSize) return;
    const key = `${targetSize.id}:${flavorId}`;
    if (enabled) {
      const existingText = priceTexts[key];
      const parsed = existingText ? parseBrlReaisToCents(existingText) : null;
      const initialCents = parsed?.ok && parsed.cents != null ? parsed.cents : 0;
      setPriceTexts((prev) => ({
        ...prev,
        [key]: prev[key] ?? centsToInput(initialCents),
      }));
      updateSize(sizeIndex, {
        flavors: [
          ...targetSize.flavors.filter((f) => f.flavorId !== flavorId),
          { flavorId, priceCents: initialCents, recipeVariantId: null },
        ],
      });
    } else {
      updateSize(sizeIndex, {
        flavors: targetSize.flavors.filter((f) => f.flavorId !== flavorId),
      });
    }
  }

  function updateMatrixPriceText(sizeIndex: number, flavorId: string, raw: string) {
    const targetSize = sizes[sizeIndex];
    if (!targetSize) return;
    const key = `${targetSize.id}:${flavorId}`;
    setPriceTexts((prev) => ({ ...prev, [key]: raw }));
    const parsed = parseBrlReaisToCents(raw);
    if (parsed.ok && parsed.cents != null) {
      updateSize(sizeIndex, {
        flavors: targetSize.flavors.map((f) =>
          f.flavorId === flavorId ? { ...f, priceCents: parsed.cents! } : f,
        ),
      });
    } else {
      setDefinitionDirty(true);
    }
  }

  function toggleAllFlavorsInSize(sizeIndex: number, targetFlavorIds: string[], enableAll: boolean) {
    const targetSize = sizes[sizeIndex];
    if (!targetSize) return;
    if (!enableAll) {
      const removeSet = new Set(targetFlavorIds);
      updateSize(sizeIndex, {
        flavors: targetSize.flavors.filter((f) => !removeSet.has(f.flavorId)),
      });
      return;
    }
    const existingIds = new Set(targetSize.flavors.map((f) => f.flavorId));
    const additions: SizeDraft['flavors'] = [];
    const textPatch: Record<string, string> = {};
    for (const fid of targetFlavorIds) {
      if (existingIds.has(fid)) continue;
      const key = `${targetSize.id}:${fid}`;
      const existingText = priceTexts[key];
      const parsed = existingText ? parseBrlReaisToCents(existingText) : null;
      const cents = parsed?.ok && parsed.cents != null ? parsed.cents : 0;
      textPatch[key] = existingText ?? centsToInput(cents);
      additions.push({ flavorId: fid, priceCents: cents, recipeVariantId: null });
    }
    if (Object.keys(textPatch).length > 0) {
      setPriceTexts((prev) => ({ ...prev, ...textPatch }));
    }
    if (additions.length > 0) {
      updateSize(sizeIndex, {
        flavors: [...targetSize.flavors, ...additions],
      });
    }
  }

  function validateLocalDefinition(forPublish: boolean): {
    ok: boolean;
    message?: string;
    jumpTab?: PizzaEditorTab;
  } {
    if (name.trim().length < 2) {
      return {
        ok: false,
        message: 'Informe o nome comercial da pizza (mínimo de 2 caracteres).',
        jumpTab: 'info',
      };
    }
    if (!categoryId) {
      return {
        ok: false,
        message: 'Selecione a categoria da pizza.',
        jumpTab: 'info',
      };
    }
    if (forPublish && sizes.length === 0) {
      return {
        ok: false,
        message: 'Cadastre pelo menos um tamanho antes de publicar a pizza.',
        jumpTab: 'sizes',
      };
    }
    const seenNames = new Set<string>();
    for (let i = 0; i < sizes.length; i += 1) {
      const s = sizes[i]!;
      const label = s.name.trim() || `Tamanho ${i + 1}`;
      if (s.name.trim().length < 1) {
        return {
          ok: false,
          message: `Informe o nome do Tamanho ${i + 1} (ex.: Broto, Grande, Família).`,
          jumpTab: 'sizes',
        };
      }
      const normName = s.name.trim().toLowerCase();
      if (seenNames.has(normName)) {
        return {
          ok: false,
          message: `Existem dois tamanhos com o nome "${s.name.trim()}". Use nomes distintos para cada tamanho.`,
          jumpTab: 'sizes',
        };
      }
      seenNames.add(normName);

      if (s.divisions.length === 0) {
        return {
          ok: false,
          message: `Marque pelo menos uma divisão permitida no tamanho "${label}" (ex.: Inteira ou Meio a meio).`,
          jumpTab: 'sizes',
        };
      }
      if (forPublish && s.flavors.length === 0) {
        return {
          ok: false,
          message: `Vincule pelo menos um sabor ao tamanho "${label}" antes de publicar.`,
          jumpTab: 'sizes',
        };
      }
      for (const fl of s.flavors) {
        const key = `${s.id}:${fl.flavorId}`;
        const raw = priceTexts[key];
        if (raw !== undefined) {
          const parsed = parseBrlReaisToCents(raw);
          if (!parsed.ok || parsed.cents == null) {
            const flName = flavors.find((x) => x.id === fl.flavorId)?.name ?? 'sabor';
            return {
              ok: false,
              message: `Informe um preço válido em reais para "${flName}" no tamanho "${label}".`,
              jumpTab: 'sizes',
            };
          }
        }
      }
    }
    return { ok: true };
  }

  async function ensureCreated(): Promise<{ id: string; rev: number }> {
    if (persistedId) return { id: persistedId, rev: revision };
    const created = await apiClient<{ productId?: string; product_id?: string; revision: number }>('/catalog/pizzas', {
      tenantId,
      storeId,
      method: 'POST',
      body: JSON.stringify({
        requestId: createRequestRef.current,
        name: name.trim(),
        categoryId,
        description: description.trim() ? description.trim() : null,
      }),
    });
    const createdId = created.productId ?? created.product_id;
    if (!createdId) {
      throw new Error('Não foi possível identificar a pizza criada.');
    }
    setPersistedId(createdId);
    setRevision(created.revision);
    if (pendingImageFile) {
      const form = new FormData();
      form.append('image', pendingImageFile);
      await apiClient(`/catalog/pizzas/${createdId}/image`, {
        tenantId,
        storeId,
        method: 'POST',
        body: form,
      });
      const img = await apiClient<{ url: string | null }>(
        `/catalog/products/${createdId}/image`,
        { tenantId, storeId },
      );
      setImageUrl(img.url ?? null);
      setPendingImageFile(null);
    }
    return { id: createdId, rev: created.revision };
  }

  async function handleSaveDefinition(publishNow: boolean) {
    if (busyRef.current || contextMismatch || !canCommercial) return;
    setError('');
    setErrorJumpTab(null);
    setNotice('');

    const check = validateLocalDefinition(publishNow);
    if (!check.ok) {
      setError(check.message ?? 'Verifique os campos destacados.');
      setErrorJumpTab(check.jumpTab ?? null);
      return;
    }

    busyRef.current = true;
    setBusy(true);
    try {
      const wasBrandNew = !persistedId;
      const { id, rev } = await ensureCreated();

      const payload: PizzaDefinitionInput = {
        expectedRevision: rev,
        name: name.trim(),
        description: description.trim() ? description.trim() : null,
        categoryId,
        sizes: sizes.map((s) => ({
          ...s,
          name: s.name.trim(),
        })),
      };

      const res = await apiClient<{
        revision: number;
        publishedVersion?: number;
        published_version?: number;
        status: PizzaDetailResponse['status'];
      }>(`/catalog/pizzas/${id}/${publishNow ? 'publish' : 'definition'}`, {
        tenantId,
        storeId,
        method: publishNow ? 'POST' : 'PUT',
        body: JSON.stringify(payload),
      });

      setRevision(res.revision);
      setPublishedVersion(res.publishedVersion ?? res.published_version ?? publishedVersion);
      setStatus(res.status);
      setDefinitionDirty(false);

      if (publishNow) {
        setPublishedSizes(structuredClone(payload.sizes));
        // If user also adjusted unit availability or this is a brand-new single-store pizza with storeAvailable=true, persist store config seamlessly
        if ((storeDirty || (wasBrandNew && storeConfig.available)) && canStoreManage) {
          try {
            const storeRes = await apiClient<{ revision: number }>(
              `/catalog/pizzas/${id}/store`,
              {
                tenantId,
                storeId,
                method: 'PUT',
                body: JSON.stringify(storeConfig),
              },
            );
            setStoreConfig((prev) => ({ ...prev, expectedRevision: storeRes.revision }));
            setStoreDirty(false);
          } catch {
            // Keep definition published; let user review unit availability if needed
          }
        }
        await onSaved?.(`Pizza "${name.trim()}" publicada.`);
        onOpenChange(false);
      } else {
        setNotice('Rascunho salvo.');
        await onSaved?.();
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a pizza. Seu rascunho foi preservado.';
      setError(msg);
      if (/tamanho|sabor|fração|divis|preço/i.test(msg)) {
        setErrorJumpTab('sizes');
      } else if (/complemento|grupo/i.test(msg)) {
        setErrorJumpTab('complements');
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleSaveStoreConfig() {
    if (busyRef.current || contextMismatch || !canStoreManage) return;
    if (!persistedId) {
      setError('Salve o rascunho ou publique a pizza antes de gravar preços específicos desta unidade.');
      setErrorJumpTab('info');
      return;
    }

    // Validate all non-empty store price overrides
    for (const [key, raw] of Object.entries(storePriceTexts)) {
      if (!raw.trim()) continue;
      const parsed = parseBrlReaisToCents(raw);
      if (!parsed.ok || parsed.cents == null) {
        const [sid, fid] = key.split(':');
        const sName =
          effectiveStoreSizes.find((s) => s.id === sid)?.name ?? 'tamanho';
        const fName = flavors.find((f) => f.id === fid)?.name ?? 'sabor';
        setError(
          `Informe um preço válido nesta unidade para "${fName}" no tamanho "${sName}".`,
        );
        return;
      }
    }

    busyRef.current = true;
    setBusy(true);
    setError('');
    setErrorJumpTab(null);
    setNotice('');
    try {
      const res = await apiClient<{ revision: number }>(
        `/catalog/pizzas/${persistedId}/store`,
        {
          tenantId,
          storeId,
          method: 'PUT',
          body: JSON.stringify(storeConfig),
        },
      );
      setStoreConfig((prev) => ({ ...prev, expectedRevision: res.revision }));
      setStoreDirty(false);
      setStoreConflict(false);
      await onSaved?.(`Disponibilidade e preços de "${name.trim()}" atualizados na unidade ${storeName}.`);
      onOpenChange(false);
    } catch (err) {
      const statusCode = (err as { status?: number } | null)?.status;
      if (statusCode === 409) {
        setStoreConflict(true);
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a configuração desta unidade.',
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleReloadLatestStoreConfig() {
    if (!persistedId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const row = await apiClient<PizzaDetailResponse>(`/catalog/pizzas/${persistedId}`, {
        tenantId,
        storeId,
      });
      if (row.published_snapshot?.sizes) {
        setPublishedSizes(structuredClone(row.published_snapshot.sizes));
      }
      const nextStore = toStoreInput(row, false);
      setStoreConfig(nextStore);
      setStorePriceTexts(buildStorePriceTextMap(nextStore.prices));
      setStoreDirty(false);
      setStoreConflict(false);
      setNotice('Configuração atual carregada. Revise os valores antes de salvar.');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Pizza indisponível. Feche o formulário e atualize o catálogo.',
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleImmediateImageUpload(file: File) {
    if (!persistedId) {
      setPendingImageFile(file);
      setDefinitionDirty(true);
      return;
    }
    if (busyRef.current || contextMismatch) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const form = new FormData();
      form.append('image', file);
      await apiClient(`/catalog/pizzas/${persistedId}/image`, {
        tenantId,
        storeId,
        method: 'POST',
        body: form,
      });
      const img = await apiClient<{ url: string | null }>(
        `/catalog/products/${persistedId}/image`,
        { tenantId, storeId },
      );
      setImageUrl(img.url ?? null);
      setNotice('Imagem atualizada imediatamente no produto.');
      await onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar a imagem.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleRemoveImage() {
    if (!persistedId) {
      setPendingImageFile(null);
      return;
    }
    if (busyRef.current || contextMismatch) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiClient(`/catalog/pizzas/${persistedId}/image`, {
        tenantId,
        storeId,
        method: 'DELETE',
      });
      setImageUrl(null);
      setNotice('Imagem removida imediatamente do produto.');
      await onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível remover a imagem.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleStatusChange(nextStatus: 'published' | 'paused' | 'archived') {
    if (!persistedId || busyRef.current || contextMismatch || !canCommercial) return;
    if (
      nextStatus === 'archived' &&
      !window.confirm('Arquivar esta pizza? Os pedidos anteriores serão preservados.')
    ) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiClient<{ revision: number; status: PizzaDetailResponse['status'] }>(
        `/catalog/pizzas/${persistedId}/status`,
        {
          tenantId,
          storeId,
          method: 'PUT',
          body: JSON.stringify({ expectedRevision: revision, status: nextStatus }),
        },
      );
      setRevision(res.revision);
      setStatus(res.status);
      setNotice(
        nextStatus === 'published'
          ? 'Publicação retomada.'
          : nextStatus === 'paused'
            ? 'Pizza pausada em todas as unidades.'
            : 'Pizza arquivada.',
      );
      await onSaved?.();
      if (nextStatus === 'archived') {
        onOpenChange(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível alterar a situação.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const effectiveStoreSizes = React.useMemo(
    () => publishedSizes ?? sizes,
    [publishedSizes, sizes],
  );

  // Compute live sellability diagnostic for Tab 4 & header
  const sellabilityDiagnostic = React.useMemo(() => {
    const reasons: string[] = [];
    if (!persistedId || status === 'draft' || publishedVersion === 0) {
      reasons.push('Publicação pendente (salve e publique a configuração para liberar vendas).');
    } else if (status === 'paused') {
      reasons.push('Pizza pausada globalmente em todas as lojas.');
    } else if (status === 'archived') {
      reasons.push('Pizza arquivada.');
    }
    if (!storeConfig.available) {
      reasons.push(`Desativada na unidade ${storeName}.`);
    }
    const checkSizes = effectiveStoreSizes;
    if (checkSizes.length === 0) {
      reasons.push('Nenhum tamanho cadastrado.');
    } else {
      const availableSizes = checkSizes.filter(
        (s) => !storeConfig.unavailableSizeIds.includes(s.id),
      );
      if (availableSizes.length === 0) {
        reasons.push('Todos os tamanhos estão marcados como indisponíveis nesta unidade.');
      } else {
        const activeFlavorSet = new Set(
          flavors
            .filter((f) => f.active && !storeConfig.unavailableFlavorIds.includes(f.id))
            .map((f) => f.id),
        );
        const sizesWithActiveFlavor = availableSizes.filter((s) =>
          s.flavors.some((fl) => activeFlavorSet.has(fl.flavorId)),
        );
        if (sizesWithActiveFlavor.length === 0) {
          reasons.push(
            'Todos os sabores vinculados estão pausados (na biblioteca global ou nesta unidade).',
          );
        } else {
          const groupMap = new Map(modifierGroups.map((g) => [g.id, g]));
          const sizesPassingRequiredGroups = sizesWithActiveFlavor.filter((s) => {
            const gids = s.modifierGroupIds ?? [];
            for (const gid of gids) {
              const g = groupMap.get(gid);
              if (!g || g.min_quantity <= 0) continue;
              if (!g.active || g.active_options_count < g.min_quantity) return false;
            }
            return true;
          });
          if (sizesPassingRequiredGroups.length === 0) {
            reasons.push(
              'Um grupo obrigatório de complementos está pausado ou não possui opções ativas suficientes.',
            );
          }
        }
      }
    }
    return {
      sellable: reasons.length === 0,
      reasons,
    };
  }, [
    persistedId,
    status,
    publishedVersion,
    storeConfig,
    storeName,
    effectiveStoreSizes,
    flavors,
    modifierGroups,
  ]);

  const linkedFlavorIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const s of sizes) {
      for (const fl of s.flavors) set.add(fl.flavorId);
    }
    return set;
  }, [sizes]);

  const normalizedMatrixSearch = matrixSearch.trim().toLowerCase();
  const filteredMatrixFlavors = React.useMemo(() => {
    return flavors.filter((f) => {
      if (matrixFilter === 'linked' && !linkedFlavorIds.has(f.id)) return false;
      if (matrixFilter === 'active' && !f.active) return false;
      if (matrixFilter === 'paused' && f.active) return false;
      if (normalizedMatrixSearch) {
        const hay = `${f.name} ${f.description ?? ''}`.toLowerCase();
        if (!hay.includes(normalizedMatrixSearch)) return false;
      }
      return true;
    });
  }, [flavors, matrixFilter, linkedFlavorIds, normalizedMatrixSearch]);

  const storeLinkedFlavors = React.useMemo(() => {
    const ids = new Set<string>();
    for (const s of effectiveStoreSizes) {
      for (const fl of s.flavors) ids.add(fl.flavorId);
    }
    return flavors.filter((f) => ids.has(f.id));
  }, [effectiveStoreSizes, flavors]);

  const displayImage = pendingImagePreview ?? imageUrl;

  return (
    <>
      <ModalForm
        open={open}
        onOpenChange={onOpenChange}
        title={persistedId ? name || 'Configurar pizza' : 'Nova pizza'}
        description={`${STATUS_LABELS[status]}${
          publishedVersion > 0 ? ` · v${publishedVersion}` : ''
        } · Unidade ativa: ${storeName}`}
        maxWidth="6xl"
        hideFooter
        disableDirtyGuard
        onBeforeClose={canClose}
      >
        {contextMismatch ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-foreground">
            A unidade ou empresa ativa mudou enquanto o editor estava aberto. Feche este modal e
            abra novamente para continuar com segurança.
          </div>
        ) : loading ? (
          <div className="py-12 text-center text-sm text-muted-foreground">
            Carregando configuração da pizza...
          </div>
        ) : (
          <div className="min-w-0 space-y-4">
            {/* Navegação por abas */}
            <div
              role="tablist"
              aria-label="Seções do editor de pizza"
              className="flex flex-wrap gap-1.5 border-b border-border pb-3"
            >
              {(
                [
                  {
                    id: 'info' as const,
                    label: '1. Informações',
                    badge: null,
                    disabled: !canCommercial,
                  },
                  {
                    id: 'sizes' as const,
                    label: '2. Tamanhos e sabores',
                    badge: `${sizes.length} tam. · ${linkedFlavorIds.size} sab.`,
                    disabled: !canCommercial,
                  },
                  {
                    id: 'complements' as const,
                    label: '3. Complementos',
                    badge: null,
                    disabled: !canCommercial,
                  },
                  {
                    id: 'store' as const,
                    label: '4. Disponibilidade e preços',
                    badge: sellabilityDiagnostic.sellable ? 'À venda' : 'Indisponível',
                    disabled: false,
                  },
                ]
              )
                .filter((t) => !t.disabled)
                .map((item) => {
                  const activeTab = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={activeTab}
                      onClick={() => setTab(item.id)}
                      className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors sm:text-sm ${
                        activeTab
                          ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                          : 'border-border bg-muted/30 text-muted-foreground hover:bg-muted hover:text-foreground'
                      }`}
                    >
                      <span>{item.label}</span>
                      {item.badge && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                            activeTab
                              ? 'bg-primary-foreground/20 text-primary-foreground'
                              : item.id === 'store' && !sellabilityDiagnostic.sellable
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                : 'bg-background text-muted-foreground'
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
            </div>

            {/* Escopo claro entre empresa e unidade */}
            {tab === 'store' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3.5 py-2.5 text-xs">
                <span className="flex items-center gap-2 text-foreground">
                  <Store className="h-4 w-4 shrink-0 text-primary" />
                  <span>
                    <strong>Escopo exclusivo da unidade {storeName}:</strong> disponibilidade,
                    política de cobrança e preços específicos desta loja.
                  </span>
                </span>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
                <span className="flex items-center gap-2">
                  <Globe className="h-4 w-4 shrink-0 text-foreground" />
                  <span>
                    <strong className="text-foreground">Escopo global da empresa:</strong> tamanhos,
                    sabores vinculados, preços-base e complementos valem para o catálogo como um
                    todo após publicar.
                  </span>
                </span>
              </div>
            )}

            {/* Mensagens de erro acionáveis e avisos */}
            {error && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/35 bg-destructive/10 px-4 py-3 text-sm text-destructive"
              >
                <span className="font-medium">{error}</span>
                <div className="flex flex-wrap gap-2">
                  {errorJumpTab && errorJumpTab !== tab && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setTab(errorJumpTab)}
                    >
                      Revisar aba relacionada
                    </Button>
                  )}
                  {storeConflict && tab === 'store' && persistedId && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void handleReloadLatestStoreConfig()}
                    >
                      <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                      Carregar configuração atual
                    </Button>
                  )}
                </div>
              </div>
            )}

            {notice && (
              <p
                role="status"
                className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm font-medium text-emerald-700 dark:text-emerald-300"
              >
                {notice}
              </p>
            )}

            {/* ABA 1: INFORMAÇÕES */}
            {tab === 'info' && (
              <fieldset disabled={busy} className="min-w-0 space-y-5">
                <div className="grid gap-5 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
                  <div className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
                    <div className="space-y-1.5">
                      <Label htmlFor="pizza-name-input" required>
                        Nome da pizza
                      </Label>
                      <Input
                        id="pizza-name-input"
                        aria-label="Nome da pizza"
                        placeholder="Ex.: Pizzas Tradicionais, Pizzas Especiais, Pizzas Doces..."
                        value={name}
                        required
                        minLength={2}
                        maxLength={120}
                        onChange={(e) => {
                          setName(e.target.value);
                          setDefinitionDirty(true);
                        }}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="pizza-category-select" required>
                        Categoria da pizza
                      </Label>
                      <select
                        id="pizza-category-select"
                        aria-label="Categoria da pizza"
                        className={selectClass}
                        value={categoryId}
                        required
                        onChange={(e) => {
                          setCategoryId(e.target.value);
                          setDefinitionDirty(true);
                        }}
                      >
                        <option value="">Selecione uma categoria</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                            {!c.active ? ' (inativa)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="pizza-desc-input">Descrição</Label>
                      <textarea
                        id="pizza-desc-input"
                        aria-label="Descrição"
                        className="min-h-[96px] w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        placeholder="Ex.: Massa artesanal de longa fermentação assada em forno de pedra. Escolha o tamanho, a divisão e seus sabores favoritos."
                        maxLength={4000}
                        value={description}
                        onChange={(e) => {
                          setDescription(e.target.value);
                          setDefinitionDirty(true);
                        }}
                      />
                    </div>
                  </div>

                  {/* Imagem e situação global */}
                  <div className="space-y-4">
                    <div className="space-y-3 rounded-2xl border border-border bg-card p-4 sm:p-5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-foreground">Imagem da pizza</h3>
                        <ImagePlus className="h-4 w-4 text-muted-foreground" />
                      </div>
                      {displayImage ? (
                        <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-muted/30 p-3">
                          <img
                            src={displayImage}
                            alt="Imagem da pizza"
                            className="h-36 w-full rounded-lg object-contain"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() => void handleRemoveImage()}
                          >
                            Remover imagem
                          </Button>
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground">
                          Nenhuma foto cadastrada. Envie JPEG, PNG ou WebP (até 5 MB).
                        </div>
                      )}
                      <label className="block">
                        <span className="sr-only">Imagem da pizza</span>
                        <Input
                          type="file"
                          aria-label="Imagem da pizza"
                          accept="image/jpeg,image/png,image/webp"
                          disabled={busy}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) void handleImmediateImageUpload(file);
                          }}
                        />
                      </label>
                      <p className="text-[11px] text-muted-foreground">
                        {persistedId
                          ? 'Nota: enviar ou remover foto em uma pizza já cadastrada aplica a alteração imediatamente.'
                          : 'A imagem selecionada será enviada automaticamente ao salvar a nova pizza.'}
                      </p>
                    </div>

                    {persistedId && (
                      <div className="space-y-3 rounded-2xl border border-border bg-card p-4">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Publicação global
                          </span>
                          <Badge variant={status === 'published' ? 'default' : 'outline'}>
                            {STATUS_LABELS[status]}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {['published', 'paused'].includes(status) && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busy}
                              onClick={() =>
                                void handleStatusChange(
                                  status === 'published' ? 'paused' : 'published',
                                )
                              }
                            >
                              {status === 'published' ? 'Pausar em todas as lojas' : 'Retomar publicação'}
                            </Button>
                          )}
                          {status !== 'archived' && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleStatusChange('archived')}
                            >
                              Arquivar
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </fieldset>
            )}

            {/* ABA 2: TAMANHOS E SABORES (CARDS + MATRIZ) */}
            {tab === 'sizes' && (
              <fieldset disabled={busy} className="min-w-0 space-y-6">
                {/* 2A. Tamanhos configuráveis */}
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-base font-semibold text-foreground">
                        Tamanhos e regras de divisão
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        Defina os tamanhos comercializados, fatias de corte e em quantos sabores o
                        cliente pode dividir cada tamanho.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {SIZE_PRESETS.filter(
                        (preset) =>
                          !sizes.some(
                            (s) => s.name.trim().toLowerCase() === preset.name.toLowerCase(),
                          ),
                      ).map((preset) => (
                        <Button
                          key={preset.name}
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => addSize(preset)}
                          className="h-8 text-xs"
                        >
                          + {preset.name} ({preset.diameterCm}cm)
                        </Button>
                      ))}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => addSize()}
                        className="h-8 gap-1 text-xs"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Adicionar tamanho
                      </Button>
                    </div>
                  </div>

                  {sizes.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-border bg-muted/20 p-6 text-center">
                      <p className="text-sm font-medium text-foreground">
                        Nenhum tamanho adicionado ainda
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Use os atalhos acima (Broto, Média, Grande, Família) ou clique em
                        &ldquo;Adicionar tamanho&rdquo;.
                      </p>
                    </div>
                  ) : (
                    <div className="grid gap-3">
                      {sizes.map((size, index) => {
                        const collapsed = collapsedSizeIds.has(size.id);
                        const prices = size.flavors.map((f) => f.priceCents);
                        const minP = prices.length ? Math.min(...prices) : null;
                        const maxP = prices.length ? Math.max(...prices) : null;
                        const divSummary = size.divisions
                          .map((d) => (d === 1 ? 'Inteira' : d === 2 ? 'Meio a meio' : `${d} partes`))
                          .join(', ');

                        return (
                          <div
                            key={size.id}
                            role="group"
                            aria-label={`Tamanho ${index + 1}`}
                            className="rounded-2xl border border-border bg-card shadow-sm"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-bold text-primary">
                                  #{index + 1}
                                </span>
                                <strong className="text-sm font-semibold text-foreground">
                                  {size.name.trim() || `Tamanho ${index + 1} (sem nome)`}
                                </strong>
                                {(size.diameterCm || size.slices) && (
                                  <span className="text-xs text-muted-foreground">
                                    {[
                                      size.diameterCm ? `${size.diameterCm} cm` : null,
                                      size.slices ? `${size.slices} fatias` : null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </span>
                                )}
                                <Badge variant="outline" className="text-[11px]">
                                  {divSummary || 'Sem divisão'}
                                </Badge>
                                <Badge variant="outline" className="text-[11px]">
                                  {size.flavors.length}{' '}
                                  {size.flavors.length === 1 ? 'sabor' : 'sabores'}
                                  {minP !== null
                                    ? ` · ${
                                        maxP !== minP
                                          ? `${formatCurrencyCentsBRL(minP)} a ${formatCurrencyCentsBRL(maxP!)}`
                                          : formatCurrencyCentsBRL(minP)
                                      }`
                                    : ''}
                                </Badge>
                              </div>

                              <div className="flex items-center gap-1.5">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() =>
                                    setCollapsedSizeIds((prev) => {
                                      const next = new Set(prev);
                                      if (next.has(size.id)) next.delete(size.id);
                                      else next.add(size.id);
                                      return next;
                                    })
                                  }
                                  className="h-8 gap-1 px-2.5 text-xs"
                                >
                                  {collapsed ? (
                                    <>
                                      <ChevronDown className="h-3.5 w-3.5" />
                                      Expandir
                                    </>
                                  ) : (
                                    <>
                                      <ChevronUp className="h-3.5 w-3.5" />
                                      Recolher
                                    </>
                                  )}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-label="Remover tamanho"
                                  onClick={() => removeSize(size.id)}
                                  className="h-8 gap-1 px-2.5 text-xs text-destructive hover:text-destructive"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  <span className="hidden sm:inline">Remover tamanho</span>
                                </Button>
                              </div>
                            </div>

                            {!collapsed && (
                              <div className="grid gap-4 border-t border-border px-4 py-3.5 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.3fr)_120px_130px_minmax(0,1.7fr)]">
                                <label className="block space-y-1 text-xs font-medium text-foreground">
                                  <span>Nome</span>
                                  <Input
                                    value={size.name}
                                    placeholder="Ex.: Grande"
                                    onChange={(e) => updateSize(index, { name: e.target.value })}
                                  />
                                </label>

                                <label className="block space-y-1 text-xs font-medium text-foreground">
                                  <span>Diâmetro (cm)</span>
                                  <Input
                                    type="number"
                                    min={1}
                                    max={200}
                                    placeholder="Ex.: 35"
                                    value={size.diameterCm ?? ''}
                                    onChange={(e) =>
                                      updateSize(index, {
                                        diameterCm: e.target.value ? Number(e.target.value) : null,
                                      })
                                    }
                                  />
                                </label>

                                <label className="block space-y-1 text-xs font-medium text-foreground">
                                  <span>Fatias físicas</span>
                                  <Input
                                    type="number"
                                    min={1}
                                    max={100}
                                    placeholder="Ex.: 8"
                                    value={size.slices ?? ''}
                                    onChange={(e) =>
                                      updateSize(index, {
                                        slices: e.target.value ? Number(e.target.value) : null,
                                      })
                                    }
                                  />
                                </label>

                                <div className="space-y-1.5">
                                  <span className="block text-xs font-medium text-foreground">
                                    Divisões comerciais permitidas ao cliente
                                  </span>
                                  <div className="flex flex-wrap gap-2">
                                    {([1, 2, 3, 4] as const).map((parts) => {
                                      const checked = size.divisions.includes(parts);
                                      const label =
                                        parts === 1 ? 'Inteira' : `${parts} partes`;
                                      return (
                                        <label
                                          key={parts}
                                          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                                            checked
                                              ? 'border-primary bg-primary/10 text-primary'
                                              : 'border-border bg-background text-muted-foreground hover:text-foreground'
                                          }`}
                                        >
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={(e) =>
                                              updateSize(index, {
                                                divisions: (e.target.checked
                                                  ? [...size.divisions, parts]
                                                  : size.divisions.filter((d) => d !== parts)
                                                ).sort() as SizeDraft['divisions'],
                                              })
                                            }
                                          />
                                          <span>{label}</span>
                                        </label>
                                      );
                                    })}
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* 2B. Matriz Tamanho x Sabor */}
                <section className="space-y-3 rounded-2xl border border-border bg-card p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="text-base font-semibold text-foreground">
                        Matriz de preços (Tamanho × Sabor)
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        Marque os sabores disponíveis em cada tamanho e informe o valor da pizza
                        inteira. Sabores pausados permanecem editáveis com seus preços preservados.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {canInventoryView && recipes.length > 0 && (
                        <Button
                          type="button"
                          variant={showRecipes ? 'primary' : 'outline'}
                          size="sm"
                          onClick={() => setShowRecipes((v) => !v)}
                        >
                          Fichas técnicas
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setFlavorLibraryModal({ open: true, createMode: false })}
                      >
                        <Utensils className="mr-1.5 h-3.5 w-3.5" />
                        Biblioteca ({flavors.length})
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => setFlavorLibraryModal({ open: true, createMode: true })}
                      >
                        <Plus className="mr-1 h-3.5 w-3.5" />
                        Novo sabor
                      </Button>
                    </div>
                  </div>

                  {sizes.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                      Adicione pelo menos um tamanho acima para preencher a matriz de preços dos
                      sabores.
                    </p>
                  ) : flavors.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center">
                      <p className="text-sm font-medium text-foreground">
                        Sua biblioteca de sabores ainda está vazia
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Crie sabores reutilizáveis (ex.: Calabresa, Marguerita, Frango com Catupiry)
                        para precificá-los nos tamanhos desta pizza.
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        className="mt-3"
                        onClick={() => setFlavorLibraryModal({ open: true, createMode: true })}
                      >
                        <Plus className="mr-1 h-3.5 w-3.5" />
                        Criar primeiro sabor
                      </Button>
                    </div>
                  ) : (
                    <>
                      {/* Barra de busca e filtros da matriz */}
                      <div className="flex flex-wrap items-center justify-between gap-2.5">
                        <div className="relative min-w-[200px] flex-1">
                          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                          <Input
                            aria-label="Buscar sabor na matriz"
                            placeholder="Filtrar sabor ou ingrediente na matriz..."
                            value={matrixSearch}
                            onChange={(e) => setMatrixSearch(e.target.value)}
                            className="h-9 pl-9 text-sm"
                          />
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            [
                              ['all', `Todos (${flavors.length})`],
                              ['linked', `Vinculados (${linkedFlavorIds.size})`],
                              ['active', `Ativos (${flavors.filter((f) => f.active).length})`],
                              ['paused', `Pausados (${flavors.filter((f) => !f.active).length})`],
                            ] as const
                          ).map(([key, label]) => (
                            <button
                              key={key}
                              type="button"
                              onClick={() => setMatrixFilter(key)}
                              className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${
                                matrixFilter === key
                                  ? 'border-primary bg-primary text-primary-foreground'
                                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Ações rápidas por tamanho (Marcar / Desmarcar todos os sabores filtrados) */}
                      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/80 bg-muted/25 px-3 py-2 text-xs">
                        <span className="font-medium text-muted-foreground">
                          Ação rápida nos sabores visíveis:
                        </span>
                        {sizes.map((size, idx) => {
                          const sizeLabel = size.name.trim() || `Tamanho ${idx + 1}`;
                          const visibleIds = filteredMatrixFlavors.map((f) => f.id);
                          const allChecked =
                            visibleIds.length > 0 &&
                            visibleIds.every((fid) =>
                              size.flavors.some((fl) => fl.flavorId === fid),
                            );
                          return (
                            <button
                              key={size.id}
                              type="button"
                              onClick={() =>
                                toggleAllFlavorsInSize(idx, visibleIds, !allChecked)
                              }
                              className="rounded-lg border border-border bg-card px-2.5 py-1 font-semibold text-foreground hover:border-primary"
                            >
                              {allChecked ? `Desmarcar ${sizeLabel}` : `Vincular todos em ${sizeLabel}`}
                            </button>
                          );
                        })}
                      </div>

                      {/* Grade responsiva única (sem duplicar inputs no DOM e sem overflow em 360px!) */}
                      {filteredMatrixFlavors.length === 0 ? (
                        <p className="py-6 text-center text-xs text-muted-foreground">
                          Nenhum sabor encontrado para os filtros selecionados.
                        </p>
                      ) : (
                        <div className="divide-y divide-border rounded-xl border border-border">
                          {filteredMatrixFlavors.map((flavor) => {
                            const pausedInUnit = storeConfig.unavailableFlavorIds.includes(
                              flavor.id,
                            );
                            return (
                              <div
                                key={flavor.id}
                                className={`grid gap-3 p-3.5 lg:grid-cols-[minmax(200px,1.2fr)_minmax(0,2.2fr)] lg:items-center ${
                                  !flavor.active ? 'bg-amber-500/[0.04]' : ''
                                }`}
                              >
                                <div className="min-w-0 space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <strong className="text-sm font-semibold text-foreground">
                                      {flavor.name}
                                    </strong>
                                    {!flavor.active && (
                                      <Badge
                                        variant="outline"
                                        className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                                      >
                                        Pausado globalmente
                                      </Badge>
                                    )}
                                    {flavor.active && pausedInUnit && (
                                      <Badge variant="outline" className="text-[10px]">
                                        Pausado em {storeName}
                                      </Badge>
                                    )}
                                  </div>
                                  {flavor.description && (
                                    <p className="line-clamp-2 text-xs text-muted-foreground">
                                      {flavor.description}
                                    </p>
                                  )}
                                </div>

                                <div
                                  className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3"
                                  style={
                                    sizes.length === 4
                                      ? undefined
                                      : undefined
                                  }
                                >
                                  {sizes.map((size, sIdx) => {
                                    const sizeLabel = size.name.trim() || `Tamanho ${sIdx + 1}`;
                                    const entry = size.flavors.find(
                                      (f) => f.flavorId === flavor.id,
                                    );
                                    const enabled = Boolean(entry);
                                    const cellKey = `${size.id}:${flavor.id}`;
                                    const rawPrice =
                                      priceTexts[cellKey] ??
                                      (entry ? centsToInput(entry.priceCents) : '');
                                    const parsedPrice = enabled
                                      ? parseBrlReaisToCents(rawPrice)
                                      : { ok: true, cents: 0 };
                                    const unitOverride = storeConfig.prices.find(
                                      (p) => p.sizeId === size.id && p.flavorId === flavor.id,
                                    );

                                    return (
                                      <div
                                        key={size.id}
                                        className={`rounded-xl border p-2.5 transition-colors ${
                                          enabled
                                            ? !parsedPrice.ok || parsedPrice.cents == null
                                              ? 'border-destructive bg-destructive/5'
                                              : 'border-primary/35 bg-primary/[0.04]'
                                            : 'border-border/80 bg-muted/20'
                                        }`}
                                      >
                                        <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-semibold text-foreground">
                                          <span className="truncate">{sizeLabel}</span>
                                          <input
                                            type="checkbox"
                                            aria-label={`Habilitar ${flavor.name} em ${sizeLabel}`}
                                            checked={enabled}
                                            onChange={(e) =>
                                              toggleFlavorInSize(sIdx, flavor.id, e.target.checked)
                                            }
                                          />
                                        </label>

                                        {enabled ? (
                                          <div className="mt-2 space-y-1.5">
                                            <div className="relative">
                                              <span className="pointer-events-none absolute left-2.5 top-2 text-xs font-medium text-muted-foreground">
                                                R$
                                              </span>
                                              <Input
                                                aria-label={`Preço ${flavor.name} ${sizeLabel}`}
                                                inputMode="decimal"
                                                placeholder="0,00"
                                                value={rawPrice}
                                                onChange={(e) =>
                                                  updateMatrixPriceText(
                                                    sIdx,
                                                    flavor.id,
                                                    e.target.value,
                                                  )
                                                }
                                                className="h-8 pl-8 text-xs font-semibold"
                                              />
                                            </div>
                                            {unitOverride && (
                                              <p className="text-[10px] font-medium text-primary">
                                                Em {storeName}:{' '}
                                                {formatCurrencyCentsBRL(unitOverride.priceCents)}
                                              </p>
                                            )}
                                            {showRecipes && recipes.length > 0 && entry && (
                                              <select
                                                aria-label={`Ficha de ${flavor.name} ${sizeLabel}`}
                                                className="h-8 w-full rounded-md border border-input bg-background px-2 text-[11px]"
                                                value={entry.recipeVariantId ?? ''}
                                                onChange={(e) =>
                                                  updateSize(sIdx, {
                                                    flavors: size.flavors.map((f) =>
                                                      f.flavorId === flavor.id
                                                        ? {
                                                            ...f,
                                                            recipeVariantId:
                                                              e.target.value || null,
                                                          }
                                                        : f,
                                                    ),
                                                  })
                                                }
                                              >
                                                <option value="">Sem ficha de sabor</option>
                                                {recipes
                                                  .filter(
                                                    (v) =>
                                                      !sizes.some(
                                                        (sz) => sz.variantId === v.targetId,
                                                      ),
                                                  )
                                                  .map((v) => (
                                                    <option key={v.targetId} value={v.targetId}>
                                                      {v.label}
                                                    </option>
                                                  ))}
                                              </select>
                                            )}
                                          </div>
                                        ) : (
                                          <p className="mt-2 text-[11px] text-muted-foreground">
                                            Não vinculado
                                          </p>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </section>
              </fieldset>
            )}

            {/* ABA 3: COMPLEMENTOS POR TAMANHO */}
            {tab === 'complements' && (
              <fieldset disabled={busy} className="min-w-0 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-foreground">
                      Massas, bordas e adicionais por tamanho
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      Escolha quais grupos da biblioteca de complementos valem para cada tamanho da
                      pizza. Grupos com o mesmo nome exibem suas regras, opções e produtos
                      vinculados para evitar ambiguidade.
                    </p>
                  </div>
                  {sizes.length >= 2 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const first = sizes[0];
                        if (!first) return;
                        setSizes((prev) =>
                          prev.map((s, idx) =>
                            idx === 0
                              ? s
                              : {
                                  ...s,
                                  modifierProductId: first.modifierProductId ?? null,
                                  modifierGroupIds: [...(first.modifierGroupIds ?? [])],
                                },
                          ),
                        );
                        setDefinitionDirty(true);
                        setNotice(
                          `Complementos de "${first.name || 'Tamanho 1'}" aplicados aos demais tamanhos.`,
                        );
                      }}
                    >
                      <Layers className="mr-1.5 h-3.5 w-3.5" />
                      Aplicar do 1º tamanho a todos
                    </Button>
                  )}
                </div>

                {sizes.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                    Cadastre os tamanhos na aba &ldquo;Tamanhos e sabores&rdquo; antes de vincular
                    bordas ou adicionais.
                  </div>
                ) : (
                  <div className="grid gap-4">
                    {sizes.map((size, index) => {
                      const sizeLabel = size.name.trim() || `Tamanho ${index + 1}`;
                      const selectedIds = size.modifierGroupIds ?? [];
                      return (
                        <div
                          key={size.id}
                          role="group"
                          aria-label={`Complementos de ${sizeLabel}`}
                          className="space-y-3 rounded-2xl border border-border bg-card p-4"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                            <div>
                              <strong className="text-sm font-semibold text-foreground">
                                {sizeLabel}
                              </strong>
                              <span className="ml-2 text-xs text-muted-foreground">
                                {size.modifierProductId
                                  ? 'Herdando grupos de outro produto'
                                  : `${selectedIds.length} ${
                                      selectedIds.length === 1
                                        ? 'grupo selecionado'
                                        : 'grupos selecionados'
                                    }`}
                              </span>
                            </div>
                          </div>

                          {modifierGroups.length === 0 ? (
                            <p className="text-xs text-muted-foreground">
                              Nenhum grupo cadastrado na biblioteca de Complementos.
                            </p>
                          ) : (
                            <div className="grid gap-2 sm:grid-cols-2">
                              {modifierGroups.map((g) => {
                                const checked = selectedIds.includes(g.id);
                                const isDuplicateName = g.duplicate_name_count > 1;
                                const ruleLabel =
                                  g.min_quantity > 0
                                    ? `Obrigatório (${g.min_quantity} a ${g.max_quantity})`
                                    : `Opcional (até ${g.max_quantity})`;
                                return (
                                  <label
                                    key={g.id}
                                    className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition-colors ${
                                      checked
                                        ? 'border-primary bg-primary/5'
                                        : 'border-border bg-background hover:bg-muted/30'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      aria-label={g.name}
                                      checked={checked}
                                      onChange={(e) =>
                                        updateSize(index, {
                                          modifierProductId: null,
                                          modifierGroupIds: e.target.checked
                                            ? [...selectedIds, g.id]
                                            : selectedIds.filter((id) => id !== g.id),
                                        })
                                      }
                                      className="mt-0.5"
                                    />
                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <strong className="font-semibold text-foreground">
                                          {g.name}
                                        </strong>
                                        {isDuplicateName && (
                                          <Badge
                                            variant="outline"
                                            className="text-[10px]"
                                            title="Existe outro grupo com este mesmo nome na biblioteca"
                                          >
                                            #{g.id.slice(0, 4)}
                                          </Badge>
                                        )}
                                        {!g.active && (
                                          <Badge
                                            variant="outline"
                                            className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                                          >
                                            Pausado
                                          </Badge>
                                        )}
                                        {g.is_shared && (
                                          <Badge variant="outline" className="text-[10px]">
                                            Compartilhado ({g.linked_products_count})
                                          </Badge>
                                        )}
                                      </div>

                                      <p className="text-muted-foreground">
                                        {ruleLabel}
                                        {g.free_quantity > 0 ? ` · ${g.free_quantity} grátis` : ''}{' '}
                                        · {g.active_options_count}/{g.options_count} opções ativas
                                      </p>

                                      {g.option_preview_names.length > 0 && (
                                        <p className="truncate text-[11px] text-muted-foreground">
                                          Opções: {g.option_preview_names.join(', ')}
                                          {g.options_count > g.option_preview_names.length
                                            ? '…'
                                            : ''}
                                        </p>
                                      )}

                                      {g.linked_product_names.length > 0 && (
                                        <p className="truncate text-[11px] text-muted-foreground/80">
                                          Usado em: {g.linked_product_names.join(', ')}
                                          {g.linked_products_count > g.linked_product_names.length
                                            ? '…'
                                            : ''}
                                        </p>
                                      )}

                                      {checked && !g.active && g.min_quantity > 0 && (
                                        <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                                          Atenção: como este grupo é obrigatório e está pausado,
                                          este tamanho ficará indisponível para venda até reativar o
                                          grupo.
                                        </p>
                                      )}
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          )}

                          <details className="rounded-xl border border-border/70 bg-muted/20 px-3 py-2 text-xs">
                            <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
                              Avançado: reutilizar todos os complementos de outro produto tradicional
                            </summary>
                            <div className="mt-2.5 space-y-1">
                              <select
                                className={selectClass}
                                aria-label={`Reutilizar complementos em ${sizeLabel}`}
                                value={size.modifierProductId ?? ''}
                                onChange={(e) =>
                                  updateSize(index, {
                                    modifierProductId: e.target.value || null,
                                    modifierGroupIds: [],
                                  })
                                }
                              >
                                <option value="">Usar somente os grupos selecionados acima</option>
                                {simpleProducts.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </details>
                        </div>
                      );
                    })}
                  </div>
                )}
              </fieldset>
            )}

            {/* ABA 4: DISPONIBILIDADE E PREÇOS DA UNIDADE */}
            {tab === 'store' && (
              <fieldset
                disabled={busy || !canStoreManage}
                className="min-w-0 space-y-5"
              >
                {/* Diagnóstico de comercialização efetiva */}
                <div
                  className={`rounded-2xl border p-4 ${
                    sellabilityDiagnostic.sellable
                      ? 'border-emerald-500/35 bg-emerald-500/10'
                      : 'border-amber-500/35 bg-amber-500/10'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {sellabilityDiagnostic.sellable ? (
                      <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                    )}
                    <div className="space-y-1 text-sm">
                      <strong className="font-semibold text-foreground">
                        {sellabilityDiagnostic.sellable
                          ? `Pizza pronta e disponível para venda em ${storeName}`
                          : `Esta pizza não está sendo exibida para venda em ${storeName}`}
                      </strong>
                      {!sellabilityDiagnostic.sellable && (
                        <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                          {sellabilityDiagnostic.reasons.map((r) => (
                            <li key={r}>{r}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>

                {/* Chave da unidade e política de cobrança */}
                <div className="grid gap-4 md:grid-cols-2">
                  <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-border bg-card p-4">
                    <input
                      type="checkbox"
                      aria-label="Disponível nesta unidade"
                      checked={storeConfig.available}
                      onChange={(e) => {
                        setStoreConfig((prev) => ({ ...prev, available: e.target.checked }));
                        setStoreDirty(true);
                      }}
                      className="mt-1"
                    />
                    <div>
                      <strong className="block text-sm font-semibold text-foreground">
                        Disponível nesta unidade
                      </strong>
                      <span className="text-xs text-muted-foreground">
                        Ativa ou pausa a venda desta pizza apenas na unidade {storeName}, sem afetar
                        outras lojas.
                      </span>
                    </div>
                  </label>

                  <div className="space-y-1.5 rounded-2xl border border-border bg-card p-4">
                    <Label htmlFor="pizza-pricing-policy">Política de preços</Label>
                    <select
                      id="pizza-pricing-policy"
                      aria-label="Política de preços"
                      className={selectClass}
                      value={storeConfig.pricingPolicy}
                      onChange={(e) => {
                        setStoreConfig((prev) => ({
                          ...prev,
                          pricingPolicy: e.target.value as 'highest' | 'proportional',
                        }));
                        setStoreDirty(true);
                      }}
                    >
                      <option value="highest">Maior preço entre os sabores escolhidos</option>
                      <option value="proportional">Média proporcional às frações escolhidas</option>
                    </select>
                    <p className="text-[11px] text-muted-foreground">
                      {storeConfig.pricingPolicy === 'highest'
                        ? 'Ex.: 1/2 R$ 50,00 + 1/2 R$ 60,00 = R$ 60,00.'
                        : 'Ex.: 1/2 R$ 50,00 + 1/2 R$ 60,00 = R$ 55,00 (ou 3/4 + 1/4 proporcional).'}
                    </p>
                  </div>
                </div>

                {/* Disponibilidade de sabores nesta unidade */}
                {storeLinkedFlavors.length > 0 && (
                  <div className="space-y-2.5 rounded-2xl border border-border bg-card p-4">
                    <div>
                      <h4 className="text-sm font-semibold text-foreground">
                        Disponibilidade de sabores em {storeName}
                      </h4>
                      <p className="text-xs text-muted-foreground">
                        Desmarque um sabor abaixo se faltou ingrediente apenas nesta unidade.
                      </p>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {storeLinkedFlavors.map((flavor) => {
                        const availableHere = !storeConfig.unavailableFlavorIds.includes(flavor.id);
                        return (
                          <label
                            key={flavor.id}
                            className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                              !flavor.active
                                ? 'border-amber-500/35 bg-amber-500/5'
                                : availableHere
                                  ? 'border-border bg-background'
                                  : 'border-border bg-muted/40 text-muted-foreground'
                            }`}
                          >
                            <span className="flex items-center gap-2 truncate">
                              <input
                                type="checkbox"
                                aria-label={`${flavor.name} disponível nesta unidade`}
                                checked={availableHere}
                                onChange={(e) => {
                                  setStoreConfig((prev) => ({
                                    ...prev,
                                    unavailableFlavorIds: e.target.checked
                                      ? prev.unavailableFlavorIds.filter((id) => id !== flavor.id)
                                      : [...prev.unavailableFlavorIds, flavor.id],
                                  }));
                                  setStoreDirty(true);
                                }}
                              />
                              <span className="truncate font-medium">{flavor.name}</span>
                            </span>
                            {!flavor.active && (
                              <span className="shrink-0 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                Pausado global
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Tamanhos e preços específicos desta unidade */}
                {effectiveStoreSizes.length > 0 && (
                  <div className="space-y-3">
                    <div>
                      <h4 className="text-sm font-semibold text-foreground">
                        Tamanhos e preços específicos em {storeName}
                      </h4>
                      <p className="text-xs text-muted-foreground">
                        Deixe o campo em branco para praticar automaticamente o preço-base global da
                        matriz.
                      </p>
                    </div>

                    <div className="grid gap-3">
                      {effectiveStoreSizes.map((size) => {
                        const sizeAvailable = !storeConfig.unavailableSizeIds.includes(size.id);
                        return (
                          <fieldset
                            key={size.id}
                            aria-label={size.name}
                            className="space-y-3 rounded-2xl border border-border bg-card p-4"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                              <legend className="text-sm font-semibold text-foreground">
                                {size.name}
                              </legend>
                              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium">
                                <input
                                  type="checkbox"
                                  checked={sizeAvailable}
                                  onChange={(e) => {
                                    setStoreConfig((prev) => ({
                                      ...prev,
                                      unavailableSizeIds: e.target.checked
                                        ? prev.unavailableSizeIds.filter((id) => id !== size.id)
                                        : [...prev.unavailableSizeIds, size.id],
                                    }));
                                    setStoreDirty(true);
                                  }}
                                />
                                <span>Tamanho disponível</span>
                              </label>
                            </div>

                            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                              {size.flavors.map((fl) => {
                                const flMeta = flavors.find((f) => f.id === fl.flavorId);
                                const flName = flMeta?.name ?? 'Sabor';
                                const key = `${size.id}:${fl.flavorId}`;
                                const override = storeConfig.prices.find(
                                  (p) => p.sizeId === size.id && p.flavorId === fl.flavorId,
                                );
                                const rawVal =
                                  storePriceTexts[key] ??
                                  (override ? centsToInput(override.priceCents) : '');

                                return (
                                  <label key={fl.flavorId} className="block space-y-1 text-xs">
                                    <span className="flex items-center justify-between gap-1 font-medium text-foreground">
                                      <span className="truncate">{flName}</span>
                                      {!flMeta?.active && (
                                        <PauseCircle className="h-3 w-3 shrink-0 text-amber-600" />
                                      )}
                                    </span>
                                    <Input
                                      aria-label={`${flName} — preço nesta unidade (R$)`}
                                      inputMode="decimal"
                                      placeholder={`Padrão: ${centsToInput(fl.priceCents)}`}
                                      value={rawVal}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setStorePriceTexts((prev) => ({ ...prev, [key]: val }));
                                        setStoreDirty(true);
                                        if (!val.trim()) {
                                          setStoreConfig((prev) => ({
                                            ...prev,
                                            prices: prev.prices.filter(
                                              (p) =>
                                                p.sizeId !== size.id ||
                                                p.flavorId !== fl.flavorId,
                                            ),
                                          }));
                                          return;
                                        }
                                        const parsed = parseBrlReaisToCents(val);
                                        if (parsed.ok && parsed.cents != null) {
                                          setStoreConfig((prev) => ({
                                            ...prev,
                                            prices: [
                                              ...prev.prices.filter(
                                                (p) =>
                                                  p.sizeId !== size.id ||
                                                  p.flavorId !== fl.flavorId,
                                              ),
                                              {
                                                sizeId: size.id,
                                                flavorId: fl.flavorId,
                                                priceCents: parsed.cents!,
                                              },
                                            ],
                                          }));
                                        }
                                      }}
                                      className="h-8 text-xs"
                                    />
                                  </label>
                                );
                              })}
                            </div>
                          </fieldset>
                        );
                      })}
                    </div>
                  </div>
                )}
              </fieldset>
            )}

            {/* Rodapé fixo de ações */}
            <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-card pt-3.5">
              <div className="text-xs text-muted-foreground">
                {isDirty ? (
                  <span className="font-medium text-amber-700 dark:text-amber-300">
                    Alterações não salvas
                  </span>
                ) : (
                  <span>Todas as alterações estão sincronizadas</span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    if (canClose()) onOpenChange(false);
                  }}
                >
                  Fechar
                </Button>

                {tab === 'store' ? (
                  canStoreManage && (
                    <Button
                      type="button"
                      disabled={busy || !persistedId}
                      onClick={() => void handleSaveStoreConfig()}
                    >
                      {busy ? 'Salvando...' : 'Salvar'}
                    </Button>
                  )
                ) : (
                  canCommercial && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handleSaveDefinition(false)}
                      >
                        {busy ? 'Salvando...' : 'Salvar rascunho'}
                      </Button>
                      <Button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveDefinition(true)}
                      >
                        {busy ? 'Publicando...' : 'Publicar configuração'}
                      </Button>
                    </>
                  )
                )}
              </div>
            </div>
          </div>
        )}
      </ModalForm>

      {flavorLibraryModal.open && (
        <PizzaFlavorsModal
          open={flavorLibraryModal.open}
          onOpenChange={(nextOpen) =>
            setFlavorLibraryModal((prev) => ({ ...prev, open: nextOpen }))
          }
          initialCreateMode={flavorLibraryModal.createMode}
          onChanged={reloadFlavorsOnly}
        />
      )}
    </>
  );
}

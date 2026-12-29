'use client';

import * as React from 'react';
import Link from 'next/link';
import { createPortal } from 'react-dom';
import dynamic from 'next/dynamic';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  GripVertical,
  CheckSquare,
  ChevronRight,
  Edit3,
  FileSpreadsheet,
  FolderPlus,
  Layers,
  MoreHorizontal,
  Package,
  Pause,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Store,
  Tag,
  Utensils,
} from 'lucide-react';
import { Badge, Button, Input, ModalForm, CatalogOrganizationPanel, useCatalogProductBulk, ProductBulkToolbar, ProductBulkCheckbox, ProductCategorySelection } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type {
  CatalogCategoriesOverviewResponse,
  CatalogCategoryOverviewItem,
  CategoryDefaultProductKind,
  UnifiedCatalogItem,
  UnifiedCatalogResponse,
} from '@saas/contracts';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { useMerchantQuery } from '@/components/merchant-query-provider';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import { sessionContextVersion } from '@/lib/session-context';
import { CategoryEditorModal } from './category-editor-modal';
import { ProductComplementsInline } from './product-complements-inline';
import type { PizzaEditorTab } from './pizza-editor-modal';

const ProductEditorModal = dynamic(
  () =>
    import('@/components/product-editor/product-editor-modal').then(
      (m) => m.ProductEditorModal,
    ),
  { loading: () => null },
);

const PizzaEditorModal = dynamic(
  () => import('./pizza-editor-modal').then((m) => m.PizzaEditorModal),
  { loading: () => null },
);

const PizzaFlavorsModal = dynamic(
  () => import('./pizza-flavors-modal').then((m) => m.PizzaFlavorsModal),
  { loading: () => null },
);

const ComboEditorModal = dynamic(
  () => import('./combo-editor-modal').then((m) => m.ComboEditorModal),
  { loading: () => null },
);

type ActionItem = { label: string; run: () => void; destructive?: boolean };
type LabelOption = { id: string; name: string; tone: string; active: boolean };

const PAGE_LIMIT = 40;
const selectClass =
  'h-11 sm:h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:w-auto sm:text-sm';

const KIND_BADGE_LABELS: Record<CategoryDefaultProductKind, string | null> = {
  simple: null,
  pizza: 'Pizzas',
  combo: 'Combos',
  mixed: 'Mista',
};

const COMMERCIAL_STATUS_LABELS: Record<UnifiedCatalogItem['commercial_status'], string> = {
  active: 'Publicado',
  draft: 'Rascunho',
  paused: 'Pausado',
  archived: 'Arquivado',
};

function formatPriceDisplay(item: UnifiedCatalogItem): string {
  if (typeof item.min_price_cents !== 'number' || !Number.isFinite(item.min_price_cents)) {
    return 'Preço indisponível';
  }
  if (
    typeof item.max_price_cents === 'number' &&
    Number.isFinite(item.max_price_cents) &&
    item.max_price_cents > item.min_price_cents
  ) {
    return `${formatCurrencyCentsBRL(item.min_price_cents)} – ${formatCurrencyCentsBRL(item.max_price_cents)}`;
  }
  if (item.price_from) {
    return `A partir de ${formatCurrencyCentsBRL(item.min_price_cents)}`;
  }
  return formatCurrencyCentsBRL(item.min_price_cents);
}

function RowActionsMenu({
  label,
  actions,
  isOpen,
  onOpenChange,
}: {
  label: string;
  actions: ActionItem[];
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const [position, setPosition] = React.useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });

  const updatePosition = React.useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuWidth = menuRef.current?.offsetWidth || 208;
    const menuHeight = menuRef.current?.offsetHeight || Math.min(280, actions.length * 40 + 12);
    const viewportPadding = 8;
    const gap = 6;
    const spaceBelow = window.innerHeight - rect.bottom - viewportPadding;
    const spaceAbove = rect.top - viewportPadding;
    const openUpward = spaceBelow < menuHeight + gap && spaceAbove > spaceBelow;
    const top = openUpward
      ? Math.max(viewportPadding, rect.top - menuHeight - gap)
      : Math.min(
          Math.max(viewportPadding, window.innerHeight - menuHeight - viewportPadding),
          rect.bottom + gap,
        );
    const rawLeft = rect.right - menuWidth;
    const left = Math.min(
      Math.max(viewportPadding, rawLeft),
      Math.max(viewportPadding, window.innerWidth - menuWidth - viewportPadding),
    );
    setPosition({ top, left });
  }, [actions.length]);

  React.useLayoutEffect(() => {
    if (!isOpen) return;
    updatePosition();
  }, [isOpen, updatePosition]);

  React.useEffect(() => {
    if (!isOpen) return;

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      onOpenChange(false);
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onOpenChange(false);
        requestAnimationFrame(() => triggerRef.current?.focus());
      }
    }

    function handleScroll(event: Event) {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onOpenChange(false);
    }

    function handleResize() {
      onOpenChange(false);
    }

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [isOpen, onOpenChange]);

  if (actions.length === 0) return null;

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Ações de ${label}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => onOpenChange(!isOpen)}
        className={`grid h-9 w-9 cursor-pointer place-items-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
          isOpen
            ? 'border-border bg-muted text-foreground'
            : 'border-transparent text-muted-foreground hover:border-border hover:bg-muted'
        }`}
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`Menu de ações de ${label}`}
            style={{ position: 'fixed', top: position.top, left: position.left }}
            className="z-50 w-52 max-w-[calc(100vw-16px)] rounded-xl border border-border bg-popover p-1 shadow-xl"
          >
            {actions.map((action) => (
              <button
                key={action.label}
                type="button"
                role="menuitem"
                onClick={() => {
                  onOpenChange(false);
                  action.run();
                }}
                className={`block w-full rounded-lg px-3 py-2 text-left text-xs font-medium hover:bg-muted focus-visible:bg-muted focus-visible:outline-none sm:text-sm ${
                  action.destructive ? 'text-destructive' : 'text-foreground'
                }`}
              >
                {action.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

export function UnifiedCatalogView({
  initialKind = '',
  fixedKind,
  initialProductModal,
}: {
  initialKind?: '' | 'simple' | 'pizza' | 'combo';
  fixedKind?: 'combo';
  initialProductModal?: { mode: 'new' } | { mode: 'edit'; productId: string };
}) {
  const {
    tenantId,
    storeId,
    stores,
    userId,
    catalogEnabled,
    assistedEdit,
    assisted,
    loading: contextLoading,
    error: contextError,
    can,
  } = useMerchantAdmin();

  const activeStore = stores.find((s) => s.id === storeId);
  const storeName = activeStore?.name || 'Loja selecionada';
  const isAssistedEdit = Boolean(assistedEdit && assistedEdit.approvedByTenantUserId != null);

  const canView = can(Permissions.CATALOG_VIEW);
  const canCreate = can(Permissions.CATALOG_CREATE);
  const canUpdate = can(Permissions.CATALOG_UPDATE);
  const canModifiers = can(Permissions.CATALOG_MANAGE_MODIFIERS);
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const canStoreCommercial = can(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE);

  // Filters & view state
  const [selectedCategoryId, setSelectedCategoryId] = React.useState<string>('');
  const [search, setSearch] = React.useState('');
  const [kindFilter, setKindFilter] = React.useState<'' | 'simple' | 'pizza' | 'combo'>(
    initialKind,
  );
  const [statusFilter, setStatusFilter] = React.useState<
    '' | 'active' | 'draft' | 'paused' | 'archived'
  >('');
  const [availabilityFilter, setAvailabilityFilter] = React.useState<
    '' | 'available' | 'unavailable' | 'unsellable'
  >('');
  const [offset, setOffset] = React.useState(0);
  const [mobileFiltersOpen, setMobileFiltersOpen] = React.useState(false);
  const [openMenuId, setOpenMenuId] = React.useState<string | null>(null);

  // Sync initialKind if URL query changes
  React.useEffect(() => {
    setKindFilter(fixedKind??initialKind);
    setOffset(0);
  }, [initialKind,fixedKind]);

  // Collapsible categories & inline complements
  const [collapsedCategories, setCollapsedCategories] = React.useState<Set<string>>(new Set());
  const [expandedComplements, setExpandedComplements] = React.useState<Set<string>>(new Set());

  // Modals
  const [productModal, setProductModal] = React.useState<{
    open: boolean;
    productId?: string;
    initialCategoryId?: string;
  }>(() =>
    initialProductModal
      ? {
          open: true,
          productId:
            initialProductModal.mode === 'edit' ? initialProductModal.productId : undefined,
        }
      : { open: false },
  );

  const [pizzaModal, setPizzaModal] = React.useState<{
    open: boolean;
    productId?: string;
    initialCategoryId?: string;
    initialTab?: PizzaEditorTab;
  }>({ open: false });

  const [comboModal, setComboModal] = React.useState<{
    open: boolean;
    productId?: string;
    initialCategoryId?: string;
  }>({ open: false });

  const [flavorsModalOpen, setFlavorsModalOpen] = React.useState(false);

  const [categoryModal, setCategoryModal] = React.useState<{
    open: boolean;
    category?: CatalogCategoryOverviewItem | null;
  }>({ open: false });

  const [typeChooserModal, setTypeChooserModal] = React.useState<{
    open: boolean;
    categoryId?: string;
    categoryName?: string;
  }>({ open: false });

  const [labelsModal, setLabelsModal] = React.useState<{
    open: boolean;
    productId: string;
    productName: string;
  } | null>(null);
  const [availableLabels, setAvailableLabels] = React.useState<LabelOption[]>([]);
  const [selectedLabelIds, setSelectedLabelIds] = React.useState<string[]>([]);
  const [labelsSaving, setLabelsSaving] = React.useState(false);

  // Feedback
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const actionBusyRef = React.useRef(false);
  const copyEpochRef = React.useRef(0);
  const copyRequestsRef = React.useRef(new Map<string, string>());

  React.useEffect(() => {
    copyEpochRef.current += 1;
    setExpandedComplements(new Set());
  }, [tenantId, storeId]);

  const queryEnabled = !contextLoading && catalogEnabled && canView && Boolean(storeId);

  const categoriesOverview = useMerchantQuery<CatalogCategoriesOverviewResponse>(
    '/catalog/categories/overview',
    queryEnabled,
  );

  const unifiedParams = new URLSearchParams({
    limit: String(PAGE_LIMIT),
    offset: String(offset),
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(selectedCategoryId ? { categoryId: selectedCategoryId } : {}),
    ...(kindFilter ? { productKind: kindFilter } : {}),
    ...(statusFilter ? { status: statusFilter } : {}),
    ...(availabilityFilter ? { availability: availabilityFilter } : {}),
  });

  const unifiedQuery = useMerchantQuery<UnifiedCatalogResponse>(
    `/catalog/unified?${unifiedParams.toString()}`,
    queryEnabled,
  );

  const refreshAll = React.useCallback(async () => {
    await Promise.all([categoriesOverview.refetch(), unifiedQuery.refetch()]);
  }, [categoriesOverview, unifiedQuery]);
  const [orderCategories,setOrderCategories] = React.useState(false);
  const organizationContext = sessionContextVersion();
  const organizationRequest = React.useCallback(async <T,>(path:string,body:unknown|undefined,signal:AbortSignal)=>{
    if(signal.aborted||organizationContext!==sessionContextVersion())throw new DOMException('Contexto alterado','AbortError');
    return apiClient<T>(path,{tenantId,storeId,signal,...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
  },[tenantId,storeId,organizationContext]);
  const bulk = useCatalogProductBulk({request:organizationRequest,enabled:queryEnabled&&canUpdate&&!assisted&&!assistedEdit,scopeKey:tenantId+':'+storeId,onChanged:refreshAll});
  React.useEffect(()=>setOrderCategories(false),[tenantId,storeId,organizationContext]);


  React.useEffect(() => {
    if (!labelsModal) return;
    let active = true;
    setAvailableLabels([]);
    setSelectedLabelIds([]);
    Promise.all([
      apiClient<{ items: LabelOption[] }>('/catalog/labels?activeOnly=true', {
        tenantId,
        storeId,
      }),
      apiClient<{ items: { id: string }[] }>(
        `/catalog/labels/products/${labelsModal.productId}`,
        { tenantId, storeId },
      ),
    ])
      .then(([all, linked]) => {
        if (!active) return;
        setAvailableLabels(all.items ?? []);
        setSelectedLabelIds((linked.items ?? []).map((x) => x.id));
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Falha ao carregar etiquetas.');
        }
      });
    return () => {
      active = false;
    };
  }, [labelsModal, tenantId, storeId]);

  const categories = categoriesOverview.data?.items ?? [];
  const totals = categoriesOverview.data?.counts;
  const items = unifiedQuery.data?.items ?? [];
  const totalItems = unifiedQuery.data?.total ?? 0;

  const selectedCategory = React.useMemo(
    () => categories.find((c) => c.id === selectedCategoryId) ?? null,
    [categories, selectedCategoryId],
  );

  // Group items by category while preserving server category order
  const groupedSections = React.useMemo(() => {
    const map = new Map<
      string,
      {
        categoryId: string;
        categoryName: string;
        categoryActive: boolean;
        categoryDefaultKind: CategoryDefaultProductKind;
        overview: CatalogCategoryOverviewItem | null;
        items: UnifiedCatalogItem[];
      }
    >();

    for (const item of items) {
      const existing = map.get(item.category_id);
      if (existing) {
        existing.items.push(item);
      } else {
        const ov = categories.find((c) => c.id === item.category_id) ?? null;
        map.set(item.category_id, {
          categoryId: item.category_id,
          categoryName: item.category_name || ov?.name || 'Categoria',
          categoryActive: item.category_active ?? ov?.active ?? true,
          categoryDefaultKind:
            item.category_default_kind ?? ov?.default_product_kind ?? 'simple',
          overview: ov,
          items: [item],
        });
      }
    }
    return Array.from(map.values());
  }, [items, categories]);

  function openCreationForKind(
    kind: CategoryDefaultProductKind,
    targetCategoryId?: string,
    targetCategoryName?: string,
  ) {
    setError('');
    setNotice('');
    if (kind === 'pizza') {
      if (!canCommercial) return;
      setPizzaModal({ open: true, initialCategoryId: targetCategoryId, initialTab: 'info' });
      return;
    }
    if (kind === 'combo') {
      if (!canCommercial) return;
      setComboModal({ open: true, initialCategoryId: targetCategoryId });
      return;
    }
    if (kind === 'mixed') {
      setTypeChooserModal({
        open: true,
        categoryId: targetCategoryId,
        categoryName: targetCategoryName,
      });
      return;
    }
    if (!canCreate) return;
    setProductModal({ open: true, initialCategoryId: targetCategoryId });
  }

  function openEditorForItem(item: UnifiedCatalogItem, initialPizzaTab: PizzaEditorTab = 'info') {
    setError('');
    setNotice('');
    if (item.product_kind === 'pizza') {
      setPizzaModal({
        open: true,
        productId: item.id,
        initialTab: initialPizzaTab,
      });
      return;
    }
    if (item.product_kind === 'combo') {
      setComboModal({
        open: true,
        productId: item.id,
      });
      return;
    }
    setProductModal({
      open: true,
      productId: item.id,
    });
  }

  async function handleDuplicateItem(item: UnifiedCatalogItem) {
    if (actionBusyRef.current) return;
    actionBusyRef.current = true;
    const epoch = copyEpochRef.current;
    const contextStore = storeId;
    const reqKey = `${tenantId}:${storeId}:${item.id}`;
    const requestId = copyRequestsRef.current.get(reqKey) ?? crypto.randomUUID();
    copyRequestsRef.current.set(reqKey, requestId);
    setError('');
    setNotice('');
    try {
      if (item.product_kind === 'combo') {
        const res = await apiClient<{ productId: string }>(`/catalog/combos/${item.id}/duplicate`, {
          tenantId,
          storeId,
          method: 'POST',
          body: JSON.stringify({ requestId }),
        });
        if (copyEpochRef.current !== epoch || localStorage.getItem('saas_store_id') !== contextStore) {
          return;
        }
        copyRequestsRef.current.delete(reqKey);
        await refreshAll();
        setComboModal({ open: true, productId: res.productId });
      } else if (item.product_kind === 'simple') {
        const res = await apiClient<{ id: string }>(`/catalog/products/${item.id}/duplicate`, {
          tenantId,
          storeId,
          method: 'POST',
          body: JSON.stringify({ requestId }),
        });
        if (copyEpochRef.current !== epoch || localStorage.getItem('saas_store_id') !== contextStore) {
          return;
        }
        copyRequestsRef.current.delete(reqKey);
        await refreshAll();
        setProductModal({ open: true, productId: res.id });
      }
    } catch (err) {
      if (copyEpochRef.current === epoch) {
        setError(err instanceof Error ? err.message : 'Não foi possível duplicar este item.');
      }
    } finally {
      actionBusyRef.current = false;
    }
  }

  async function handleChangeStatus(item: UnifiedCatalogItem, nextNormalized: 'active' | 'paused' | 'archived') {
    if (actionBusyRef.current || (isAssistedEdit && item.product_kind === 'simple')) return;
    if (
      nextNormalized === 'archived' &&
      !window.confirm(`Arquivar "${item.name}"? Os pedidos anteriores serão preservados.`)
    ) {
      return;
    }
    actionBusyRef.current = true;
    setError('');
    setNotice('');
    try {
      if (item.product_kind === 'pizza') {
        const pizzaRow = await apiClient<{ revision: number }>(`/catalog/pizzas/${item.id}`, {
          tenantId,
          storeId,
        });
        const target =
          nextNormalized === 'active'
            ? 'published'
            : nextNormalized === 'paused'
              ? 'paused'
              : 'archived';
        await apiClient(`/catalog/pizzas/${item.id}/status`, {
          tenantId,
          storeId,
          method: 'PUT',
          body: JSON.stringify({ expectedRevision: pizzaRow.revision, status: target }),
        });
      } else if (item.product_kind === 'combo') {
        const target =
          nextNormalized === 'active'
            ? 'published'
            : nextNormalized === 'paused'
              ? 'paused'
              : 'archived';
        await apiClient(`/catalog/combos/${item.id}/status`, {
          tenantId,
          storeId,
          method: 'PUT',
          body: JSON.stringify({ status: target }),
        });
      } else {
        const prod = await apiClient<{
          name: string;
          category_id: string;
          description: string | null;
          position: number;
          updated_at?: string;
        }>(`/catalog/products/${item.id}`, { tenantId, storeId });
        const target =
          nextNormalized === 'active'
            ? 'active'
            : nextNormalized === 'paused'
              ? 'inactive'
              : 'archived';
        await apiClient(`/catalog/products/${item.id}`, {
          tenantId,
          storeId,
          method: 'PUT',
          body: JSON.stringify({
            name: prod.name,
            category_id: prod.category_id,
            description: prod.description,
            position: prod.position,
            status: target,
            ...(prod.updated_at ? { expectedUpdatedAt: prod.updated_at } : {}),
          }),
        });
      }
      await refreshAll();
      setNotice(
        nextNormalized === 'active'
          ? `"${item.name}" ativado.`
          : nextNormalized === 'paused'
            ? `"${item.name}" pausado.`
            : `"${item.name}" arquivado.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível atualizar a situação.');
    } finally {
      actionBusyRef.current = false;
    }
  }

  async function handleSaveLabels(event: React.FormEvent) {
    event.preventDefault();
    if (!labelsModal || labelsSaving) return;
    setLabelsSaving(true);
    setError('');
    try {
      await apiClient(`/catalog/labels/products/${labelsModal.productId}`, {
        tenantId,
        storeId,
        method: 'PUT',
        body: JSON.stringify({ labelIds: selectedLabelIds }),
      });
      setNotice(`Etiquetas de "${labelsModal.productName}" atualizadas.`);
      setLabelsModal(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar etiquetas.');
    } finally {
      setLabelsSaving(false);
    }
  }

  // Determine smart primary CTA based on active filter or selected category's default_product_kind
  const effectiveCreateKind: CategoryDefaultProductKind = React.useMemo(() => {
    if (kindFilter === 'pizza') return 'pizza';
    if (kindFilter === 'combo') return 'combo';
    if (kindFilter === 'simple') return 'simple';
    if (selectedCategory) return selectedCategory.default_product_kind ?? 'simple';
    return 'simple';
  }, [kindFilter, selectedCategory]);

  const primaryCreateLabel =
    effectiveCreateKind === 'pizza'
      ? 'Nova pizza'
      : effectiveCreateKind === 'combo'
        ? 'Novo combo'
        : effectiveCreateKind === 'mixed'
          ? 'Novo item'
          : 'Novo produto';

  const canShowPrimaryCreate =
    effectiveCreateKind === 'simple'
      ? canCreate
      : effectiveCreateKind === 'mixed'
        ? canCreate || canCommercial
        : canCommercial;

  const altCreateDetailsRef = React.useRef<HTMLDetailsElement>(null);
  const moreActionsRef = React.useRef<HTMLDetailsElement>(null);
  const hasMobileMore = !fixedKind || (canCreate && canUpdate && !isAssistedEdit);
  const hasSecondaryActions = (!fixedKind && bulk.canOrder) || bulk.canManage || hasMobileMore;
  const activeMobileFilters = Number(Boolean(!fixedKind&&kindFilter))+Number(Boolean(statusFilter))+Number(Boolean(availabilityFilter));

  if (contextLoading) {
    return <p className="text-sm text-muted-foreground">Carregando catálogo...</p>;
  }
  if (!catalogEnabled) {
    return (
      <p
        role="status"
        className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground"
      >
        O módulo de catálogo não está disponível para esta empresa.
      </p>
    );
  }
  if (!canView) {
    return (
      <p role="alert" className="rounded-xl border border-border bg-card p-6 text-sm">
        Você não tem permissão para consultar o catálogo.
      </p>
    );
  }
  if (!storeId) {
    return (
      <p role="alert" className="rounded-xl border border-border bg-card p-6 text-sm">
        Selecione uma loja para continuar.
      </p>
    );
  }

  return (
    <div className="min-w-0 space-y-3 sm:space-y-5">
      <PageHeader className="gap-2 sm:gap-4"
        eyebrow="Cardápio"
        title={fixedKind==='combo'?'Combos':'Produtos'}
        description={fixedKind==='combo'?'Crie e gerencie suas combinações de produtos e pizzas.':`Gerencie seu cardápio · Unidade: ${storeName}`}
        action={
          <div data-testid="product-toolbar" className="flex w-full min-w-0 flex-col gap-1.5 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
            {hasSecondaryActions && (
            <div className="order-2 flex w-full min-w-0 flex-nowrap items-start gap-1.5 sm:contents">
            {!fixedKind&&bulk.canOrder&&<Button type="button" variant="outline" className="min-h-11 min-w-0 flex-1 gap-1 px-1.5 text-xs sm:flex-none sm:min-h-10 sm:gap-1.5 sm:px-4 sm:text-sm" aria-label={orderCategories?'Concluir ordenação':'Ordenar categorias'} aria-expanded={orderCategories} disabled={bulk.busy||bulk.active} onClick={()=>setOrderCategories(v=>!v)}><GripVertical size={16} className="shrink-0"/><span className="sm:hidden">{orderCategories?'Concluir':'Ordenar'}</span><span className="hidden sm:inline">{orderCategories?'Concluir ordenação':'Ordenar categorias'}</span></Button>}
            {bulk.canManage&&<Button type="button" variant={bulk.active?'primary':'outline'} className="min-h-11 min-w-0 flex-1 gap-1 px-1.5 text-xs sm:flex-none sm:min-h-10 sm:gap-1.5 sm:px-4 sm:text-sm" aria-label={bulk.active?'Concluir seleção':'Selecionar produtos'} aria-pressed={bulk.active} disabled={bulk.busy||orderCategories} onClick={bulk.toggleMode}><CheckSquare size={16} className="shrink-0"/><span className="sm:hidden">{bulk.active?'Concluir':'Selecionar'}</span><span className="hidden sm:inline">{bulk.active?'Concluir seleção':'Selecionar produtos'}</span></Button>}
            {hasMobileMore&&<details ref={moreActionsRef} className="relative min-w-0 flex-1 sm:hidden">
              <summary aria-label="Mais ações do cardápio" className="flex min-h-11 cursor-pointer list-none items-center justify-center gap-1 rounded-md border border-input bg-background px-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden"><MoreHorizontal size={17} className="shrink-0"/> Mais</summary>
              <div className="absolute right-0 z-40 mt-1 w-56 max-w-[calc(100vw-32px)] rounded-xl border border-border bg-popover p-1.5 shadow-xl">
                {!fixedKind&&<button type="button" onClick={()=>{if(moreActionsRef.current)moreActionsRef.current.open=false;setFlavorsModalOpen(true);}} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-muted"><Utensils size={16} className="shrink-0 text-primary"/> Sabores de pizza {typeof totals?.flavors_total==='number'&&<span className="ml-auto rounded bg-muted px-1.5 text-xs">{totals.flavors_total}</span>}</button>}
                {canCreate&&canUpdate&&!isAssistedEdit&&<Link href="/catalog/import" onClick={()=>{if(moreActionsRef.current)moreActionsRef.current.open=false;}} className="flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-muted"><FileSpreadsheet size={16} className="shrink-0 text-primary"/> Importar cardápio</Link>}
                {!fixedKind&&canCreate&&<button type="button" onClick={()=>{if(moreActionsRef.current)moreActionsRef.current.open=false;setCategoryModal({open:true,category:null});}} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-muted"><FolderPlus size={16} className="shrink-0 text-primary"/> Nova categoria</button>}
              </div>
            </details>}
            </div>
            )}
            {!fixedKind&&<Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setFlavorsModalOpen(true)}
              className="hidden gap-1.5 sm:inline-flex"
            >
              <Utensils className="h-4 w-4 text-primary" />
              <span>Sabores de pizza</span>
              {typeof totals?.flavors_total === 'number' && (
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-bold">
                  {totals.flavors_total}
                </span>
              )}
            </Button>}

            {canCreate && canUpdate && !isAssistedEdit && (
              <Link
                href="/catalog/import"
                className="hidden h-8 items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 text-xs font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 sm:inline-flex"
              >
                <FileSpreadsheet className="h-4 w-4 text-primary" />
                <span>Importar cardápio</span>
              </Link>
            )}

            {!fixedKind&&canCreate && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCategoryModal({ open: true, category: null })}
                className="hidden gap-1.5 sm:inline-flex"
              >
                <FolderPlus className="h-4 w-4" />
                Nova categoria
              </Button>
            )}

            {canShowPrimaryCreate && (
              <div className="order-1 flex w-full min-w-0 items-center sm:order-none sm:w-auto">
                <Button
                  type="button"
                  onClick={() =>
                    openCreationForKind(
                      effectiveCreateKind,
                      selectedCategory?.id,
                      selectedCategory?.name,
                    )
                  }
                  className={fixedKind?"min-h-11 flex-1 gap-1.5 sm:flex-none":"min-h-11 flex-1 gap-1.5 rounded-r-none sm:flex-none"}
                >
                  <Plus className="h-4 w-4" />
                  {primaryCreateLabel}
                </Button>
                {!fixedKind&&<details ref={altCreateDetailsRef} className="relative">
                  <summary
                    aria-label="Mais opções de criação no cardápio"
                    className="grid h-11 w-10 cursor-pointer list-none place-items-center rounded-r-lg border border-l-0 border-primary bg-primary text-primary-foreground hover:bg-primary/90 [&::-webkit-details-marker]:hidden"
                  >
                    <ChevronDown className="h-4 w-4" />
                  </summary>
                  <div className="absolute right-0 z-30 mt-1 w-56 rounded-xl border border-border bg-popover p-1.5 shadow-xl">
                    {canCreate && (
                      <button
                        type="button"
                        onClick={() => {
                          if (altCreateDetailsRef.current) altCreateDetailsRef.current.open = false;
                          openCreationForKind('simple', selectedCategory?.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium hover:bg-muted sm:text-sm"
                      >
                        <Package className="h-4 w-4 text-muted-foreground" />
                        Novo produto tradicional
                      </button>
                    )}
                    {canCommercial && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            if (altCreateDetailsRef.current) {
                              altCreateDetailsRef.current.open = false;
                            }
                            openCreationForKind('pizza', selectedCategory?.id);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium hover:bg-muted sm:text-sm"
                        >
                          <Utensils className="h-4 w-4 text-primary" />
                          Nova pizza
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (altCreateDetailsRef.current) {
                              altCreateDetailsRef.current.open = false;
                            }
                            openCreationForKind('combo', selectedCategory?.id);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium hover:bg-muted sm:text-sm"
                        >
                          <Layers className="h-4 w-4 text-primary" />
                          Novo combo
                        </button>
                      </>
                    )}
                    {canCreate && (
                      <button
                        type="button"
                        onClick={() => {
                          if (altCreateDetailsRef.current) altCreateDetailsRef.current.open = false;
                          setCategoryModal({ open: true, category: null });
                        }}
                        className="mt-1 flex w-full items-center gap-2 border-t border-border pt-2 rounded-b-lg px-3 py-2 text-left text-xs font-medium hover:bg-muted sm:text-sm"
                      >
                        <FolderPlus className="h-4 w-4 text-muted-foreground" />
                        Nova categoria
                      </button>
                    )}
                  </div>
                </details>}
              </div>
            )}
          </div>
        }
      />

      {(error || contextError || unifiedQuery.error) && (
        <p
          role="alert"
          className="rounded-xl border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error || contextError || unifiedQuery.error?.message}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm font-medium text-emerald-700 dark:text-emerald-300"
        >
          {notice}
        </p>
      )}

      {orderCategories&&bulk.canOrder&&<CatalogOrganizationPanel key={tenantId+':'+storeId+':order'} request={organizationRequest} fixedCategories reorderOnly onChanged={refreshAll}/>}
      {/* Navegação horizontal de categorias no Mobile / Tablet (< lg) */}
      <div className="min-w-0 space-y-2 lg:hidden">
        <div
          aria-label="Categorias do cardápio"
          className="flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]"
        >
          <button
            type="button"
            onClick={() => {
              setSelectedCategoryId('');
              setOffset(0);
            }}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
              selectedCategoryId === ''
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-card text-foreground hover:bg-muted'
            }`}
          >
            Todas ({totals?.total ?? 0})
          </button>
          {categories.map((cat) => {
            const active = selectedCategoryId === cat.id;
            const kindBadge = KIND_BADGE_LABELS[cat.default_product_kind];
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setSelectedCategoryId(cat.id);
                  setOffset(0);
                }}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-foreground hover:bg-muted'
                }`}
              >
                {!cat.active && (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                )}
                <span>{cat.name}</span>
                {kindBadge && (
                  <span className="rounded bg-black/10 px-1 text-[10px] dark:bg-white/15">
                    {kindBadge}
                  </span>
                )}
                <span className="opacity-75">({cat.product_count})</span>
              </button>
            );
          })}
          {canCreate && (
            <button
              type="button"
              onClick={() => setCategoryModal({ open: true, category: null })}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-dashed border-primary/50 bg-primary/5 px-3 py-1.5 text-xs font-semibold text-primary"
            >
              <Plus className="h-3.5 w-3.5" />
              Categoria
            </button>
          )}
        </div>

        {selectedCategory && canUpdate && (
          <div className="flex items-center justify-between rounded-xl border border-border bg-card px-3 py-2 text-xs">
            <span className="truncate font-medium text-foreground">
              Categoria: <strong>{selectedCategory.name}</strong>
              {!selectedCategory.active ? ' (Inativa)' : ''}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => setCategoryModal({ open: true, category: selectedCategory })}
            >
              <Edit3 className="h-3.5 w-3.5" />
              Editar categoria
            </Button>
          </div>
        )}
      </div>

      {/* Layout principal: Sidebar de Categorias (desktop) + Lista de Produtos */}
      <div className="grid items-start gap-4 lg:grid-cols-[248px_minmax(0,1fr)] xl:grid-cols-[264px_minmax(0,1fr)] xl:gap-5">
        {/* Sidebar de categorias no Desktop */}
        <aside
          aria-label="Navegação de categorias"
          className="hidden rounded-2xl border border-border bg-card p-3 shadow-sm lg:sticky lg:top-20 lg:block lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto"
        >
          <div className="mb-2 flex items-center justify-between px-2">
            <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Categorias
            </span>
            {canCreate && (
              <button
                type="button"
                onClick={() => setCategoryModal({ open: true, category: null })}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-primary hover:bg-primary/10"
              >
                <Plus className="h-3.5 w-3.5" />
                Nova
              </button>
            )}
          </div>

          <div className="space-y-1">
            <button
              type="button"
              onClick={() => {
                setSelectedCategoryId('');
                setOffset(0);
              }}
              className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm font-semibold transition-colors ${
                selectedCategoryId === ''
                  ? 'bg-primary text-primary-foreground'
                  : 'text-foreground hover:bg-muted'
              }`}
            >
              <span>Todas as categorias</span>
              <span className="rounded-full bg-black/10 px-2 py-0.5 text-xs dark:bg-white/15">
                {totals?.total ?? 0}
              </span>
            </button>

            {categories.map((cat) => {
              const selected = selectedCategoryId === cat.id;
              const kindBadge = KIND_BADGE_LABELS[cat.default_product_kind];
              return (
                <div
                  key={cat.id}
                  className={`group flex items-center justify-between gap-1 rounded-xl px-2.5 py-1.5 transition-colors ${
                    selected ? 'bg-primary/12 text-primary' : 'hover:bg-muted/70'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCategoryId(cat.id);
                      setOffset(0);
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          cat.active ? 'bg-emerald-500' : 'bg-amber-500'
                        }`}
                        title={cat.active ? 'Categoria ativa' : 'Categoria inativa'}
                      />
                      <span className="truncate text-sm font-medium text-foreground">
                        {cat.name}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 pl-3.5 text-[11px] text-muted-foreground">
                      <span>
                        {cat.product_count} {cat.product_count === 1 ? 'item' : 'itens'}
                      </span>
                      {kindBadge && (
                        <span className="rounded bg-muted px-1.5 py-0.2 font-semibold text-foreground">
                          {kindBadge}
                        </span>
                      )}
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center opacity-80 group-hover:opacity-100">
                    {canUpdate && (
                      <button
                        type="button"
                        aria-label={`Editar categoria ${cat.name}`}
                        title="Editar categoria"
                        onClick={() => setCategoryModal({ open: true, category: cat })}
                        className="grid h-7 w-7 place-items-center rounded-lg text-muted-foreground hover:bg-background hover:text-foreground"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {(canCreate || canCommercial) && (
                      <button
                        type="button"
                        aria-label={`Novo item em ${cat.name}`}
                        title={`Adicionar em ${cat.name}`}
                        onClick={() =>
                          openCreationForKind(fixedKind??cat.default_product_kind, cat.id, cat.name)
                        }
                        className="grid h-7 w-7 place-items-center rounded-lg text-primary hover:bg-background"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </aside>

        {/* Coluna Principal: Filtros + Itens Agrupados por Categoria */}
        <section className="min-w-0 space-y-4">
          {/* Barra de busca e filtros */}
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl border border-border bg-card p-2 shadow-sm sm:grid-cols-2 sm:rounded-2xl sm:p-3 lg:flex lg:flex-wrap lg:items-center">
            <label className="relative min-w-0 sm:col-span-2 lg:min-w-[220px] lg:flex-1">
              <span className="sr-only">Buscar produto</span>
              <Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted-foreground sm:top-2.5" />
              <Input
                id="search"
                value={search}
                onChange={(e) => {
                  setOffset(0);
                  setSearch(e.target.value);
                }}
                placeholder="Buscar no cardápio"
                className="h-11 pl-9 text-sm sm:h-9"
              />
            </label>

            <Button type="button" variant="outline" aria-expanded={mobileFiltersOpen} aria-controls="product-filters" className="min-h-11 gap-1 px-2.5 text-xs sm:hidden" onClick={()=>setMobileFiltersOpen(v=>!v)}><SlidersHorizontal size={15}/> Filtros{activeMobileFilters>0&&<span className="rounded-full bg-primary px-1.5 text-primary-foreground">{activeMobileFilters}</span>}</Button>
            <div id="product-filters" className={`col-span-2 min-w-0 gap-2 ${mobileFiltersOpen?'grid':'hidden'} sm:contents`}>
            <label className="sr-only" htmlFor="filter-kind">
              Tipo de produto
            </label>
            <select
              id="filter-kind"
              aria-label="Tipo de produto"
              className={selectClass}
              disabled={Boolean(fixedKind)}
              value={kindFilter}
              onChange={(e) => {
                setOffset(0);
                setKindFilter(e.target.value as '' | 'simple' | 'pizza' | 'combo');
              }}
            >
              <option value="">Todos os tipos</option>
              <option value="simple">Tradicionais ({totals?.simple ?? 0})</option>
              <option value="pizza">Pizzas ({totals?.pizza ?? 0})</option>
              <option value="combo">Combos ({totals?.combo ?? 0})</option>
            </select>

            <label className="sr-only" htmlFor="filter-status">
              Situação
            </label>
            <select
              id="filter-status"
              aria-label="Situação"
              className={selectClass}
              value={statusFilter}
              onChange={(e) => {
                setOffset(0);
                setStatusFilter(
                  e.target.value as '' | 'active' | 'draft' | 'paused' | 'archived',
                );
              }}
            >
              <option value="">Todas as situações</option>
              <option value="active">Publicados / Ativos</option>
              <option value="draft">Em rascunho</option>
              <option value="paused">Pausados / Inativos</option>
              <option value="archived">Arquivados</option>
            </select>

            <label className="sr-only" htmlFor="filter-availability">
              Disponibilidade
            </label>
            <select
              id="filter-availability"
              aria-label="Disponibilidade"
              className={selectClass}
              value={availabilityFilter}
              onChange={(e) => {
                setOffset(0);
                setAvailabilityFilter(
                  e.target.value as '' | 'available' | 'unavailable' | 'unsellable',
                );
              }}
            >
              <option value="">Todas as disponibilidades</option>
              <option value="available">Disponível na loja</option>
              <option value="unavailable">Indisponível na loja</option>
              <option value="unsellable">Com bloqueio de venda</option>
            </select>
            {activeMobileFilters>0&&<Button type="button" variant="ghost" size="sm" className="sm:hidden" onClick={()=>{setKindFilter(fixedKind??'');setStatusFilter('');setAvailabilityFilter('');setOffset(0);}}>Limpar filtros</Button>}
            </div>
          </div>

          {/* Lista agrupada */}
          <ProductBulkToolbar bulk={bulk} visible={items}/>
          {selectedCategory&&bulk.active&&<ProductCategorySelection bulk={bulk} id={selectedCategory.id} name={selectedCategory.name} archivedOnly={statusFilter==='archived'} fixedKind={fixedKind}/>}
          {unifiedQuery.isLoading ? (
            <div className="rounded-2xl border border-border bg-card p-10 text-center text-sm text-muted-foreground">
              Carregando itens do cardápio...
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border bg-card px-6 py-14 text-center">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
                <Package className="h-5 w-5" />
              </span>
              <p className="mt-4 text-sm font-semibold text-foreground">
                Nenhum item encontrado no cardápio
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Ajuste os filtros acima ou cadastre um novo produto, pizza ou combo.
              </p>
              {(search || kindFilter || statusFilter || availabilityFilter || selectedCategoryId) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  onClick={() => {
                    setSearch('');
                    setKindFilter(fixedKind??'');
                    setStatusFilter('');
                    setAvailabilityFilter('');
                    setSelectedCategoryId('');
                    setOffset(0);
                  }}
                >
                  Limpar filtros
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {groupedSections.map((group) => {
                const isCollapsed = collapsedCategories.has(group.categoryId);
                const kindBadge = KIND_BADGE_LABELS[group.categoryDefaultKind];

                return (
                  <div
                    key={group.categoryId}
                    className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm"
                  >
                    {/* Cabeçalho expansível da categoria */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-muted/30 px-2.5 py-2.5 sm:px-4 sm:py-3">
                      <button
                        type="button"
                        aria-expanded={!isCollapsed}
                        onClick={() =>
                          setCollapsedCategories((prev) => {
                            const next = new Set(prev);
                            if (next.has(group.categoryId)) next.delete(group.categoryId);
                            else next.add(group.categoryId);
                            return next;
                          })
                        }
                        className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 text-left sm:gap-2"
                      >
                        {isCollapsed ? (
                          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                        )}
                        <div className="min-w-0 flex-1 sm:flex sm:flex-wrap sm:items-center sm:gap-2">
                        <h2 className="break-words text-sm font-bold leading-tight text-foreground [overflow-wrap:anywhere] sm:text-base">
                          {group.categoryName}
                        </h2>
                        <div className="mt-1 flex flex-wrap items-center gap-1 sm:mt-0">
                        {!group.categoryActive && (
                          <Badge
                            variant="outline"
                            className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                          >
                            Categoria inativa
                          </Badge>
                        )}
                        {kindBadge && (
                          <Badge variant="outline" className="text-[10px]">
                            {kindBadge}
                          </Badge>
                        )}
                        <span className="text-xs text-muted-foreground">
                          ({group.items.length})
                        </span>
                        </div>
                        </div>
                      </button>

                      {!bulk.active&&<div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
                        {group.overview && canUpdate && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={`Editar categoria no grupo ${group.categoryName}`}
                            title="Editar categoria"
                            className="h-11 w-11 gap-1 px-0 text-xs sm:h-7 sm:w-auto sm:px-2"
                            onClick={() =>
                              setCategoryModal({ open: true, category: group.overview })
                            }
                          >
                            <Edit3 className="h-3 w-3" />
                            <span className="hidden sm:inline">Categoria</span>
                          </Button>
                        )}
                        {(canCreate || canCommercial) && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={`Adicionar item em ${group.categoryName}`}
                            title="Adicionar item"
                            className="h-11 w-11 gap-1 px-0 text-xs sm:h-7 sm:w-auto sm:px-2.5"
                            onClick={() =>
                              openCreationForKind(
                                group.categoryDefaultKind,
                                group.categoryId,
                                group.categoryName,
                              )
                            }
                          >
                            <Plus className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">Adicionar</span>
                          </Button>
                        )}
                      </div>}
                      {bulk.active&&!selectedCategory&&<div className="w-full min-w-0 sm:w-auto"><ProductCategorySelection bulk={bulk} id={group.categoryId} name={group.categoryName} archivedOnly={statusFilter==='archived'} fixedKind={fixedKind}/></div>}
                    </div>

                    {/* Linhas de produtos da categoria */}
                    {!isCollapsed && (
                      <div className="divide-y divide-border">
                        {group.items.map((item) => {
                          const complementsOpen = expandedComplements.has(item.id);
                          const priceLabel = formatPriceDisplay(item);
                          const hasKnownStoreAvail = typeof item.available_in_store === 'boolean';
                          const supportsInlineComplements =
                            item.product_kind === 'simple' || item.product_kind === 'pizza';
                          const showExternalStorePrices =
                            item.product_kind === 'pizza' && canStoreCommercial;
                          const canToggleStatus =
                            (item.product_kind === 'simple' ? canUpdate && !isAssistedEdit : canCommercial) &&
                            (item.commercial_status === 'active' ||
                              item.commercial_status === 'paused');
                          const itemMenuKey = `${item.product_kind}:${item.id}`;

                          const rowActions: ActionItem[] = [];
                          if (item.product_kind === 'pizza') {
                            if (canCommercial) {
                              rowActions.push({
                                label: 'Configurar pizza',
                                run: () => openEditorForItem(item, 'info'),
                              });
                            }
                            if (canStoreCommercial && !showExternalStorePrices) {
                              rowActions.push({
                                label: 'Disponibilidade e preços',
                                run: () => openEditorForItem(item, 'store'),
                              });
                            }
                            if (canCommercial) {
                              rowActions.push({
                                label: 'Etiquetas comerciais',
                                run: () =>
                                  setLabelsModal({
                                    open: true,
                                    productId: item.id,
                                    productName: item.name,
                                  }),
                              });
                              if (
                                !canToggleStatus &&
                                (item.commercial_status === 'active' ||
                                  item.commercial_status === 'paused')
                              ) {
                                rowActions.push({
                                  label:
                                    item.commercial_status === 'active'
                                      ? 'Pausar pizza'
                                      : 'Retomar pizza',
                                  run: () =>
                                    void handleChangeStatus(
                                      item,
                                      item.commercial_status === 'active' ? 'paused' : 'active',
                                    ),
                                });
                              }
                              if (item.commercial_status !== 'archived') {
                                rowActions.push({
                                  label: 'Arquivar pizza',
                                  destructive: true,
                                  run: () => void handleChangeStatus(item, 'archived'),
                                });
                              }
                            }
                          } else if (item.product_kind === 'combo') {
                            if (canCommercial || canStoreCommercial) {
                              rowActions.push({
                                label: 'Editar combo',
                                run: () => openEditorForItem(item),
                              });
                            }
                            if (canCommercial) {
                              rowActions.push({
                                label: 'Duplicar combo',
                                run: () => void handleDuplicateItem(item),
                              });
                              rowActions.push({
                                label: 'Etiquetas comerciais',
                                run: () =>
                                  setLabelsModal({
                                    open: true,
                                    productId: item.id,
                                    productName: item.name,
                                  }),
                              });
                              if (
                                !canToggleStatus &&
                                (item.commercial_status === 'active' ||
                                  item.commercial_status === 'paused')
                              ) {
                                rowActions.push({
                                  label:
                                    item.commercial_status === 'active'
                                      ? 'Pausar combo'
                                      : 'Ativar combo',
                                  run: () =>
                                    void handleChangeStatus(
                                      item,
                                      item.commercial_status === 'active' ? 'paused' : 'active',
                                    ),
                                });
                              }
                              if (item.commercial_status !== 'archived') {
                                rowActions.push({
                                  label: 'Arquivar combo',
                                  destructive: true,
                                  run: () => void handleChangeStatus(item, 'archived'),
                                });
                              }
                            }
                          } else {
                            if (canUpdate) {
                              rowActions.push({
                                label: 'Editar produto',
                                run: () => openEditorForItem(item),
                              });
                            }
                            if (canCreate && canModifiers && canCommercial) {
                              rowActions.push({
                                label: 'Duplicar produto',
                                run: () => void handleDuplicateItem(item),
                              });
                            }
                            if (canCommercial) {
                              rowActions.push({
                                label: 'Etiquetas comerciais',
                                run: () =>
                                  setLabelsModal({
                                    open: true,
                                    productId: item.id,
                                    productName: item.name,
                                  }),
                              });
                            }
                            if (canUpdate && !isAssistedEdit) {
                              if (
                                !canToggleStatus &&
                                (item.commercial_status === 'active' ||
                                  item.commercial_status === 'paused')
                              ) {
                                rowActions.push({
                                  label:
                                    item.commercial_status === 'active'
                                      ? 'Pausar produto'
                                      : 'Ativar produto',
                                  run: () =>
                                    void handleChangeStatus(
                                      item,
                                      item.commercial_status === 'active' ? 'paused' : 'active',
                                    ),
                                });
                              }
                              if (item.commercial_status !== 'archived') {
                                rowActions.push({
                                  label: 'Arquivar produto',
                                  destructive: true,
                                  run: () => void handleChangeStatus(item, 'archived'),
                                });
                              }
                            }
                          }

                          const structureSummary =
                            item.product_kind === 'pizza'
                              ? [
                                  `${item.sizes_count ?? 0} ${
                                    item.sizes_count === 1 ? 'tamanho' : 'tamanhos'
                                  }`,
                                  `${item.active_flavors_count ?? 0}/${
                                    item.flavors_count ?? 0
                                  } sabores ativos`,
                                  item.pricing_policy === 'proportional'
                                    ? 'Média proporcional'
                                    : 'Maior preço',
                                ].join(' · ')
                              : item.product_kind === 'combo'
                                ? `${item.combo_groups_count ?? 0} ${
                                    item.combo_groups_count === 1
                                      ? 'grupo no combo'
                                      : 'grupos no combo'
                                  }`
                                : item.sales_mode === 'single'
                                  ? 'Preço único'
                                  : `${item.variants_count ?? 0} ${
                                      item.variants_count === 1 ? 'opção' : 'opções'
                                    }`;

                          return (
                            <article key={item.id} className="min-w-0">
                              <div className="flex flex-col gap-2 px-3 py-3 sm:gap-3 sm:px-4 sm:py-3.5 md:flex-row md:items-center md:justify-between md:gap-4 md:px-5">
                                {/* Esquerda: miniatura + nome + resumo técnico/comercial */}
                                <div className="flex min-w-0 flex-1 items-start gap-2 sm:gap-3.5">
                                  <ProductBulkCheckbox bulk={bulk} item={item}/>
                                  <div className={bulk.active?'hidden shrink-0 sm:block':'shrink-0'}>
                                  {item.image_url ? (
                                    <img
                                      src={item.image_url}
                                      alt={`Foto de ${item.name}`}
                                      className="h-12 w-12 shrink-0 rounded-xl border border-border object-cover sm:h-14 sm:w-14"
                                    />
                                  ) : (
                                    <span
                                      aria-label="Sem imagem"
                                      className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground sm:h-14 sm:w-14"
                                    >
                                      {item.product_kind === 'pizza' ? (
                                        <Utensils className="h-5 w-5 text-primary" />
                                      ) : item.product_kind === 'combo' ? (
                                        <Layers className="h-5 w-5 text-primary" />
                                      ) : (
                                        <Package className="h-5 w-5" />
                                      )}
                                    </span>
                                  )}
                                  </div>

                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => openEditorForItem(item)}
                                        className="min-w-0 break-words text-left text-sm font-bold leading-snug [overflow-wrap:anywhere] text-foreground hover:text-primary sm:text-[15px]"
                                      >
                                        {item.name}
                                      </button>
                                      {item.product_kind === 'pizza' && (
                                        <Badge variant="outline" className="text-[10px]">
                                          Pizza
                                        </Badge>
                                      )}
                                      {item.product_kind === 'combo' && (
                                        <Badge variant="outline" className="text-[10px]">
                                          Combo
                                        </Badge>
                                      )}
                                      <Badge
                                        variant={
                                          item.commercial_status === 'active'
                                            ? 'default'
                                            : 'outline'
                                        }
                                        className="text-[10px]"
                                      >
                                        {COMMERCIAL_STATUS_LABELS[item.commercial_status] ??
                                          item.raw_status}
                                      </Badge>
                                      {item.has_unpublished_changes && (
                                        <Badge
                                          variant="outline"
                                          className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                                        >
                                          Rascunho pendente
                                        </Badge>
                                      )}
                                    </div>

                                    <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                                      {structureSummary}
                                      {item.description ? ` · ${item.description}` : ''}
                                    </p>

                                    {/* Disponibilidade efetiva na unidade */}
                                    <div className="flex flex-wrap items-center gap-2 text-xs">
                                      {!hasKnownStoreAvail ? (
                                        <span className="text-muted-foreground">
                                          Disponibilidade não informada
                                        </span>
                                      ) : item.sellable_now ? (
                                        <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                          Disponível na loja
                                        </span>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-300">
                                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                          {item.unavailable_reason ||
                                            (item.available_in_store
                                              ? 'Indisponível para venda'
                                              : 'Indisponível na loja')}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                {/* Direita: Preço comercial real + Ações rápidas + Menu */}
                                <div className="flex flex-wrap items-center justify-between gap-2.5 md:shrink-0 md:justify-end">
                                  <div className="text-left md:min-w-[110px] md:text-right">
                                    <strong className="block text-sm font-bold tabular-nums text-foreground">
                                      {priceLabel}
                                    </strong>
                                  </div>

                                  {!bulk.active&&<div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                    {supportsInlineComplements && (
                                      <Button
                                        type="button"
                                        variant={complementsOpen ? 'primary' : 'outline'}
                                        size="sm"
                                        aria-expanded={complementsOpen}
                                        onClick={() =>
                                          setExpandedComplements((prev) => {
                                            const next = new Set(prev);
                                            if (next.has(item.id)) next.delete(item.id);
                                            else next.add(item.id);
                                            return next;
                                          })
                                        }
                                        className="h-8 gap-1 px-2.5 text-xs"
                                      >
                                        <SlidersHorizontal className="h-3.5 w-3.5" />
                                        <span>Complementos ({item.modifier_groups_count})</span>
                                      </Button>
                                    )}

                                    {showExternalStorePrices && (
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={() => openEditorForItem(item, 'store')}
                                        className="inline-flex h-8 gap-1 px-2.5 text-xs"
                                      >
                                        <Store className="h-3.5 w-3.5" />
                                        <span>Unidade e preços</span>
                                      </Button>
                                    )}

                                    {canToggleStatus && (
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={() =>
                                          void handleChangeStatus(
                                            item,
                                            item.commercial_status === 'active'
                                              ? 'paused'
                                              : 'active',
                                          )
                                        }
                                        className="inline-flex h-8 gap-1 px-2.5 text-xs"
                                      >
                                        {item.commercial_status === 'active' ? (
                                          <>
                                            <Pause className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                                            <span>Pausar</span>
                                          </>
                                        ) : (
                                          <>
                                            <Play className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                                            <span>Ativar</span>
                                          </>
                                        )}
                                      </Button>
                                    )}

                                    <RowActionsMenu
                                      label={item.name}
                                      actions={rowActions}
                                      isOpen={openMenuId === itemMenuKey}
                                      onOpenChange={(next) =>
                                        setOpenMenuId(next ? itemMenuKey : null)
                                      }
                                    />
                                  </div>}
                                </div>
                              </div>

                              {/* Painel expansível sob demanda de Complementos */}
                              {!bulk.active && supportsInlineComplements && complementsOpen && (
                                <ProductComplementsInline
                                  productId={item.id}
                                  productName={item.name}
                                  onOpenAdvancedComplements={() =>
                                    item.product_kind === 'pizza'
                                      ? openEditorForItem(item, 'complements')
                                      : openEditorForItem(item)
                                  }
                                  onChanged={refreshAll}
                                />
                              )}
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Paginação */}
              {totalItems > PAGE_LIMIT && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card px-5 py-3.5 text-sm text-muted-foreground">
                  <span>
                    {offset + 1}–{Math.min(offset + PAGE_LIMIT, totalItems)} de {totalItems} itens
                  </span>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={offset === 0}
                      onClick={() => setOffset(Math.max(0, offset - PAGE_LIMIT))}
                    >
                      Anterior
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={offset + PAGE_LIMIT >= totalItems}
                      onClick={() => setOffset(offset + PAGE_LIMIT)}
                    >
                      Próxima
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Modal de escolha rápida para Categoria Mista */}
      <ModalForm
        open={typeChooserModal.open}
        onOpenChange={(nextOpen) =>
          setTypeChooserModal((prev) => ({ ...prev, open: nextOpen }))
        }
        title={
          typeChooserModal.categoryName
            ? `Novo item em ${typeChooserModal.categoryName}`
            : 'Que tipo de item deseja criar?'
        }
        description="Escolha o motor ideal para o item que você vai adicionar ao cardápio."
        maxWidth="lg"
        hideFooter
      >
        <div className="grid gap-2.5">
          {canCreate && (
            <button
              type="button"
              onClick={() => {
                const cid = typeChooserModal.categoryId;
                setTypeChooserModal({ open: false });
                openCreationForKind('simple', cid);
              }}
              className="flex items-start gap-3 rounded-xl border border-border bg-card p-3.5 text-left hover:border-primary hover:bg-primary/5"
            >
              <Package className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <div>
                <strong className="block text-sm font-semibold text-foreground">
                  Produto tradicional
                </strong>
                <span className="text-xs text-muted-foreground">
                  Item com preço único ou variações (ex.: Lanches, Bebidas, Porções, Sobremesas).
                </span>
              </div>
            </button>
          )}
          {canCommercial && (
            <>
              <button
                type="button"
                onClick={() => {
                  const cid = typeChooserModal.categoryId;
                  setTypeChooserModal({ open: false });
                  openCreationForKind('pizza', cid);
                }}
                className="flex items-start gap-3 rounded-xl border border-border bg-card p-3.5 text-left hover:border-primary hover:bg-primary/5"
              >
                <Utensils className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                <div>
                  <strong className="block text-sm font-semibold text-foreground">
                    Pizza (inteira ou fracionada)
                  </strong>
                  <span className="text-xs text-muted-foreground">
                    Configurador com tamanhos, divisões (meio a meio, 3 ou 4 partes) e matriz de
                    sabores.
                  </span>
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  const cid = typeChooserModal.categoryId;
                  setTypeChooserModal({ open: false });
                  openCreationForKind('combo', cid);
                }}
                className="flex items-start gap-3 rounded-xl border border-border bg-card p-3.5 text-left hover:border-primary hover:bg-primary/5"
              >
                <Layers className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                <div>
                  <strong className="block text-sm font-semibold text-foreground">
                    Combo promocional
                  </strong>
                  <span className="text-xs text-muted-foreground">
                    Agrupa produtos existentes com preço promocional ou desconto automático.
                  </span>
                </div>
              </button>
            </>
          )}
        </div>
      </ModalForm>

      {/* Modal de Etiquetas Comerciais */}
      <ModalForm
        open={Boolean(labelsModal?.open)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setLabelsModal(null);
        }}
        title={labelsModal ? `Etiquetas comerciais · ${labelsModal.productName}` : 'Etiquetas'}
        description="Selecione até 5 etiquetas ativas para destacar este item nas vitrines e no cardápio."
        maxWidth="md"
        isLoading={labelsSaving}
        onSubmit={handleSaveLabels}
      >
        <div className="space-y-2">
          {availableLabels.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
              Nenhuma etiqueta ativa cadastrada. Crie etiquetas em &ldquo;Vitrines e
              destaques&rdquo;.
            </p>
          ) : (
            availableLabels.map((lbl) => {
              const checked = selectedLabelIds.includes(lbl.id);
              return (
                <label
                  key={lbl.id}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-border px-3 py-2.5 text-sm hover:bg-muted/40"
                >
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && selectedLabelIds.length >= 5}
                      onChange={(e) =>
                        setSelectedLabelIds((prev) =>
                          e.target.checked
                            ? [...prev, lbl.id].slice(0, 5)
                            : prev.filter((id) => id !== lbl.id),
                        )
                      }
                    />
                    <Tag className="h-3.5 w-3.5 text-primary" />
                    <span className="font-medium">{lbl.name}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">{lbl.tone}</span>
                </label>
              );
            })
          )}
        </div>
      </ModalForm>

      {/* Editor de Categoria */}
      {categoryModal.open && (
        <CategoryEditorModal
          open={categoryModal.open}
          onOpenChange={(nextOpen) =>
            setCategoryModal((prev) => ({ ...prev, open: nextOpen }))
          }
          category={categoryModal.category}
          nextPosition={Math.max(-1,...categories.map(c=>c.position))+1}
          onSaved={async (msg) => {
            if (msg) setNotice(msg);
            await refreshAll();
          }}
        />
      )}

      {/* Biblioteca de Sabores */}
      {flavorsModalOpen && (
        <PizzaFlavorsModal
          open={flavorsModalOpen}
          onOpenChange={setFlavorsModalOpen}
          onChanged={refreshAll}
        />
      )}

      {/* Editor de Produto Tradicional */}
      {productModal.open && (
        <ProductEditorModal
          open={productModal.open}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setProductModal({ open: false });
          }}
          tenantId={tenantId}
          storeId={storeId}
          storeName={storeName}
          productId={productModal.productId}
          initialCategoryId={productModal.initialCategoryId}
          userId={userId}
          isAssistedEdit={isAssistedEdit}
          onSaved={async (msg) => {
            if (msg) setNotice(msg);
            await refreshAll();
          }}
        />
      )}

      {/* Editor de Pizza (4 abas + Matriz) */}
      {pizzaModal.open && (
        <PizzaEditorModal
          open={pizzaModal.open}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setPizzaModal({ open: false });
          }}
          storeId={storeId}
          storeName={storeName}
          productId={pizzaModal.productId}
          initialCategoryId={pizzaModal.initialCategoryId}
          initialTab={pizzaModal.initialTab}
          onSaved={async (msg) => {
            if (msg) setNotice(msg);
            await refreshAll();
          }}
        />
      )}

      {/* Editor de Combo */}
      {comboModal.open && (
        <ComboEditorModal
          open={comboModal.open}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setComboModal({ open: false });
          }}
          storeId={storeId}
          storeName={storeName}
          productId={comboModal.productId}
          initialCategoryId={comboModal.initialCategoryId}
          canStoreOnly={canStoreCommercial}
          onSaved={async (msg) => {
            if (msg) setNotice(msg);
            await refreshAll();
          }}
        />
      )}
    </div>
  );
}

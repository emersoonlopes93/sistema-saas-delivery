import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChevronLeft,
  CheckSquare,
  GripVertical,
  ChevronRight,
  Copy,
  Edit3,
  FileSpreadsheet,
  Layers,
  MoreVertical,
  PauseCircle,
  PlayCircle,
  Plus,
  SlidersHorizontal,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { Permissions } from "@saas/permissions";
import { CatalogOrganizationPanel, useCatalogProductBulk, ProductBulkToolbar, ProductBulkCheckbox, ProductCategorySelection } from "@saas/ui";
import { useOrganizationRequest } from "./organization-screen";
import { api, epoch, queries } from "../client";
import { randomId } from "../runtime";
import { useSession } from "../session";
import {
  DataState,
  EmptyState,
  Field,
  SearchInput,
  Sheet,
  StatusBadge,
  TabBar,
  money,
  useCan,
  useOnline,
  useResource,
} from "../ui/kit";
import { CatalogHeader } from "./components";
import {
  buildUnifiedCatalogPath,
  commercialStatusLabel,
  defaultUnifiedFilters,
  formatCatalogPriceRange,
  productKindLabel,
  resolveCatalogItemRoute,
  sharedGroupWarning,
  sortUnifiedItems,
  type UnifiedFilterState,
  type UnifiedSortMode,
} from "./logic";
import type {
  CatalogCategoriesOverviewResponse,
  ModifierGroupOverviewItem,
  ModifierOptionSummaryItem,
  ProductComplementsResponse,
  ProductRecord,
  UnifiedCatalogItem,
  UnifiedCatalogResponse,
} from "./types";

interface UnifiedCatalogViewState {
  filters: UnifiedFilterState;
  sortMode: UnifiedSortMode;
  showFilters: boolean;
  scrollY: number;
}

const unifiedViewStateCache = new Map<string, UnifiedCatalogViewState>();

const KIND_TABS = [
  { id: "all", label: "Todos" },
  { id: "simple", label: "Produtos" },
  { id: "combo", label: "Combos" },
  { id: "pizza", label: "Pizzas" },
] as const;

export function UnifiedCatalogScreen() {
  const navigate = useNavigate();
  const can = useCan();
  const online = useOnline();
  const { scope } = useSession();
  const canUpdate = can(Permissions.CATALOG_UPDATE);
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const canCreate = can(Permissions.CATALOG_CREATE);
  const canManageModifiers = can(Permissions.CATALOG_MANAGE_MODIFIERS);
  const scopeKey = scope ? `${scope.tenantId}:${scope.storeId}` : "default";
  const cached = unifiedViewStateCache.get(scopeKey);

  const [filters, setFilters] = useState<UnifiedFilterState>(
    () => cached?.filters ?? defaultUnifiedFilters(),
  );
  const [sortMode, setSortMode] = useState<UnifiedSortMode>(
    () => cached?.sortMode ?? "position",
  );
  const [showFilters, setShowFilters] = useState(false);
  const [showNewItemSheet, setShowNewItemSheet] = useState(false);
  const [menuItem, setMenuItem] = useState<UnifiedCatalogItem | null>(null);
  const [complementsTarget, setComplementsTarget] =
    useState<UnifiedCatalogItem | null>(null);
  const [complementsErr, setComplementsErr] = useState("");
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [optionsByGroupId, setOptionsByGroupId] = useState<
    Record<string, ModifierOptionSummaryItem[]>
  >({});
  const [actionError, setActionError] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const actionLock = useRef(false);
  const duplicateIds = useRef(new Map<string, string>());
  const restoredScrollRef = useRef(false);

  const path = useMemo(() => buildUnifiedCatalogPath(filters), [filters]);
  const unified = useResource<UnifiedCatalogResponse>("catalog-unified", path);
  const overview = useResource<CatalogCategoriesOverviewResponse>(
    "catalog-categories-overview",
    "/catalog/categories/overview",
  );
  const complementsQuery = useResource<ProductComplementsResponse>(
    "catalog-product-complements",
    complementsTarget
      ? `/catalog/products/${complementsTarget.id}/complements`
      : "",
    Boolean(complementsTarget),
  );

  useEffect(() => {
    const groups = complementsQuery.data?.groups;
    if (!groups?.length) return;
    let cancelled = false;
    void Promise.all(
      groups.map(async (group) => {
        if (Array.isArray(group.options)) {
          return [group.id, group.options] as const;
        }
        try {
          const res = await api<{ items: ModifierOptionSummaryItem[] }>(
            `/catalog/modifier-groups/${group.id}/options?limit=100`,
          );
          return [group.id, res.items ?? []] as const;
        } catch {
          return [group.id, []] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setOptionsByGroupId(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [complementsQuery.data]);

  useEffect(() => {
    const prev = unifiedViewStateCache.get(scopeKey);
    unifiedViewStateCache.set(scopeKey, {
      filters,
      sortMode,
      showFilters,
      scrollY: prev?.scrollY ?? 0,
    });
  }, [scopeKey, filters, sortMode, showFilters]);

  useEffect(() => {
    if (restoredScrollRef.current) return;
    if (!unified.data) return;
    restoredScrollRef.current = true;
    const savedY = unifiedViewStateCache.get(scopeKey)?.scrollY ?? 0;
    if (savedY > 0) {
      requestAnimationFrame(() => window.scrollTo(0, savedY));
    }
  }, [scopeKey, unified.data]);

  const sortedItems = useMemo(
    () => sortUnifiedItems(unified.data?.items ?? [], sortMode),
    [unified.data?.items, sortMode],
  );

  const total = unified.data?.total ?? 0;
  const page = Math.floor(filters.offset / filters.limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / filters.limit));
  const [orderCategories,setOrderCategories]=useState(false);
  const organizationRequest=useOrganizationRequest();
  const bulk=useCatalogProductBulk({request:organizationRequest,enabled:Boolean(scope&&canUpdate&&online),scopeKey,onChanged:async()=>{await queries.invalidateQueries();}});
  useEffect(()=>setOrderCategories(false),[scopeKey,organizationRequest]);
  const selectedCategory=overview.data?.items.find(cat=>cat.id===filters.categoryId);


  function updateFilter<K extends keyof UnifiedFilterState>(
    key: K,
    value: UnifiedFilterState[K],
  ) {
    setFilters((prev) => ({
      ...prev,
      [key]: value,
      offset: key === "offset" ? (value as number) : 0,
    }));
  }

  function openItem(item: UnifiedCatalogItem) {
    unifiedViewStateCache.set(scopeKey, {
      filters,
      sortMode,
      showFilters,
      scrollY: window.scrollY,
    });
    navigate(resolveCatalogItemRoute(item), {
      state: { from: "/catalog/unified" },
    });
  }

  async function quickAction(
    item: UnifiedCatalogItem,
    action: "status" | "duplicate",
  ) {
    if (actionLock.current || !online) return;
    const generation = epoch.generation;
    const pause = item.commercial_status === "active";
    if (
      !window.confirm(
        action === "duplicate"
          ? `Duplicar “${item.name}” como novo rascunho?`
          : `${pause ? "Pausar" : "Retomar"} “${item.name}”?`,
      )
    )
      return;
    actionLock.current = true;
    setActionBusy(true);
    setActionError("");
    try {
      const base = `/catalog/${item.product_kind === "simple" ? "products" : item.product_kind === "pizza" ? "pizzas" : "combos"}/${item.id}`;
      if (action === "duplicate") {
        let id: string;
        if (item.product_kind === "simple") {
          const key = `${scopeKey}:${item.id}`;
          const requestId = duplicateIds.current.get(key) ?? randomId();
          duplicateIds.current.set(key, requestId);
          id = (
            await api<{ id: string }>(base + "/duplicate", {
              method: "POST",
              body: { requestId },
            })
          ).id;
          duplicateIds.current.delete(key);
        } else {
          id = (
            await api<{ productId: string }>(base + "/duplicate", {
              method: "POST",
              body: { name: item.name.slice(0, 110) + " (cópia)" },
            })
          ).productId;
        }
        epoch.assert(generation);
        void queries.invalidateQueries();
        setMenuItem(null);
        openItem({ ...item, id });
      } else {
        if (item.product_kind === "simple") {
          const current = await api<ProductRecord>(base);
          if (
            current.status !== (pause ? "active" : "inactive") ||
            !current.updated_at
          )
            throw new Error(
              "O produto foi alterado. Confira a situação atual antes de continuar.",
            );
          await api(base, {
            method: "PUT",
            body: {
              name: current.name,
              category_id: current.category_id,
              description: current.description,
              internal_code: current.internal_code,
              position: current.position,
              status: pause ? "inactive" : "active",
              expectedUpdatedAt: current.updated_at,
            },
          });
        } else {
          await api(base + "/status", {
            method: "PUT",
            body: {
              status: pause ? "paused" : "published",
              ...(item.product_kind === "pizza"
                ? { expectedRevision: item.revision }
                : {}),
            },
          });
        }
        epoch.assert(generation);
        setMenuItem(null);
        void queries.invalidateQueries();
      }
    } catch (e) {
      if (epoch.generation === generation) {
        setActionError(
          e instanceof Error
            ? e.message
            : "Não foi possível concluir a ação. Confira o catálogo antes de tentar novamente.",
        );
        void unified.refetch();
      }
    } finally {
      actionLock.current = false;
      if (epoch.generation === generation) setActionBusy(false);
    }
  }

  const counts = overview.data?.counts;
  const activeFilterCount =
    (filters.categoryId ? 1 : 0) +
    (filters.status ? 1 : 0) +
    (filters.availability ? 1 : 0) +
    (sortMode !== "position" ? 1 : 0);

  function clearAllFilters() {
    setFilters((prev) => ({
      ...defaultUnifiedFilters(),
      search: prev.search,
      productKind: prev.productKind,
    }));
    setSortMode("position");
  }

  function openComplementsSheet(item: UnifiedCatalogItem) {
    setComplementsErr("");
    setOptionsByGroupId({});
    setComplementsTarget(item);
  }

  async function toggleGroupActive(group: ModifierGroupOverviewItem) {
    if (!online || !canManageModifiers || togglingKey) return;
    setComplementsErr("");
    setTogglingKey(`group:${group.id}`);
    try {
      await api(`/catalog/modifier-groups/${group.id}`, {
        method: "PUT",
        body: {
          name: group.name,
          description: group.description ?? null,
          min_quantity: group.min_quantity,
          max_quantity: group.max_quantity,
          free_quantity: group.free_quantity,
          max_per_option: group.max_per_option,
          active: !group.active,
          position: group.position,
          expectedUpdatedAt: group.updated_at,
        },
      });
      await complementsQuery.refetch();
      void queries.invalidateQueries({ queryKey: ["catalog-modifier-groups"] });
    } catch (e) {
      setComplementsErr(
        e instanceof Error
          ? e.message
          : "Não foi possível atualizar o grupo de complementos.",
      );
    } finally {
      setTogglingKey(null);
    }
  }

  async function toggleOptionActive(
    group: ModifierGroupOverviewItem,
    option: ModifierOptionSummaryItem,
  ) {
    if (!online || !canManageModifiers || togglingKey) return;
    setComplementsErr("");
    setTogglingKey(`option:${option.id}`);
    try {
      await api(`/catalog/modifier-options/${option.id}`, {
        method: "PUT",
        body: {
          name: option.name,
          description: option.description ?? null,
          price_cents: option.price_cents,
          max_quantity: option.max_quantity ?? null,
          active: !option.active,
          position: option.position,
          expectedUpdatedAt: option.updated_at,
        },
      });
      await complementsQuery.refetch();
      const refreshed = await api<{ items: ModifierOptionSummaryItem[] }>(
        `/catalog/modifier-groups/${group.id}/options?limit=100`,
      );
      setOptionsByGroupId((prev) => ({
        ...prev,
        [group.id]: refreshed.items ?? [],
      }));
      void queries.invalidateQueries({ queryKey: ["catalog-modifier-groups"] });
    } catch (e) {
      setComplementsErr(
        e instanceof Error
          ? e.message
          : "Não foi possível atualizar o complemento.",
      );
    } finally {
      setTogglingKey(null);
    }
  }

  function statusToneFor(status: string): "success" | "warn" | "neutral" {
    if (status === "active" || status === "published") return "success";
    if (status === "paused") return "warn";
    return "neutral";
  }

  return (
    <div className="stack">
      <CatalogHeader
        title="Catálogo"
        primaryAction={
          canCreate ? (
            <button
              type="button"
              className="compact-primary-btn"
              onClick={() => setShowNewItemSheet(true)}
            >
              <Plus size={16} />
              <span>Novo item</span>
            </button>
          ) : undefined
        }
      />

      {(bulk.canOrder||bulk.canManage)&&<div className={`grid min-w-0 gap-2 ${bulk.canOrder&&bulk.canManage?"grid-cols-2":"grid-cols-1"}`}>
        {bulk.canOrder&&<button type="button" className="ds-btn ds-btn-outline min-w-0" style={{minHeight:44,padding:"8px 6px",gap:4,fontSize:13}} aria-label={orderCategories?"Concluir ordenação":"Ordenar categorias"} aria-expanded={orderCategories} disabled={bulk.busy||bulk.active} onClick={()=>setOrderCategories(v=>!v)}><GripVertical size={17} className="shrink-0"/> <span className="min-[400px]:hidden">{orderCategories?"Concluir":"Ordenar"}</span><span className="hidden min-[400px]:inline">{orderCategories?"Concluir ordenação":"Ordenar categorias"}</span></button>}
        {bulk.canManage&&<button type="button" className={(bulk.active?"ds-btn ds-btn-primary":"ds-btn ds-btn-outline")+" min-w-0"} style={{minHeight:44,padding:"8px 6px",gap:4,fontSize:13}} aria-label={bulk.active?"Concluir seleção":"Selecionar produtos"} aria-pressed={bulk.active} disabled={bulk.busy||orderCategories} onClick={bulk.toggleMode}><CheckSquare size={17} className="shrink-0"/> <span className="min-[400px]:hidden">{bulk.active?"Concluir":"Selecionar"}</span><span className="hidden min-[400px]:inline">{bulk.active?"Concluir seleção":"Selecionar produtos"}</span></button>}
      </div>}
      {orderCategories&&bulk.canOrder&&<CatalogOrganizationPanel key={scopeKey+":order"} request={organizationRequest} fixedCategories reorderOnly onChanged={async()=>{await queries.invalidateQueries();}}/>}

      <SearchInput
        ariaLabel="Buscar no catálogo"
        placeholder="Buscar no cardápio"
        value={filters.search}
        onChange={(v) => updateFilter("search", v)}
      />

      <TabBar
        ariaLabel="Tipo de item"
        activeId={filters.productKind}
        onChange={(nextKind) =>
          updateFilter("productKind", nextKind as UnifiedFilterState["productKind"])
        }
        items={KIND_TABS}
      />

      <div className="catalog-filter-row" style={{display:"grid",gridTemplateColumns:"auto minmax(0,1fr)",overflow:"visible"}}>
        <button
          type="button"
          className={`catalog-filter-btn ${activeFilterCount > 0 ? "is-active" : ""}`}
          onClick={() => setShowFilters(true)}
        >
          <SlidersHorizontal size={15} />
          <span>Filtros</span>
          {activeFilterCount > 0 && (
            <span className="filter-count-badge">{activeFilterCount}</span>
          )}
        </button>
        <select
          aria-label="Filtrar por categoria"
          style={{ minHeight: 44, minWidth:0, width:"100%", padding:"0 10px", fontSize:12.5, borderRadius:999 }}
          value={filters.categoryId}
          onChange={(e) => updateFilter("categoryId", e.target.value)}
        >
          <option value="">Categorias</option>
          {(overview.data?.items ?? []).map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.name}
            </option>
          ))}
        </select>

      </div>

      {activeFilterCount > 0 && (
        <div className="catalog-active-filters" aria-label="Filtros ativos">
          {filters.status&&<button type="button" className="active-filter-chip" onClick={()=>updateFilter("status","")}><span>{commercialStatusLabel(filters.status)}</span><X size={13}/></button>}
          {filters.availability && (
            <button
              type="button"
              className="active-filter-chip"
              onClick={() => updateFilter("availability", "")}
            >
              <span>
                {filters.availability === "available"
                  ? "Disponíveis"
                  : filters.availability === "unavailable"
                    ? "Indisponíveis"
                    : "Não vendáveis"}
              </span>
              <X size={13} />
            </button>
          )}
          {sortMode !== "position" && (
            <button
              type="button"
              className="active-filter-chip"
              onClick={() => setSortMode("position")}
            >
              <span>Ordenação customizada</span>
              <X size={13} />
            </button>
          )}
          <button
            type="button"
            className="clear-filters-link"
            onClick={clearAllFilters}
          >
            Limpar
          </button>
        </div>
      )}

      {actionError && <p role="alert" className="message error">{actionError}</p>}

      <ProductBulkToolbar bulk={bulk} visible={sortedItems}/>
      {selectedCategory&&bulk.active&&<ProductCategorySelection bulk={bulk} id={selectedCategory.id} name={selectedCategory.name} archivedOnly={filters.status==="archived"}/>}
      <DataState
        query={unified}
        empty={Boolean(unified.data && sortedItems.length === 0)}
        emptyText="Nenhum item encontrado com os filtros atuais."
      >
        {sortedItems.length === 0 && unified.data ? (
          <EmptyState
            title="Nenhum item encontrado"
            hint="Ajuste os filtros ou crie um novo produto."
          />
        ) : (
          <div className="stack" style={{ gap: 10 }}>
            {sortedItems.map((item,index) => {
              const kindLabel = productKindLabel(item.product_kind);
              const statusLabel = commercialStatusLabel(item.commercial_status);
              const categoryStart=!filters.categoryId&&sortMode==="position"&&(index===0||sortedItems[index-1]?.category_id!==item.category_id);
              return (
                <div key={item.id} className="stack" style={{gap:6}}>
                  {categoryStart&&<div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <h2 className="text-sm font-semibold">{item.category_name}</h2>
                    <ProductCategorySelection bulk={bulk} id={item.category_id} name={item.category_name} archivedOnly={filters.status==="archived"}/>
                  </div>}
                <article className="product-card" style={{flexWrap:"wrap",gap:bulk.active?6:8}}>
                  <ProductBulkCheckbox bulk={bulk} item={item}/>
                  <button
                    type="button"
                    className="product-card-main"
                    style={{flex:"1 1 176px"}}
                    aria-pressed={bulk.active&&bulk.canSelect(item)?bulk.selected.has(item.id):undefined}
                    disabled={bulk.active&&bulk.busy}
                    onClick={() => bulk.active&&bulk.canSelect(item)?void bulk.selectVisible([item]):openItem(item)}
                  >
                    {bulk.active?null:item.image_url ? (
                      <img
                        src={item.image_url}
                        alt={item.name}
                        className="product-thumb"
                      />
                    ) : (
                      <div className="product-thumb-placeholder" aria-hidden="true">
                        <UtensilsCrossed size={22} />
                      </div>
                    )}
                    <div className="product-card-info">
                      <strong>{item.name}</strong>
                      <span className="product-card-meta">
                        {item.category_name} · {kindLabel}
                      </span>
                      <div className="product-card-status-row">
                        <StatusBadge tone={statusToneFor(item.commercial_status)} dot>
                          {statusLabel}
                        </StatusBadge>
                        {!item.available_in_store && (
                          <span className="pill-badge muted">Indisponível</span>
                        )}
                        {item.has_unpublished_changes && (
                          <span className="pill-badge warn">Pendente</span>
                        )}
                      </div>
                    </div>
                  </button>
                  <div className="product-card-right" style={{marginLeft:"auto"}}>
                    <span className="product-card-price tabular">
                      {formatCatalogPriceRange(item, money)}
                    </span>
                    {!bulk.active&&<button
                      type="button"
                      className="ds-icon-btn ds-icon-btn-ghost"
                      aria-label={`Ações para ${item.name}`}
                      onClick={() => setMenuItem(item)}
                    >
                      <MoreVertical size={18} />
                    </button>}
                  </div>
                </article>
                </div>
              );
            })}
          </div>
        )}

        {total > filters.limit && (
          <div className="pagination">
            <button
              type="button"
              disabled={filters.offset === 0}
              onClick={() =>
                updateFilter("offset", Math.max(0, filters.offset - filters.limit))
              }
            >
              <ChevronLeft size={16} /> Anterior
            </button>
            <span className="tabular">
              {page}/{totalPages} ({total} itens)
            </span>
            <button
              type="button"
              disabled={filters.offset + filters.limit >= total}
              onClick={() =>
                updateFilter("offset", filters.offset + filters.limit)
              }
            >
              Próxima <ChevronRight size={16} />
            </button>
          </div>
        )}
      </DataState>

      {/* Sheet: Novo item */}
      <Sheet
        open={showNewItemSheet}
        title="Novo item no cardápio"
        onClose={() => setShowNewItemSheet(false)}
      >
        <div className="stack">
          <button
            type="button"
            className="ds-btn ds-btn-primary ds-btn-full"
            onClick={() => {
              setShowNewItemSheet(false);
              navigate("/catalog/products/new");
            }}
          >
            <Plus size={18} /> Produto simples
          </button>
          {canCreate && canUpdate && (
            <button
              type="button"
              className="ds-btn ds-btn-outline ds-btn-full"
              onClick={() => {
                setShowNewItemSheet(false);
                navigate("/catalog/import");
              }}
            >
              <FileSpreadsheet size={18} /> Importar cardápio (Excel / CSV)
            </button>
          )}
          {canCommercial && (
            <>
              <button
                type="button"
                className="ds-btn ds-btn-outline ds-btn-full"
                onClick={() => {
                  setShowNewItemSheet(false);
                  navigate("/catalog/combos");
                }}
              >
                Gerenciar / criar combo
              </button>
              <button
                type="button"
                className="ds-btn ds-btn-outline ds-btn-full"
                onClick={() => {
                  setShowNewItemSheet(false);
                  navigate("/catalog/pizzas");
                }}
              >
                Gerenciar / criar pizza
              </button>
            </>
          )}
        </div>
      </Sheet>

      {/* Sheet: Ações rápidas do item (menu ⋮) */}
      <Sheet
        open={Boolean(menuItem)}
        title={menuItem?.name || "Ações do item"}
        onClose={() => setMenuItem(null)}
      >
        {menuItem && (
          <div className="stack">
            {(menuItem.product_kind === "simple" ? canUpdate : canCommercial) && (
              <button
                type="button"
                className="ds-btn ds-btn-outline ds-btn-full"
                onClick={() => {
                  const target = menuItem;
                  setMenuItem(null);
                  openItem(target);
                }}
              >
                <Edit3 size={17} /> Editar item
              </button>
            )}
            {menuItem.modifier_groups_count > 0 && (
              <button
                type="button"
                className="ds-btn ds-btn-outline ds-btn-full"
                onClick={() => {
                  const target = menuItem;
                  setMenuItem(null);
                  openComplementsSheet(target);
                }}
              >
                <Layers size={17} /> Complementos ({menuItem.modifier_groups_count})
              </button>
            )}
            {(menuItem.product_kind === "simple" ? canUpdate : canCommercial) &&
              ["active", "paused"].includes(menuItem.commercial_status) && (
                <button
                  type="button"
                  className="ds-btn ds-btn-outline ds-btn-full"
                  disabled={!online || actionBusy}
                  onClick={() => void quickAction(menuItem, "status")}
                >
                  {menuItem.commercial_status === "active" ? (
                    <>
                      <PauseCircle size={17} /> Pausar item
                    </>
                  ) : (
                    <>
                      <PlayCircle size={17} /> Retomar item
                    </>
                  )}
                </button>
              )}
            {((menuItem.product_kind === "simple" &&
              canCreate &&
              canManageModifiers &&
              canCommercial) ||
              (menuItem.product_kind === "combo" && canCommercial)) && (
              <button
                type="button"
                className="ds-btn ds-btn-outline ds-btn-full"
                disabled={!online || actionBusy}
                onClick={() => void quickAction(menuItem, "duplicate")}
              >
                <Copy size={17} /> Duplicar como rascunho
              </button>
            )}
          </div>
        )}
      </Sheet>

      {/* Sheet: Filtros */}
      <Sheet
        open={showFilters}
        title="Filtros do catálogo"
        onClose={() => setShowFilters(false)}
        footer={
          <>
            <button type="button" className="ghost-btn" onClick={clearAllFilters}>
              Limpar
            </button>
            <button
              type="button"
              className="primary-btn"
              onClick={() => setShowFilters(false)}
            >
              Ver {total} {total === 1 ? "item" : "itens"}
            </button>
          </>
        }
      >
        <div className="stack">
          {counts && (
            <div className="adv-subsection">
              <span className="adv-subsection-title">Resumo rápido</span>
              <div className="chip-row" aria-label="Resumo do catálogo">
                <button
                  type="button"
                  aria-pressed={!filters.status && !filters.availability}
                  onClick={() =>
                    setFilters((p) => ({
                      ...p,
                      status: "",
                      availability: "",
                      offset: 0,
                    }))
                  }
                >
                  Todos ({counts.total})
                </button>
                <button
                  type="button"
                  aria-pressed={filters.status === "active"}
                  onClick={() =>
                    updateFilter(
                      "status",
                      filters.status === "active" ? "" : "active",
                    )
                  }
                >
                  Publicados ({counts.active})
                </button>
                <button
                  type="button"
                  aria-pressed={filters.status === "paused"}
                  onClick={() =>
                    updateFilter(
                      "status",
                      filters.status === "paused" ? "" : "paused",
                    )
                  }
                >
                  Pausados ({counts.paused})
                </button>
                <button
                  type="button"
                  aria-pressed={filters.status === "draft"}
                  onClick={() =>
                    updateFilter(
                      "status",
                      filters.status === "draft" ? "" : "draft",
                    )
                  }
                >
                  Rascunhos ({counts.draft})
                </button>
                <button
                  type="button"
                  aria-pressed={filters.availability === "unavailable"}
                  onClick={() =>
                    updateFilter(
                      "availability",
                      filters.availability === "unavailable" ? "" : "unavailable",
                    )
                  }
                >
                  Indisponíveis ({counts.unavailable_in_store})
                </button>
              </div>
            </div>
          )}

          <div className="form-two-cols">
            <Field label="Categoria">
              <select
                value={filters.categoryId}
                onChange={(e) => updateFilter("categoryId", e.target.value)}
              >
                <option value="">Todas as categorias</option>
                {(overview.data?.items ?? []).map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name} ({cat.product_count})
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Disponibilidade na unidade">
              <select
                value={filters.availability}
                onChange={(e) =>
                  updateFilter(
                    "availability",
                    e.target.value as UnifiedFilterState["availability"],
                  )
                }
              >
                <option value="">Todas</option>
                <option value="available">Disponível</option>
                <option value="unavailable">Indisponível na loja</option>
                <option value="unsellable">Não vendável</option>
              </select>
            </Field>
          </div>

          <Field label="Situação">
            <select aria-label="Filtrar por status" value={filters.status} onChange={(e)=>updateFilter("status",e.target.value as UnifiedFilterState["status"])}>
              <option value="">Todas as situações</option>
              <option value="active">Ativos</option>
              <option value="paused">Pausados</option>
              <option value="draft">Rascunhos</option>
              <option value="archived">Arquivados</option>
            </select>
          </Field>

          <Field label="Ordenar por">
            <select
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as UnifiedSortMode)}
            >
              <option value="position">Ordem do cardápio</option>
              <option value="name_asc">Nome (A–Z)</option>
              <option value="name_desc">Nome (Z–A)</option>
              <option value="price_asc">Menor preço</option>
              <option value="price_desc">Maior preço</option>
            </select>
          </Field>
        </div>
      </Sheet>

      {/* Sheet: Complementos inline */}
      <Sheet
        open={Boolean(complementsTarget)}
        title={
          complementsTarget
            ? `Complementos · ${complementsTarget.name}`
            : "Complementos"
        }
        onClose={() => {
          setComplementsTarget(null);
          setComplementsErr("");
        }}
        footer={
          complementsTarget ? (
            <>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  const target = complementsTarget;
                  setComplementsTarget(null);
                  navigate(resolveCatalogItemRoute(target), {
                    state: { from: "/catalog/unified" },
                  });
                }}
              >
                Abrir produto
              </button>
              <button
                type="button"
                className="primary-btn"
                onClick={() => setComplementsTarget(null)}
              >
                Fechar
              </button>
            </>
          ) : undefined
        }
      >
        <div className="stack">
          {complementsErr && <div className="message error">{complementsErr}</div>}
          {!online && (
            <div className="message">
              Sem conexão. Reconecte para ativar ou desativar complementos.
            </div>
          )}

          <DataState
            query={complementsQuery}
            empty={Boolean(
              complementsQuery.data && complementsQuery.data.groups.length === 0,
            )}
            emptyText="Este produto não possui grupos de complementos vinculados."
          >
            <div className="stack">
              {(complementsQuery.data?.groups ?? []).map((group) => {
                const options = optionsByGroupId[group.id] ?? group.options ?? [];
                const warning = sharedGroupWarning(group);
                return (
                  <div key={group.id} className="complement-group-card">
                    <div className="order-card-top">
                      <div>
                        <strong>{group.name}</strong>
                        <p className="muted" style={{ fontSize: 12 }}>
                          {group.min_quantity > 0 ? "Obrigatório" : "Opcional"} ·{" "}
                          {group.min_quantity}–{group.max_quantity} seleção(ões)
                        </p>
                        {warning && (
                          <small style={{ color: "var(--warn-ink)" }}>
                            {warning}
                          </small>
                        )}
                      </div>
                      <button
                        type="button"
                        className={`compact-btn ${group.active ? "primary" : ""}`}
                        disabled={
                          !canManageModifiers ||
                          !online ||
                          togglingKey === `group:${group.id}`
                        }
                        onClick={() => void toggleGroupActive(group)}
                      >
                        {togglingKey === `group:${group.id}`
                          ? "…"
                          : group.active
                            ? "Ativo"
                            : "Inativo"}
                      </button>
                    </div>

                    {options.length > 0 && (
                      <div className="adv-toggle-list">
                        {options.map((opt) => (
                          <div key={opt.id} className="adv-toggle-row">
                            <div>
                              <span>{opt.name}</span>{" "}
                              <small className="muted">
                                {opt.price_cents > 0
                                  ? `+ ${money(opt.price_cents)}`
                                  : "Grátis"}
                              </small>
                            </div>
                            <button
                              type="button"
                              className={`compact-btn ${opt.active ? "primary" : ""}`}
                              disabled={
                                !canManageModifiers ||
                                !online ||
                                togglingKey === `option:${opt.id}`
                              }
                              onClick={() => void toggleOptionActive(group, opt)}
                            >
                              {togglingKey === `option:${opt.id}`
                                ? "…"
                                : opt.active
                                  ? "Ativo"
                                  : "Pausado"}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </DataState>
        </div>
      </Sheet>
    </div>
  );
}

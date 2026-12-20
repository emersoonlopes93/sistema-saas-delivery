import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChevronLeft,
  ChevronRight,
  Layers,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Permissions } from "@saas/permissions";
import { api, epoch, queries } from "../client";
import { randomId } from "../runtime";
import { useSession } from "../session";
import {
  DataState,
  EmptyState,
  Field,
  Sheet,
  money,
  useCan,
  useOnline,
  useResource,
} from "../ui/kit";
import { CatalogHeader } from "./components";
import {
  buildUnifiedCatalogPath,
  commercialStatusBadgeClass,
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
  const [complementsTarget, setComplementsTarget] = useState<UnifiedCatalogItem | null>(null);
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
    complementsTarget ? `/catalog/products/${complementsTarget.id}/complements` : "",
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
          return [group.id, [] as ModifierOptionSummaryItem[]] as const;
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

  async function quickAction(item: UnifiedCatalogItem, action: "status" | "duplicate") {
    if (actionLock.current || !online) return;
    const generation = epoch.generation;
    const pause = item.commercial_status === "active";
    if (!window.confirm(action === "duplicate" ? `Duplicar “${item.name}” como novo rascunho?` : `${pause ? "Pausar" : "Retomar"} “${item.name}”?`)) return;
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
          id = (await api<{id: string}>(base + "/duplicate", {method:"POST",body:{requestId}})).id;
          duplicateIds.current.delete(key);
        } else {
          // Combo duplication is not idempotent: never automatically retry.
          id = (await api<{productId:string}>(base + "/duplicate", {method:"POST",body:{name:(item.name.slice(0,110)+" (cópia)")}})).productId;
        }
        epoch.assert(generation);
        void queries.invalidateQueries();
        openItem({...item,id});
      } else {
        if (item.product_kind === "simple") {
          const current = await api<ProductRecord>(base);
          if (current.status !== (pause ? "active" : "inactive") || !current.updated_at) throw new Error("O produto foi alterado. Confira a situação atual antes de continuar.");
          await api(base,{method:"PUT",body:{name:current.name,category_id:current.category_id,description:current.description,internal_code:current.internal_code,position:current.position,status:pause?"inactive":"active",expectedUpdatedAt:current.updated_at}});
        } else {
          await api(base+"/status",{method:"PUT",body:{status:pause?"paused":"published",...(item.product_kind==="pizza"?{expectedRevision:item.revision}:{})}});
        }
        epoch.assert(generation);
        void queries.invalidateQueries();
      }
    } catch(e) {
      if(epoch.generation===generation) {
        setActionError(e instanceof Error ? e.message : "Não foi possível concluir a ação. Confira o catálogo antes de tentar novamente.");
        void unified.refetch();
      }
    } finally {
      actionLock.current=false;
      if(epoch.generation===generation)setActionBusy(false);
    }
  }

  const counts = overview.data?.counts;
  const activeFilterCount =
    (filters.categoryId ? 1 : 0) +
    (filters.productKind !== "all" ? 1 : 0) +
    (filters.status ? 1 : 0) +
    (filters.availability ? 1 : 0) +
    (sortMode !== "position" ? 1 : 0);

  function clearAllFilters() {
    setFilters((prev) => ({ ...defaultUnifiedFilters(), search: prev.search }));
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
        e instanceof Error ? e.message : "Não foi possível atualizar o grupo de complementos.",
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
        e instanceof Error ? e.message : "Não foi possível atualizar o complemento.",
      );
    } finally {
      setTogglingKey(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: ".75rem", paddingBottom: "5.5rem" }}>
      <CatalogHeader title="Catálogo" />

      <div className="catalog-toolbar">
        <div className="catalog-search-wrap">
          <Search size={17} className="catalog-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="catalog-search-input"
            value={filters.search}
            placeholder="Buscar produto, pizza ou combo..."
            aria-label="Buscar no catálogo"
            onChange={(e) => updateFilter("search", e.target.value)}
          />
        </div>
        <button
          type="button"
          className={`ghost-btn catalog-filter-btn ${activeFilterCount > 0 ? "is-active" : ""}`}
          onClick={() => setShowFilters(true)}
        >
          <SlidersHorizontal size={17} />
          <span>Filtros</span>
          {activeFilterCount > 0 && (
            <span className="filter-count-badge">{activeFilterCount}</span>
          )}
        </button>
      </div>

      {activeFilterCount > 0 && (
        <div className="catalog-active-filters" aria-label="Filtros ativos">
          {filters.status && (
            <button
              type="button"
              className="active-filter-chip"
              onClick={() => updateFilter("status", "")}
            >
              <span>Status: {commercialStatusLabel(filters.status)}</span>
              <X size={13} />
            </button>
          )}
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
          {filters.productKind !== "all" && (
            <button
              type="button"
              className="active-filter-chip"
              onClick={() => updateFilter("productKind", "all")}
            >
              <span>Tipo: {productKindLabel(filters.productKind)}</span>
              <X size={13} />
            </button>
          )}
          {filters.categoryId && (
            <button
              type="button"
              className="active-filter-chip"
              onClick={() => updateFilter("categoryId", "")}
            >
              <span>
                Categoria:{" "}
                {overview.data?.items.find((c) => c.id === filters.categoryId)?.name ??
                  "Selecionada"}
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
          <button type="button" className="clear-filters-link" onClick={clearAllFilters}>
            Limpar
          </button>
        </div>
      )}

      {actionError && <p role="alert" className="message error">{actionError}</p>}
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
          <div style={{ display: "grid", gap: ".6rem" }}>
            {sortedItems.map((item) => (
              <div key={item.id} className="list-card catalog-item-card">
                <button
                  type="button"
                  className="catalog-item-main"
                  onClick={() => openItem(item)}
                >
                  {item.image_url ? (
                    <img src={item.image_url} alt={item.name} />
                  ) : (
                    <div className="thumb" aria-hidden="true" />
                  )}
                  <div className="catalog-item-info">
                    <strong>{item.name}</strong>
                    <p>
                      {item.category_name} · {productKindLabel(item.product_kind)} ·{" "}
                      {formatCatalogPriceRange(item, money)}
                    </p>
                  </div>
                </button>
                <div className="catalog-item-badges">
                  <span className={commercialStatusBadgeClass(item.commercial_status)}>
                    {commercialStatusLabel(item.commercial_status)}
                  </span>
                  {item.modifier_groups_count > 0 && (
                    <button
                      type="button"
                      className="complement-pill-btn"
                      onClick={() => openComplementsSheet(item)}
                    >
                      <Layers size={12} aria-hidden="true" />
                      <span>Complementos ({item.modifier_groups_count})</span>
                    </button>
                  )}
                  {!item.available_in_store && (
                    <span className="badge off">Indisponível</span>
                  )}
                  {item.has_unpublished_changes && (
                    <span className="badge warn">Alterações não publicadas</span>
                  )}
                </div>
                <div className="catalog-item-badges" style={{gap:".4rem"}}>
                  {(item.product_kind==="simple"?canUpdate:canCommercial)&&<button className="ghost-btn" onClick={()=>openItem(item)}>Editar</button>}
                  {(item.product_kind==="simple"?canUpdate:canCommercial)&&["active","paused"].includes(item.commercial_status)&&<button className="ghost-btn" disabled={!online||actionBusy} onClick={()=>void quickAction(item,"status")}>{item.commercial_status==="active"?"Pausar":"Retomar"}</button>}
                  {((item.product_kind==="simple"&&canCreate&&canManageModifiers&&canCommercial)||(item.product_kind==="combo"&&canCommercial))&&<button className="ghost-btn" disabled={!online||actionBusy} onClick={()=>void quickAction(item,"duplicate")}>Duplicar</button>}
                </div>
              </div>
            ))}
          </div>
        )}

        {total > filters.limit && (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              paddingTop: ".4rem",
            }}
          >
            <button
              type="button"
              className="ghost-btn"
              disabled={filters.offset === 0}
              onClick={() =>
                updateFilter("offset", Math.max(0, filters.offset - filters.limit))
              }
            >
              <ChevronLeft size={18} /> Anterior
            </button>
            <span style={{ fontSize: ".85rem", color: "var(--muted)" }}>
              Página {page} de {totalPages} ({total} itens)
            </span>
            <button
              type="button"
              className="ghost-btn"
              disabled={filters.offset + filters.limit >= total}
              onClick={() => updateFilter("offset", filters.offset + filters.limit)}
            >
              Próxima <ChevronRight size={18} />
            </button>
          </div>
        )}
      </DataState>

      {canCreate && (
        <button
          type="button"
          className="fab"
          onClick={() => navigate("/catalog/products/new")}
        >
          <Plus size={18} /> Novo produto
        </button>
      )}

      <Sheet
        open={showFilters}
        title="Filtros e atalhos"
        onClose={() => setShowFilters(false)}
        footer={
          <div className="btn-row" style={{ width: "100%", justifyContent: "space-between" }}>
            <button type="button" className="ghost-btn" onClick={clearAllFilters}>
              Limpar filtros
            </button>
            <button
              type="button"
              className="action-btn primary"
              onClick={() => setShowFilters(false)}
            >
              Ver {total} {total === 1 ? "item" : "itens"}
            </button>
          </div>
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
                    setFilters((p) => ({ ...p, status: "", availability: "", offset: 0 }))
                  }
                >
                  Todos ({counts.total})
                </button>
                <button
                  type="button"
                  aria-pressed={filters.status === "active"}
                  onClick={() =>
                    updateFilter("status", filters.status === "active" ? "" : "active")
                  }
                >
                  Publicados ({counts.active})
                </button>
                <button
                  type="button"
                  aria-pressed={filters.status === "paused"}
                  onClick={() =>
                    updateFilter("status", filters.status === "paused" ? "" : "paused")
                  }
                >
                  Pausados ({counts.paused})
                </button>
                <button
                  type="button"
                  aria-pressed={filters.status === "draft"}
                  onClick={() =>
                    updateFilter("status", filters.status === "draft" ? "" : "draft")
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

            <Field label="Tipo">
              <select
                value={filters.productKind}
                onChange={(e) =>
                  updateFilter(
                    "productKind",
                    e.target.value as UnifiedFilterState["productKind"],
                  )
                }
              >
                <option value="all">Todos os tipos</option>
                <option value="simple">Produtos simples</option>
                <option value="pizza">Pizzas</option>
                <option value="combo">Combos</option>
              </select>
            </Field>

            <Field label="Status comercial">
              <select
                value={filters.status}
                onChange={(e) =>
                  updateFilter("status", e.target.value as UnifiedFilterState["status"])
                }
              >
                <option value="">Todos</option>
                <option value="active">Publicado</option>
                <option value="paused">Pausado</option>
                <option value="draft">Rascunho</option>
                <option value="archived">Arquivado</option>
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

          <div className="adv-subsection">
            <span className="adv-subsection-title">Atalhos de catálogo</span>
            <div className="btn-row">
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  setShowFilters(false);
                  navigate("/catalog/combos");
                }}
              >
                Gerenciar Combos
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  setShowFilters(false);
                  navigate("/catalog/pizzas");
                }}
              >
                Gerenciar Pizzas
              </button>
            </div>
          </div>
        </div>
      </Sheet>

      <Sheet
        open={Boolean(complementsTarget)}
        title={complementsTarget ? `Complementos · ${complementsTarget.name}` : "Complementos"}
        onClose={() => {
          setComplementsTarget(null);
          setComplementsErr("");
        }}
        footer={
          complementsTarget ? (
            <div className="btn-row" style={{ width: "100%", justifyContent: "space-between" }}>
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
                className="action-btn primary"
                onClick={() => setComplementsTarget(null)}
              >
                Fechar
              </button>
            </div>
          ) : undefined
        }
      >
        <div className="stack">
          {complementsErr && <div className="error-box">{complementsErr}</div>}
          {!online && (
            <div className="offline-banner">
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
                    <div className="complement-group-head">
                      <div>
                        <strong>{group.name}</strong>
                        <small className="muted">
                          {group.min_quantity > 0 ? "Obrigatório" : "Opcional"} ·{" "}
                          {group.min_quantity}–{group.max_quantity} seleção(ões)
                        </small>
                        {warning && <small className="complement-shared-note">{warning}</small>}
                      </div>
                      <button
                        type="button"
                        className={`quick-toggle-pill ${group.active ? "is-on" : "is-off"}`}
                        disabled={!canManageModifiers || !online || togglingKey === `group:${group.id}`}
                        onClick={() => void toggleGroupActive(group)}
                      >
                        {togglingKey === `group:${group.id}`
                          ? "..."
                          : group.active
                            ? "Ativo"
                            : "Inativo"}
                      </button>
                    </div>

                    {options.length > 0 && (
                      <div className="complement-option-list">
                        {options.map((opt) => (
                          <div key={opt.id} className="complement-option-row">
                            <div className="complement-option-meta">
                              <span>{opt.name}</span>
                              <small className="muted">
                                {opt.price_cents > 0 ? `+ ${money(opt.price_cents)}` : "Grátis"}
                              </small>
                            </div>
                            <button
                              type="button"
                              className={`quick-toggle-pill ${opt.active ? "is-on" : "is-off"}`}
                              disabled={
                                !canManageModifiers ||
                                !online ||
                                togglingKey === `option:${opt.id}`
                              }
                              onClick={() => void toggleOptionActive(group, opt)}
                            >
                              {togglingKey === `option:${opt.id}`
                                ? "..."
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

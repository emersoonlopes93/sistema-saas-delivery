import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronLeft, ChevronRight, Plus, Search, SlidersHorizontal } from "lucide-react";
import { Permissions } from "@saas/permissions";
import { useSession } from "../session";
import {
  DataState,
  EmptyState,
  Field,
  money,
  useCan,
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
  sortUnifiedItems,
  type UnifiedFilterState,
  type UnifiedSortMode,
} from "./logic";
import type {
  CatalogCategoriesOverviewResponse,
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
  const { scope } = useSession();
  const canCreate = can(Permissions.CATALOG_CREATE);
  const scopeKey = scope ? `${scope.tenantId}:${scope.storeId}` : "default";
  const cached = unifiedViewStateCache.get(scopeKey);

  const [filters, setFilters] = useState<UnifiedFilterState>(
    () => cached?.filters ?? defaultUnifiedFilters(),
  );
  const [sortMode, setSortMode] = useState<UnifiedSortMode>(
    () => cached?.sortMode ?? "position",
  );
  const [showFilters, setShowFilters] = useState(
    () => cached?.showFilters ?? false,
  );
  const restoredScrollRef = useRef(false);

  const path = useMemo(() => buildUnifiedCatalogPath(filters), [filters]);
  const unified = useResource<UnifiedCatalogResponse>("catalog-unified", path);
  const overview = useResource<CatalogCategoriesOverviewResponse>(
    "catalog-categories-overview",
    "/catalog/categories/overview",
  );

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

  const counts = overview.data?.counts;

  return (
    <div style={{ display: "grid", gap: ".8rem", paddingBottom: "5.5rem" }}>
      <CatalogHeader title="Catálogo" />

      {counts && (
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
      )}

      <div style={{ display: "flex", gap: ".5rem", alignItems: "center" }}>
        <div style={{ position: "relative", flex: 1 }}>
          <Search
            size={18}
            style={{
              position: "absolute",
              left: ".75rem",
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--muted)",
              pointerEvents: "none",
            }}
          />
          <input
            type="search"
            value={filters.search}
            placeholder="Buscar produto, pizza ou combo..."
            aria-label="Buscar no catálogo"
            onChange={(e) => updateFilter("search", e.target.value)}
            style={{
              width: "100%",
              minHeight: "48px",
              borderRadius: ".7rem",
              border: "1px solid var(--line)",
              background: "var(--paper)",
              padding: ".6rem .8rem .6rem 2.3rem",
            }}
          />
        </div>
        <button
          type="button"
          className="ghost-btn"
          aria-expanded={showFilters}
          onClick={() => setShowFilters((v) => !v)}
        >
          <SlidersHorizontal size={18} /> Filtros
        </button>
      </div>

      {showFilters && (
        <div className="section-card two-col">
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

          <div style={{ display: "flex", alignItems: "flex-end" }}>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => {
                setFilters(defaultUnifiedFilters());
                setSortMode("position");
              }}
            >
              Limpar filtros
            </button>
          </div>
        </div>
      )}

      <div className="btn-row">
        <button
          type="button"
          className="ghost-btn"
          style={{ minHeight: "40px", fontSize: ".85rem" }}
          onClick={() => navigate("/catalog/combos")}
        >
          Gerenciar Combos
        </button>
        <button
          type="button"
          className="ghost-btn"
          style={{ minHeight: "40px", fontSize: ".85rem" }}
          onClick={() => navigate("/catalog/pizzas")}
        >
          Gerenciar Pizzas
        </button>
      </div>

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
              <button
                key={item.id}
                type="button"
                className="list-card"
                style={{ width: "100%", textAlign: "left" }}
                onClick={() => openItem(item)}
              >
                {item.image_url ? (
                  <img src={item.image_url} alt={item.name} />
                ) : (
                  <div className="thumb" aria-hidden="true" />
                )}
                <div style={{ display: "grid", gap: ".2rem" }}>
                  <strong>{item.name}</strong>
                  <p style={{ fontSize: ".85rem", color: "var(--muted)" }}>
                    {item.category_name} · {productKindLabel(item.product_kind)} ·{" "}
                    {formatCatalogPriceRange(item, money)}
                  </p>
                  <div style={{ display: "flex", gap: ".35rem", flexWrap: "wrap" }}>
                    <span className={commercialStatusBadgeClass(item.commercial_status)}>
                      {commercialStatusLabel(item.commercial_status)}
                    </span>
                    {!item.available_in_store && (
                      <span className="badge off">Indisponível</span>
                    )}
                    {item.has_unpublished_changes && (
                      <span className="badge warn">Alterações não publicadas</span>
                    )}
                  </div>
                </div>
              </button>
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
    </div>
  );
}

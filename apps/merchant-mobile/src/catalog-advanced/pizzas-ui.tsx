import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Edit3,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Trash2,
  Utensils,
} from "lucide-react";
import type { ModifierGroupOverviewItem } from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { api, ApiError, queries } from "../client";
import { randomId } from "../runtime";
import { useSession } from "../session";
import { ImageUpload } from "../ui/image-upload";
import {
  CentsInput,
  DataState,
  Field,
  Message,
  money,
  Sheet,
  useCan,
  useResource,
} from "../ui/kit";
import {
  buildPizzaDefinitionPayload,
  filterFlavors,
  mapPizzaErrorJumpTab,
  PIZZA_SIZE_PRESETS,
  pizzaStatusLabel,
  setSizeFlavorPrice,
  setStoreOverridePrice,
  toggleListId,
  toggleSizeFlavor,
  toStoreConfigDraft,
  validatePizzaDefinition,
  type PizzaDetailResponse,
  type PizzaEditorTab,
  type PizzaFlavorItem,
  type PizzaListItem,
  type PizzaPartCount,
  type PizzaPricingPolicy,
  type PizzaSizeDraft,
  type PizzaStatus,
  type PizzaStoreConfigDraft,
} from "./pizza-logic";

type CategoryOption = { id: string; name: string; active: boolean };
type SimpleProductOption = { id: string; name: string };
type RecipeVariantOption = { targetId: string; label: string };

const DIVISION_LABELS: ReadonlyArray<{ parts: PizzaPartCount; label: string }> = [
  { parts: 1, label: "Inteira" },
  { parts: 2, label: "Meio a meio" },
  { parts: 3, label: "3 partes" },
  { parts: 4, label: "4 partes" },
];

export function PizzasListScreen() {
  const navigate = useNavigate();
  const can = useCan();
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const [search, setSearch] = useState("");

  const listQ = useResource<{ items: PizzaListItem[] }>(
    "pizzas-list",
    "/catalog/pizzas",
  );

  const items = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (listQ.data?.items ?? []).filter((p) => {
      const name = p.product?.name ?? "";
      return !needle || name.toLowerCase().includes(needle);
    });
  }, [listQ.data?.items, search]);

  return (
    <div className="adv-page">
      <div className="adv-header">
        <div>
          <h1>Pizzas</h1>
          <small>Tamanhos, frações, sabores e preços por unidade</small>
        </div>
        <div className="adv-card-actions">
          <button
            type="button"
            className="ghost-btn"
            onClick={() => navigate("flavors")}
          >
            <Utensils size={18} /> Sabores
          </button>
          {canCommercial && (
            <button
              type="button"
              className="primary-btn"
              onClick={() => navigate("new")}
            >
              <Plus size={18} /> Nova pizza
            </button>
          )}
        </div>
      </div>

      <Field label="Buscar pizza">
        <input
          type="search"
          placeholder="Nome da pizza..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </Field>

      <DataState
        query={listQ}
        empty={items.length === 0}
        emptyText="Nenhuma pizza cadastrada."
      >
        <div className="two-col">
          {items.map((p) => {
            const st = pizzaStatusLabel(p.status);
            return (
              <button
                key={p.product_id}
                type="button"
                className="section-card"
                style={{ textAlign: "left" }}
                onClick={() => navigate(p.product_id)}
              >
                <div className="adv-header">
                  <strong>{p.product?.name || "Pizza sem nome"}</strong>
                  <span className={`badge ${st.tone}`}>{st.text}</span>
                </div>
                <div className="adv-meta-row">
                  <span>Rev. {p.revision}</span>
                  {p.published_version > 0 && (
                    <span>• Pub. v{p.published_version}</span>
                  )}
                </div>
                <div className="adv-meta-row">
                  <span className={`badge ${p.store?.available ? "ok" : "off"}`}>
                    {p.store?.available
                      ? "Disponível na unidade"
                      : "Indisponível na unidade"}
                  </span>
                  {p.store && (
                    <span>
                      Regra:{" "}
                      {p.store.pricing_policy === "proportional"
                        ? "Proporcional"
                        : "Maior valor"}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </DataState>
    </div>
  );
}

export function PizzaFlavorsScreen() {
  const navigate = useNavigate();
  const can = useCan();
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "paused">("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<PizzaFlavorItem | null>(null);
  const [draftId, setDraftId] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [active, setActive] = useState(true);

  const flavorsQ = useResource<{ items: PizzaFlavorItem[] }>(
    "pizza-flavors",
    "/catalog/pizzas/flavors",
  );

  const filtered = useMemo(
    () => filterFlavors(flavorsQ.data?.items ?? [], statusFilter, search),
    [flavorsQ.data?.items, statusFilter, search],
  );

  function openCreate() {
    setEditing(null);
    setDraftId(randomId());
    setName("");
    setDescription("");
    setActive(true);
    setError("");
    setSheetOpen(true);
  }

  function openEdit(flavor: PizzaFlavorItem) {
    setEditing(flavor);
    setDraftId(flavor.id);
    setName(flavor.name);
    setDescription(flavor.description ?? "");
    setActive(flavor.active);
    setError("");
    setSheetOpen(true);
  }

  async function saveFlavor() {
    if (busy || !canCommercial) return;
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setError("Informe o nome do sabor (mínimo 2 caracteres).");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const targetId = editing?.id ?? draftId;
      await api(`/catalog/pizzas/flavors/${targetId}`, {
        method: "PUT",
        body: {
          name: trimmed,
          description: description.trim() ? description.trim() : null,
          active,
          ...(editing?.updated_at ? { expectedUpdatedAt: editing.updated_at } : {}),
        },
      });
      setSheetOpen(false);
      setEditing(null);
      setNotice(
        editing
          ? `Sabor "${trimmed}" atualizado.`
          : `Sabor "${trimmed}" criado na biblioteca.`,
      );
      void queries.invalidateQueries();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível salvar o sabor.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleFlavorActive(flavor: PizzaFlavorItem) {
    if (busy || !canCommercial) return;
    const nextActive = !flavor.active;
    if (
      !nextActive &&
      (flavor.linked_pizzas_count ?? 0) > 0 &&
      !window.confirm(
        `Pausar "${flavor.name}" em todas as unidades? Ele deixará de aparecer nas ${flavor.linked_pizzas_count} pizza(s) vinculadas, preservando os preços cadastrados.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/catalog/pizzas/flavors/${flavor.id}`, {
        method: "PUT",
        body: {
          name: flavor.name,
          description: flavor.description,
          active: nextActive,
          ...(flavor.updated_at ? { expectedUpdatedAt: flavor.updated_at } : {}),
        },
      });
      setNotice(
        nextActive
          ? `Sabor "${flavor.name}" reativado.`
          : `Sabor "${flavor.name}" pausado globalmente.`,
      );
      void queries.invalidateQueries();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao alterar situação do sabor.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="adv-page">
      <div className="adv-header">
        <button type="button" className="ghost-btn" onClick={() => navigate("..")}>
          <ArrowLeft size={18} /> Pizzas
        </button>
        {canCommercial && (
          <button type="button" className="primary-btn" onClick={openCreate}>
            <Plus size={18} /> Novo sabor
          </button>
        )}
      </div>

      <div>
        <h2>Biblioteca de sabores</h2>
        <small>Escopo global na empresa. Pausar aqui interrompe vendas mantendo preços.</small>
      </div>

      {error && <Message error>{error}</Message>}
      {notice && <Message>{notice}</Message>}

      <Field label="Buscar sabor">
        <input
          type="search"
          placeholder="Nome, ingredientes ou pizza vinculada..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </Field>

      <div className="chip-row" role="group" aria-label="Filtrar sabores">
        {(
          [
            ["all", "Todos"],
            ["active", "Ativos"],
            ["paused", "Pausados"],
          ] as const
        ).map(([val, label]) => (
          <button
            key={val}
            type="button"
            aria-pressed={statusFilter === val}
            onClick={() => setStatusFilter(val)}
          >
            {label}
          </button>
        ))}
      </div>

      <DataState
        query={flavorsQ}
        empty={filtered.length === 0}
        emptyText="Nenhum sabor encontrado."
      >
        <div className="two-col">
          {filtered.map((f) => (
            <div key={f.id} className="section-card">
              <div className="adv-header">
                <strong>{f.name}</strong>
                <span className={`badge ${f.active ? "ok" : "off"}`}>
                  {f.active ? "Ativo" : "Pausado"}
                </span>
              </div>
              {f.description && <small>{f.description}</small>}
              {(f.linked_pizzas_count ?? 0) > 0 && (
                <small>
                  Usado em {f.linked_pizzas_count} pizza(s):{" "}
                  {(f.linked_pizza_names ?? []).join(", ")}
                </small>
              )}
              {canCommercial && (
                <div className="adv-card-actions">
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={busy}
                    onClick={() => openEdit(f)}
                  >
                    <Edit3 size={16} /> Editar
                  </button>
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={busy}
                    onClick={() => void toggleFlavorActive(f)}
                  >
                    {f.active ? (
                      <>
                        <PauseCircle size={16} /> Pausar
                      </>
                    ) : (
                      <>
                        <PlayCircle size={16} /> Reativar
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </DataState>

      <Sheet
        open={sheetOpen}
        title={editing ? `Editar sabor: ${editing.name}` : "Novo sabor"}
        onClose={() => !busy && setSheetOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="ghost-btn"
              disabled={busy}
              onClick={() => setSheetOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={busy}
              onClick={() => void saveFlavor()}
            >
              {busy ? "Salvando..." : "Salvar sabor"}
            </button>
          </>
        }
      >
        {error && <Message error>{error}</Message>}
        <Field label="Nome do sabor">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex.: Calabresa Especial"
          />
        </Field>
        <Field label="Ingredientes / descrição">
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Mussarela, calabresa fatiada e cebola roxa"
          />
        </Field>
        <label className="adv-check-row">
          <input
            type="checkbox"
            checked={active}
            onChange={(e) => setActive(e.target.checked)}
          />
          <span>Disponível para venda (ativo)</span>
        </label>
      </Sheet>
    </div>
  );
}

export function PizzaEditorScreen() {
  const { id: routeId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo =
    (location.state as { from?: string } | null)?.from || "..";
  const { scope } = useSession();
  const can = useCan();
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const canStoreCommercial = can(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE);

  const [persistedId, setPersistedId] = useState<string | undefined>(routeId);
  const createRequestRef = useRef(randomId());
  const hydratedKeyRef = useRef<string>("");

  const [tab, setTab] = useState<PizzaEditorTab>("info");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);

  // Mobile matrix view mode: by size OR by flavor
  const [matrixMode, setMatrixMode] = useState<"bySize" | "byFlavor">("bySize");
  const [selectedSizeId, setSelectedSizeId] = useState<string>("");
  const [selectedFlavorId, setSelectedFlavorId] = useState<string>("");
  const [flavorSearch, setFlavorSearch] = useState("");

  // Inline quick flavor modal
  const [quickFlavorOpen, setQuickFlavorOpen] = useState(false);
  const [quickFlavorName, setQuickFlavorName] = useState("");
  const [quickFlavorDesc, setQuickFlavorDesc] = useState("");

  // Reference queries
  const categoriesQ = useResource<{ items: CategoryOption[] }>(
    "pizza-categories",
    "/catalog/categories?limit=100",
  );
  const flavorsQ = useResource<{ items: PizzaFlavorItem[] }>(
    "pizza-flavors",
    "/catalog/pizzas/flavors",
  );
  const modGroupsQ = useResource<{ items: ModifierGroupOverviewItem[] }>(
    "pizza-mod-groups",
    "/catalog/modifier-groups/overview",
  );
  const productsQ = useResource<{ items: SimpleProductOption[] }>(
    "pizza-simple-products",
    "/catalog/products?limit=100",
  );
  const recipesQ = useResource<{ variants: RecipeVariantOption[] }>(
    "pizza-recipes",
    "/inventory/recipes",
  );
  const detailQ = useResource<PizzaDetailResponse>(
    "pizza-detail",
    `/catalog/pizzas/${persistedId}`,
    Boolean(persistedId),
  );

  // Pizza form state
  const [revision, setRevision] = useState(0);
  const [publishedVersion, setPublishedVersion] = useState(0);
  const [status, setStatus] = useState<PizzaStatus>("draft");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [sizes, setSizes] = useState<PizzaSizeDraft[]>([]);
  const [storeConfig, setStoreConfig] = useState<PizzaStoreConfigDraft>(() =>
    toStoreConfigDraft(null, true),
  );
  const [imageUrl, setImageUrl] = useState<string | null>(null);

  useEffect(() => {
    setPersistedId(routeId);
    if (!routeId) {
      createRequestRef.current = randomId();
    }
  }, [routeId]);

  const applyDetailToForm = useCallback((row: PizzaDetailResponse) => {
    setRevision(row.revision);
    setPublishedVersion(row.published_version);
    setStatus(row.status);
    setName(row.draft?.name ?? row.product.name);
    setDescription(
      row.draft?.description !== undefined
        ? (row.draft.description ?? "")
        : (row.product.description ?? ""),
    );
    setCategoryId(row.draft?.categoryId ?? row.product.category_id);
    const loadedSizes = structuredClone(
      row.draft?.sizes ?? row.published_snapshot?.sizes ?? [],
    );
    setSizes(loadedSizes);
    if (loadedSizes[0]) setSelectedSizeId(loadedSizes[0].id);
    setStoreConfig(toStoreConfigDraft(row, false));
    setImageUrl(row.imageUrl ?? row.image_url ?? null);
  }, []);

  // Initialize form once per (tenant, store, id)
  useEffect(() => {
    if (busy) return;
    const key = `${scope?.tenantId ?? ""}:${scope?.storeId ?? ""}:${persistedId ?? "new"}`;
    if (hydratedKeyRef.current === key) return;

    if (!persistedId) {
      const firstCat = categoriesQ.data?.items?.[0]?.id ?? "";
      if (firstCat && !categoryId) setCategoryId(firstCat);
      if (categoriesQ.data) {
        hydratedKeyRef.current = key;
      }
      return;
    }

    if (detailQ.data) {
      applyDetailToForm(detailQ.data);
      hydratedKeyRef.current = key;
    }
  }, [
    scope?.tenantId,
    scope?.storeId,
    persistedId,
    categoriesQ.data,
    detailQ.data,
    categoryId,
    applyDetailToForm,
    busy,
  ]);

  const allFlavors = flavorsQ.data?.items ?? [];
  const filteredFlavors = useMemo(
    () => filterFlavors(allFlavors, "all", flavorSearch),
    [allFlavors, flavorSearch],
  );

  useEffect(() => {
    if (!selectedSizeId && sizes[0]) setSelectedSizeId(sizes[0].id);
  }, [sizes, selectedSizeId]);

  useEffect(() => {
    if (!selectedFlavorId && allFlavors[0]) setSelectedFlavorId(allFlavors[0].id);
  }, [allFlavors, selectedFlavorId]);

  async function reloadLatestFromServer() {
    if (!persistedId || busy) return;
    setBusy(true);
    setError("");
    setConflict(false);
    try {
      const fresh = await api<PizzaDetailResponse>(`/catalog/pizzas/${persistedId}`);
      applyDetailToForm(fresh);
      setNotice("Configuração recarregada do servidor.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro ao recarregar pizza.");
    } finally {
      setBusy(false);
    }
  }

  async function ensureCreated(): Promise<{ id: string; rev: number }> {
    if (persistedId) return { id: persistedId, rev: revision };
    const created = await api<{ productId: string; revision: number }>(
      "/catalog/pizzas",
      {
        method: "POST",
        body: {
          requestId: createRequestRef.current,
          name: name.trim(),
          categoryId,
          description: description.trim() ? description.trim() : null,
        },
      },
    );
    setPersistedId(created.productId);
    setRevision(created.revision);
    return { id: created.productId, rev: created.revision };
  }

  async function saveDefinition(publishNow: boolean) {
    if (busy || !canCommercial) return;
    setError("");
    setNotice("");
    setConflict(false);

    const check = validatePizzaDefinition({ name, categoryId, sizes });
    if (!check.ok) {
      setError(check.message);
      setTab(check.jumpTab);
      return;
    }

    setBusy(true);
    try {
      const { id, rev } = await ensureCreated();
      const payload = buildPizzaDefinitionPayload({
        expectedRevision: rev,
        name,
        description,
        categoryId,
        sizes,
      });
      const res = await api<{
        revision: number;
        publishedVersion?: number;
        published_version?: number;
        status: PizzaStatus;
      }>(`/catalog/pizzas/${id}/${publishNow ? "publish" : "definition"}`, {
        method: publishNow ? "POST" : "PUT",
        body: payload,
      });
      setRevision(res.revision);
      setPublishedVersion(
        res.publishedVersion ?? res.published_version ?? publishedVersion,
      );
      setStatus(res.status);
      setNotice(publishNow ? "Pizza publicada com sucesso." : "Rascunho salvo.");
      // Refresh the editor's revision before navigating to the saved item.
      await queries.invalidateQueries({ queryKey: [scope?.tenantId, scope?.storeId, "pizza-detail", `/catalog/pizzas/${id}`] });
      void queries.invalidateQueries();
      if (!routeId && id) {
        navigate(`../${id}`, { replace: true });
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      const msg =
        e instanceof Error ? e.message : "Não foi possível salvar a pizza.";
      setError(msg);
      const jump = mapPizzaErrorJumpTab(msg);
      if (jump) setTab(jump);
    } finally {
      setBusy(false);
    }
  }

  async function saveStoreConfig() {
    if (busy || !persistedId || !canStoreCommercial) return;
    setBusy(true);
    setError("");
    setNotice("");
    setConflict(false);
    try {
      const res = await api<{ revision: number }>(
        `/catalog/pizzas/${persistedId}/store`,
        {
          method: "PUT",
          body: storeConfig,
        },
      );
      setStoreConfig((prev) => ({ ...prev, expectedRevision: res.revision }));
      setNotice("Disponibilidade e preços da unidade salvos.");
      void queries.invalidateQueries();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      setError(
        e instanceof Error
          ? e.message
          : "Não foi possível salvar a configuração da unidade.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(nextStatus: "published" | "paused" | "archived") {
    if (busy || !persistedId || !canCommercial) return;
    if (
      nextStatus === "archived" &&
      !window.confirm("Arquivar esta pizza? Pedidos históricos serão preservados.")
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await api<{ revision: number; status: PizzaStatus }>(
        `/catalog/pizzas/${persistedId}/status`,
        {
          method: "PUT",
          body: { expectedRevision: revision, status: nextStatus },
        },
      );
      setRevision(res.revision);
      setStatus(res.status);
      setNotice("Situação da pizza atualizada.");
      void queries.invalidateQueries();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      setError(e instanceof Error ? e.message : "Falha ao alterar situação.");
    } finally {
      setBusy(false);
    }
  }

  async function createQuickFlavor() {
    if (busy || !canCommercial) return;
    const trimmed = quickFlavorName.trim();
    if (trimmed.length < 2) {
      setError("Informe um nome de sabor com ao menos 2 caracteres.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const newId = randomId();
      await api(`/catalog/pizzas/flavors/${newId}`, {
        method: "PUT",
        body: {
          name: trimmed,
          description: quickFlavorDesc.trim() || null,
          active: true,
        },
      });
      setQuickFlavorOpen(false);
      setQuickFlavorName("");
      setQuickFlavorDesc("");
      setSelectedFlavorId(newId);
      void queries.invalidateQueries();
      setNotice(`Sabor "${trimmed}" criado.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível criar o sabor.");
    } finally {
      setBusy(false);
    }
  }

  function addPresetSize(preset: (typeof PIZZA_SIZE_PRESETS)[number]) {
    const newSize: PizzaSizeDraft = {
      id: randomId(),
      variantId: randomId(),
      name: preset.name,
      description: null,
      diameterCm: preset.diameterCm,
      slices: preset.slices,
      divisions: [...preset.divisions],
      flavors: [],
      modifierProductId: null,
      modifierGroupIds: [],
    };
    setSizes((prev) => [...prev, newSize]);
    setSelectedSizeId(newSize.id);
  }

  function addCustomSize() {
    const newSize: PizzaSizeDraft = {
      id: randomId(),
      variantId: randomId(),
      name: `Tamanho ${sizes.length + 1}`,
      description: null,
      diameterCm: 30,
      slices: 8,
      divisions: [1, 2],
      flavors: [],
      modifierProductId: null,
      modifierGroupIds: [],
    };
    setSizes((prev) => [...prev, newSize]);
    setSelectedSizeId(newSize.id);
  }

  const st = pizzaStatusLabel(status);
  const activeMobileSize = sizes.find((s) => s.id === selectedSizeId) ?? sizes[0];
  const activeMobileFlavor =
    allFlavors.find((f) => f.id === selectedFlavorId) ?? allFlavors[0];

  if (persistedId && detailQ.isPending && !detailQ.data) {
    return (
      <div className="adv-page">
        <DataState query={detailQ}>
          <div />
        </DataState>
      </div>
    );
  }

  return (
    <div className="adv-page">
      <div className="adv-header">
        <button type="button" className="ghost-btn" onClick={() => navigate(returnTo)}>
          <ArrowLeft size={18} /> Voltar
        </button>
        <div className="adv-meta-row">
          <span className={`badge ${st.tone}`}>{st.text}</span>
          <span>Rev. {revision}</span>
          {publishedVersion > 0 && <span>• Pub. v{publishedVersion}</span>}
        </div>
      </div>

      <h2>{persistedId ? name || "Editar pizza" : "Nova pizza"}</h2>

      {!canCommercial && (
        <Message>
          Seu perfil permite apenas gerenciar disponibilidade e preços na unidade ativa ({scope?.storeName}).
        </Message>
      )}
      {error && <Message error>{error}</Message>}
      {conflict && persistedId && (
        <button
          type="button"
          className="ghost-btn"
          onClick={() => void reloadLatestFromServer()}
        >
          <RefreshCw size={18} /> Carregar configuração atual
        </button>
      )}
      {notice && <Message>{notice}</Message>}

      <div className="adv-tabs" role="tablist" aria-label="Etapas da pizza">
        {(
          [
            ["info", "1. Informações"],
            ["sizes", "2. Tamanhos e sabores"],
            ["complements", "3. Complementos"],
            ["store", "4. Unidade e publicação"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "info" && (
        <div className="section-card">
          <Field label="Nome da pizza">
            <input
              value={name}
              disabled={!canCommercial || status === "archived"}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex.: Pizzas Tradicionais"
            />
          </Field>
          <Field label="Categoria">
            <select
              value={categoryId}
              disabled={!canCommercial || status === "archived"}
              onChange={(e) => setCategoryId(e.target.value)}
            >
              <option value="">Selecione...</option>
              {(categoriesQ.data?.items ?? []).map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Descrição">
            <textarea
              rows={3}
              value={description}
              disabled={!canCommercial || status === "archived"}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Massa artesanal fermentação natural..."
            />
          </Field>

          {persistedId ? (
            <Field label="Imagem da pizza">
              <ImageUpload
                currentUrl={imageUrl}
                uploadPath={`/catalog/pizzas/${persistedId}/image`}
                deletePath={`/catalog/pizzas/${persistedId}/image`}
                canEdit={canCommercial && status !== "archived"}
                onDone={() => void reloadLatestFromServer()}
              />
            </Field>
          ) : (
            <Message>
              Salve o rascunho na aba Unidade e publicação para enviar imagem.
            </Message>
          )}
        </div>
      )}

      {tab === "sizes" && (
        <div className="adv-page">
          {canCommercial && status !== "archived" && (
            <div className="section-card">
              <strong>Adicionar tamanho</strong>
              <div className="adv-pill-grid">
                {PIZZA_SIZE_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    className="adv-pill-btn"
                    onClick={() => addPresetSize(preset)}
                  >
                    + {preset.name} ({preset.diameterCm}cm)
                  </button>
                ))}
                <button
                  type="button"
                  className="adv-pill-btn"
                  onClick={addCustomSize}
                >
                  + Personalizado
                </button>
              </div>
            </div>
          )}

          {sizes.map((size, sIdx) => (
            <div key={size.id} className="section-card">
              <div className="adv-header">
                <strong>
                  Tamanho #{sIdx + 1}: {size.name || "Sem nome"}
                </strong>
                {canCommercial && (
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() =>
                      setSizes((prev) => prev.filter((x) => x.id !== size.id))
                    }
                  >
                    <Trash2 size={16} /> Remover
                  </button>
                )}
              </div>

              <div className="two-col">
                <Field label="Nome do tamanho">
                  <input
                    value={size.name}
                    disabled={!canCommercial}
                    onChange={(e) =>
                      setSizes((prev) =>
                        prev.map((x) =>
                          x.id === size.id ? { ...x, name: e.target.value } : x,
                        ),
                      )
                    }
                  />
                </Field>
                <Field label="Descrição curta (opcional)">
                  <input
                    value={size.description ?? ""}
                    disabled={!canCommercial}
                    onChange={(e) =>
                      setSizes((prev) =>
                        prev.map((x) =>
                          x.id === size.id
                            ? { ...x, description: e.target.value || null }
                            : x,
                        ),
                      )
                    }
                  />
                </Field>
              </div>

              <div className="two-col">
                <Field label="Diâmetro (cm)">
                  <input
                    type="number"
                    min={1}
                    max={200}
                    disabled={!canCommercial}
                    value={size.diameterCm ?? ""}
                    onChange={(e) =>
                      setSizes((prev) =>
                        prev.map((x) =>
                          x.id === size.id
                            ? {
                                ...x,
                                diameterCm: e.target.value
                                  ? Math.max(1, Number(e.target.value) || 1)
                                  : null,
                              }
                            : x,
                        ),
                      )
                    }
                  />
                </Field>
                <Field label="Fatias físicas">
                  <input
                    type="number"
                    min={1}
                    max={100}
                    disabled={!canCommercial}
                    value={size.slices ?? ""}
                    onChange={(e) =>
                      setSizes((prev) =>
                        prev.map((x) =>
                          x.id === size.id
                            ? {
                                ...x,
                                slices: e.target.value
                                  ? Math.max(1, Number(e.target.value) || 1)
                                  : null,
                              }
                            : x,
                        ),
                      )
                    }
                  />
                </Field>
              </div>

              <div className="field">
                <span>Divisões comerciais permitidas</span>
                <div className="adv-pill-grid">
                  {DIVISION_LABELS.map((div) => {
                    const active = size.divisions.includes(div.parts);
                    return (
                      <button
                        key={div.parts}
                        type="button"
                        className="adv-pill-btn"
                        disabled={!canCommercial}
                        aria-pressed={active}
                        onClick={() =>
                          setSizes((prev) =>
                            prev.map((x) =>
                              x.id === size.id
                                ? {
                                    ...x,
                                    divisions: active
                                      ? x.divisions.filter((d) => d !== div.parts)
                                      : [...x.divisions, div.parts].sort(
                                          (a, b) => a - b,
                                        ),
                                  }
                                : x,
                            ),
                          )
                        }
                      >
                        {div.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ))}

          {/* Matriz Tamanho × Sabor */}
          <div className="section-card">
            <div className="adv-header">
              <div>
                <strong>Matriz Tamanho × Sabor</strong>
                <small style={{ display: "block" }}>
                  Habilite sabores e defina preços base em centavos inteiros.
                </small>
              </div>
              {canCommercial && (
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => setQuickFlavorOpen(true)}
                >
                  <Plus size={16} /> Novo sabor
                </button>
              )}
            </div>

            <Field label="Filtrar sabores">
              <input
                type="search"
                value={flavorSearch}
                onChange={(e) => setFlavorSearch(e.target.value)}
                placeholder="Buscar sabor..."
              />
            </Field>

            {sizes.length === 0 || allFlavors.length === 0 ? (
              <Message>
                {sizes.length === 0
                  ? "Adicione ao menos 1 tamanho acima para configurar sabores."
                  : "Cadastre sabores na biblioteca para vincular aos tamanhos."}
              </Message>
            ) : (
              <>
                {/* Mobile (<768px): por tamanho OU por sabor com alvos >= 44px */}
                <div className="adv-matrix-mobile">
                  <div className="chip-row" role="group" aria-label="Modo da matriz">
                    <button
                      type="button"
                      aria-pressed={matrixMode === "bySize"}
                      onClick={() => setMatrixMode("bySize")}
                    >
                      Por tamanho
                    </button>
                    <button
                      type="button"
                      aria-pressed={matrixMode === "byFlavor"}
                      onClick={() => setMatrixMode("byFlavor")}
                    >
                      Por sabor
                    </button>
                  </div>

                  {matrixMode === "bySize" && activeMobileSize && (
                    <>
                      <Field label="Tamanho selecionado">
                        <select
                          value={activeMobileSize.id}
                          onChange={(e) => setSelectedSizeId(e.target.value)}
                        >
                          {sizes.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({s.flavors.length} sabores)
                            </option>
                          ))}
                        </select>
                      </Field>

                      {filteredFlavors.map((flavor) => {
                        const entry = activeMobileSize.flavors.find(
                          (f) => f.flavorId === flavor.id,
                        );
                        const enabled = Boolean(entry);
                        return (
                          <div key={flavor.id} className="section-card">
                            <label className="adv-check-row">
                              <input
                                type="checkbox"
                                disabled={!canCommercial}
                                checked={enabled}
                                onChange={() =>
                                  setSizes((prev) =>
                                    prev.map((s) =>
                                      s.id === activeMobileSize.id
                                        ? toggleSizeFlavor(s, flavor.id, 0)
                                        : s,
                                    ),
                                  )
                                }
                              />
                              <span>
                                <strong>{flavor.name}</strong>
                                {!flavor.active && " (Pausado globalmente)"}
                              </span>
                            </label>
                            {enabled && entry && (
                              <>
                                <CentsInput
                                  label={`Preço em ${activeMobileSize.name} (R$)`}
                                  value={entry.priceCents}
                                  onChange={(cents) => {
                                    if (!canCommercial) return;
                                    setSizes((prev) =>
                                      prev.map((s) =>
                                        s.id === activeMobileSize.id
                                          ? setSizeFlavorPrice(s, flavor.id, cents)
                                          : s,
                                      ),
                                    );
                                  }}
                                />
                                {(recipesQ.data?.variants ?? []).length > 0 && (
                                  <Field label="Receita / ficha técnica">
                                    <select
                                      disabled={!canCommercial}
                                      value={entry.recipeVariantId ?? ""}
                                      onChange={(e) =>
                                        setSizes((prev) =>
                                          prev.map((s) =>
                                            s.id === activeMobileSize.id
                                              ? {
                                                  ...s,
                                                  flavors: s.flavors.map((f) =>
                                                    f.flavorId === flavor.id
                                                      ? {
                                                          ...f,
                                                          recipeVariantId:
                                                            e.target.value || null,
                                                        }
                                                      : f,
                                                  ),
                                                }
                                              : s,
                                          ),
                                        )
                                      }
                                    >
                                      <option value="">Sem receita</option>
                                      {(recipesQ.data?.variants ?? []).map((r) => (
                                        <option key={r.targetId} value={r.targetId}>
                                          {r.label}
                                        </option>
                                      ))}
                                    </select>
                                  </Field>
                                )}
                              </>
                            )}
                          </div>
                        );
                      })}
                    </>
                  )}

                  {matrixMode === "byFlavor" && activeMobileFlavor && (
                    <>
                      <Field label="Sabor selecionado">
                        <select
                          value={activeMobileFlavor.id}
                          onChange={(e) => setSelectedFlavorId(e.target.value)}
                        >
                          {allFlavors.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                              {!f.active ? " (Pausado)" : ""}
                            </option>
                          ))}
                        </select>
                      </Field>

                      {sizes.map((size) => {
                        const entry = size.flavors.find(
                          (f) => f.flavorId === activeMobileFlavor.id,
                        );
                        const enabled = Boolean(entry);
                        return (
                          <div key={size.id} className="section-card">
                            <label className="adv-check-row">
                              <input
                                type="checkbox"
                                disabled={!canCommercial}
                                checked={enabled}
                                onChange={() =>
                                  setSizes((prev) =>
                                    prev.map((s) =>
                                      s.id === size.id
                                        ? toggleSizeFlavor(
                                            s,
                                            activeMobileFlavor.id,
                                            0,
                                          )
                                        : s,
                                    ),
                                  )
                                }
                              />
                              <span>
                                <strong>{size.name}</strong>
                              </span>
                            </label>
                            {enabled && entry && (
                              <CentsInput
                                label={`Preço de ${activeMobileFlavor.name} (${size.name})`}
                                value={entry.priceCents}
                                onChange={(cents) => {
                                  if (!canCommercial) return;
                                  setSizes((prev) =>
                                    prev.map((s) =>
                                      s.id === size.id
                                        ? setSizeFlavorPrice(
                                            s,
                                            activeMobileFlavor.id,
                                            cents,
                                          )
                                        : s,
                                    ),
                                  );
                                }}
                              />
                            )}
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>

                {/* Tablet (>=768px): matriz completa em grade responsiva */}
                <div className="adv-matrix-tablet">
                  <table className="adv-matrix-table">
                    <thead>
                      <tr>
                        <th>Sabor</th>
                        {sizes.map((s) => (
                          <th key={s.id}>
                            {s.name}
                            <br />
                            <small>{s.flavors.length} ativo(s)</small>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredFlavors.map((flavor) => (
                        <tr key={flavor.id}>
                          <td>
                            <strong>{flavor.name}</strong>
                            {!flavor.active && (
                              <div>
                                <span className="badge off">Pausado</span>
                              </div>
                            )}
                          </td>
                          {sizes.map((size) => {
                            const entry = size.flavors.find(
                              (f) => f.flavorId === flavor.id,
                            );
                            const enabled = Boolean(entry);
                            return (
                              <td key={size.id}>
                                <div className="adv-matrix-cell">
                                  <label className="adv-check-row">
                                    <input
                                      type="checkbox"
                                      disabled={!canCommercial}
                                      checked={enabled}
                                      onChange={() =>
                                        setSizes((prev) =>
                                          prev.map((s) =>
                                            s.id === size.id
                                              ? toggleSizeFlavor(s, flavor.id, 0)
                                              : s,
                                          ),
                                        )
                                      }
                                    />
                                    <span>{enabled ? "Ativo" : "Off"}</span>
                                  </label>
                                  {enabled && entry && (
                                    <CentsInput
                                      label="Preço"
                                      value={entry.priceCents}
                                      onChange={(cents) => {
                                        if (!canCommercial) return;
                                        setSizes((prev) =>
                                          prev.map((s) =>
                                            s.id === size.id
                                              ? setSizeFlavorPrice(
                                                  s,
                                                  flavor.id,
                                                  cents,
                                                )
                                              : s,
                                          ),
                                        );
                                      }}
                                    />
                                  )}
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {tab === "complements" && (
        <div className="adv-page">
          {sizes.length === 0 ? (
            <Message>Cadastre ao menos 1 tamanho antes de configurar complementos.</Message>
          ) : (
            sizes.map((size) => (
              <div key={size.id} className="section-card">
                <strong>Complementos — {size.name}</strong>
                <Field label="Reutilizar complementos de outro produto (opcional)">
                  <select
                    disabled={!canCommercial}
                    value={size.modifierProductId ?? ""}
                    onChange={(e) => {
                      const prodId = e.target.value || null;
                      setSizes((prev) =>
                        prev.map((x) =>
                          x.id === size.id
                            ? {
                                ...x,
                                modifierProductId: prodId,
                                modifierGroupIds: prodId ? [] : x.modifierGroupIds,
                              }
                            : x,
                        ),
                      );
                    }}
                  >
                    <option value="">Usar grupos próprios abaixo</option>
                    {(productsQ.data?.items ?? [])
                      .filter((p) => p.id !== persistedId)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </Field>

                {!size.modifierProductId && (
                  <div className="adv-page">
                    {(modGroupsQ.data?.items ?? []).map((g) => {
                      const checked = size.modifierGroupIds.includes(g.id);
                      const previewOpts = (g.option_preview_names ?? []).slice(0, 3).join(", ");
                      return (
                        <label key={g.id} className="adv-check-row">
                          <input
                            type="checkbox"
                            disabled={!canCommercial}
                            checked={checked}
                            onChange={() =>
                              setSizes((prev) =>
                                prev.map((x) =>
                                  x.id === size.id
                                    ? {
                                        ...x,
                                        modifierGroupIds: toggleListId(
                                          x.modifierGroupIds,
                                          g.id,
                                        ),
                                      }
                                    : x,
                                ),
                              )
                            }
                          />
                          <div>
                            <strong>{g.name}</strong>{" "}
                            <small>
                              (#{g.id.slice(0, 6)} • min {g.min_quantity} / max{" "}
                              {g.max_quantity})
                            </small>
                            {g.is_shared && (
                              <span className="badge warn" style={{ marginLeft: 6 }}>
                                Compartilhado
                              </span>
                            )}
                            {previewOpts && (
                              <small style={{ display: "block" }}>{previewOpts}</small>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {tab === "store" && (
        <div className="adv-page">
          {canCommercial && status !== "archived" && (
            <div className="section-card">
              <strong>Definição global e publicação</strong>
              <div className="btn-row">
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={busy}
                  onClick={() => void saveDefinition(false)}
                >
                  Salvar rascunho
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  disabled={busy}
                  onClick={() => void saveDefinition(true)}
                >
                  {busy ? "Publicando..." : "Publicar pizza"}
                </button>
              </div>
              {persistedId && (
                <div className="btn-row">
                  {status === "published" && (
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={busy}
                      onClick={() => void changeStatus("paused")}
                    >
                      <PauseCircle size={18} /> Pausar pizza
                    </button>
                  )}
                  {status === "paused" && (
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={busy}
                      onClick={() => void changeStatus("published")}
                    >
                      <PlayCircle size={18} /> Reativar pizza
                    </button>
                  )}
                  <button
                    type="button"
                    className="danger-btn"
                    disabled={busy}
                    onClick={() => void changeStatus("archived")}
                  >
                    Arquivar
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="section-card">
            <strong>Unidade ativa: {scope?.storeName}</strong>
            <label className="adv-check-row">
              <input
                type="checkbox"
                disabled={!canStoreCommercial}
                checked={storeConfig.available}
                onChange={(e) =>
                  setStoreConfig((prev) => ({
                    ...prev,
                    available: e.target.checked,
                  }))
                }
              />
              <span>Disponível nesta unidade</span>
            </label>

            <Field label="Regra de precificação fracionada">
              <select
                disabled={!canStoreCommercial}
                value={storeConfig.pricingPolicy}
                onChange={(e) =>
                  setStoreConfig((prev) => ({
                    ...prev,
                    pricingPolicy: e.target.value as PizzaPricingPolicy,
                  }))
                }
              >
                <option value="highest">Maior valor entre os sabores</option>
                <option value="proportional">Proporcional às frações</option>
              </select>
            </Field>

            {sizes.length > 0 && (
              <div className="field">
                <span>Pausar tamanhos nesta unidade</span>
                <div className="adv-pill-grid">
                  {sizes.map((s) => {
                    const paused = storeConfig.unavailableSizeIds.includes(s.id);
                    return (
                      <button
                        key={s.id}
                        type="button"
                        className="adv-pill-btn"
                        disabled={!canStoreCommercial}
                        aria-pressed={paused}
                        onClick={() =>
                          setStoreConfig((prev) => ({
                            ...prev,
                            unavailableSizeIds: toggleListId(
                              prev.unavailableSizeIds,
                              s.id,
                            ),
                          }))
                        }
                      >
                        {s.name}: {paused ? "Pausado" : "Ativo"}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {sizes.length > 0 && allFlavors.length > 0 && (
              <div className="field">
                <span>Preços específicos desta unidade (opcional)</span>
                {sizes.map((s) => (
                  <div key={s.id} className="section-card">
                    <strong>{s.name}</strong>
                    {s.flavors.map((sf) => {
                      const flv = allFlavors.find((f) => f.id === sf.flavorId);
                      const override = storeConfig.prices.find(
                        (p) => p.sizeId === s.id && p.flavorId === sf.flavorId,
                      );
                      return (
                        <div key={sf.flavorId} className="adv-price-inline">
                          <CentsInput
                            label={`${flv?.name ?? "Sabor"} (base ${money(sf.priceCents)})`}
                            value={override?.priceCents ?? sf.priceCents}
                            onChange={(cents) => {
                              if (!canStoreCommercial) return;
                              setStoreConfig((prev) =>
                                setStoreOverridePrice(
                                  prev,
                                  s.id,
                                  sf.flavorId,
                                  cents,
                                ),
                              );
                            }}
                          />
                          {override && canStoreCommercial && (
                            <button
                              type="button"
                              className="ghost-btn"
                              onClick={() =>
                                setStoreConfig((prev) =>
                                  setStoreOverridePrice(
                                    prev,
                                    s.id,
                                    sf.flavorId,
                                    null,
                                  ),
                                )
                              }
                            >
                              Usar base
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}

            {persistedId && canStoreCommercial && (
              <button
                type="button"
                className="primary-btn"
                disabled={busy}
                onClick={() => void saveStoreConfig()}
              >
                {busy ? "Salvando..." : "Salvar configuração da unidade"}
              </button>
            )}
          </div>
        </div>
      )}

      <Sheet
        open={quickFlavorOpen}
        title="Novo sabor rápido"
        onClose={() => !busy && setQuickFlavorOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="ghost-btn"
              disabled={busy}
              onClick={() => setQuickFlavorOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={busy}
              onClick={() => void createQuickFlavor()}
            >
              Criar sabor
            </button>
          </>
        }
      >
        <Field label="Nome do sabor">
          <input
            value={quickFlavorName}
            onChange={(e) => setQuickFlavorName(e.target.value)}
            placeholder="Ex.: Quatro Queijos"
          />
        </Field>
        <Field label="Descrição">
          <textarea
            rows={2}
            value={quickFlavorDesc}
            onChange={(e) => setQuickFlavorDesc(e.target.value)}
            placeholder="Ingredientes..."
          />
        </Field>
      </Sheet>
    </div>
  );
}

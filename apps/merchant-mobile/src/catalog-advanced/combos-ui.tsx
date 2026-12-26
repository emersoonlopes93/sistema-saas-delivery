import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Copy,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Permissions } from "@saas/permissions";
import { api, ApiError, queries } from "../client";
import { randomId } from "../runtime";
import { useSession } from "../session";
import { ImageUpload } from "../ui/image-upload";
import {
  CentsInput,
  DataState,
  EmptyState,
  Field,
  Message,
  money,
  Sheet,
  useCan,
  useResource,
} from "../ui/kit";
import {
  buildComboDefinitionPayload,
  comboPricingModeLabel,
  comboStatusLabel,
  filterCombos,
  fromApiSchedule,
  toApiSchedule,
  validateComboDraft,
  type ComboDetailResponse,
  type ComboGroupDraft,
  type ComboListItem,
  type ComboPricingMode,
  type ComboStatus,
  type ScheduleDraft,
} from "./combo-logic";

type CategoryOption = { id: string; name: string; active: boolean };
type ProductOption = { id: string; name: string; status: string; product_kind?: string };
type VariantOption = { id: string; name: string; price_cents: number; active: boolean };
type LabelOption = { id: string; name: string; tone: string };

const WEEK_DAYS = [
  { value: 1, label: "Seg" },
  { value: 2, label: "Ter" },
  { value: 3, label: "Qua" },
  { value: 4, label: "Qui" },
  { value: 5, label: "Sex" },
  { value: 6, label: "Sáb" },
  { value: 7, label: "Dom" },
] as const;

const EMPTY_SCHEDULE: ScheduleDraft = {
  validFrom: "",
  validUntil: "",
  daysOfWeek: [],
  timeStart: "",
  timeEnd: "",
};

export function CombosListScreen() {
  const navigate = useNavigate();
  const can = useCan();
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const [statusFilter, setStatusFilter] = useState<"all" | ComboStatus>("all");
  const [search, setSearch] = useState("");

  const listQuery = useResource<{ items: ComboListItem[]; total: number }>(
    "combos-list",
    "/catalog/combos?limit=100",
  );

  const items = useMemo(
    () => filterCombos(listQuery.data?.items ?? [], statusFilter, search),
    [listQuery.data?.items, statusFilter, search],
  );

  return (
    <div className="adv-page">
      <div className="adv-header">
        <div>
          <h1>Combos</h1>
          <small>Monte combinações com grupos fixos ou de escolha</small>
        </div>
        {canCommercial && (
          <button
            type="button"
            className="primary-btn"
            onClick={() => navigate("new")}
          >
            <Plus size={18} /> Novo combo
          </button>
        )}
      </div>

      {canCommercial&&<button type="button" className="ghost-btn" onClick={()=>navigate("/catalog/organize?section=products&kind=combo")}>Organizar e selecionar combos</button>}
      <Field label="Buscar combo">
        <input
          type="search"
          placeholder="Nome do combo..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </Field>

      <div className="chip-row" role="group" aria-label="Filtrar por situação">
        {(
          [
            ["all", "Todos"],
            ["published", "Publicados"],
            ["draft", "Rascunhos"],
            ["paused", "Pausados"],
            ["archived", "Arquivados"],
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
        query={listQuery}
        empty={items.length === 0}
        emptyText="Nenhum combo encontrado para o filtro atual."
      >
        <div className="two-col">
          {items.map((c) => {
            const st = comboStatusLabel(c.status);
            const effectivePrice = c.store.priceOverrideCents ?? c.basePriceCents;
            return (
              <button
                key={c.productId}
                type="button"
                className="section-card"
                style={{ textAlign: "left" }}
                onClick={() => navigate(c.productId)}
              >
                <div className="adv-header">
                  <strong>{c.name || "Combo sem nome"}</strong>
                  <span className={`badge ${st.tone}`}>{st.text}</span>
                </div>
                <div className="adv-meta-row">
                  <span>{comboPricingModeLabel(c.pricingMode)}</span>
                  <span>•</span>
                  <strong>{money(effectivePrice)}</strong>
                  {c.store.priceOverrideCents != null && (
                    <span className="badge warn">Preço unidade</span>
                  )}
                </div>
                <div className="adv-meta-row">
                  <span className={`badge ${c.store.available ? "ok" : "off"}`}>
                    {c.store.available ? "Disponível na unidade" : "Indisponível na unidade"}
                  </span>
                  {c.sellableNow && <span className="badge ok">Vendável agora</span>}
                  {c.hasUnpublishedChanges && (
                    <span className="badge warn">Alterações não publicadas</span>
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

export function ComboEditorScreen() {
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

  const [tab, setTab] = useState<"general" | "groups" | "price" | "publish">("general");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);

  // Catalog reference queries
  const categoriesQ = useResource<{ items: CategoryOption[] }>(
    "combo-categories",
    "/catalog/categories?limit=100",
  );
  const productsQ = useResource<{ items: ProductOption[] }>(
    "combo-products",
    "/catalog/products?limit=100",
  );
  const labelsQ = useResource<{ items: LabelOption[] }>(
    "combo-labels",
    "/catalog/labels?activeOnly=true",
  );

  // Combo detail queries (when editing an existing combo)
  const detailQ = useResource<ComboDetailResponse>(
    "combo-detail",
    `/catalog/combos/${persistedId}`,
    Boolean(persistedId),
  );
  const productLabelsQ = useResource<{ items: { id: string }[] }>(
    "combo-product-labels",
    `/catalog/labels/products/${persistedId}`,
    Boolean(persistedId),
  );
  const imageQ = useResource<{ url: string | null }>(
    "combo-image",
    `/catalog/products/${persistedId}/image`,
    Boolean(persistedId),
  );

  const [variantsCache, setVariantsCache] = useState<Record<string, VariantOption[]>>({});

  // Form state
  const [status, setStatus] = useState<ComboStatus>("draft");
  const [draftRevision, setDraftRevision] = useState(1);
  const [publishedVersion, setPublishedVersion] = useState(0);
  const [hasUnpublishedChanges, setHasUnpublishedChanges] = useState(true);
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [description, setDescription] = useState("");
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [pricingMode, setPricingMode] = useState<ComboPricingMode>("fixed_plus_surcharges");
  const [basePriceCents, setBasePriceCents] = useState(0);
  const [discountValue, setDiscountValue] = useState(0);
  const [groups, setGroups] = useState<ComboGroupDraft[]>([
    {
      key: randomId(),
      name: "Item principal",
      kind: "choice",
      minQuantity: 1,
      maxQuantity: 1,
      items: [],
    },
  ]);
  const [schedule, setSchedule] = useState<ScheduleDraft>(EMPTY_SCHEDULE);
  const [storeAvailable, setStoreAvailable] = useState(true);
  const [storePriceOverride, setStorePriceOverride] = useState<number | null>(null);
  const [preview, setPreview] = useState<{
    minPriceCents: number;
    referenceCents: number;
    savingsCents: number;
    minSurchargesCents?: number;
    minModifiersCents?: number;
  } | null>(null);

  const [dupOpen, setDupOpen] = useState(false);
  const [dupName, setDupName] = useState("");

  useEffect(() => {
    setPersistedId(routeId);
    if (!routeId) {
      createRequestRef.current = randomId();
    }
  }, [routeId]);

  const loadVariantsForProducts = useCallback(async (productIds: string[]) => {
    const missing = productIds.filter((pid) => pid && !variantsCache[pid]);
    if (!missing.length) return;
    const entries = await Promise.all(
      missing.map(async (pid) => {
        try {
          const res = await api<{ items: VariantOption[] }>(
            `/catalog/products/${pid}/variants?limit=100`,
          );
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

  const applyDetailToForm = useCallback(
    (d: ComboDetailResponse, labelIds?: string[]) => {
      setStatus(d.status);
      setDraftRevision(d.draftRevision);
      setPublishedVersion(d.publishedVersion);
      setHasUnpublishedChanges(d.hasUnpublishedChanges);
      setName(d.name);
      setCategoryId(d.categoryId);
      setDescription(d.description ?? "");
      setPricingMode(d.pricingMode);
      setBasePriceCents(d.basePriceCents);
      setDiscountValue(d.discountValue);
      setSchedule(fromApiSchedule(d.schedule));
      setStoreAvailable(d.store.available);
      setStorePriceOverride(d.store.priceOverrideCents);
      const nextGroups: ComboGroupDraft[] = d.groups.map((g) => ({
        key: g.id || randomId(),
        name: g.name,
        kind: g.kind,
        minQuantity: g.minQuantity,
        maxQuantity: g.maxQuantity,
        items: g.items.map((it) => ({
          key: it.id || randomId(),
          componentProductId: it.componentProductId,
          componentVariantId: it.componentVariantId,
          componentKind: it.componentKind ?? "simple",
          pizzaSizeId: it.pizzaSizeId ?? null,
          pizzaMaxParts: it.pizzaMaxParts ?? null,
          pizzaAllowedFlavorIds: it.pizzaAllowedFlavorIds ?? null,
          quantity: it.quantity,
          surchargeCents: it.surchargeCents,
          maxPicks: it.maxPicks,
          isDefault: it.isDefault,
          modifiersIncluded: it.modifiersIncluded,
        })),
      }));
      setGroups(
        nextGroups.length
          ? nextGroups
          : [
              {
                key: randomId(),
                name: "Item principal",
                kind: "choice",
                minQuantity: 1,
                maxQuantity: 1,
                items: [],
              },
            ],
      );
      if (labelIds) setSelectedLabelIds(labelIds);
      const compIds = [...new Set(d.groups.flatMap((g) => g.items.map((i) => i.componentProductId)))];
      if (compIds.length) void loadVariantsForProducts(compIds);
    },
    [loadVariantsForProducts],
  );

  // Hydrate once per (tenantId, storeId, persistedId) so silent revalidation never clobbers edits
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
      const lblIds = productLabelsQ.data?.items?.map((x) => x.id);
      applyDetailToForm(detailQ.data, lblIds);
      hydratedKeyRef.current = key;
    }
  }, [
    scope?.tenantId,
    scope?.storeId,
    persistedId,
    categoriesQ.data,
    detailQ.data,
    productLabelsQ.data,
    categoryId,
    applyDetailToForm,
    busy,
  ]);

  const simpleProducts = useMemo(
    () =>
      (productsQ.data?.items ?? []).filter(
        (p) => !p.product_kind || p.product_kind === "simple",
      ),
    [productsQ.data?.items],
  );

  async function reloadLatestFromServer() {
    if (!persistedId || busy) return;
    setBusy(true);
    setError("");
    setConflict(false);
    try {
      const [fresh, lbls] = await Promise.all([
        api<ComboDetailResponse>(`/catalog/combos/${persistedId}`),
        api<{ items: { id: string }[] }>(`/catalog/labels/products/${persistedId}`).catch(() => ({
          items: [],
        })),
      ]);
      applyDetailToForm(
        fresh,
        lbls.items.map((x) => x.id),
      );
      setNotice("Dados atualizados do servidor.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível recarregar o combo.");
    } finally {
      setBusy(false);
    }
  }

  async function saveAll(publishAfter: boolean, fetchPreviewAfter: boolean) {
    if (busy || !canCommercial) return;
    setError("");
    setNotice("");
    setConflict(false);

    const check = validateComboDraft({
      name,
      categoryId,
      pricingMode,
      basePriceCents,
      discountValue,
      groups,
    });
    if (!check.ok) {
      setError(check.message);
      setTab(check.tab);
      return;
    }

    const schedRes = toApiSchedule(schedule);
    if (!schedRes.ok) {
      setError(schedRes.message);
      setTab("price");
      return;
    }

    setBusy(true);
    try {
      let id = persistedId;
      let rev = draftRevision;
      if (!id) {
        const created = await api<{ productId: string }>("/catalog/combos", {
          method: "POST",
          body: {
            requestId: createRequestRef.current,
            name: name.trim(),
            categoryId,
            description: description.trim() || null,
            basePriceCents,
            pricingMode,
            discountValue,
          },
        });
        id = created.productId;
        setPersistedId(id);
        rev = 1;
      } else {
        await api(`/catalog/combos/${id}`, {
          method: "PUT",
          body: {
            name: name.trim(),
            categoryId,
            description: description.trim() || null,
          },
        });
        await api(`/catalog/combos/${id}/base-price`, {
          method: "PUT",
          body: { basePriceCents },
        });
      }

      const defPayload = buildComboDefinitionPayload({
        expectedRevision: rev,
        pricingMode,
        discountValue,
        groups,
      });
      const defRes = await api<{ draftRevision: number }>(
        `/catalog/combos/${id}/definition`,
        {
          method: "PUT",
          body: defPayload,
        },
      );
      rev = defRes.draftRevision;
      setDraftRevision(rev);
      setHasUnpublishedChanges(true);

      await api(`/catalog/labels/products/${id}`, {
        method: "PUT",
        body: { labelIds: selectedLabelIds },
      });
      await api(`/catalog/combos/${id}/schedule`, {
        method: "PUT",
        body: schedRes.value,
      });

      if (canStoreCommercial) {
        await api(`/catalog/combos/${id}/store`, {
          method: "PUT",
          body: {
            available: storeAvailable,
            priceOverrideCents: storePriceOverride,
          },
        });
      }

      if (publishAfter) {
        await api(`/catalog/combos/${id}/publish`, {
          method: "POST",
          body: { expectedRevision: rev },
        });
        setStatus("published");
        setPublishedVersion((v) => v + 1);
        setHasUnpublishedChanges(false);
        setNotice("Combo publicado com sucesso.");
      } else {
        setNotice("Rascunho do combo salvo.");
      }

      if (fetchPreviewAfter) {
        const prev = await api<NonNullable<typeof preview>>(
          `/catalog/combos/${id}/preview`,
          {
            method: "POST",
            body: { expectedRevision: rev },
          },
        );
        setPreview(prev);
        setTab("publish");
      }

      // Do not open the editor from an older cached draft after publication.
      await queries.invalidateQueries({ queryKey: [scope?.tenantId, scope?.storeId, "combo-detail", `/catalog/combos/${id}`] });
      void queries.invalidateQueries();
      if (!routeId && id) {
        navigate(`../${id}`, { replace: true });
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
      }
      setError(e instanceof Error ? e.message : "Não foi possível salvar o combo.");
    } finally {
      setBusy(false);
    }
  }

  async function saveStoreOnly() {
    if (busy || !persistedId || !canStoreCommercial) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/catalog/combos/${persistedId}/store`, {
        method: "PUT",
        body: {
          available: storeAvailable,
          priceOverrideCents: storePriceOverride,
        },
      });
      setNotice("Disponibilidade e preço da unidade salvos.");
      void queries.invalidateQueries();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro ao salvar configuração da unidade.");
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(nextStatus: "published" | "paused" | "archived") {
    if (busy || !persistedId || !canCommercial) return;
    if (
      nextStatus === "archived" &&
      !window.confirm("Arquivar este combo? Pedidos históricos serão preservados.")
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/catalog/combos/${persistedId}/status`, {
        method: "PUT",
        body: { status: nextStatus },
      });
      setStatus(nextStatus);
      setNotice("Situação do combo atualizada.");
      void queries.invalidateQueries();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao alterar situação do combo.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDuplicate() {
    if (busy || !persistedId || !canCommercial) return;
    const trimmed = dupName.trim();
    if (trimmed.length < 2) {
      setError("Informe um nome com ao menos 2 caracteres para duplicar.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await api<{ productId: string }>(
        `/catalog/combos/${persistedId}/duplicate`,
        {
          method: "POST",
          body: { name: trimmed },
        },
      );
      setDupOpen(false);
      setDupName("");
      void queries.invalidateQueries();
      navigate(`../${res.productId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível duplicar o combo.");
    } finally {
      setBusy(false);
    }
  }

  function addGroup() {
    setGroups((prev) => [
      ...prev,
      {
        key: randomId(),
        name: `Grupo ${prev.length + 1}`,
        kind: "choice",
        minQuantity: 1,
        maxQuantity: 1,
        items: [],
      },
    ]);
  }

  function moveGroup(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= groups.length) return;
    setGroups((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      if (item) next.splice(target, 0, item);
      return next;
    });
  }

  function addItemToGroup(gIdx: number) {
    const firstProd = simpleProducts[0]?.id ?? "";
    const firstVar = firstProd ? variantsCache[firstProd]?.[0]?.id ?? "" : "";
    setGroups((prev) =>
      prev.map((g, i) =>
        i === gIdx
          ? {
              ...g,
              items: [
                ...g.items,
                {
                  key: randomId(),
                  componentProductId: firstProd,
                  componentVariantId: firstVar,
                  quantity: 1,
                  surchargeCents: 0,
                  maxPicks: null,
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

  const st = comboStatusLabel(status);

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
        <button
          type="button"
          className="ghost-btn"
          onClick={() => navigate(returnTo)}
        >
          <ArrowLeft size={18} /> Voltar
        </button>
        <div className="adv-meta-row">
          <span className={`badge ${st.tone}`}>{st.text}</span>
          <span>Rev. {draftRevision}</span>
          {publishedVersion > 0 && <span>• Pub. v{publishedVersion}</span>}
        </div>
      </div>

      <h2>{persistedId ? name || "Editar combo" : "Novo combo"}</h2>

      {!canCommercial && (
        <Message>
          Seu perfil permite apenas gerenciar disponibilidade e preço na unidade ativa ({scope?.storeName}).
        </Message>
      )}
      {error && <Message error>{error}</Message>}
      {conflict && persistedId && (
        <button
          type="button"
          className="ghost-btn"
          onClick={() => void reloadLatestFromServer()}
        >
          <RefreshCw size={18} /> Carregar versão atual do servidor
        </button>
      )}
      {notice && <Message>{notice}</Message>}

      <div className="adv-tabs" role="tablist" aria-label="Etapas do combo">
        {(
          [
            ["general", "1. Informações"],
            ["groups", "2. Itens"],
            ["price", "3. Preço e unidade"],
            ["publish", "4. Publicação"],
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

      {tab === "general" && (
        <div className="section-card">
          <Field label="Nome do combo">
            <input
              value={name}
              disabled={!canCommercial || status === "archived"}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex.: Combo Casal Burger"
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
                  {!cat.active ? " (inativa)" : ""}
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
              placeholder="Descreva o que acompanha o combo"
            />
          </Field>

          {(labelsQ.data?.items ?? []).length > 0 && (
            <div className="field">
              <span>Etiquetas</span>
              <div className="adv-pill-grid">
                {(labelsQ.data?.items ?? []).map((lbl) => {
                  const selected = selectedLabelIds.includes(lbl.id);
                  return (
                    <button
                      key={lbl.id}
                      type="button"
                      className="adv-pill-btn"
                      disabled={!canCommercial}
                      aria-pressed={selected}
                      onClick={() =>
                        setSelectedLabelIds((prev) =>
                          prev.includes(lbl.id)
                            ? prev.filter((x) => x !== lbl.id)
                            : [...prev, lbl.id],
                        )
                      }
                    >
                      {lbl.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {persistedId ? (
            <Field label="Imagem do combo">
              <ImageUpload
                currentUrl={imageQ.data?.url}
                uploadPath={`/catalog/combos/${persistedId}/image`}
                deletePath={`/catalog/combos/${persistedId}/image`}
                canEdit={canCommercial && status !== "archived"}
                onDone={() => void queries.invalidateQueries()}
              />
            </Field>
          ) : (
            <Message>
              Salve o rascunho na aba Publicação para habilitar o envio de imagem.
            </Message>
          )}
        </div>
      )}

      {tab === "groups" && (
        <div className="adv-page">
          {canCommercial && status !== "archived" && (
            <button type="button" className="ghost-btn" onClick={addGroup}>
              <Plus size={18} /> Adicionar grupo
            </button>
          )}

          {groups.map((g, gIdx) => (
            <div key={g.key} className="section-card">
              <div className="adv-header">
                <strong>Grupo #{gIdx + 1}</strong>
                {canCommercial && (
                  <div className="adv-card-actions">
                    <button
                      type="button"
                      className="ghost-btn"
                      aria-label="Mover grupo para cima"
                      disabled={gIdx === 0}
                      onClick={() => moveGroup(gIdx, -1)}
                    >
                      <ArrowUp size={16} />
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      aria-label="Mover grupo para baixo"
                      disabled={gIdx === groups.length - 1}
                      onClick={() => moveGroup(gIdx, 1)}
                    >
                      <ArrowDown size={16} />
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      aria-label="Remover grupo"
                      disabled={groups.length <= 1}
                      onClick={() =>
                        setGroups((prev) => prev.filter((_, i) => i !== gIdx))
                      }
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                )}
              </div>

              <div className="two-col">
                <Field label="Nome do grupo">
                  <input
                    value={g.name}
                    disabled={!canCommercial}
                    onChange={(e) =>
                      setGroups((prev) =>
                        prev.map((x, i) =>
                          i === gIdx ? { ...x, name: e.target.value } : x,
                        ),
                      )
                    }
                  />
                </Field>
                <Field label="Tipo de grupo">
                  <select
                    value={g.kind}
                    disabled={!canCommercial}
                    onChange={(e) => {
                      const kind = e.target.value as "fixed" | "choice";
                      setGroups((prev) =>
                        prev.map((x, i) =>
                          i === gIdx
                            ? {
                                ...x,
                                kind,
                                minQuantity: kind === "fixed" ? 0 : Math.max(0, x.minQuantity),
                                maxQuantity: kind === "fixed" ? 1 : Math.max(1, x.maxQuantity),
                              }
                            : x,
                        ),
                      );
                    }}
                  >
                    <option value="choice">Escolha do cliente</option>
                    <option value="fixed">Item fixo (incluso)</option>
                  </select>
                </Field>
              </div>

              {g.kind === "choice" && (
                <div className="two-col">
                  <Field label="Mínimo de escolhas">
                    <input
                      type="number"
                      min={0}
                      max={30}
                      disabled={!canCommercial}
                      value={g.minQuantity}
                      onChange={(e) =>
                        setGroups((prev) =>
                          prev.map((x, i) =>
                            i === gIdx
                              ? { ...x, minQuantity: Math.max(0, Number(e.target.value) || 0) }
                              : x,
                          ),
                        )
                      }
                    />
                  </Field>
                  <Field label="Máximo de escolhas">
                    <input
                      type="number"
                      min={1}
                      max={30}
                      disabled={!canCommercial}
                      value={g.maxQuantity}
                      onChange={(e) =>
                        setGroups((prev) =>
                          prev.map((x, i) =>
                            i === gIdx
                              ? { ...x, maxQuantity: Math.max(1, Number(e.target.value) || 1) }
                              : x,
                          ),
                        )
                      }
                    />
                  </Field>
                </div>
              )}

              {g.items.map((it, itIdx) => {
                const vars = variantsCache[it.componentProductId] ?? [];
                return (
                  <div
                    key={it.key}
                    className="section-card"
                    style={{ background: "rgb(0 0 0 / 0.02)" }}
                  >
                    <div className="adv-header">
                      <small>Item #{itIdx + 1}</small>
                      {canCommercial && (
                        <button
                          type="button"
                          className="ghost-btn"
                          onClick={() =>
                            setGroups((prev) =>
                              prev.map((x, i) =>
                                i === gIdx
                                  ? { ...x, items: x.items.filter((_, j) => j !== itIdx) }
                                  : x,
                              ),
                            )
                          }
                        >
                          <Trash2 size={16} /> Remover
                        </button>
                      )}
                    </div>

                    <div className="two-col">
                      <Field label="Produto">
                        <select
                          value={it.componentProductId}
                          disabled={!canCommercial}
                          onChange={(e) => {
                            const pid = e.target.value;
                            void loadVariantsForProducts([pid]);
                            const firstVar = variantsCache[pid]?.[0]?.id ?? "";
                            setGroups((prev) =>
                              prev.map((x, i) =>
                                i === gIdx
                                  ? {
                                      ...x,
                                      items: x.items.map((item, j) =>
                                        j === itIdx
                                          ? {
                                              ...item,
                                              componentProductId: pid,
                                              componentVariantId: firstVar,
                                            }
                                          : item,
                                      ),
                                    }
                                  : x,
                              ),
                            );
                          }}
                        >
                          <option value="">Selecione...</option>
                          {simpleProducts.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </Field>

                      <Field label="Variação">
                        <select
                          value={it.componentVariantId}
                          disabled={!canCommercial}
                          onChange={(e) =>
                            setGroups((prev) =>
                              prev.map((x, i) =>
                                i === gIdx
                                  ? {
                                      ...x,
                                      items: x.items.map((item, j) =>
                                        j === itIdx
                                          ? { ...item, componentVariantId: e.target.value }
                                          : item,
                                      ),
                                    }
                                  : x,
                              ),
                            )
                          }
                        >
                          <option value="">Selecione...</option>
                          {vars.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name} ({money(v.price_cents)})
                            </option>
                          ))}
                        </select>
                      </Field>
                    </div>

                    <div className="two-col">
                      {g.kind === "fixed" ? (
                        <Field label="Quantidade fixa">
                          <input
                            type="number"
                            min={1}
                            max={30}
                            disabled={!canCommercial}
                            value={it.quantity}
                            onChange={(e) =>
                              setGroups((prev) =>
                                prev.map((x, i) =>
                                  i === gIdx
                                    ? {
                                        ...x,
                                        items: x.items.map((item, j) =>
                                          j === itIdx
                                            ? { ...item, quantity: Math.max(1, Number(e.target.value) || 1) }
                                            : item,
                                        ),
                                      }
                                    : x,
                                ),
                              )
                            }
                          />
                        </Field>
                      ) : (
                        <Field label="Máx. repetições (opcional)">
                          <input
                            type="number"
                            min={1}
                            max={30}
                            disabled={!canCommercial}
                            value={it.maxPicks ?? ""}
                            placeholder="Sem limite"
                            onChange={(e) =>
                              setGroups((prev) =>
                                prev.map((x, i) =>
                                  i === gIdx
                                    ? {
                                        ...x,
                                        items: x.items.map((item, j) =>
                                          j === itIdx
                                            ? {
                                                ...item,
                                                maxPicks: e.target.value
                                                  ? Math.max(1, Number(e.target.value) || 1)
                                                  : null,
                                              }
                                            : item,
                                        ),
                                      }
                                    : x,
                                ),
                              )
                            }
                          />
                        </Field>
                      )}

                      {pricingMode !== "fixed" && (
                        <CentsInput
                          label="Acréscimo (R$)"
                          value={it.surchargeCents}
                          onChange={(cents) =>
                            setGroups((prev) =>
                              prev.map((x, i) =>
                                i === gIdx
                                  ? {
                                      ...x,
                                      items: x.items.map((item, j) =>
                                        j === itIdx ? { ...item, surchargeCents: cents } : item,
                                      ),
                                    }
                                  : x,
                              ),
                            )
                          }
                        />
                      )}
                    </div>

                    <label className="adv-check-row">
                      <input
                        type="checkbox"
                        disabled={!canCommercial}
                        checked={it.isDefault}
                        onChange={(e) =>
                          setGroups((prev) =>
                            prev.map((x, i) =>
                              i === gIdx
                                ? {
                                    ...x,
                                    items: x.items.map((item, j) =>
                                      j === itIdx ? { ...item, isDefault: e.target.checked } : item,
                                    ),
                                  }
                                : x,
                            ),
                          )
                        }
                      />
                      <span>Selecionado por padrão</span>
                    </label>

                    <label className="adv-check-row">
                      <input
                        type="checkbox"
                        disabled={!canCommercial}
                        checked={it.modifiersIncluded}
                        onChange={(e) =>
                          setGroups((prev) =>
                            prev.map((x, i) =>
                              i === gIdx
                                ? {
                                    ...x,
                                    items: x.items.map((item, j) =>
                                      j === itIdx
                                        ? { ...item, modifiersIncluded: e.target.checked }
                                        : item,
                                    ),
                                  }
                                : x,
                            ),
                          )
                        }
                      />
                      <span>Complementos do item inclusos no combo</span>
                    </label>
                  </div>
                );
              })}

              {canCommercial && (
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => addItemToGroup(gIdx)}
                >
                  <Plus size={18} /> Adicionar item ao grupo
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "price" && (
        <div className="adv-page">
          <div className="section-card">
            <strong>Regra de preço global</strong>
            <Field label="Modelo de precificação">
              <select
                value={pricingMode}
                disabled={!canCommercial}
                onChange={(e) => setPricingMode(e.target.value as ComboPricingMode)}
              >
                <option value="fixed_plus_surcharges">Preço fixo + acréscimos</option>
                <option value="fixed">Preço fixo (sem acréscimos)</option>
                <option value="sum_discount_fixed">Soma dos itens − desconto fixo</option>
                <option value="sum_discount_percent">Soma dos itens − desconto (%)</option>
              </select>
            </Field>

            <CentsInput
              label="Preço base global (R$)"
              value={basePriceCents}
              onChange={(c) => {
                if (canCommercial) setBasePriceCents(c);
              }}
            />

            {pricingMode === "sum_discount_fixed" && (
              <CentsInput
                label="Desconto fixo (R$)"
                value={discountValue}
                onChange={(c) => {
                  if (canCommercial) setDiscountValue(c);
                }}
              />
            )}

            {pricingMode === "sum_discount_percent" && (
              <Field label="Desconto percentual (0 a 100%)">
                <input
                  type="number"
                  min={0}
                  max={100}
                  disabled={!canCommercial}
                  value={discountValue}
                  onChange={(e) =>
                    setDiscountValue(Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))))
                  }
                />
              </Field>
            )}
          </div>

          <div className="section-card">
            <strong>Unidade ativa: {scope?.storeName}</strong>
            <label className="adv-check-row">
              <input
                type="checkbox"
                disabled={!canStoreCommercial}
                checked={storeAvailable}
                onChange={(e) => setStoreAvailable(e.target.checked)}
              />
              <span>Disponível para venda nesta unidade</span>
            </label>

            <div className="adv-price-inline">
              <CentsInput
                label="Preço específico desta unidade (R$)"
                value={storePriceOverride ?? 0}
                onChange={(c) => {
                  if (canStoreCommercial) setStorePriceOverride(c);
                }}
              />
              {storePriceOverride != null && canStoreCommercial && (
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => setStorePriceOverride(null)}
                >
                  Usar global
                </button>
              )}
            </div>
            <small>
              {storePriceOverride == null
                ? `Usando preço global (${money(basePriceCents)}).`
                : `Sobrescrita ativa na unidade: ${money(storePriceOverride)}.`}
            </small>

            {persistedId && canStoreCommercial && (
              <button
                type="button"
                className="ghost-btn"
                disabled={busy}
                onClick={() => void saveStoreOnly()}
              >
                Salvar somente esta unidade
              </button>
            )}
          </div>

          <div className="section-card">
            <strong>Agendamento comercial (fuso da unidade)</strong>
            <div className="two-col">
              <Field label="Início da vigência">
                <input
                  type="datetime-local"
                  disabled={!canCommercial}
                  value={schedule.validFrom}
                  onChange={(e) =>
                    setSchedule((s) => ({ ...s, validFrom: e.target.value }))
                  }
                />
              </Field>
              <Field label="Fim da vigência">
                <input
                  type="datetime-local"
                  disabled={!canCommercial}
                  value={schedule.validUntil}
                  onChange={(e) =>
                    setSchedule((s) => ({ ...s, validUntil: e.target.value }))
                  }
                />
              </Field>
            </div>
            <div className="field">
              <span>Dias ativos</span>
              <div className="adv-pill-grid">
                {WEEK_DAYS.map((d) => {
                  const active = schedule.daysOfWeek.includes(d.value);
                  return (
                    <button
                      key={d.value}
                      type="button"
                      className="adv-pill-btn"
                      disabled={!canCommercial}
                      aria-pressed={active}
                      onClick={() =>
                        setSchedule((s) => ({
                          ...s,
                          daysOfWeek: active
                            ? s.daysOfWeek.filter((x) => x !== d.value)
                            : [...s.daysOfWeek, d.value].sort((a, b) => a - b),
                        }))
                      }
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="two-col">
              <Field label="Horário inicial">
                <input
                  type="time"
                  disabled={!canCommercial}
                  value={schedule.timeStart}
                  onChange={(e) =>
                    setSchedule((s) => ({ ...s, timeStart: e.target.value }))
                  }
                />
              </Field>
              <Field label="Horário final">
                <input
                  type="time"
                  disabled={!canCommercial}
                  value={schedule.timeEnd}
                  onChange={(e) =>
                    setSchedule((s) => ({ ...s, timeEnd: e.target.value }))
                  }
                />
              </Field>
            </div>
          </div>
        </div>
      )}

      {tab === "publish" && (
        <div className="adv-page">
          <div className="section-card">
            <strong>Resumo e publicação</strong>
            <div className="adv-meta-row">
              <span>Grupos: {groups.length}</span>
              <span>•</span>
              <span>Modo: {comboPricingModeLabel(pricingMode)}</span>
              <span>•</span>
              <span>{hasUnpublishedChanges ? "Com alterações pendentes" : "Sincronizado"}</span>
            </div>

            {preview && (
              <div className="adv-summary-grid">
                <div className="adv-stat-box">
                  <small>Preço mínimo</small>
                  <strong>{money(preview.minPriceCents)}</strong>
                </div>
                <div className="adv-stat-box">
                  <small>Soma referência</small>
                  <strong>{money(preview.referenceCents)}</strong>
                </div>
                <div className="adv-stat-box">
                  <small>Economia</small>
                  <strong>{money(preview.savingsCents)}</strong>
                </div>
              </div>
            )}

            {canCommercial && status !== "archived" && (
              <div className="btn-row">
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={busy}
                  onClick={() => void saveAll(false, true)}
                >
                  Salvar rascunho e simular
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  disabled={busy}
                  onClick={() => void saveAll(true, true)}
                >
                  {busy ? "Salvando..." : "Publicar combo"}
                </button>
              </div>
            )}
          </div>

          {persistedId && canCommercial && (
            <div className="section-card">
              <strong>Ações do combo</strong>
              <div className="btn-row">
                {status === "published" && (
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={busy}
                    onClick={() => void changeStatus("paused")}
                  >
                    <PauseCircle size={18} /> Pausar combo
                  </button>
                )}
                {status === "paused" && (
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={busy}
                    onClick={() => void changeStatus("published")}
                  >
                    <PlayCircle size={18} /> Reativar combo
                  </button>
                )}
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={busy}
                  onClick={() => {
                    setDupName(`${name} (cópia)`);
                    setDupOpen(true);
                  }}
                >
                  <Copy size={18} /> Duplicar
                </button>
                {status !== "archived" && (
                  <button
                    type="button"
                    className="danger-btn"
                    disabled={busy}
                    onClick={() => void changeStatus("archived")}
                  >
                    Arquivar
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <Sheet
        open={dupOpen}
        title="Duplicar combo"
        onClose={() => !busy && setDupOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="ghost-btn"
              disabled={busy}
              onClick={() => setDupOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={busy}
              onClick={() => void handleDuplicate()}
            >
              Duplicar
            </button>
          </>
        }
      >
        <Field label="Nome da cópia">
          <input
            value={dupName}
            onChange={(e) => setDupName(e.target.value)}
            placeholder="Novo nome..."
          />
        </Field>
      </Sheet>
    </div>
  );
}

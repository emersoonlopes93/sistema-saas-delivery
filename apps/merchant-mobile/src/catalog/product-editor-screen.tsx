import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Copy, Plus } from "lucide-react";
import { Permissions } from "@saas/permissions";
import { randomId } from "../runtime";
import { ImageUpload } from "../ui/image-upload";
import {
  CentsInput,
  DataState,
  Field,
  Message,
  Sheet,
  money,
  useApiMutation,
  useCan,
  useResource,
} from "../ui/kit";
import { CatalogHeader } from "./components";
import {
  buildAvailabilityPayload,
  buildCreateProductPayload,
  buildSalesModePayload,
  buildUpdateProductPayload,
  buildVariantPayload,
  commercialStatusBadgeClass,
  commercialStatusLabel,
  sharedGroupWarning,
  type ProductFormState,
  type VariantFormState,
} from "./logic";
import type {
  CatalogCategoriesOverviewResponse,
  CreationContextResponse,
  LabelRecord,
  ModifierGroupOverviewItem,
  ProductComplementsResponse,
  ProductReadinessResponse,
  ProductRecord,
  VariantWithAvailability,
} from "./types";

function emptyProductForm(categoryId = ""): ProductFormState {
  return {
    name: "",
    category_id: categoryId,
    description: "",
    internal_code: "",
    status: "draft",
    position: 0,
  };
}

export function ProductEditorScreen() {
  const { id } = useParams<{ id: string }>();
  const isNew = !id;
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo =
    (location.state as { from?: string } | null)?.from || "/catalog/unified";
  const can = useCan();

  const canCreate = can(Permissions.CATALOG_CREATE);
  const canUpdate = can(Permissions.CATALOG_UPDATE);
  const canModifiers = can(Permissions.CATALOG_MANAGE_MODIFIERS);
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const canStoreCommercial =
    can(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE) || canCommercial;

  const creationCtx = useResource<CreationContextResponse>(
    "catalog-creation-ctx",
    "/catalog/creation-context",
  );
  const categories = useResource<CatalogCategoriesOverviewResponse>(
    "catalog-categories-overview",
    "/catalog/categories/overview",
  );
  const product = useResource<ProductRecord>(
    "catalog-product",
    `/catalog/products/${id}`,
    !isNew,
  );
  const imageRes = useResource<{ url: string | null }>(
    "catalog-product-image",
    `/catalog/products/${id}/image`,
    !isNew,
  );
  const variantsRes = useResource<{ items: VariantWithAvailability[] }>(
    "catalog-product-variants",
    `/catalog/products/${id}/variants?limit=100&offset=0`,
    !isNew,
  );
  const readinessRes = useResource<ProductReadinessResponse>(
    "catalog-product-readiness",
    `/catalog/products/${id}/readiness`,
    !isNew,
  );
  const complementsRes = useResource<ProductComplementsResponse>(
    "catalog-product-complements",
    `/catalog/products/${id}/complements`,
    !isNew,
  );
  const allGroupsRes = useResource<{ items: ModifierGroupOverviewItem[] }>(
    "catalog-modifier-groups-overview",
    "/catalog/modifier-groups/overview?limit=100&offset=0&includeOptions=false",
    !isNew && canModifiers,
  );
  const allLabelsRes = useResource<{ items: LabelRecord[] }>(
    "catalog-labels",
    "/catalog/labels?activeOnly=true",
    !isNew,
  );
  const productLabelsRes = useResource<{ items: Array<{ id: string; name: string; tone: string }> }>(
    "catalog-product-labels",
    `/catalog/labels/products/${id}`,
    !isNew,
  );

  // Mutations
  const createProduct = useApiMutation<unknown, ProductRecord>("/catalog/products", "POST");
  const updateProduct = useApiMutation<unknown, ProductRecord>(
    `/catalog/products/${id}`,
    "PUT",
  );
  const publishProduct = useApiMutation<unknown, ProductRecord>(
    `/catalog/products/${id}/publish`,
    "POST",
  );
  const duplicateProduct = useApiMutation<{ requestId: string }, { id: string }>(
    `/catalog/products/${id}/duplicate`,
    "POST",
  );
  const setSalesMode = useApiMutation<unknown, unknown>(
    `/catalog/products/${id}/sales-mode`,
    "PUT",
  );
  const createVariant = useApiMutation<unknown, unknown>(
    `/catalog/products/${id}/variants`,
    "POST",
  );
  const updateVariant = useApiMutation<{ variantId: string; body: unknown }, unknown>(
    (v) => `/catalog/variants/${v.variantId}`,
    "PUT",
    { payload: (v) => v.body },
  );
  const setAvailability = useApiMutation<{ variantId: string; body: unknown }, unknown>(
    (v) => `/catalog/products/${id}/variants/${v.variantId}/availability`,
    "PUT",
    { payload: (v) => v.body },
  );
  const linkGroup = useApiMutation<{ groupId: string }, unknown>(
    (v) => `/catalog/products/${id}/modifier-groups/${v.groupId}`,
    "POST",
    { payload: () => undefined },
  );
  const unlinkGroup = useApiMutation<{ groupId: string }, unknown>(
    (v) => `/catalog/products/${id}/modifier-groups/${v.groupId}`,
    "DELETE",
    { payload: () => undefined },
  );
  const saveGroupRules = useApiMutation<{ groupId: string; body: unknown }, unknown>(
    (v) => `/catalog/products/${id}/modifier-groups/${v.groupId}/rules`,
    "PUT",
    { payload: (v) => v.body },
  );
  const setLabels = useApiMutation<{ labelIds: string[] }, unknown>(
    `/catalog/labels/products/${id}`,
    "PUT",
  );
  const simulatePrice = useApiMutation<
    { variantId: string; selections: Array<{ optionId: string; quantity: number }> },
    { totalCents?: number; unitPriceCents?: number; basePriceCents?: number }
  >(`/catalog/products/${id}/price`, "POST");

  // Form state — initialized once per id so silent revalidation never clobbers edits
  const initializedForId = useRef<string | null>(null);
  const [form, setForm] = useState<ProductFormState>(() => emptyProductForm());
  const [salesMode, setSalesModeVal] = useState<"single" | "options">("single");
  const [singlePriceCents, setSinglePriceCents] = useState(0);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);

  // Variant sheet state
  const [variantSheetOpen, setVariantSheetOpen] = useState(false);
  const [editingVariant, setEditingVariant] = useState<VariantWithAvailability | null>(null);
  const [variantForm, setVariantForm] = useState<VariantFormState>({
    name: "",
    sku: "",
    price_cents: 0,
    active: true,
    position: 0,
  });

  // Store availability override sheet
  const [availVariant, setAvailVariant] = useState<VariantWithAvailability | null>(null);
  const [availEnabled, setAvailEnabled] = useState(true);
  const [availOverrideOn, setAvailOverrideOn] = useState(false);
  const [availOverrideCents, setAvailOverrideCents] = useState(0);

  // Price simulator
  const [simVariantId, setSimVariantId] = useState("");
  const [simResult, setSimResult] = useState<number | null>(null);

  // MVP-17.4: Regras por produto no grupo de complementos
  const [rulesGroup, setRulesGroup] = useState<import("@saas/contracts").ModifierGroupOverviewItem | null>(null);
  const [ruleDisplayName, setRuleDisplayName] = useState("");
  const [ruleMin, setRuleMin] = useState("");
  const [ruleMax, setRuleMax] = useState("");
  const [ruleFree, setRuleFree] = useState("");
  const [ruleMaxPerOpt, setRuleMaxPerOpt] = useState("");
  const [ruleActive, setRuleActive] = useState(true);

  function openGroupRulesSheet(g: import("@saas/contracts").ModifierGroupOverviewItem) {
    setRulesGroup(g);
    setRuleDisplayName(g.custom_rules?.display_name ?? g.display_name ?? "");
    setRuleMin(g.custom_rules?.min_quantity != null ? String(g.custom_rules.min_quantity) : "");
    setRuleMax(g.custom_rules?.max_quantity != null ? String(g.custom_rules.max_quantity) : "");
    setRuleFree(g.custom_rules?.free_quantity != null ? String(g.custom_rules.free_quantity) : "");
    setRuleMaxPerOpt(g.custom_rules?.max_per_option != null ? String(g.custom_rules.max_per_option) : "");
    setRuleActive(g.link_active !== false);
  }

  async function submitGroupRules(resetToDefault = false) {
    if (!rulesGroup) return;
    try {
      const parseOptInt = (v: string) => (v.trim() === "" ? null : Number(v.trim()));
      const trimmedTitle = ruleDisplayName.trim();
      await saveGroupRules.mutateAsync({
        groupId: rulesGroup.id,
        body: resetToDefault
          ? { resetToDefault: true }
          : {
              display_name: trimmedTitle.length >= 2 ? trimmedTitle : null,
              min_quantity: parseOptInt(ruleMin),
              max_quantity: parseOptInt(ruleMax),
              free_quantity: parseOptInt(ruleFree),
              max_per_option: parseOptInt(ruleMaxPerOpt),
              active: ruleActive,
            },
      });
      setRulesGroup(null);
      setFeedback({
        text: resetToDefault
          ? "Regras restauradas para o padrão da lista compartilhada."
          : "Regras salvas somente para este produto.",
      });
    } catch (e) {
      setFeedback({
        text: e instanceof Error ? e.message : "Erro ao salvar regras deste produto.",
        error: true,
      });
    }
  }

  useEffect(() => {
    if (isNew) {
      if (initializedForId.current === "new") return;
      const firstCat = categories.data?.items[0]?.id ?? "";
      if (categories.data) {
        initializedForId.current = "new";
        setForm(emptyProductForm(firstCat));
      }
      return;
    }
    if (!product.data) return;
    if (initializedForId.current === product.data.id) return;
    initializedForId.current = product.data.id;
    setForm({
      name: product.data.name,
      category_id: product.data.category_id,
      description: product.data.description ?? "",
      internal_code: product.data.internal_code ?? "",
      status: product.data.status,
      position: product.data.position,
      expectedUpdatedAt: product.data.updated_at,
    });
    if (product.data.sales_mode) {
      setSalesModeVal(product.data.sales_mode);
    }
  }, [isNew, product.data, categories.data]);

  useEffect(() => {
    const firstVar = variantsRes.data?.items[0];
    if (firstVar && singlePriceCents === 0) {
      setSinglePriceCents(firstVar.price_cents);
    }
    if (firstVar && !simVariantId) {
      setSimVariantId(firstVar.id);
    }
  }, [variantsRes.data?.items, singlePriceCents, simVariantId]);

  async function saveBasics() {
    setFeedback(null);
    if (isNew) {
      const parsed = buildCreateProductPayload(form);
      if (!parsed.ok) return setFeedback({ text: parsed.error, error: true });
      try {
        const created = await createProduct.mutateAsync(parsed.data);
        initializedForId.current = null;
        navigate(`/catalog/products/${created.id}`, { replace: true });
      } catch (e) {
        setFeedback({
          text: e instanceof Error ? e.message : "Erro ao criar produto.",
          error: true,
        });
      }
      return;
    }

    const parsed = buildUpdateProductPayload({
      ...form,
      expectedUpdatedAt: product.data?.updated_at ?? form.expectedUpdatedAt,
    });
    if (!parsed.ok) return setFeedback({ text: parsed.error, error: true });
    try {
      const updated = await updateProduct.mutateAsync(parsed.data);
      setForm((p) => ({ ...p, expectedUpdatedAt: updated.updated_at }));
      setFeedback({ text: "Dados básicos salvos." });
    } catch (e) {
      setFeedback({
        text: e instanceof Error ? e.message : "Erro ao atualizar produto.",
        error: true,
      });
    }
  }

  async function changeStatus(nextStatus: "active" | "inactive" | "archived") {
    if (!product.data) return;
    setFeedback(null);
    if (nextStatus === "active" && product.data.status === "draft") {
      try {
        await publishProduct.mutateAsync({
          expectedUpdatedAt: product.data.updated_at,
        });
        setForm((p) => ({ ...p, status: "active" }));
        setFeedback({ text: "Produto publicado com sucesso!" });
      } catch (e) {
        setFeedback({
          text: e instanceof Error ? e.message : "Não foi possível publicar.",
          error: true,
        });
      }
      return;
    }

    const parsed = buildUpdateProductPayload({
      ...form,
      status: nextStatus,
      expectedUpdatedAt: product.data.updated_at,
    });
    if (!parsed.ok) return setFeedback({ text: parsed.error, error: true });
    try {
      const updated = await updateProduct.mutateAsync(parsed.data);
      setForm((p) => ({
        ...p,
        status: updated.status,
        expectedUpdatedAt: updated.updated_at,
      }));
      setFeedback({ text: `Status alterado para ${commercialStatusLabel(nextStatus)}.` });
    } catch (e) {
      setFeedback({
        text: e instanceof Error ? e.message : "Erro ao alterar status.",
        error: true,
      });
    }
  }

  async function handleSaveSalesMode() {
    if (!product.data) return;
    setFeedback(null);
    const firstVariant = variantsRes.data?.items[0];
    const parsed = buildSalesModePayload({
      mode: salesMode,
      priceCents: salesMode === "single" ? singlePriceCents : null,
      expectedUpdatedAt: product.data.updated_at,
      expectedVariantUpdatedAt: firstVariant?.updated_at ?? null,
    });
    if (!parsed.ok) return setFeedback({ text: parsed.error, error: true });
    try {
      await setSalesMode.mutateAsync(parsed.data);
      setFeedback({ text: "Modo de venda atualizado." });
    } catch (e) {
      setFeedback({
        text: e instanceof Error ? e.message : "Erro ao alterar modo de venda.",
        error: true,
      });
    }
  }

  async function handleDuplicate() {
    setFeedback(null);
    try {
      const copy = await duplicateProduct.mutateAsync({ requestId: randomId() });
      initializedForId.current = null;
      navigate(`/catalog/products/${copy.id}`);
    } catch (e) {
      setFeedback({
        text: e instanceof Error ? e.message : "Erro ao duplicar produto.",
        error: true,
      });
    }
  }

  function openVariantModal(v: VariantWithAvailability | null) {
    setEditingVariant(v);
    if (v) {
      setVariantForm({
        name: v.name,
        sku: v.sku ?? "",
        price_cents: v.price_cents,
        active: v.active,
        position: v.position,
        expectedUpdatedAt: v.updated_at,
      });
    } else {
      setVariantForm({
        name: "",
        sku: "",
        price_cents: 0,
        active: true,
        position: variantsRes.data?.items.length ?? 0,
      });
    }
    setVariantSheetOpen(true);
  }

  async function saveVariant() {
    const parsed = buildVariantPayload(variantForm, !editingVariant);
    if (!parsed.ok) {
      setFeedback({ text: parsed.error, error: true });
      return;
    }
    try {
      if (editingVariant) {
        await updateVariant.mutateAsync({
          variantId: editingVariant.id,
          body: parsed.data,
        });
      } else {
        await createVariant.mutateAsync(parsed.data);
      }
      setVariantSheetOpen(false);
      setFeedback({ text: "Variação salva." });
    } catch (e) {
      setFeedback({
        text: e instanceof Error ? e.message : "Erro ao salvar variação.",
        error: true,
      });
    }
  }

  async function saveAvailability() {
    if (!availVariant) return;
    const parsed = buildAvailabilityPayload(
      availEnabled,
      availOverrideOn ? availOverrideCents : null,
    );
    if (!parsed.ok) {
      setFeedback({ text: parsed.error, error: true });
      return;
    }
    try {
      await setAvailability.mutateAsync({
        variantId: availVariant.id,
        body: parsed.data,
      });
      setAvailVariant(null);
      setFeedback({ text: "Disponibilidade na unidade atualizada." });
    } catch (e) {
      setFeedback({
        text: e instanceof Error ? e.message : "Erro ao atualizar disponibilidade.",
        error: true,
      });
    }
  }

  async function runPriceSimulation() {
    if (!simVariantId) return;
    try {
      const res = await simulatePrice.mutateAsync({
        variantId: simVariantId,
        selections: [],
      });
      setSimResult(res.totalCents ?? res.unitPriceCents ?? res.basePriceCents ?? null);
    } catch (e) {
      setFeedback({
        text: e instanceof Error ? e.message : "Erro ao calcular preço.",
        error: true,
      });
    }
  }

  const linkedIds = new Set(
    (complementsRes.data?.groups ?? []).map((g) => g.id),
  );
  const selectedLabelIds = new Set(
    (productLabelsRes.data?.items ?? []).map((l) => l.id),
  );

  return (
    <div style={{ display: "grid", gap: ".9rem", paddingBottom: "4rem" }}>
      <CatalogHeader title={isNew ? "Novo produto" : product.data?.name || "Produto"} />

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <button
          type="button"
          className="ghost-btn"
          style={{ minHeight: "40px" }}
          onClick={() => navigate(returnTo)}
        >
          <ArrowLeft size={16} /> Voltar
        </button>
        {product.data && (
          <span className={commercialStatusBadgeClass(product.data.status)}>
            {commercialStatusLabel(product.data.status)}
          </span>
        )}
      </div>

      {creationCtx.data && !creationCtx.data.singleStore && (
        <Message>
          Este catálogo é compartilhado entre múltiplas unidades; disponibilidade e preço local são configurados por loja.
        </Message>
      )}

      {feedback && <Message error={feedback.error}>{feedback.text}</Message>}

      {/* Dados básicos */}
      <DataState query={isNew ? categories : product} rows={4}>
        <section className="section-card">
          <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Dados básicos</h2>
          <Field label="Nome do produto">
            <input
              value={form.name}
              disabled={isNew ? !canCreate : !canUpdate}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
            />
          </Field>

          <Field label="Categoria">
            <select
              value={form.category_id}
              disabled={isNew ? !canCreate : !canUpdate}
              onChange={(e) =>
                setForm((p) => ({ ...p, category_id: e.target.value }))
              }
            >
              <option value="">Selecione...</option>
              {(categories.data?.items ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>

          <div className="two-col">
            <Field label="Código interno (SKU)">
              <input
                value={form.internal_code}
                disabled={isNew ? !canCreate : !canUpdate}
                onChange={(e) =>
                  setForm((p) => ({ ...p, internal_code: e.target.value }))
                }
              />
            </Field>
            <Field label="Posição no cardápio">
              <input
                type="number"
                min={0}
                value={form.position}
                disabled={isNew ? !canCreate : !canUpdate}
                onChange={(e) =>
                  setForm((p) => ({ ...p, position: Number(e.target.value || 0) }))
                }
              />
            </Field>
          </div>

          <Field label="Descrição">
            <textarea
              rows={3}
              value={form.description}
              disabled={isNew ? !canCreate : !canUpdate}
              onChange={(e) =>
                setForm((p) => ({ ...p, description: e.target.value }))
              }
            />
          </Field>

          {(isNew ? canCreate : canUpdate) && (
            <button
              type="button"
              className="primary-btn"
              disabled={createProduct.isPending || updateProduct.isPending}
              onClick={() => void saveBasics()}
            >
              {isNew ? "Criar rascunho" : "Salvar alterações"}
            </button>
          )}
        </section>
      </DataState>

      {!isNew && product.data && (
        <>
          {/* Imagem */}
          <section className="section-card">
            <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Foto do produto</h2>
            <ImageUpload
              currentUrl={imageRes.data?.url}
              uploadPath={`/catalog/products/${id}/image`}
              deletePath={`/catalog/products/${id}/image`}
              canEdit={canUpdate}
              onDone={() => void imageRes.refetch()}
            />
          </section>

          {/* Modo de venda */}
          <section className="section-card">
            <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Modo de venda e preço</h2>
            <div className="chip-row">
              <button
                type="button"
                aria-pressed={salesMode === "single"}
                onClick={() => setSalesModeVal("single")}
              >
                Preço único
              </button>
              <button
                type="button"
                aria-pressed={salesMode === "options"}
                onClick={() => setSalesModeVal("options")}
              >
                Com variações / tamanhos
              </button>
            </div>
            {salesMode === "single" && (
              <CentsInput
                label="Preço único (R$)"
                value={singlePriceCents}
                onChange={setSinglePriceCents}
              />
            )}
            {(canUpdate || canCreate) && (
              <button
                type="button"
                className="ghost-btn"
                disabled={setSalesMode.isPending}
                onClick={() => void handleSaveSalesMode()}
              >
                Aplicar modo de venda
              </button>
            )}
          </section>

          {/* Variações e Disponibilidade por unidade */}
          <section className="section-card">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <h2 style={{ margin: 0, fontSize: "1.05rem" }}>
                Variações e disponibilidade na unidade
              </h2>
              {canCreate && (
                <button
                  type="button"
                  className="ghost-btn"
                  style={{ minHeight: "40px" }}
                  onClick={() => openVariantModal(null)}
                >
                  <Plus size={16} /> Variação
                </button>
              )}
            </div>

            <DataState
              query={variantsRes}
              empty={(variantsRes.data?.items.length ?? 0) === 0}
              emptyText="Nenhuma variação cadastrada."
            >
              <div style={{ display: "grid", gap: ".5rem" }}>
                {(variantsRes.data?.items ?? []).map((v) => {
                  const storeAvail = v.availability?.available ?? false;
                  const effectivePrice =
                    v.availability?.price_override_cents ?? v.price_cents;
                  return (
                    <div
                      key={v.id}
                      style={{
                        border: "1px solid var(--line)",
                        borderRadius: ".6rem",
                        padding: ".75rem",
                        display: "grid",
                        gap: ".5rem",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: ".5rem",
                        }}
                      >
                        <div>
                          <strong>{v.name}</strong>
                          <div style={{ fontSize: ".85rem", color: "var(--muted)" }}>
                            Base: {money(v.price_cents)} · Loja: {money(effectivePrice)}
                          </div>
                        </div>
                        <span className={storeAvail ? "badge ok" : "badge off"}>
                          {storeAvail ? "Disponível" : "Indisponível"}
                        </span>
                      </div>

                      <div className="btn-row">
                        {canUpdate && (
                          <button
                            type="button"
                            className="ghost-btn"
                            onClick={() => openVariantModal(v)}
                          >
                            Editar
                          </button>
                        )}
                        {(canUpdate || canStoreCommercial) && (
                          <button
                            type="button"
                            className="ghost-btn"
                            onClick={() => {
                              setAvailVariant(v);
                              setAvailEnabled(v.availability?.available ?? true);
                              const hasOverride =
                                v.availability?.price_override_cents != null;
                              setAvailOverrideOn(hasOverride);
                              setAvailOverrideCents(
                                v.availability?.price_override_cents ?? v.price_cents,
                              );
                            }}
                          >
                            Disponibilidade / Preço loja
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {(variantsRes.data?.items.length ?? 0) > 0 && (
                <div style={{ display: "flex", gap: ".5rem", alignItems: "flex-end", flexWrap: "wrap" }}>
                  <Field label="Simular preço na loja">
                    <select
                      value={simVariantId}
                      onChange={(e) => {
                        setSimVariantId(e.target.value);
                        setSimResult(null);
                      }}
                    >
                      {(variantsRes.data?.items ?? []).map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={simulatePrice.isPending}
                    onClick={() => void runPriceSimulation()}
                  >
                    Calcular preço
                  </button>
                  {simResult !== null && (
                    <span className="badge ok">Total: {money(simResult)}</span>
                  )}
                </div>
              )}
            </DataState>
          </section>

          {/* Grupos de complementos */}
          <section className="section-card">
            <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Complementos</h2>
            {complementsRes.data?.scopeNotice && (
              <small style={{ color: "var(--muted)" }}>
                {complementsRes.data.scopeNotice}
              </small>
            )}
            <DataState
              query={complementsRes}
              empty={(complementsRes.data?.groups.length ?? 0) === 0}
              emptyText="Nenhum grupo de complementos vinculado."
            >
              <div style={{ display: "grid", gap: ".5rem" }}>
                {(complementsRes.data?.groups ?? []).map((g) => {
                  const warn = sharedGroupWarning(g);
                  return (
                    <div
                      key={g.id}
                      style={{
                        border: "1px solid var(--line)",
                        borderRadius: ".6rem",
                        padding: ".75rem",
                        display: "grid",
                        gap: ".4rem",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: ".5rem", flexWrap: "wrap" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: ".4rem", flexWrap: "wrap" }}>
                          <strong>{g.name}</strong>
                          <span className={g.has_custom_rules ? "badge ok" : "badge"}>
                            {g.has_custom_rules ? "Regras deste produto" : "Padrão da lista"}
                          </span>
                        </div>
                        {canModifiers && (
                          <div style={{ display: "flex", gap: ".35rem" }}>
                            <button
                              type="button"
                              className="ghost-btn"
                              style={{ minHeight: "36px" }}
                              onClick={() => openGroupRulesSheet(g)}
                            >
                              Regras neste produto
                            </button>
                            <button
                              type="button"
                              className="ghost-btn"
                              style={{ minHeight: "36px" }}
                              disabled={unlinkGroup.isPending}
                              onClick={() => void unlinkGroup.mutateAsync({ groupId: g.id })}
                            >
                              Desvincular
                            </button>
                          </div>
                        )}
                      </div>
                      <small style={{ color: "var(--muted)" }}>
                        Mín {g.min_quantity} · Máx {g.max_quantity}
                        {g.free_quantity > 0 ? ` · ${g.free_quantity} grátis` : ""}
                        {g.max_per_option > 1 ? ` · até ${g.max_per_option}×/item` : ""}
                        {" · "}
                        {g.options_count} opção(ões)
                      </small>
                      {warn && <Message>{warn}</Message>}
                    </div>
                  );
                })}
              </div>
            </DataState>

            {canModifiers && allGroupsRes.data && (
              <Field label="Vincular grupo existente">
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) {
                      void linkGroup.mutateAsync({ groupId: e.target.value });
                    }
                  }}
                >
                  <option value="">Selecionar grupo para vincular...</option>
                  {allGroupsRes.data.items
                    .filter((g) => !linkedIds.has(g.id))
                    .map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.options_count} opções)
                        {g.linked_products_count > 0 ? ` · compartilhado (${g.linked_products_count})` : ""}
                      </option>
                    ))}
                </select>
              </Field>
            )}
          </section>

          {/* Etiquetas */}
          {allLabelsRes.data && (
            <section className="section-card">
              <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Etiquetas</h2>
              <div className="chip-row">
                {allLabelsRes.data.items.map((lbl) => {
                  const selected = selectedLabelIds.has(lbl.id);
                  return (
                    <button
                      key={lbl.id}
                      type="button"
                      aria-pressed={selected}
                      disabled={!canCommercial || setLabels.isPending}
                      onClick={() => {
                        const next = new Set(selectedLabelIds);
                        if (selected) next.delete(lbl.id);
                        else next.add(lbl.id);
                        void setLabels.mutateAsync({ labelIds: Array.from(next) });
                      }}
                    >
                      {lbl.name}
                    </button>
                  );
                })}
              </div>
              {!canCommercial && (
                <small style={{ color: "var(--muted)" }}>
                  Etiquetas exigem permissão comercial global (`CATALOG_COMMERCIAL_MANAGE`).
                </small>
              )}
            </section>
          )}

          {/* Prontidão e Publicação */}
          <section className="section-card">
            <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Prontidão e publicação</h2>
            <DataState query={readinessRes} rows={3}>
              {readinessRes.data && (
                <div style={{ display: "grid", gap: ".45rem" }}>
                  {readinessRes.data.checks.map((chk) => (
                    <div
                      key={chk.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: ".5rem",
                        alignItems: "center",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ fontSize: ".9rem" }}>{chk.label}</strong>
                        <p style={{ margin: 0, fontSize: ".8rem", color: "var(--muted)" }}>
                          {chk.message}
                        </p>
                      </div>
                      <span
                        className={
                          chk.status === "ok"
                            ? "badge ok"
                            : chk.status === "warning"
                              ? "badge warn"
                              : "badge off"
                        }
                      >
                        {chk.status === "ok" ? "OK" : chk.status === "warning" ? "Aviso" : "Pendente"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </DataState>

            <div className="btn-row">
              {canUpdate && product.data.status === "draft" && (
                <button
                  type="button"
                  className="primary-btn"
                  disabled={
                    publishProduct.isPending ||
                    readinessRes.data?.isPublishable === false
                  }
                  onClick={() => void changeStatus("active")}
                >
                  Publicar produto
                </button>
              )}
              {canUpdate && product.data.status === "active" && (
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => void changeStatus("inactive")}
                >
                  Pausar
                </button>
              )}
              {canUpdate && product.data.status === "inactive" && (
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => void changeStatus("active")}
                >
                  Reativar
                </button>
              )}
              {canUpdate && product.data.status !== "archived" && (
                <button
                  type="button"
                  className="danger-btn"
                  onClick={() => void changeStatus("archived")}
                >
                  Arquivar
                </button>
              )}
              {canCreate && canModifiers && canCommercial && (
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={duplicateProduct.isPending}
                  onClick={() => void handleDuplicate()}
                >
                  <Copy size={16} /> Duplicar
                </button>
              )}
            </div>
          </section>
        </>
      )}

      {/* Sheet de criação/edição de variação */}
      <Sheet
        open={variantSheetOpen}
        title={editingVariant ? "Editar variação" : "Nova variação"}
        onClose={() => setVariantSheetOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setVariantSheetOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={createVariant.isPending || updateVariant.isPending}
              onClick={() => void saveVariant()}
            >
              Salvar
            </button>
          </>
        }
      >
        <Field label="Nome da variação">
          <input
            value={variantForm.name}
            onChange={(e) =>
              setVariantForm((p) => ({ ...p, name: e.target.value }))
            }
          />
        </Field>
        <CentsInput
          label="Preço base (R$)"
          value={variantForm.price_cents}
          onChange={(c) => setVariantForm((p) => ({ ...p, price_cents: c }))}
        />
        <div className="two-col">
          <Field label="SKU">
            <input
              value={variantForm.sku}
              onChange={(e) =>
                setVariantForm((p) => ({ ...p, sku: e.target.value }))
              }
            />
          </Field>
          <Field label="Posição">
            <input
              type="number"
              min={0}
              value={variantForm.position}
              onChange={(e) =>
                setVariantForm((p) => ({
                  ...p,
                  position: Number(e.target.value || 0),
                }))
              }
            />
          </Field>
        </div>
        <label className="toggle-row">
          <span>Variação ativa</span>
          <input
            type="checkbox"
            checked={variantForm.active}
            onChange={(e) =>
              setVariantForm((p) => ({ ...p, active: e.target.checked }))
            }
          />
        </label>
      </Sheet>

      {/* Sheet de disponibilidade e preço por unidade */}
      <Sheet
        open={Boolean(availVariant)}
        title={`Unidade: ${availVariant?.name || ""}`}
        onClose={() => setAvailVariant(null)}
        footer={
          <>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setAvailVariant(null)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={setAvailability.isPending}
              onClick={() => void saveAvailability()}
            >
              Salvar na unidade
            </button>
          </>
        }
      >
        <label className="toggle-row">
          <span>Disponível nesta loja</span>
          <input
            type="checkbox"
            checked={availEnabled}
            onChange={(e) => setAvailEnabled(e.target.checked)}
          />
        </label>
        <label className="toggle-row">
          <span>Sobrescrever preço nesta loja</span>
          <input
            type="checkbox"
            checked={availOverrideOn}
            onChange={(e) => setAvailOverrideOn(e.target.checked)}
          />
        </label>
        {availOverrideOn && (
          <CentsInput
            label="Preço na unidade (R$)"
            value={availOverrideCents}
            onChange={setAvailOverrideCents}
          />
        )}
      </Sheet>

      {/* MVP-17.4: Sheet de regras de complementos somente para este produto */}
      <Sheet
        open={Boolean(rulesGroup)}
        title={`Regras neste produto — ${rulesGroup?.name || ""}`}
        onClose={() => setRulesGroup(null)}
        footer={
          <>
            {rulesGroup?.has_custom_rules && (
              <button
                type="button"
                className="ghost-btn"
                disabled={saveGroupRules.isPending}
                onClick={() => void submitGroupRules(true)}
              >
                Usar padrão da lista
              </button>
            )}
            <button
              type="button"
              className="primary-btn"
              disabled={saveGroupRules.isPending}
              onClick={() => void submitGroupRules(false)}
            >
              Salvar só neste produto
            </button>
          </>
        }
      >
        <Message>
          Estes limites valem somente para este produto. A lista compartilhada e os demais produtos não serão alterados. Deixe em branco para herdar o padrão.
        </Message>
        <Field label={`Título exibido neste produto (padrão: ${rulesGroup?.default_name ?? rulesGroup?.name ?? ""})`}>
          <input
            type="text"
            maxLength={120}
            placeholder="Ex.: Escolha até 3 grátis"
            value={ruleDisplayName}
            onChange={(e) => setRuleDisplayName(e.target.value)}
          />
        </Field>
        <div className="two-col">
          <Field label={`Mínimo (padrão: ${rulesGroup?.default_rules?.min_quantity ?? rulesGroup?.min_quantity ?? 0})`}>
            <input
              type="number"
              min={0}
              max={100}
              value={ruleMin}
              onChange={(e) => setRuleMin(e.target.value)}
            />
          </Field>
          <Field label={`Máximo (padrão: ${rulesGroup?.default_rules?.max_quantity ?? rulesGroup?.max_quantity ?? 1})`}>
            <input
              type="number"
              min={1}
              max={100}
              value={ruleMax}
              onChange={(e) => setRuleMax(e.target.value)}
            />
          </Field>
        </div>
        <div className="two-col">
          <Field label={`Grátis (padrão: ${rulesGroup?.default_rules?.free_quantity ?? rulesGroup?.free_quantity ?? 0})`}>
            <input
              type="number"
              min={0}
              max={100}
              value={ruleFree}
              onChange={(e) => setRuleFree(e.target.value)}
            />
          </Field>
          <Field label={`Repetição/item (padrão: ${rulesGroup?.default_rules?.max_per_option ?? rulesGroup?.max_per_option ?? 1})`}>
            <input
              type="number"
              min={1}
              max={100}
              value={ruleMaxPerOpt}
              onChange={(e) => setRuleMaxPerOpt(e.target.value)}
            />
          </Field>
        </div>
        <label className="toggle-row">
          <span>Exibir este grupo neste produto</span>
          <input
            type="checkbox"
            checked={ruleActive}
            onChange={(e) => setRuleActive(e.target.checked)}
          />
        </label>
      </Sheet>
    </div>
  );
}

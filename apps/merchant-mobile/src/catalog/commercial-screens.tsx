import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import type {
  ConversionActionMode,
  ConversionOverviewResponse,
  ConversionPlacement,
  ConversionRuleKind,
  ConversionRuleView,
  UnifiedCatalogResponse,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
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
  buildConversionRulePayload,
  buildLabelPayload,
  buildShowcasePayload,
  commercialStatusBadgeClass,
  commercialStatusLabel,
  type ConversionRuleFormState,
  type ShowcaseFormState,
} from "./logic";
import type {
  CatalogCategoriesOverviewResponse,
  LabelRecord,
  ShowcaseDetail,
  ShowcaseListItem,
  ShowcasePreviewResponse,
} from "./types";

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------
export function LabelsScreen() {
  const canCommercial = useCan()(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const labels = useResource<{ items: LabelRecord[] }>("catalog-labels", "/catalog/labels");
  const createLabel = useApiMutation<unknown, unknown>("/catalog/labels", "POST");
  const updateLabel = useApiMutation<{ id: string; body: unknown }, unknown>(
    (v) => `/catalog/labels/${v.id}`,
    "PUT",
    { payload: (v) => v.body },
  );

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<LabelRecord | null>(null);
  const [name, setName] = useState("");
  const [tone, setTone] = useState<LabelRecord["tone"]>("neutral");
  const [active, setActive] = useState(true);
  const [err, setErr] = useState("");
  const initKey = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      initKey.current = null;
      return;
    }
    const key = editing ? `edit:${editing.id}` : "new";
    if (initKey.current === key) return;
    initKey.current = key;
    setErr("");
    if (editing) {
      setName(editing.name);
      setTone(editing.tone);
      setActive(editing.active);
    } else {
      setName("");
      setTone("highlight");
      setActive(true);
    }
  }, [open, editing]);

  async function save() {
    setErr("");
    const parsed = buildLabelPayload({ name, tone, active });
    if (!parsed.ok) return setErr(parsed.error);
    try {
      if (editing) {
        await updateLabel.mutateAsync({ id: editing.id, body: parsed.data });
      } else {
        await createLabel.mutateAsync(parsed.data);
      }
      setOpen(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Erro ao salvar etiqueta.");
    }
  }

  return (
    <div style={{ display: "grid", gap: ".8rem", paddingBottom: "5.5rem" }}>
      <CatalogHeader title="Etiquetas" />
      {!canCommercial && (
        <Message>
          Modo leitura: criar ou editar etiquetas exige permissão comercial global.
        </Message>
      )}
      <DataState
        query={labels}
        empty={(labels.data?.items.length ?? 0) === 0}
        emptyText="Nenhuma etiqueta cadastrada."
      >
        <div style={{ display: "grid", gap: ".6rem" }}>
          {(labels.data?.items ?? []).map((lbl) => (
            <div key={lbl.id} className="section-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div>
                  <strong>{lbl.name}</strong>
                  <p style={{ margin: ".2rem 0 0", fontSize: ".85rem", color: "var(--muted)" }}>
                    Tom: {lbl.tone}
                  </p>
                </div>
                <span className={lbl.active ? "badge ok" : "badge off"}>
                  {lbl.active ? "Ativa" : "Inativa"}
                </span>
              </div>
              {canCommercial && (
                <div className="btn-row">
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => {
                      setEditing(lbl);
                      setOpen(true);
                    }}
                  >
                    Editar
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </DataState>

      {canCommercial && (
        <button
          type="button"
          className="fab"
          onClick={() => {
            setEditing(null);
            setOpen(true);
          }}
        >
          <Plus size={18} /> Nova etiqueta
        </button>
      )}

      <Sheet
        open={open}
        title={editing ? "Editar etiqueta" : "Nova etiqueta"}
        onClose={() => setOpen(false)}
        footer={
          <>
            <button type="button" className="ghost-btn" onClick={() => setOpen(false)}>
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={createLabel.isPending || updateLabel.isPending}
              onClick={() => void save()}
            >
              Salvar
            </button>
          </>
        }
      >
        <Field label="Nome">
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Tom visual">
          <select
            value={tone}
            onChange={(e) => setTone(e.target.value as LabelRecord["tone"])}
          >
            <option value="neutral">Neutro</option>
            <option value="highlight">Destaque</option>
            <option value="success">Sucesso</option>
            <option value="warning">Alerta</option>
            <option value="info">Informativo</option>
          </select>
        </Field>
        <label className="toggle-row">
          <span>Etiqueta ativa</span>
          <input
            type="checkbox"
            checked={active}
            onChange={(e) => setActive(e.target.checked)}
          />
        </label>
        {err && <Message error>{err}</Message>}
      </Sheet>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Showcases (Vitrines)
// ---------------------------------------------------------------------------
function emptyShowcaseForm(pos: number): ShowcaseFormState {
  return {
    name: "",
    kind: "manual",
    maxItems: 12,
    sortMode: "manual",
    periodDays: 30,
    minEvidence: 5,
    labelId: null,
    position: pos,
    productIds: [],
  };
}

export function ShowcasesScreen() {
  const can = useCan();
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const canStoreCommercial =
    can(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE) || canCommercial;

  const showcases = useResource<{ items: ShowcaseListItem[] }>(
    "catalog-showcases",
    "/catalog/showcases",
  );
  const labels = useResource<{ items: LabelRecord[] }>(
    "catalog-labels",
    "/catalog/labels?activeOnly=true",
  );
  const products = useResource<UnifiedCatalogResponse>(
    "catalog-unified-picker",
    "/catalog/unified?limit=100&offset=0",
    canCommercial,
  );
  const createShowcase = useApiMutation<unknown, unknown>("/catalog/showcases", "POST");
  const updateShowcase = useApiMutation<{ id: string; body: unknown }, unknown>(
    (v) => `/catalog/showcases/${v.id}`,
    "PUT",
    { payload: (v) => v.body },
  );
  const setStatus = useApiMutation<
    { id: string; status: string; expectedRevision: number },
    unknown
  >((v) => `/catalog/showcases/${v.id}/status`, "PUT", { payload: (v) => ({ status: v.status, expectedRevision: v.expectedRevision }) });
  const setStore = useApiMutation<{ id: string; applies: boolean }, unknown>(
    (v) => `/catalog/showcases/${v.id}/store`,
    "PUT",
    { payload: (v) => ({ applies: v.applies }) },
  );

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const detail = useResource<ShowcaseDetail>(
    "catalog-showcase-detail",
    `/catalog/showcases/${editingId}`,
    Boolean(sheetOpen && editingId),
  );

  const [previewId, setPreviewId] = useState<string | null>(null);
  const preview = useResource<ShowcasePreviewResponse>(
    "catalog-showcase-preview",
    `/catalog/showcases/${previewId}/preview`,
    Boolean(previewId),
  );

  const [form, setForm] = useState<ShowcaseFormState>(() => emptyShowcaseForm(0));
  const [err, setErr] = useState("");
  const initKey = useRef<string | null>(null);

  useEffect(() => {
    if (!sheetOpen) {
      initKey.current = null;
      return;
    }
    if (!editingId) {
      if (initKey.current === "new") return;
      initKey.current = "new";
      setErr("");
      setForm(emptyShowcaseForm(showcases.data?.items.length ?? 0));
      return;
    }
    if (!detail.data || detail.data.id !== editingId) return;
    const key = `edit:${detail.data.id}`;
    if (initKey.current === key) return;
    initKey.current = key;
    setErr("");
    setForm({
      name: detail.data.name,
      kind: detail.data.kind,
      maxItems: detail.data.maxItems,
      sortMode: detail.data.sortMode,
      periodDays: detail.data.periodDays,
      minEvidence: detail.data.minEvidence,
      labelId: detail.data.labelId ?? null,
      position: detail.data.position,
      productIds: detail.data.productIds ?? [],
      expectedRevision: detail.data.revision,
    });
  }, [sheetOpen, editingId, detail.data, showcases.data?.items.length]);

  async function saveShowcase() {
    setErr("");
    const parsed = buildShowcasePayload(form);
    if (!parsed.ok) return setErr(parsed.error);
    try {
      if (editingId) {
        await updateShowcase.mutateAsync({ id: editingId, body: parsed.data });
      } else {
        await createShowcase.mutateAsync(parsed.data);
      }
      setSheetOpen(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Erro ao salvar vitrine.");
    }
  }

  return (
    <div style={{ display: "grid", gap: ".8rem", paddingBottom: "5.5rem" }}>
      <CatalogHeader title="Vitrines" />

      <DataState
        query={showcases}
        empty={(showcases.data?.items.length ?? 0) === 0}
        emptyText="Nenhuma vitrine cadastrada."
      >
        <div style={{ display: "grid", gap: ".6rem" }}>
          {(showcases.data?.items ?? []).map((sc) => (
            <div key={sc.id} className="section-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <strong>{sc.name}</strong>
                  <p style={{ margin: ".2rem 0 0", fontSize: ".85rem", color: "var(--muted)" }}>
                    Tipo: {sc.kind} · {sc.itemCount} item(ns) · Máx {sc.maxItems}
                  </p>
                </div>
                <span className={commercialStatusBadgeClass(sc.status)}>
                  {commercialStatusLabel(sc.status)}
                </span>
              </div>

              <div style={{ display: "flex", gap: ".4rem", flexWrap: "wrap" }}>
                <span className={sc.appliesToStore ? "badge ok" : "badge off"}>
                  {sc.appliesToStore ? "Ativa nesta unidade" : "Desativada nesta unidade"}
                </span>
                {sc.label && <span className="badge">{sc.label.name}</span>}
              </div>

              <div className="btn-row">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => setPreviewId(sc.id)}
                >
                  Prévia
                </button>
                {canStoreCommercial && (
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={setStore.isPending}
                    onClick={() =>
                      void setStore.mutateAsync({
                        id: sc.id,
                        applies: !sc.appliesToStore,
                      })
                    }
                  >
                    {sc.appliesToStore ? "Ocultar na unidade" : "Exibir na unidade"}
                  </button>
                )}
                {canCommercial && (
                  <>
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => {
                        setEditingId(sc.id);
                        setSheetOpen(true);
                      }}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={setStatus.isPending}
                      onClick={() =>
                        void setStatus.mutateAsync({
                          id: sc.id,
                          status: sc.status === "active" ? "paused" : "active",
                          expectedRevision: sc.revision,
                        })
                      }
                    >
                      {sc.status === "active" ? "Pausar" : "Ativar"}
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </DataState>

      {canCommercial && (
        <button
          type="button"
          className="fab"
          onClick={() => {
            setEditingId(null);
            setSheetOpen(true);
          }}
        >
          <Plus size={18} /> Nova vitrine
        </button>
      )}

      {/* Showcase Editor Sheet */}
      <Sheet
        open={sheetOpen}
        title={editingId ? "Editar vitrine" : "Nova vitrine"}
        onClose={() => setSheetOpen(false)}
        footer={
          <>
            <button type="button" className="ghost-btn" onClick={() => setSheetOpen(false)}>
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={createShowcase.isPending || updateShowcase.isPending}
              onClick={() => void saveShowcase()}
            >
              Salvar
            </button>
          </>
        }
      >
        <Field label="Nome da vitrine">
          <input
            value={form.name}
            onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
          />
        </Field>
        <div className="two-col">
          <Field label="Tipo">
            <select
              value={form.kind}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  kind: e.target.value as ShowcaseFormState["kind"],
                }))
              }
            >
              <option value="manual">Manual</option>
              <option value="featured">Destaques</option>
              <option value="recommended">Recomendados</option>
              <option value="best_sellers">Mais vendidos</option>
              <option value="new_arrivals">Novidades</option>
              <option value="combos">Combos</option>
              <option value="offers">Ofertas</option>
              <option value="custom">Personalizada</option>
            </select>
          </Field>
          <Field label="Ordenação">
            <select
              value={form.sortMode}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  sortMode: e.target.value as ShowcaseFormState["sortMode"],
                }))
              }
            >
              <option value="manual">Manual</option>
              <option value="name">Nome</option>
              <option value="price_asc">Menor preço</option>
              <option value="price_desc">Maior preço</option>
            </select>
          </Field>
          <Field label="Máx de itens">
            <input
              type="number"
              min={1}
              max={50}
              value={form.maxItems}
              onChange={(e) =>
                setForm((p) => ({ ...p, maxItems: Number(e.target.value || 12) }))
              }
            />
          </Field>
          <Field label="Etiqueta">
            <select
              value={form.labelId ?? ""}
              onChange={(e) =>
                setForm((p) => ({ ...p, labelId: e.target.value || null }))
              }
            >
              <option value="">Sem etiqueta</option>
              {(labels.data?.items ?? []).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
        </div>

        {["manual", "featured", "recommended", "custom"].includes(form.kind) &&
          products.data && (
            <Field label={`Produtos selecionados (${form.productIds.length}/${form.maxItems})`}>
              <div
                style={{
                  maxHeight: "12rem",
                  overflow: "auto",
                  border: "1px solid var(--line)",
                  borderRadius: ".6rem",
                  padding: ".5rem",
                  display: "grid",
                  gap: ".35rem",
                }}
              >
                {products.data.items.map((item) => {
                  const checked = form.productIds.includes(item.id);
                  return (
                    <label key={item.id} className="toggle-row" style={{ minHeight: "36px" }}>
                      <span style={{ fontSize: ".88rem" }}>{item.name}</span>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setForm((p) => ({
                            ...p,
                            productIds: e.target.checked
                              ? [...p.productIds, item.id]
                              : p.productIds.filter((id) => id !== item.id),
                          }));
                        }}
                      />
                    </label>
                  );
                })}
              </div>
            </Field>
          )}
        {err && <Message error>{err}</Message>}
      </Sheet>

      {/* Preview Sheet */}
      <Sheet
        open={Boolean(previewId)}
        title="Prévia da vitrine na loja"
        onClose={() => setPreviewId(null)}
      >
        <DataState
          query={preview}
          empty={(preview.data?.items.length ?? 0) === 0}
          emptyText="Nenhum item elegível para esta vitrine nesta unidade."
        >
          <div style={{ display: "grid", gap: ".5rem" }}>
            {(preview.data?.items ?? []).map((it) => (
              <div key={it.productId} className="list-card">
                <div>
                  <strong>{it.name}</strong>
                  <p style={{ fontSize: ".85rem", color: "var(--muted)" }}>
                    {it.priceCents != null ? money(it.priceCents) : "Sem preço"}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </DataState>
      </Sheet>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Conversion Rules (Upsell & Cross-sell)
// ---------------------------------------------------------------------------
function emptyRuleForm(): ConversionRuleFormState {
  return {
    name: "",
    description: "",
    kind: "cross_sell",
    placement: "cart",
    priority: 100,
    triggerProductId: null,
    triggerCategoryId: null,
    triggerMinCartCents: null,
    triggerMaxCartCents: null,
    targetProductId: "",
    actionMode: "add",
    preserveModifiers: true,
    headline: "",
  };
}

export function ConversionScreen() {
  const can = useCan();
  const canCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const canStoreCommercial =
    can(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE) || canCommercial;

  const overview = useResource<ConversionOverviewResponse>(
    "conversion-overview",
    "/conversion/overview?days=30",
  );
  const rules = useResource<ConversionRuleView[]>(
    "conversion-rules",
    "/conversion/rules",
  );
  const categories = useResource<CatalogCategoriesOverviewResponse>(
    "catalog-categories-overview",
    "/catalog/categories/overview",
    canCommercial,
  );
  const products = useResource<UnifiedCatalogResponse>(
    "catalog-unified-picker",
    "/catalog/unified?limit=100&offset=0",
    canCommercial,
  );

  const stores = useResource<Array<{ id: string; name: string }>>(
    "conversion-store-options", "/stores", canCommercial && can(Permissions.STORE_VIEW),
  );
  const createRule = useApiMutation<unknown, unknown>("/conversion/rules", "POST");
  const updateRule = useApiMutation<{ id: string; body: unknown }, unknown>(
    (v) => `/conversion/rules/${v.id}`,
    "PATCH",
    { payload: (v) => v.body },
  );
  const setRuleStatus = useApiMutation<
    { id: string; status: "active" | "paused" | "archived"; expectedRevision: number },
    unknown
  >((v) => `/conversion/rules/${v.id}/status`, "PATCH", { payload: (v) => ({ status: v.status, expectedRevision: v.expectedRevision }) });
  const setStoreApplicability = useApiMutation<{ id: string; applies: boolean }, unknown>(
    (v) => `/conversion/rules/${v.id}/store-applicability`,
    "PUT",
    { payload: (v) => ({ applies: v.applies }) },
  );
  const setRuleStores = useApiMutation<{ id: string; storeIds: string[] }, unknown>(
    (v) => `/conversion/rules/${v.id}/stores`, "PUT", { payload: (v) => ({ storeIds: v.storeIds }) },
  );

  const [sheetOpen, setSheetOpen] = useState(false);
  const [storeRule, setStoreRule] = useState<ConversionRuleView | null>(null);
  const [selectedStores, setSelectedStores] = useState<string[]>([]);
  const [storeError, setStoreError] = useState("");
  const [editing, setEditing] = useState<ConversionRuleView | null>(null);
  const [form, setForm] = useState<ConversionRuleFormState>(emptyRuleForm);
  const [err, setErr] = useState("");
  const initKey = useRef<string | null>(null);

  useEffect(() => {
    if (!sheetOpen) {
      initKey.current = null;
      return;
    }
    const key = editing ? `edit:${editing.id}` : "new";
    if (initKey.current === key) return;
    initKey.current = key;
    setErr("");
    if (editing) {
      setForm({
        name: editing.name,
        description: editing.description ?? "",
        kind: editing.kind,
        placement: editing.placement,
        priority: editing.priority,
        triggerProductId: editing.triggerProductId,
        triggerCategoryId: editing.triggerCategoryId,
        triggerMinCartCents: editing.triggerMinCartCents,
        triggerMaxCartCents: editing.triggerMaxCartCents,
        targetProductId: editing.targetProductId,
        actionMode: editing.actionMode,
        preserveModifiers: editing.preserveModifiers,
        headline: editing.headline ?? "",
        expectedRevision: editing.revision,
      });
    } else {
      setForm(emptyRuleForm());
    }
  }, [sheetOpen, editing]);

  async function saveRule() {
    setErr("");
    const parsed = buildConversionRulePayload(form, Boolean(editing));
    if (!parsed.ok) return setErr(parsed.error);
    try {
      if (editing) {
        await updateRule.mutateAsync({ id: editing.id, body: parsed.data });
      } else {
        await createRule.mutateAsync(parsed.data);
      }
      setSheetOpen(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Erro ao salvar regra.");
    }
  }

  return (
    <div style={{ display: "grid", gap: ".8rem", paddingBottom: "5.5rem" }}>
      <CatalogHeader title="Regras de conversão" />

      {overview.data && (
        <div className="section-card two-col">
          <div>
            <small style={{ color: "var(--muted)" }}>Conversão (30d)</small>
            <div style={{ fontSize: "1.15rem", fontWeight: 700 }}>
              {overview.data.sessions.conversionRatePct.toFixed(1)}%
            </div>
          </div>
          <div>
            <small style={{ color: "var(--muted)" }}>Receita atribuída (30d)</small>
            <div style={{ fontSize: "1.15rem", fontWeight: 700 }}>
              {money(overview.data.attribution.attributedNetCents)}
            </div>
          </div>
        </div>
      )}

      <DataState
        query={rules}
        empty={(rules.data?.length ?? 0) === 0}
        emptyText="Nenhuma regra de upsell ou cross-sell cadastrada."
      >
        <div style={{ display: "grid", gap: ".6rem" }}>
          {(rules.data ?? []).map((r) => (
            <div key={r.id} className="section-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <strong>{r.name}</strong>
                  <p style={{ margin: ".2rem 0 0", fontSize: ".85rem", color: "var(--muted)" }}>
                    {r.kind === "upsell" ? "Upsell" : "Cross-sell"} · {r.placement} · Oferta:{" "}
                    {r.targetProductName || r.targetProductId}
                  </p>
                </div>
                <span className={commercialStatusBadgeClass(r.status)}>
                  {commercialStatusLabel(r.status)}
                </span>
              </div>

              <span className={r.appliesToStore ? "badge ok" : "badge off"}>
                {r.appliesToStore ? "Aplica nesta unidade" : "Desativada nesta unidade"}
              </span>

              <div className="btn-row">
                {canStoreCommercial && (
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={setStoreApplicability.isPending}
                    onClick={() =>
                      void setStoreApplicability.mutateAsync({
                        id: r.id,
                        applies: !r.appliesToStore,
                      })
                    }
                  >
                    {r.appliesToStore ? "Desativar na loja" : "Ativar na loja"}
                  </button>
                )}
                {canCommercial && (
                  <>
                    {can(Permissions.STORE_VIEW) && <button type="button" className="ghost-btn" onClick={() => {
                      setStoreRule(r); setSelectedStores([...r.storeIds]); setStoreError("");
                    }}>Selecionar unidades</button>}
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => {
                        setEditing(r);
                        setSheetOpen(true);
                      }}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={setRuleStatus.isPending}
                      onClick={() =>
                        void setRuleStatus.mutateAsync({
                          id: r.id,
                          status: r.status === "active" ? "paused" : "active",
                          expectedRevision: r.revision,
                        })
                      }
                    >
                      {r.status === "active" ? "Pausar" : "Ativar"}
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </DataState>

      <Sheet open={Boolean(storeRule)} title="Unidades da regra" onClose={() => setStoreRule(null)}>
        <DataState query={stores} empty={(stores.data?.length ?? 0) === 0} emptyText="Nenhuma unidade disponível.">
          {(stores.data ?? []).map((store) => <label className="check-row" key={store.id}>
            <input type="checkbox" checked={selectedStores.includes(store.id)} onChange={(e) =>
              setSelectedStores((ids) => e.target.checked ? [...ids, store.id] : ids.filter((id) => id !== store.id))} />
            <span>{store.name}</span>
          </label>)}
          {storeRule?.storeIds.some((id) => !stores.data?.some((store) => store.id === id)) &&
            <Message error>Não foi possível carregar todas as unidades vinculadas; a seleção não pode ser alterada.</Message>}
          {storeError && <Message error>{storeError}</Message>}
          <button type="button" className="primary-btn" disabled={!storeRule || setRuleStores.isPending || storeRule.storeIds.some((id) => !stores.data?.some((store) => store.id === id))} onClick={() => {
            if (!storeRule) return;
            void setRuleStores.mutateAsync({ id: storeRule.id, storeIds: selectedStores }).then(() => setStoreRule(null)).catch((error: unknown) => setStoreError(error instanceof Error ? error.message : "Não foi possível salvar."));
          }}>Salvar unidades</button>
        </DataState>
      </Sheet>

      {canCommercial && (
        <button
          type="button"
          className="fab"
          onClick={() => {
            setEditing(null);
            setSheetOpen(true);
          }}
        >
          <Plus size={18} /> Nova regra
        </button>
      )}

      <Sheet
        open={sheetOpen}
        title={editing ? "Editar regra" : "Nova regra de conversão"}
        onClose={() => setSheetOpen(false)}
        footer={
          <>
            <button type="button" className="ghost-btn" onClick={() => setSheetOpen(false)}>
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={createRule.isPending || updateRule.isPending}
              onClick={() => void saveRule()}
            >
              Salvar
            </button>
          </>
        }
      >
        <Field label="Nome da regra">
          <input
            value={form.name}
            onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
          />
        </Field>
        <div className="two-col">
          <Field label="Tipo">
            <select
              value={form.kind}
              onChange={(e) => {
                const kind = e.target.value as ConversionRuleKind;
                setForm((p) => ({
                  ...p,
                  kind,
                  actionMode: kind === "cross_sell" ? "add" : p.actionMode,
                }));
              }}
            >
              <option value="cross_sell">Cross-sell (complementar)</option>
              <option value="upsell">Upsell (upgrade)</option>
            </select>
          </Field>
          <Field label="Momento">
            <select
              value={form.placement}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  placement: e.target.value as ConversionPlacement,
                }))
              }
            >
              <option value="product_detail">Detalhe do produto</option>
              <option value="post_add">Após adicionar</option>
              <option value="cart">Carrinho</option>
            </select>
          </Field>
        </div>

        <Field label="Produto ofertado">
          <select
            value={form.targetProductId}
            onChange={(e) =>
              setForm((p) => ({ ...p, targetProductId: e.target.value }))
            }
          >
            <option value="">Selecione...</option>
            {(products.data?.items ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </Field>

        <div className="two-col">
          <Field label="Gatilho: Produto (opcional)">
            <select
              value={form.triggerProductId ?? ""}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  triggerProductId: e.target.value || null,
                }))
              }
            >
              <option value="">Qualquer produto</option>
              {(products.data?.items ?? []).map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Gatilho: Categoria (opcional)">
            <select
              value={form.triggerCategoryId ?? ""}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  triggerCategoryId: e.target.value || null,
                }))
              }
            >
              <option value="">Qualquer categoria</option>
              {(categories.data?.items ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="two-col">
          <Field label="Ação">
            <select
              value={form.actionMode}
              disabled={form.kind === "cross_sell"}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  actionMode: e.target.value as ConversionActionMode,
                }))
              }
            >
              <option value="add">Adicionar ao carrinho</option>
              <option value="replace">Substituir item</option>
            </select>
          </Field>
          <Field label="Prioridade">
            <input
              type="number"
              min={0}
              max={10000}
              value={form.priority}
              onChange={(e) =>
                setForm((p) => ({ ...p, priority: Number(e.target.value || 100) }))
              }
            />
          </Field>
        </div>

        <CentsInput
          label="Valor mínimo do carrinho (R$, 0 = sem mínimo)"
          value={form.triggerMinCartCents ?? 0}
          onChange={(c) =>
            setForm((p) => ({ ...p, triggerMinCartCents: c > 0 ? c : null }))
          }
        />

        <Field label="Chamada (headline)">
          <input
            value={form.headline}
            placeholder="Ex: Complete seu pedido!"
            onChange={(e) =>
              setForm((p) => ({ ...p, headline: e.target.value }))
            }
          />
        </Field>
        {err && <Message error>{err}</Message>}
      </Sheet>
    </div>
  );
}

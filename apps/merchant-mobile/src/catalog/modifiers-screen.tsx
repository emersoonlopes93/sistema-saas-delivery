import { useNavigate } from "react-router-dom";
import { useEffect, useRef, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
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
  buildModifierGroupPayload,
  buildModifierOptionPayload,
  sharedGroupWarning,
  type ModifierGroupFormState,
  type ModifierOptionFormState,
} from "./logic";
import type { ModifierGroupOverviewItem, ModifierOptionSummaryItem } from "./types";

function emptyGroupForm(pos: number): ModifierGroupFormState {
  return {
    name: "",
    description: "",
    min_quantity: 0,
    max_quantity: 1,
    free_quantity: 0,
    max_per_option: 1,
    position: pos,
    active: true,
  };
}

function emptyOptionForm(pos: number): ModifierOptionFormState {
  return {
    name: "",
    description: "",
    price_cents: 0,
    max_quantity: null,
    position: pos,
    active: true,
  };
}

export function ModifiersScreen() {
  const navigate=useNavigate();
  const canManage = useCan()(Permissions.CATALOG_MANAGE_MODIFIERS);
  const [search, setSearch] = useState("");
  const queryPath = `/catalog/modifier-groups/overview?limit=100&offset=0&includeOptions=true&search=${encodeURIComponent(search.trim())}`;
  const groups = useResource<{ items: ModifierGroupOverviewItem[] }>(
    "catalog-modifier-groups",
    queryPath,
  );

  const createGroup = useApiMutation<unknown, unknown>("/catalog/modifier-groups", "POST");
  const updateGroup = useApiMutation<{ id: string; body: unknown }, unknown>(
    (v) => `/catalog/modifier-groups/${v.id}`,
    "PUT",
    { payload: (v) => v.body },
  );
  const createOption = useApiMutation<{ groupId: string; body: unknown }, unknown>(
    (v) => `/catalog/modifier-groups/${v.groupId}/options`,
    "POST",
    { payload: (v) => v.body },
  );
  const updateOption = useApiMutation<{ optionId: string; body: unknown }, unknown>(
    (v) => `/catalog/modifier-options/${v.optionId}`,
    "PUT",
    { payload: (v) => v.body },
  );

  // Group sheet (unificado com opções do grupo)
  const [groupSheetOpen, setGroupSheetOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ModifierGroupOverviewItem | null>(null);
  const [groupForm, setGroupForm] = useState<ModifierGroupFormState>(() => emptyGroupForm(0));
  const [groupOptionsDraft, setGroupOptionsDraft] = useState<
    Array<{
      id?: string;
      name: string;
      price_cents: number;
      active: boolean;
      position: number;
      expectedUpdatedAt?: string;
    }>
  >([]);
  const [groupError, setGroupError] = useState("");
  const [savingAll, setSavingAll] = useState(false);
  const initGroupKey = useRef<string | null>(null);

  // Option sheet
  const [optionGroup, setOptionGroup] = useState<ModifierGroupOverviewItem | null>(null);
  const [editingOption, setEditingOption] = useState<ModifierOptionSummaryItem | null>(null);
  const [optionSheetOpen, setOptionSheetOpen] = useState(false);
  const [optionForm, setOptionForm] = useState<ModifierOptionFormState>(() => emptyOptionForm(0));
  const [optionError, setOptionError] = useState("");
  const initOptionKey = useRef<string | null>(null);

  useEffect(() => {
    if (!groupSheetOpen) {
      initGroupKey.current = null;
      return;
    }
    const key = editingGroup ? `edit:${editingGroup.id}` : "new";
    if (initGroupKey.current === key) return;
    initGroupKey.current = key;
    setGroupError("");
    if (editingGroup) {
      setGroupForm({
        name: editingGroup.name,
        description: editingGroup.description ?? "",
        min_quantity: editingGroup.min_quantity,
        max_quantity: editingGroup.max_quantity,
        free_quantity: editingGroup.free_quantity,
        max_per_option: editingGroup.max_per_option,
        position: editingGroup.position,
        active: editingGroup.active,
        expectedUpdatedAt: editingGroup.updated_at,
      });
      const existingOpts = (editingGroup.options ?? []).map((o, idx) => ({
        id: o.id,
        name: o.name,
        price_cents: o.price_cents,
        active: o.active,
        position: typeof o.position === "number" ? o.position : idx,
        expectedUpdatedAt: o.updated_at,
      }));
      setGroupOptionsDraft(
        existingOpts.length > 0
          ? existingOpts
          : [{ name: "", price_cents: 0, active: true, position: 0 }],
      );
    } else {
      setGroupForm(emptyGroupForm(groups.data?.items.length ?? 0));
      setGroupOptionsDraft([{ name: "", price_cents: 0, active: true, position: 0 }]);
    }
  }, [groupSheetOpen, editingGroup, groups.data?.items.length]);

  useEffect(() => {
    if (!optionSheetOpen || !optionGroup) {
      initOptionKey.current = null;
      return;
    }
    const key = editingOption ? `edit:${editingOption.id}` : `new:${optionGroup.id}`;
    if (initOptionKey.current === key) return;
    initOptionKey.current = key;
    setOptionError("");
    if (editingOption) {
      setOptionForm({
        name: editingOption.name,
        description: editingOption.description ?? "",
        price_cents: editingOption.price_cents,
        max_quantity: editingOption.max_quantity,
        position: editingOption.position,
        active: editingOption.active,
        expectedUpdatedAt: editingOption.updated_at,
      });
    } else {
      setOptionForm(emptyOptionForm(optionGroup.options?.length ?? 0));
    }
  }, [optionSheetOpen, optionGroup, editingOption]);

  async function saveGroup() {
    setGroupError("");
    const parsed = buildModifierGroupPayload(groupForm);
    if (!parsed.ok) return setGroupError(parsed.error);
    const validOptions = groupOptionsDraft.filter((o) => o.name.trim().length > 0);
    if (groupForm.min_quantity > 0 && validOptions.filter((o) => o.active).length === 0) {
      return setGroupError("Grupos obrigatórios precisam de pelo menos uma opção ativa.");
    }
    setSavingAll(true);
    try {
      let savedGroupId = editingGroup?.id;
      if (editingGroup) {
        await updateGroup.mutateAsync({ id: editingGroup.id, body: parsed.data });
      } else {
        const created = (await createGroup.mutateAsync(parsed.data)) as { id: string };
        savedGroupId = created.id;
      }
      if (savedGroupId) {
        for (let i = 0; i < validOptions.length; i++) {
          const opt = validOptions[i]!;
          const optParsed = buildModifierOptionPayload({
            name: opt.name,
            description: "",
            price_cents: opt.price_cents,
            max_quantity: null,
            position: i,
            active: opt.active,
            ...(opt.expectedUpdatedAt ? { expectedUpdatedAt: opt.expectedUpdatedAt } : {}),
          });
          if (!optParsed.ok) {
            setGroupError(optParsed.error);
            return;
          }
          if (opt.id) {
            await updateOption.mutateAsync({ optionId: opt.id, body: optParsed.data });
          } else {
            await createOption.mutateAsync({ groupId: savedGroupId, body: optParsed.data });
          }
        }
      }
      setGroupSheetOpen(false);
    } catch (e) {
      setGroupError(e instanceof Error ? e.message : "Erro ao salvar grupo.");
    } finally {
      setSavingAll(false);
    }
  }

  async function saveOption() {
    if (!optionGroup) return;
    setOptionError("");
    const parsed = buildModifierOptionPayload(optionForm);
    if (!parsed.ok) return setOptionError(parsed.error);
    try {
      if (editingOption) {
        await updateOption.mutateAsync({
          optionId: editingOption.id,
          body: parsed.data,
        });
      } else {
        await createOption.mutateAsync({
          groupId: optionGroup.id,
          body: parsed.data,
        });
      }
      setOptionSheetOpen(false);
    } catch (e) {
      setOptionError(e instanceof Error ? e.message : "Erro ao salvar opção.");
    }
  }

  const items = groups.data?.items ?? [];

  return (
    <div style={{ display: "grid", gap: ".8rem", paddingBottom: "5.5rem" }}>
      <CatalogHeader title="Complementos" />
      <button type="button" className="ghost-btn" onClick={()=>navigate("/catalog/organize?section=groups")}>Organizar complementos</button>

      <div style={{ position: "relative" }}>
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
          value={search}
          placeholder="Buscar grupo de complementos..."
          aria-label="Buscar grupo de complementos"
          onChange={(e) => setSearch(e.target.value)}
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

      <DataState
        query={groups}
        empty={items.length === 0}
        emptyText="Nenhum grupo de complementos encontrado."
      >
        <div style={{ display: "grid", gap: ".7rem" }}>
          {items.map((g) => {
            const warn = sharedGroupWarning(g);
            return (
              <div key={g.id} className="section-card">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: ".5rem",
                  }}
                >
                  <div>
                    <strong>{g.name}</strong>
                    <p style={{ margin: ".2rem 0 0", fontSize: ".85rem", color: "var(--muted)" }}>
                      Mín {g.min_quantity} · Máx {g.max_quantity} · Grátis {g.free_quantity} · Máx/opção {g.max_per_option}
                    </p>
                  </div>
                  <span className={g.active ? "badge ok" : "badge off"}>
                    {g.active ? "Ativo" : "Inativo"}
                  </span>
                </div>

                {warn && <Message>{warn}</Message>}

                <div style={{ display: "grid", gap: ".35rem" }}>
                  {(g.options ?? []).map((opt) => (
                    <div
                      key={opt.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        padding: ".45rem .6rem",
                        border: "1px solid var(--line)",
                        borderRadius: ".5rem",
                        gap: ".5rem",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ fontSize: ".9rem" }}>{opt.name}</strong>{" "}
                        <span style={{ fontSize: ".85rem", color: "var(--muted)" }}>
                          {money(opt.price_cents)}
                        </span>
                      </div>
                      {canManage && (
                        <button
                          type="button"
                          className="ghost-btn"
                          style={{ minHeight: "36px", padding: "0 .7rem", fontSize: ".85rem" }}
                          onClick={() => {
                            setOptionGroup(g);
                            setEditingOption(opt);
                            setOptionSheetOpen(true);
                          }}
                        >
                          Editar
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {canManage && (
                  <div className="btn-row">
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => {
                        setEditingGroup(g);
                        setGroupSheetOpen(true);
                      }}
                    >
                      Editar grupo
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => {
                        setOptionGroup(g);
                        setEditingOption(null);
                        setOptionSheetOpen(true);
                      }}
                    >
                      <Plus size={16} /> Opção
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </DataState>

      {canManage && (
        <button
          type="button"
          className="fab"
          onClick={() => {
            setEditingGroup(null);
            setGroupSheetOpen(true);
          }}
        >
          <Plus size={18} /> Novo grupo
        </button>
      )}

      {/* Group Sheet */}
      <Sheet
        open={groupSheetOpen}
        title={editingGroup ? "Editar grupo" : "Novo grupo de complementos"}
        onClose={() => setGroupSheetOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setGroupSheetOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={savingAll || createGroup.isPending || updateGroup.isPending}
              onClick={() => void saveGroup()}
            >
              {savingAll
                ? "Salvando..."
                : `Salvar grupo (${groupOptionsDraft.filter((o) => o.name.trim()).length} opções)`}
            </button>
          </>
        }
      >
        {editingGroup && sharedGroupWarning(editingGroup) && (
          <Message error>{sharedGroupWarning(editingGroup)}</Message>
        )}
        <Field label="Nome do grupo">
          <input
            value={groupForm.name}
            onChange={(e) =>
              setGroupForm((p) => ({ ...p, name: e.target.value }))
            }
          />
        </Field>
        <div className="two-col">
          <Field label="Mínimo">
            <input
              type="number"
              min={0}
              value={groupForm.min_quantity}
              onChange={(e) =>
                setGroupForm((p) => ({
                  ...p,
                  min_quantity: Number(e.target.value || 0),
                }))
              }
            />
          </Field>
          <Field label="Máximo">
            <input
              type="number"
              min={1}
              max={100}
              value={groupForm.max_quantity}
              onChange={(e) =>
                setGroupForm((p) => ({
                  ...p,
                  max_quantity: Number(e.target.value || 1),
                }))
              }
            />
          </Field>
          <Field label="Qtd grátis">
            <input
              type="number"
              min={0}
              value={groupForm.free_quantity}
              onChange={(e) =>
                setGroupForm((p) => ({
                  ...p,
                  free_quantity: Number(e.target.value || 0),
                }))
              }
            />
          </Field>
          <Field label="Máx por opção">
            <input
              type="number"
              min={1}
              value={groupForm.max_per_option}
              onChange={(e) =>
                setGroupForm((p) => ({
                  ...p,
                  max_per_option: Number(e.target.value || 1),
                }))
              }
            />
          </Field>
        </div>
        <Field label="Posição">
          <input
            type="number"
            min={0}
            value={groupForm.position}
            onChange={(e) =>
              setGroupForm((p) => ({
                ...p,
                position: Number(e.target.value || 0),
              }))
            }
          />
        </Field>
        <label className="toggle-row">
          <span>Grupo ativo</span>
          <input
            type="checkbox"
            checked={groupForm.active}
            onChange={(e) =>
              setGroupForm((p) => ({ ...p, active: e.target.checked }))
            }
          />
        </label>
        <Field label="Descrição">
          <textarea
            rows={2}
            value={groupForm.description}
            onChange={(e) =>
              setGroupForm((p) => ({ ...p, description: e.target.value }))
            }
          />
        </Field>

        {/* Opções do grupo dentro do mesmo Sheet */}
        <div style={{ display: "grid", gap: ".55rem", borderTop: "1px solid var(--line)", paddingTop: ".75rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: ".5rem" }}>
            <strong>Opções do grupo ({groupOptionsDraft.filter((o) => o.name.trim()).length})</strong>
            <button
              type="button"
              className="ghost-btn"
              style={{ minHeight: "36px", padding: "0 .7rem", fontSize: ".85rem" }}
              onClick={() =>
                setGroupOptionsDraft((prev) => [
                  ...prev,
                  { name: "", price_cents: 0, active: true, position: prev.length },
                ])
              }
            >
              <Plus size={15} /> Adicionar opção
            </button>
          </div>
          {groupOptionsDraft.map((opt, idx) => (
            <div
              key={opt.id ?? `mob-opt-${idx}`}
              style={{
                border: "1px solid var(--line)",
                borderRadius: ".6rem",
                padding: ".6rem",
                display: "grid",
                gap: ".45rem",
              }}
            >
              <Field label={`Opção ${idx + 1}`}>
                <input
                  placeholder="Ex: Leite em pó"
                  value={opt.name}
                  onChange={(e) =>
                    setGroupOptionsDraft((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)),
                    )
                  }
                />
              </Field>
              <CentsInput
                label="Preço (R$)"
                value={opt.price_cents}
                onChange={(c) =>
                  setGroupOptionsDraft((prev) =>
                    prev.map((row, i) => (i === idx ? { ...row, price_cents: c } : row)),
                  )
                }
              />
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <label className="toggle-row" style={{ margin: 0 }}>
                  <span>Ativo</span>
                  <input
                    type="checkbox"
                    checked={opt.active}
                    onChange={(e) =>
                      setGroupOptionsDraft((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, active: e.target.checked } : row)),
                      )
                    }
                  />
                </label>
                {!opt.id && groupOptionsDraft.length > 1 && (
                  <button
                    type="button"
                    className="ghost-btn"
                    style={{ minHeight: "34px", color: "var(--danger-ink)" }}
                    onClick={() =>
                      setGroupOptionsDraft((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    <Trash2 size={14} /> Remover
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        {groupError && <Message error>{groupError}</Message>}
      </Sheet>

      {/* Option Sheet */}
      <Sheet
        open={optionSheetOpen}
        title={editingOption ? "Editar opção" : `Nova opção (${optionGroup?.name || ""})`}
        onClose={() => setOptionSheetOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setOptionSheetOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={createOption.isPending || updateOption.isPending}
              onClick={() => void saveOption()}
            >
              Salvar
            </button>
          </>
        }
      >
        {optionGroup && sharedGroupWarning(optionGroup) && (
          <Message error>{sharedGroupWarning(optionGroup)}</Message>
        )}
        <Field label="Nome da opção">
          <input
            value={optionForm.name}
            onChange={(e) =>
              setOptionForm((p) => ({ ...p, name: e.target.value }))
            }
          />
        </Field>
        <CentsInput
          label="Preço adicional (R$)"
          value={optionForm.price_cents}
          onChange={(c) => setOptionForm((p) => ({ ...p, price_cents: c }))}
        />
        <div className="two-col">
          <Field label="Máx por item (opcional)">
            <input
              type="number"
              min={1}
              max={100}
              value={optionForm.max_quantity ?? ""}
              onChange={(e) =>
                setOptionForm((p) => ({
                  ...p,
                  max_quantity: e.target.value ? Number(e.target.value) : null,
                }))
              }
            />
          </Field>
          <Field label="Posição">
            <input
              type="number"
              min={0}
              value={optionForm.position}
              onChange={(e) =>
                setOptionForm((p) => ({
                  ...p,
                  position: Number(e.target.value || 0),
                }))
              }
            />
          </Field>
        </div>
        <label className="toggle-row">
          <span>Opção ativa</span>
          <input
            type="checkbox"
            checked={optionForm.active}
            onChange={(e) =>
              setOptionForm((p) => ({ ...p, active: e.target.checked }))
            }
          />
        </label>
        {optionError && <Message error>{optionError}</Message>}
      </Sheet>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { Permissions } from "@saas/permissions";
import {
  DataState,
  Field,
  Message,
  Sheet,
  useApiMutation,
  useCan,
  useResource,
} from "../ui/kit";
import { CatalogHeader } from "./components";
import {
  buildCategoryPayload,
  slugifyCategoryName,
  type CategoryFormState,
} from "./logic";
import type {
  CatalogCategoriesOverviewResponse,
  CatalogCategoryOverviewItem,
  CategoryDefaultProductKind,
} from "./types";

function emptyCategoryForm(nextPos: number): CategoryFormState {
  return {
    name: "",
    slug: "",
    description: "",
    position: nextPos,
    active: true,
    default_product_kind: "simple",
  };
}

export function CategoriesScreen() {
  const can = useCan();
  const canCreate = can(Permissions.CATALOG_CREATE);
  const canUpdate = can(Permissions.CATALOG_UPDATE);

  const overview = useResource<CatalogCategoriesOverviewResponse>(
    "catalog-categories-overview",
    "/catalog/categories/overview",
  );

  const createCat = useApiMutation<unknown, unknown>("/catalog/categories", "POST");
  const updateCat = useApiMutation<{ id: string; body: unknown }, unknown>(
    (v) => `/catalog/categories/${v.id}`,
    "PUT",
    { payload: (v) => v.body },
  );

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<CatalogCategoryOverviewItem | null>(null);
  const [form, setForm] = useState<CategoryFormState>(() => emptyCategoryForm(0));
  const [slugTouched, setSlugTouched] = useState(false);
  const [formError, setFormError] = useState("");
  const initializedKey = useRef<string | null>(null);

  useEffect(() => {
    if (!sheetOpen) {
      initializedKey.current = null;
      return;
    }
    const key = editing ? `edit:${editing.id}` : "new";
    if (initializedKey.current === key) return;
    initializedKey.current = key;
    setFormError("");
    if (editing) {
      setSlugTouched(true);
      setForm({
        name: editing.name,
        slug: editing.slug,
        description: editing.description ?? "",
        position: editing.position,
        active: editing.active,
        default_product_kind: editing.default_product_kind,
        expectedUpdatedAt: editing.updated_at,
      });
    } else {
      setSlugTouched(false);
      const count = overview.data?.items.length ?? 0;
      setForm(emptyCategoryForm(count));
    }
  }, [sheetOpen, editing, overview.data?.items.length]);

  async function saveCategory() {
    setFormError("");
    const parsed = buildCategoryPayload(form);
    if (!parsed.ok) {
      setFormError(parsed.error);
      return;
    }
    try {
      if (editing) {
        await updateCat.mutateAsync({ id: editing.id, body: parsed.data });
      } else {
        await createCat.mutateAsync(parsed.data);
      }
      setSheetOpen(false);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Erro ao salvar categoria.");
    }
  }

  async function toggleActive(cat: CatalogCategoryOverviewItem) {
    if (!canUpdate) return;
    await updateCat.mutateAsync({
      id: cat.id,
      body: {
        name: cat.name,
        slug: cat.slug,
        description: cat.description,
        position: cat.position,
        active: !cat.active,
        default_product_kind: cat.default_product_kind,
        ...(cat.updated_at ? { expectedUpdatedAt: cat.updated_at } : {}),
      },
    });
  }

  async function movePosition(cat: CatalogCategoryOverviewItem, delta: number) {
    if (!canUpdate) return;
    const nextPos = Math.max(0, cat.position + delta);
    await updateCat.mutateAsync({
      id: cat.id,
      body: {
        name: cat.name,
        slug: cat.slug,
        description: cat.description,
        position: nextPos,
        active: cat.active,
        default_product_kind: cat.default_product_kind,
        ...(cat.updated_at ? { expectedUpdatedAt: cat.updated_at } : {}),
      },
    });
  }

  const items = overview.data?.items ?? [];

  return (
    <div style={{ display: "grid", gap: ".8rem", paddingBottom: "5.5rem" }}>
      <CatalogHeader title="Categorias" />

      {updateCat.isError && (
        <Message error>{updateCat.error.message}</Message>
      )}

      <DataState
        query={overview}
        empty={items.length === 0}
        emptyText="Nenhuma categoria cadastrada."
      >
        <div style={{ display: "grid", gap: ".6rem" }}>
          {items.map((cat) => (
            <div key={cat.id} className="section-card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: ".6rem",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong>{cat.name}</strong>
                  <p style={{ margin: ".2rem 0 0", fontSize: ".85rem", color: "var(--muted)" }}>
                    {cat.product_count} item(ns) · {cat.active_product_count} ativo(s) · Ordem{" "}
                    {cat.position}
                  </p>
                </div>
                <span className={cat.active ? "badge ok" : "badge off"}>
                  {cat.active ? "Ativa" : "Arquivada"}
                </span>
              </div>

              {canUpdate && (
                <div className="btn-row">
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => {
                      setEditing(cat);
                      setSheetOpen(true);
                    }}
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={updateCat.isPending || cat.position === 0}
                    aria-label="Mover para cima"
                    onClick={() => void movePosition(cat, -1)}
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={updateCat.isPending}
                    aria-label="Mover para baixo"
                    onClick={() => void movePosition(cat, 1)}
                  >
                    <ArrowDown size={16} />
                  </button>
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={updateCat.isPending}
                    onClick={() => void toggleActive(cat)}
                  >
                    {cat.active ? "Arquivar" : "Ativar"}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </DataState>

      {canCreate && (
        <button
          type="button"
          className="fab"
          onClick={() => {
            setEditing(null);
            setSheetOpen(true);
          }}
        >
          <Plus size={18} /> Nova categoria
        </button>
      )}

      <Sheet
        open={sheetOpen}
        title={editing ? "Editar categoria" : "Nova categoria"}
        onClose={() => setSheetOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setSheetOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={createCat.isPending || updateCat.isPending}
              onClick={() => void saveCategory()}
            >
              Salvar
            </button>
          </>
        }
      >
        <Field label="Nome">
          <input
            value={form.name}
            onChange={(e) => {
              const nextName = e.target.value;
              setForm((prev) => ({
                ...prev,
                name: nextName,
                slug: slugTouched ? prev.slug : slugifyCategoryName(nextName),
              }));
            }}
          />
        </Field>

        <Field label="Slug" hint="Identificador na URL (letras minúsculas e hífen)">
          <input
            value={form.slug}
            onChange={(e) => {
              setSlugTouched(true);
              setForm((prev) => ({ ...prev, slug: e.target.value }));
            }}
          />
        </Field>

        <Field label="Tipo padrão de produto">
          <select
            value={form.default_product_kind}
            onChange={(e) =>
              setForm((prev) => ({
                ...prev,
                default_product_kind: e.target.value as CategoryDefaultProductKind,
              }))
            }
          >
            <option value="simple">Produtos simples</option>
            <option value="pizza">Pizzas</option>
            <option value="combo">Combos</option>
            <option value="mixed">Mista</option>
          </select>
        </Field>

        <div className="two-col">
          <Field label="Posição">
            <input
              type="number"
              min={0}
              value={form.position}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  position: Number(e.target.value || 0),
                }))
              }
            />
          </Field>

          <label className="toggle-row" style={{ alignSelf: "end" }}>
            <span>Categoria ativa</span>
            <input
              type="checkbox"
              checked={form.active}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, active: e.target.checked }))
              }
            />
          </label>
        </div>

        <Field label="Descrição">
          <textarea
            rows={2}
            value={form.description}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, description: e.target.value }))
            }
          />
        </Field>

        {formError && <Message error>{formError}</Message>}
      </Sheet>
    </div>
  );
}

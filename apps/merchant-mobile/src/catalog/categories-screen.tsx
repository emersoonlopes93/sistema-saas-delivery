import { useEffect, useRef, useState } from "react";
import { CatalogOrganizationPanel } from "@saas/ui";
import { useOrganizationRequest } from "./organization-screen";
import { useSession } from "../session";
import { queries } from "../client";
import { Permissions } from "@saas/permissions";
import {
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
  const {scope}=useSession();
  const request=useOrganizationRequest();
  const [revision,setRevision]=useState(0);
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
      const next = Math.max(-1,...(overview.data?.items??[]).map(x=>x.position))+1;
      setForm(emptyCategoryForm(next));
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
      setRevision(v=>v+1);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Erro ao salvar categoria.");
    }
  }

  const items=overview.data?.items??[];
  return (
    <div style={{display:"grid",gap:".8rem",paddingBottom:"5.5rem"}}>
      <CatalogHeader title="Categorias"/>
      <CatalogOrganizationPanel key={`${scope?.tenantId}:${scope?.storeId}`} request={request} fixedCategories revision={revision}
        onCreateCategory={canCreate&&overview.data?()=>{setEditing(null);setSheetOpen(true);}:undefined}
        onEditCategory={canUpdate&&overview.data?id=>{const item=items.find(x=>x.id===id);if(item){setEditing(item);setSheetOpen(true);}else setFormError("A categoria foi alterada. Tente novamente.");}:undefined}
        onChanged={async()=>{await queries.invalidateQueries();await overview.refetch();}}/>
      {formError&&!sheetOpen&&<Message error>{formError}</Message>}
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
                slug: editing ? prev.slug : slugifyCategoryName(nextName),
              }));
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

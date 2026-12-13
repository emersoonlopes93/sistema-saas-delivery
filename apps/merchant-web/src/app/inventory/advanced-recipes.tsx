"use client";
import { PreparationStockMode } from './preparation-stock-mode';
import * as React from "react";
import { Badge, Button, Card, Input } from "@saas/ui";
import {
  SavePreparationSchema,
  SaveAdvancedSheetSchema,
  type AdvancedRecipeComponent,
  type PreparationRecord,
  type RecipeCostQuote,
  type InventoryUnit,
} from "@saas/contracts";
import { apiClient } from "@/lib/api-client";
import { ContextHelp } from "@/components/context-help";
import { decimal } from "./cost-calculation";

type Ingredient = {
  id: string;
  name: string;
  unit: InventoryUnit;
  active: boolean;
};
type Target = {
  productKind?: string;
  targetId: string;
  targetType: "variant" | "modifier_option";
  label: string;
  priceFromComposition?: boolean;
  salePriceCents?: number;
  marginCents?: number | null;
  recipe: {
    id: string;
    notes?: string | null;
    totalCostCents?: number;
    hasUnknownCost?: boolean;
  } | null;
};
type Draft = { reference: string; quantity: string; unit: InventoryUnit };
type SheetItem = AdvancedRecipeComponent & { sheetId: string };
const units: InventoryUnit[] = ["g", "kg", "ml", "l", "unit"];
const money = (cents: number | string) =>
  (Number(cents) / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
const number = (value: string) => {
  const d = decimal(value);
  return d === null ? NaN : Number(d) / 1000000;
};
const drafts = (items: AdvancedRecipeComponent[]): Draft[] =>
  items.map((i) => ({
    reference: i.ingredientId ? "i:" + i.ingredientId : "r:" + i.preparationId,
    quantity: String(i.quantity).replace(".", ","),
    unit: i.unit,
  }));
function normalize(items: Draft[]): AdvancedRecipeComponent[] {
  return items.map((i) => ({
    ingredientId: i.reference.startsWith("i:") ? i.reference.slice(2) : null,
    preparationId: i.reference.startsWith("r:") ? i.reference.slice(2) : null,
    quantity: number(i.quantity),
    unit: i.unit,
  }));
}
export function AdvancedRecipes({
  tenantId,
  storeId,
  ingredients,
  targets,
  canManage,
  onSaved,
}: {
  tenantId: string;
  storeId: string;
  ingredients: Ingredient[];
  targets: Target[];
  canManage: boolean;
  onSaved: () => Promise<void>;
}) {
  const [library, setLibrary] = React.useState<PreparationRecord[]>([]),
    [sheetItems, setSheetItems] = React.useState<SheetItem[]>([]);
  const [search, setSearch] = React.useState(""),
    [showArchived, setShowArchived] = React.useState(false),
    [section, setSection] = React.useState<"library" | "sheets">("library");
  const [mode, setMode] = React.useState<"preparation" | "sheet" | null>(null),
    [existing, setExisting] = React.useState<PreparationRecord | null>(null),
    [target, setTarget] = React.useState<Target | null>(null),
    [copying, setCopying] = React.useState(false);
  const [name, setName] = React.useState(""),
    [description, setDescription] = React.useState(""),
    [category, setCategory] = React.useState(""),
    [instructions, setInstructions] = React.useState(""),
    [yieldQty, setYieldQty] = React.useState("1000"),
    [yieldUnit, setYieldUnit] = React.useState<InventoryUnit>("g"),
    [notes, setNotes] = React.useState("");
  const [items, setItems] = React.useState<Draft[]>([]),
    [componentSearch, setComponentSearch] = React.useState(""),
    [useQty, setUseQty] = React.useState("90");
  const [quote, setQuote] = React.useState<RecipeCostQuote | null>(null),
    [quoteError, setQuoteError] = React.useState(""),
    [error, setError] = React.useState(""),
    [feedback, setFeedback] = React.useState(""),
    [busy, setBusy] = React.useState(false),
    [loading, setLoading] = React.useState(true);
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const [l, s] = await Promise.all([
        apiClient<PreparationRecord[]>("/inventory/preparations", {
          tenantId,
          storeId,
        }),
        apiClient<SheetItem[]>("/inventory/advanced-sheets", {
          tenantId,
          storeId,
        }),
      ]);
      setLibrary(l);
      setSheetItems(s);
      setError("");
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Não foi possível carregar as receitas.",
      );
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId]);
  React.useEffect(() => {
    void load();
  }, [load]);
  const normalized = JSON.stringify(normalize(items));
  React.useEffect(() => {
    let current = true;
    setQuote(null);
    setQuoteError("");
    if (!mode) return;
    const components = JSON.parse(normalized) as AdvancedRecipeComponent[];
    if (
      !components.length ||
      components.some(
        (c) =>
          !Number.isFinite(c.quantity) ||
          c.quantity <= 0 ||
          (!c.ingredientId && !c.preparationId),
      )
    )
      return;
    const timer = setTimeout(() => {
      void apiClient<RecipeCostQuote>("/inventory/preparations/quote", {
        tenantId,
        storeId,
        method: "POST",
        body: JSON.stringify({ components }),
      })
        .then((q) => {
          if (current) setQuote(q);
        })
        .catch((e) => {
          if (current)
            setQuoteError(
              e instanceof Error ? e.message : "Cálculo indisponível.",
            );
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [normalized, mode, tenantId, storeId]);
  React.useEffect(() => {
    if (!mode) return;
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current
      ?.querySelector<HTMLElement>("input,select,button")
      ?.focus();
    return () => previous?.focus();
  }, [mode]);
  function openPreparation(p: PreparationRecord | null, duplicate = false) {
    setExisting(duplicate ? null : p);
    setName(p ? (duplicate ? "Cópia de " + p.name : p.name) : "");
    setDescription(p?.description ?? "");
    setCategory(p?.category ?? "");
    setInstructions(p?.instructions ?? "");
    setYieldQty(String(p?.yieldQuantity ?? 1000));
    setYieldUnit(p?.yieldUnit ?? "g");
    setItems(drafts(p?.components ?? []));
    setComponentSearch("");
    setError("");
    setMode("preparation");
  }
  function openSheet(t: Target, duplicate = false) {
    setTarget(t);
    setCopying(duplicate);
    setNotes(t.recipe?.notes ?? "");
    setItems(drafts(sheetItems.filter((i) => i.sheetId === t.recipe?.id)));
    setComponentSearch("");
    setError("");
    setMode("sheet");
  }
  async function saved() {
    setMode(null);
    setFeedback(
      "Composição salva. Os próximos consumos usarão esta versão; os pedidos anteriores permanecem inalterados.",
    );
    await load();
    await onSaved();
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (mode === "preparation") {
        const payload = SavePreparationSchema.parse({
          ...(existing
            ? { id: existing.id, expectedVersion: existing.revision }
            : {}),
          name,
          description,
          category,
          instructions,
          yieldQuantity: number(yieldQty),
          yieldUnit,
          active: existing?.active ?? true,
          components: normalize(items),
        });
        await apiClient("/inventory/preparations", {
          tenantId,
          storeId,
          method: "PUT",
          body: JSON.stringify(payload),
        });
      } else if (target) {
        const payload = SaveAdvancedSheetSchema.parse({
          targetType: target.targetType,
          variantId: target.targetType === "variant" ? target.targetId : null,
          modifierOptionId:
            target.targetType === "modifier_option" ? target.targetId : null,
          notes,
          items: normalize(items),
        });
        await apiClient("/inventory/advanced-sheets", {
          tenantId,
          storeId,
          method: "PUT",
          body: JSON.stringify(payload),
        });
      }
      await saved();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Confira a composição antes de salvar.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function removeSheet() {
    if (!target?.recipe || busy) return;
    if (
      !window.confirm(
        "Remover a ficha deste produto? Os próximos pedidos deixarão de consumir esta composição. Pedidos anteriores e receitas da biblioteca serão preservados.",
      )
    )
      return;
    setBusy(true);
    try {
      await apiClient(`/inventory/recipes/${target.recipe.id}`, {
        tenantId,
        storeId,
        method: "DELETE",
      });
      await saved();
      setFeedback(
        "Ficha removida. As receitas da biblioteca e os pedidos anteriores foram preservados.",
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Não foi possível remover a ficha.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function archive(p: PreparationRecord) {
    if (busy) return;
    setBusy(true);
    try {
      await apiClient("/inventory/preparations", {
        tenantId,
        storeId,
        method: "PUT",
        body: JSON.stringify({
          id: p.id,
          expectedVersion: p.revision,
          name: p.name,
          description: p.description,
          category: p.category,
          instructions: p.instructions,
          yieldQuantity: p.yieldQuantity,
          yieldUnit: p.yieldUnit,
          active: !p.active,
          components: p.components,
        }),
      });
      setFeedback(
        p.active
          ? "Receita arquivada; as referências existentes foram preservadas."
          : "Receita reativada.",
      );
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Não foi possível alterar o status.",
      );
    } finally {
      setBusy(false);
    }
  }
  const options = [
    ...ingredients.map((i) => ({
      reference: "i:" + i.id,
      name: i.name,
      unit: i.unit,
      active: i.active,
    })),
    ...library.map((p) => ({
      reference: "r:" + p.id,
      name: "Receita: " + p.name,
      unit: p.yieldUnit,
      active: p.active,
    })),
  ];
  const filteredLibrary = library.filter(
    (p) =>
      (showArchived || p.active) &&
      (p.name + " " + (p.category ?? ""))
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const filteredTargets = targets
    .filter((t) => t.productKind !== "combo")
    .filter((t) => t.label.toLowerCase().includes(search.toLowerCase()));
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-4">
        <h2 className="font-semibold">Receitas e fichas técnicas</h2>
        <p className="text-sm text-muted-foreground">
          Insumo é o item físico; receita é um preparo reutilizável; ficha
          técnica é a composição de uma unidade vendida. As receitas são
          virtuais: cadastrá-las não registra produção, compra ou estoque
          próprio. Combos usam as fichas de seus produtos componentes, sem uma
          segunda composição de estoque.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant={section === "library" ? "primary" : "secondary"}
            onClick={() => setSection("library")}
          >
            Biblioteca de receitas
          </Button>
          <Button
            variant={section === "sheets" ? "primary" : "secondary"}
            onClick={() => setSection("sheets")}
          >
            Fichas dos produtos
          </Button>
          {canManage && (
            <Button onClick={() => openPreparation(null)}>Nova receita</Button>
          )}
        </div>
        <label className="block text-sm">
          Buscar receitas ou produtos
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Ex.: Creme de Ninho"
          />
        </label>
        {section === "library" && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            Mostrar receitas arquivadas
          </label>
        )}
      </Card>
      {error && !mode && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {feedback && (
        <p role="status" className="text-sm">
          {feedback}
        </p>
      )}
      {loading ? (
        <p>Carregando composições...</p>
      ) : section === "library" ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {!filteredLibrary.length && (
            <p>Nenhuma receita encontrada. Comece pelo seu primeiro preparo.</p>
          )}
          {filteredLibrary.map((p) => (
            <Card
              key={p.id}
              role="region"
              aria-label={"Receita " + p.name}
              className="space-y-3 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{p.name}</h3>
                {canManage && <PreparationStockMode tenantId={tenantId} storeId={storeId} preparationId={p.id} onSaved={async () => { await load(); await onSaved(); }} />}
                <Badge variant="outline">
                  {p.active ? "Ativa" : "Arquivada"}
                </Badge>
              </div>
              <p className="text-sm text-muted-foreground">
                {p.description} · Rendimento:{" "}
                {p.yieldQuantity.toLocaleString("pt-BR")}{" "}
                {p.yieldUnit === "unit" ? "unidades" : p.yieldUnit}
              </p>
              <p className="text-sm">
                {p.cost.totalCostCents === null
                  ? `Custo incompleto · parcela conhecida ${money(p.cost.knownCostCents)}`
                  : `Custo estimado nesta loja: ${money(p.cost.totalCostCents)}`}
              </p>
              <details className="text-sm">
                <summary className="cursor-pointer">
                  Onde esta receita é usada? ({p.usedBy.length})
                </summary>
                <ul className="mt-2 list-disc pl-5">
                  {p.usedBy.map((u, i) => (
                    <li key={u.id + i}>
                      {u.kind === "recipe" ? "Receita" : "Produto/adicional"}:{" "}
                      {u.name}
                    </li>
                  ))}
                  {!p.usedBy.length && (
                    <li>Ainda não vinculada a outra composição.</li>
                  )}
                </ul>
              </details>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => openPreparation(p)}>
                  {canManage ? "Consultar / editar" : "Consultar"}
                </Button>
                {canManage && (
                  <>
                    <Button
                      variant="secondary"
                      onClick={() => openPreparation(p, true)}
                    >
                      Duplicar receita
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void archive(p)}
                    >
                      {p.active ? "Arquivar receita" : "Reativar receita"}
                    </Button>
                  </>
                )}
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredTargets.slice(0, 100).map((t) => (
            <Card
              key={t.targetType + t.targetId}
              role="region"
              aria-label={"Ficha " + t.label}
              className="flex flex-wrap items-center justify-between gap-3 p-4"
            >
              <div>
                <h3 className="font-medium">{t.label}</h3>
                <p className="text-xs text-muted-foreground">
                  {t.recipe
                    ? `${sheetItems.filter((i) => i.sheetId === t.recipe?.id).length} componente(s). Consulte custos e pendências na composição.`
                    : "Pendente: ainda não possui ficha técnica."}
                  {t.priceFromComposition
                    ? " Pizza: tamanho, sabores e frações continuam no fluxo existente."
                    : ""}
                </p>
                {t.recipe?.totalCostCents != null && (
                  <p className="mt-1 text-sm">
                    {t.recipe.hasUnknownCost
                      ? "Custo incompleto; parcela conhecida: "
                      : "Custo direto estimado: "}
                    {money(t.recipe.totalCostCents)}
                  </p>
                )}
                {!t.priceFromComposition && t.salePriceCents != null && (
                  <p className="text-xs text-muted-foreground">
                    Preço de venda: {money(t.salePriceCents)}
                    {t.marginCents != null
                      ? ` · Margem direta estimada: ${money(t.marginCents)} (não representa lucro líquido)`
                      : ""}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => openSheet(t)}>
                  {canManage ? "Configurar ficha" : "Consultar ficha"}
                </Button>
                {canManage && t.recipe && (
                  <Button
                    variant="secondary"
                    onClick={() => openSheet(t, true)}
                  >
                    Duplicar ficha
                  </Button>
                )}
              </div>
            </Card>
          ))}
          {filteredTargets.length > 100 && (
            <p>Refine a busca para localizar outros produtos.</p>
          )}
        </div>
      )}
      {mode && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="advanced-recipe-title"
            onKeyDown={(e) => {
              if (e.key === "Escape" && !busy) setMode(null);
              if (e.key === "Tab") {
                const fields = Array.from(
                  dialogRef.current?.querySelectorAll<HTMLElement>(
                    "button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary",
                  ) ?? [],
                );
                const first = fields[0],
                  last = fields[fields.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                  e.preventDefault();
                  last?.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                  e.preventDefault();
                  first?.focus();
                }
              }
            }}
            className="max-h-[94dvh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-border bg-card p-4 text-card-foreground sm:rounded-2xl sm:p-6"
          >
            <h2 id="advanced-recipe-title" className="text-lg font-semibold">
              {mode === "preparation"
                ? existing
                  ? "Receita — " + existing.name
                  : "Nova receita"
                : "Ficha técnica — " + (target?.label ?? "")}
            </h2>
            <div className="mt-2 text-xs text-muted-foreground">Sobre custos e histórico <ContextHelp label="Receitas e fichas técnicas">
              Custos exclusivos da loja selecionada. Custos desconhecidos não
              são zero. Salvar altera somente os próximos consumos, sem
              recalcular pedidos anteriores.
            </ContextHelp></div>
            <form onSubmit={(e) => void save(e)} className="mt-4 space-y-4">
              {mode === "preparation" ? (
                <>
                  <label className="block text-sm">
                    Nome da receita
                    <Input
                      required
                      value={name}
                      maxLength={120}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Ex.: Creme de Ninho"
                    />
                  </label>
                  <label className="block text-sm">
                    Descrição
                    <Input
                      value={description}
                      maxLength={500}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </label>
                  <label className="block text-sm">
                    Categoria
                    <Input
                      value={category}
                      maxLength={80}
                      onChange={(e) => setCategory(e.target.value)}
                      placeholder="Ex.: Cremes e recheios"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="text-sm">
                      Rendimento final
                      <Input
                        required
                        inputMode="decimal"
                        value={yieldQty}
                        onChange={(e) => setYieldQty(e.target.value)}
                      />
                    </label>
                    <label className="text-sm">
                      Unidade de rendimento
                      <select
                        className="mt-1 w-full rounded-lg border border-border bg-card p-2"
                        value={yieldUnit}
                        onChange={(e) =>
                          setYieldUnit(e.target.value as InventoryUnit)
                        }
                      >
                        {units.map((u) => (
                          <option key={u} value={u}>
                            {u === "unit" ? "Unidades" : u}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Informe o que sobra pronto após o preparo, não a soma dos
                    ingredientes. Ex.: 1.100 g de ingredientes podem render
                    1.000 g de creme. Massa e volume não são convertidos entre
                    si.
                  </p>
                </>
              ) : copying ? (
                <label className="block text-sm">
                  Destino da cópia
                  <select
                    required
                    className="mt-1 w-full rounded-lg border border-border bg-card p-2"
                    defaultValue=""
                    onChange={(e) => {
                      const next = targets.find(
                        (t) => t.targetId === e.target.value,
                      );
                      if (next) {
                        setTarget(next);
                        setCopying(false);
                      }
                    }}
                  >
                    <option value="">Selecione uma variação compatível</option>
                    {targets
                      .filter(
                        (t) =>
                          t.productKind !== "combo" &&
                          t.targetType === target?.targetType &&
                          Boolean(t.priceFromComposition) ===
                            Boolean(target?.priceFromComposition) &&
                          t.targetId !== target?.targetId,
                      )
                      .map((t) => (
                        <option key={t.targetId} value={t.targetId}>
                          {t.label}
                        </option>
                      ))}
                  </select>
                </label>
              ) : null}
              <label className="block text-sm">
                Buscar componentes
                <Input
                  value={componentSearch}
                  onChange={(e) => setComponentSearch(e.target.value)}
                  placeholder="Insumo, embalagem ou receita"
                />
              </label>
              <div className="space-y-3">
                {items.map((item, index) => (
                  <div
                    key={index}
                    className="space-y-2 rounded-lg border border-border p-3"
                  >
                    <label className="block text-xs">
                      Componente {index + 1}
                      <select
                        required
                        className="mt-1 w-full rounded-lg border border-border bg-card p-2 text-sm"
                        value={item.reference}
                        aria-label={`Componente ${index + 1}`}
                        onChange={(e) => {
                          const ref = options.find(
                            (o) => o.reference === e.target.value,
                          );
                          setItems((prev) =>
                            prev.map((v, i) =>
                              i === index
                                ? {
                                    ...v,
                                    reference: e.target.value,
                                    unit: ref?.unit ?? "g",
                                  }
                                : v,
                            ),
                          );
                        }}
                      >
                        <option value="">Selecione um insumo ou receita</option>
                        {options
                          .filter(
                            (o) =>
                              o.reference === item.reference ||
                              (o.active &&
                                o.reference !== "r:" + existing?.id &&
                                o.name
                                  .toLowerCase()
                                  .includes(componentSearch.toLowerCase())),
                          )
                          .map((o) => (
                            <option key={o.reference} value={o.reference}>
                              {o.name}
                              {o.active ? "" : " (arquivado)"}
                            </option>
                          ))}
                      </select>
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-xs">
                        Quantidade
                        <Input
                          required
                          inputMode="decimal"
                          value={item.quantity}
                          onChange={(e) =>
                            setItems((prev) =>
                              prev.map((v, i) =>
                                i === index
                                  ? { ...v, quantity: e.target.value }
                                  : v,
                              ),
                            )
                          }
                        />
                      </label>
                      <label className="text-xs">
                        Unidade
                        <select
                          className="mt-1 w-full rounded-lg border border-border bg-card p-2"
                          value={item.unit}
                          aria-label="Unidade"
                          onChange={(e) =>
                            setItems((prev) =>
                              prev.map((v, i) =>
                                i === index
                                  ? {
                                      ...v,
                                      unit: e.target.value as InventoryUnit,
                                    }
                                  : v,
                              ),
                            )
                          }
                        >
                          {units
                            .filter((u) => {
                              const ref = options.find(
                                (o) => o.reference === item.reference,
                              );
                              return (
                                !ref ||
                                u === ref.unit ||
                                (["g", "kg"].includes(u) &&
                                  ["g", "kg"].includes(ref.unit)) ||
                                (["ml", "l"].includes(u) &&
                                  ["ml", "l"].includes(ref.unit))
                              );
                            })
                            .map((u) => (
                              <option key={u} value={u}>
                                {u === "unit" ? "Unidades" : u}
                              </option>
                            ))}
                        </select>
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-muted-foreground">
                        {quote?.components[index]
                          ? quote.components[index]!.incomplete
                            ? `Custo incompleto; conhecido ${money(quote.components[index]!.knownCostCents)}`
                            : `Custo: ${money(quote.components[index]!.knownCostCents)}`
                          : "Informe quantidade e unidade para calcular."}
                      </p>
                      {canManage && (
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() =>
                            setItems((prev) =>
                              prev.filter((_, i) => i !== index),
                            )
                          }
                        >
                          Remover componente {index + 1}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {canManage && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={items.length >= 60}
                  onClick={() =>
                    setItems((prev) => [
                      ...prev,
                      { reference: "", quantity: "1", unit: "g" },
                    ])
                  }
                >
                  Adicionar componente
                </Button>
              )}
              <div
                aria-live="polite"
                className="space-y-2 rounded-lg border border-border p-3"
              >
                <p className="font-medium">Custo estimado na loja</p>
                {quote ? (
                  <>
                    <p>
                      {quote.totalCostCents === null
                        ? `Incompleto — parcela conhecida: ${money(quote.knownCostCents)}`
                        : money(quote.totalCostCents)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Cobertura:{" "}
                      {quote.coverage === "complete"
                        ? "conhecida"
                        : quote.coverage === "partial"
                          ? "parcial"
                          : "desconhecida"}
                      .{" "}
                      {quote.totalCostCents === null
                        ? "O valor integral não está apurado. Valorize os insumos para completar o custo."
                        : ""}
                    </p>
                    {mode === "preparation" && number(yieldQty) > 0 && (
                      <>
                        <p className="text-xs">
                          Parcela conhecida por{" "}
                          {yieldUnit === "unit" ? "unidade" : yieldUnit}: R${" "}
                          {(
                            Number(quote.knownCostCents) /
                            100 /
                            number(yieldQty)
                          ).toLocaleString("pt-BR", {
                            maximumFractionDigits: 6,
                          })}
                        </p>
                        <label className="block text-xs">
                          Simular quantidade utilizada ({yieldUnit})
                          <Input
                            inputMode="decimal"
                            value={useQty}
                            onChange={(e) => setUseQty(e.target.value)}
                          />
                        </label>
                        {number(useQty) >= 0 && (
                          <p className="text-xs">
                            Custo proporcional{" "}
                            {quote.totalCostCents === null ? "conhecido " : ""}:{" "}
                            {money(
                              (Number(quote.knownCostCents) * number(useQty)) /
                                number(yieldQty),
                            )}
                          </p>
                        )}
                      </>
                    )}
                  </>
                ) : (
                  <p className="text-sm">
                    {quoteError ||
                      "Preencha a composição para calcular. Valores anteriores não são reutilizados."}
                  </p>
                )}
              </div>
              <details className="text-sm">
                <summary className="cursor-pointer">
                  {mode === "preparation"
                    ? "Modo de preparo (opcional)"
                    : "Observações da ficha"}
                </summary>
                <label className="mt-2 block">
                  {mode === "preparation" ? "Modo de preparo" : "Observações"}
                  <textarea
                    className="mt-1 min-h-24 w-full rounded-lg border border-border bg-background p-2"
                    value={mode === "preparation" ? instructions : notes}
                    maxLength={mode === "preparation" ? 4000 : 300}
                    onChange={(e) =>
                      mode === "preparation"
                        ? setInstructions(e.target.value)
                        : setNotes(e.target.value)
                    }
                  />
                </label>
              </details>
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {mode === "sheet"
                  ? "Ao confirmar, a ficha do destino será substituída por esta composição. A composição dos combos continua resolvida pelo catálogo, sem duplicar insumos."
                  : "Ao confirmar, as fichas e receitas dependentes passarão a usar a nova composição. Arquivar preserva referências existentes."}
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                {canManage &&
                  mode === "sheet" &&
                  target?.recipe &&
                  !copying && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void removeSheet()}
                    >
                      Excluir ficha
                    </Button>
                  )}
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setMode(null)}
                >
                  Fechar
                </Button>
                {canManage && (
                  <Button type="submit" disabled={busy || !quote || copying}>
                    {busy
                      ? "Salvando..."
                      : mode === "preparation"
                        ? "Salvar receita"
                        : "Salvar ficha técnica"}
                  </Button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

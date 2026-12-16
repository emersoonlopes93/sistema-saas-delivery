import type {
  CategoryDefaultProductKind,
  ConversionActionMode,
  ConversionPlacement,
  ConversionRuleKind,
  ModifierGroupOverviewItem,
  UnifiedCatalogItem,
} from "@saas/contracts";

export type UnifiedSortMode =
  | "position"
  | "name_asc"
  | "name_desc"
  | "price_asc"
  | "price_desc";

export interface UnifiedFilterState {
  search: string;
  categoryId: string;
  productKind: "all" | "simple" | "pizza" | "combo";
  status: "" | "active" | "paused" | "draft" | "archived";
  availability: "" | "available" | "unavailable" | "unsellable";
  limit: number;
  offset: number;
}

export function resolveCatalogItemRoute(
  item: Pick<UnifiedCatalogItem, "id" | "product_kind">,
): string {
  if (item.product_kind === "combo") {
    return `/catalog/combos/${item.id}`;
  }
  if (item.product_kind === "pizza") {
    return `/catalog/pizzas/${item.id}`;
  }
  return `/catalog/products/${item.id}`;
}

export function defaultUnifiedFilters(): UnifiedFilterState {
  return {
    search: "",
    categoryId: "",
    productKind: "all",
    status: "",
    availability: "",
    limit: 25,
    offset: 0,
  };
}

export function buildUnifiedCatalogPath(f: UnifiedFilterState): string {
  const params = new URLSearchParams();
  params.set("limit", String(Math.max(1, Math.min(100, f.limit))));
  params.set("offset", String(Math.max(0, f.offset)));
  if (f.search.trim()) params.set("search", f.search.trim().slice(0, 100));
  if (f.categoryId) params.set("categoryId", f.categoryId);
  if (f.productKind && f.productKind !== "all") {
    params.set("productKind", f.productKind);
  }
  if (f.status) params.set("status", f.status);
  if (f.availability) params.set("availability", f.availability);
  return `/catalog/unified?${params.toString()}`;
}

export function sortUnifiedItems(
  items: readonly UnifiedCatalogItem[],
  mode: UnifiedSortMode,
): UnifiedCatalogItem[] {
  const copy = [...items];
  switch (mode) {
    case "name_asc":
      return copy.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    case "name_desc":
      return copy.sort((a, b) => b.name.localeCompare(a.name, "pt-BR"));
    case "price_asc":
      return copy.sort(
        (a, b) =>
          (a.min_price_cents ?? Number.MAX_SAFE_INTEGER) -
          (b.min_price_cents ?? Number.MAX_SAFE_INTEGER),
      );
    case "price_desc":
      return copy.sort(
        (a, b) => (b.min_price_cents ?? -1) - (a.min_price_cents ?? -1),
      );
    case "position":
    default:
      return copy.sort(
        (a, b) =>
          a.category_position - b.category_position ||
          a.position - b.position ||
          a.name.localeCompare(b.name, "pt-BR"),
      );
  }
}

export function formatCatalogPriceRange(
  item: Pick<UnifiedCatalogItem, "min_price_cents" | "max_price_cents" | "price_from">,
  formatCents: (cents: number) => string,
): string {
  if (
    typeof item.min_price_cents !== "number" ||
    !Number.isFinite(item.min_price_cents)
  ) {
    return "Sem preço";
  }
  if (
    typeof item.max_price_cents === "number" &&
    Number.isFinite(item.max_price_cents) &&
    item.max_price_cents > item.min_price_cents
  ) {
    return `${formatCents(item.min_price_cents)} – ${formatCents(item.max_price_cents)}`;
  }
  if (item.price_from) {
    return `A partir de ${formatCents(item.min_price_cents)}`;
  }
  return formatCents(item.min_price_cents);
}

export function commercialStatusLabel(
  status: UnifiedCatalogItem["commercial_status"] | "inactive",
): string {
  switch (status) {
    case "active":
      return "Publicado";
    case "draft":
      return "Rascunho";
    case "paused":
    case "inactive":
      return "Pausado";
    case "archived":
      return "Arquivado";
  }
}

export function commercialStatusBadgeClass(
  status: UnifiedCatalogItem["commercial_status"] | "inactive",
): string {
  switch (status) {
    case "active":
      return "badge ok";
    case "draft":
    case "paused":
    case "inactive":
      return "badge warn";
    case "archived":
      return "badge off";
  }
}

export function productKindLabel(kind: UnifiedCatalogItem["product_kind"]): string {
  switch (kind) {
    case "simple":
      return "Simples";
    case "pizza":
      return "Pizza";
    case "combo":
      return "Combo";
  }
}

export function slugifyCategoryName(raw: string): string {
  const normalized = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  return normalized || "categoria";
}

export interface CategoryFormState {
  name: string;
  slug: string;
  description: string;
  position: number;
  active: boolean;
  default_product_kind: CategoryDefaultProductKind;
  expectedUpdatedAt?: string;
}

export function buildCategoryPayload(form: CategoryFormState): {
  ok: true;
  data: {
    name: string;
    slug: string;
    description: string | null;
    position: number;
    active: boolean;
    default_product_kind: CategoryDefaultProductKind;
    expectedUpdatedAt?: string;
  };
} | { ok: false; error: string } {
  const name = form.name.trim();
  if (name.length < 2 || name.length > 120) {
    return { ok: false, error: "Nome da categoria deve ter entre 2 e 120 caracteres." };
  }
  const slug = form.slug.trim() || slugifyCategoryName(name);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 120) {
    return { ok: false, error: "Slug inválido. Use apenas letras minúsculas, números e hífens." };
  }
  const position = Math.max(0, Math.min(1_000_000, Math.trunc(form.position || 0)));
  return {
    ok: true,
    data: {
      name,
      slug,
      description: form.description.trim() ? form.description.trim().slice(0, 1000) : null,
      position,
      active: Boolean(form.active),
      default_product_kind: form.default_product_kind,
      ...(form.expectedUpdatedAt ? { expectedUpdatedAt: form.expectedUpdatedAt } : {}),
    },
  };
}

export interface ProductFormState {
  name: string;
  category_id: string;
  description: string;
  internal_code: string;
  status: "draft" | "active" | "inactive" | "archived";
  position: number;
  expectedUpdatedAt?: string;
}

export function buildCreateProductPayload(form: ProductFormState) {
  const name = form.name.trim();
  if (name.length < 2 || name.length > 120) {
    return { ok: false as const, error: "Nome do produto deve ter entre 2 e 120 caracteres." };
  }
  if (!form.category_id) {
    return { ok: false as const, error: "Selecione uma categoria." };
  }
  return {
    ok: true as const,
    data: {
      name,
      category_id: form.category_id,
      description: form.description.trim() ? form.description.trim().slice(0, 4000) : null,
      internal_code: form.internal_code.trim() ? form.internal_code.trim().slice(0, 100) : null,
      status: "draft" as const,
      position: Math.max(0, Math.min(1_000_000, Math.trunc(form.position || 0))),
    },
  };
}

export function buildUpdateProductPayload(form: ProductFormState) {
  const name = form.name.trim();
  if (name.length < 2 || name.length > 120) {
    return { ok: false as const, error: "Nome do produto deve ter entre 2 e 120 caracteres." };
  }
  if (!form.category_id) {
    return { ok: false as const, error: "Selecione uma categoria." };
  }
  return {
    ok: true as const,
    data: {
      name,
      category_id: form.category_id,
      description: form.description.trim() ? form.description.trim().slice(0, 4000) : null,
      internal_code: form.internal_code.trim() ? form.internal_code.trim().slice(0, 100) : null,
      status: form.status,
      position: Math.max(0, Math.min(1_000_000, Math.trunc(form.position || 0))),
      ...(form.expectedUpdatedAt ? { expectedUpdatedAt: form.expectedUpdatedAt } : {}),
    },
  };
}

export function buildSalesModePayload(input: {
  mode: "single" | "options";
  priceCents: number | null;
  expectedUpdatedAt?: string;
  expectedVariantUpdatedAt?: string | null;
}) {
  if (!input.expectedUpdatedAt) {
    return { ok: false as const, error: "Atualize o produto antes de alterar o modo de venda." };
  }
  if (input.mode === "single" && (input.priceCents === null || input.priceCents < 0)) {
    return { ok: false as const, error: "Informe o preço único em centavos." };
  }
  return {
    ok: true as const,
    data: {
      mode: input.mode,
      priceCents: input.mode === "single" ? Math.trunc(input.priceCents ?? 0) : null,
      expectedUpdatedAt: input.expectedUpdatedAt,
      expectedVariantUpdatedAt: input.expectedVariantUpdatedAt ?? null,
    },
  };
}

export interface VariantFormState {
  name: string;
  sku: string;
  price_cents: number;
  active: boolean;
  position: number;
  expectedUpdatedAt?: string;
}

export function buildVariantPayload(form: VariantFormState, isCreate: boolean) {
  const name = form.name.trim();
  if (name.length < 2 || name.length > 120) {
    return { ok: false as const, error: "Nome da variação deve ter entre 2 e 120 caracteres." };
  }
  if (!Number.isInteger(form.price_cents) || form.price_cents < 0 || form.price_cents > 100_000_000) {
    return { ok: false as const, error: "Preço inválido." };
  }
  return {
    ok: true as const,
    data: {
      name,
      sku: form.sku.trim() ? form.sku.trim().slice(0, 100) : null,
      price_cents: form.price_cents,
      active: Boolean(form.active),
      position: Math.max(0, Math.min(1_000_000, Math.trunc(form.position || 0))),
      ...(!isCreate && form.expectedUpdatedAt ? { expectedUpdatedAt: form.expectedUpdatedAt } : {}),
    },
  };
}

export function buildAvailabilityPayload(
  available: boolean,
  priceOverrideCents: number | null,
) {
  if (
    priceOverrideCents !== null &&
    (!Number.isInteger(priceOverrideCents) ||
      priceOverrideCents < 0 ||
      priceOverrideCents > 100_000_000)
  ) {
    return { ok: false as const, error: "Preço da unidade inválido." };
  }
  return {
    ok: true as const,
    data: {
      available: Boolean(available),
      price_override_cents: priceOverrideCents,
    },
  };
}

export interface ModifierGroupFormState {
  name: string;
  description: string;
  min_quantity: number;
  max_quantity: number;
  free_quantity: number;
  max_per_option: number;
  position: number;
  active: boolean;
  expectedUpdatedAt?: string;
}

export function buildModifierGroupPayload(form: ModifierGroupFormState) {
  const name = form.name.trim();
  if (name.length < 2 || name.length > 120) {
    return { ok: false as const, error: "Nome do grupo deve ter entre 2 e 120 caracteres." };
  }
  const min = Math.trunc(form.min_quantity);
  const max = Math.trunc(form.max_quantity);
  const free = Math.trunc(form.free_quantity);
  const maxPer = Math.trunc(form.max_per_option);
  if (min < 0 || max < 1 || max > 100 || free < 0 || maxPer < 1) {
    return { ok: false as const, error: "Quantidades do grupo fora do intervalo permitido." };
  }
  if (min > max || free > max || maxPer > max) {
    return {
      ok: false as const,
      error: "Limites inconsistentes: mínimo, grátis e máximo por opção não podem exceder o máximo do grupo.",
    };
  }
  return {
    ok: true as const,
    data: {
      name,
      description: form.description.trim() ? form.description.trim().slice(0, 1000) : null,
      min_quantity: min,
      max_quantity: max,
      free_quantity: free,
      max_per_option: maxPer,
      position: Math.max(0, Math.min(1_000_000, Math.trunc(form.position || 0))),
      active: Boolean(form.active),
      ...(form.expectedUpdatedAt ? { expectedUpdatedAt: form.expectedUpdatedAt } : {}),
    },
  };
}

export interface ModifierOptionFormState {
  name: string;
  description: string;
  price_cents: number;
  max_quantity: number | null;
  position: number;
  active: boolean;
  expectedUpdatedAt?: string;
}

export function buildModifierOptionPayload(form: ModifierOptionFormState) {
  const name = form.name.trim();
  if (name.length < 2 || name.length > 120) {
    return { ok: false as const, error: "Nome da opção deve ter entre 2 e 120 caracteres." };
  }
  if (!Number.isInteger(form.price_cents) || form.price_cents < 0 || form.price_cents > 100_000_000) {
    return { ok: false as const, error: "Preço da opção inválido." };
  }
  if (
    form.max_quantity !== null &&
    (!Number.isInteger(form.max_quantity) || form.max_quantity < 1 || form.max_quantity > 100)
  ) {
    return { ok: false as const, error: "Quantidade máxima por opção deve ser entre 1 e 100." };
  }
  return {
    ok: true as const,
    data: {
      name,
      description: form.description.trim() ? form.description.trim().slice(0, 1000) : null,
      price_cents: form.price_cents,
      max_quantity: form.max_quantity,
      position: Math.max(0, Math.min(1_000_000, Math.trunc(form.position || 0))),
      active: Boolean(form.active),
      ...(form.expectedUpdatedAt ? { expectedUpdatedAt: form.expectedUpdatedAt } : {}),
    },
  };
}

export function sharedGroupWarning(
  group: Pick<ModifierGroupOverviewItem, "is_shared" | "linked_products_count" | "linked_product_names">,
): string | null {
  if (!group.is_shared && group.linked_products_count <= 1) return null;
  const count = group.linked_products_count;
  const sample = group.linked_product_names.slice(0, 3).join(", ");
  const extra = group.linked_product_names.length > 3
    ? ` e mais ${group.linked_product_names.length - 3}`
    : "";
  return `Grupo compartilhado: alterações aqui afetam ${count} produto(s)${sample ? ` (${sample}${extra})` : ""}.`;
}

export function buildLabelPayload(form: {
  name: string;
  tone: "neutral" | "highlight" | "success" | "warning" | "info";
  active: boolean;
}) {
  const name = form.name.trim();
  if (!name || name.length > 40) {
    return { ok: false as const, error: "Nome da etiqueta deve ter entre 1 e 40 caracteres." };
  }
  return {
    ok: true as const,
    data: {
      name,
      tone: form.tone,
      active: Boolean(form.active),
    },
  };
}

export interface ShowcaseFormState {
  name: string;
  kind:
    | "manual"
    | "featured"
    | "recommended"
    | "custom"
    | "best_sellers"
    | "new_arrivals"
    | "combos"
    | "offers";
  maxItems: number;
  sortMode: "manual" | "name" | "price_asc" | "price_desc";
  periodDays: number;
  minEvidence: number;
  labelId: string | null;
  position: number;
  productIds: string[];
  expectedRevision?: number;
}

export function buildShowcasePayload(form: ShowcaseFormState) {
  const name = form.name.trim();
  if (name.length < 2 || name.length > 80) {
    return { ok: false as const, error: "Nome da vitrine deve ter entre 2 e 80 caracteres." };
  }
  const uniqueIds = Array.from(new Set(form.productIds));
  if (uniqueIds.length !== form.productIds.length) {
    return { ok: false as const, error: "Há produtos duplicados na vitrine." };
  }
  const maxItems = Math.max(1, Math.min(50, Math.trunc(form.maxItems || 12)));
  if (
    ["manual", "featured", "recommended", "custom"].includes(form.kind) &&
    uniqueIds.length > maxItems
  ) {
    return { ok: false as const, error: "Mais produtos selecionados que o máximo da vitrine." };
  }
  return {
    ok: true as const,
    data: {
      name,
      kind: form.kind,
      maxItems,
      sortMode: form.sortMode,
      periodDays: Math.max(1, Math.min(365, Math.trunc(form.periodDays || 30))),
      minEvidence: Math.max(1, Math.min(1000, Math.trunc(form.minEvidence || 5))),
      labelId: form.labelId || null,
      position: Math.max(0, Math.min(10000, Math.trunc(form.position || 0))),
      productIds: uniqueIds,
      ...(form.expectedRevision ? { expectedRevision: form.expectedRevision } : {}),
    },
  };
}

export interface ConversionRuleFormState {
  name: string;
  description: string;
  kind: ConversionRuleKind;
  placement: ConversionPlacement;
  priority: number;
  triggerProductId: string | null;
  triggerCategoryId: string | null;
  triggerMinCartCents: number | null;
  triggerMaxCartCents: number | null;
  targetProductId: string;
  actionMode: ConversionActionMode;
  preserveModifiers: boolean;
  headline: string;
  expectedRevision?: number;
}

export function buildConversionRulePayload(
  form: ConversionRuleFormState,
  isUpdate: boolean,
) {
  const name = form.name.trim();
  if (name.length < 2 || name.length > 140) {
    return { ok: false as const, error: "Nome da regra deve ter entre 2 e 140 caracteres." };
  }
  if (!form.targetProductId) {
    return { ok: false as const, error: "Selecione o produto ofertado." };
  }
  if (form.kind === "cross_sell" && form.actionMode !== "add") {
    return { ok: false as const, error: "Regras de cross-sell só suportam adição ao carrinho." };
  }
  if (
    form.triggerMinCartCents !== null &&
    form.triggerMaxCartCents !== null &&
    form.triggerMaxCartCents < form.triggerMinCartCents
  ) {
    return { ok: false as const, error: "Valor máximo do carrinho deve ser maior ou igual ao mínimo." };
  }
  if (
    form.actionMode === "replace" &&
    form.triggerProductId &&
    form.triggerProductId === form.targetProductId
  ) {
    return { ok: false as const, error: "Substituição de upsell exige outro produto." };
  }
  if (isUpdate && !form.expectedRevision) {
    return { ok: false as const, error: "Revisão da regra ausente. Recarregue antes de salvar." };
  }
  return {
    ok: true as const,
    data: {
      name,
      description: form.description.trim() ? form.description.trim().slice(0, 500) : null,
      kind: form.kind,
      placement: form.placement,
      priority: Math.max(0, Math.min(10000, Math.trunc(form.priority || 100))),
      triggerProductId: form.triggerProductId || null,
      triggerVariantId: null,
      triggerCategoryId: form.triggerCategoryId || null,
      triggerCartProductIds: [] as string[],
      triggerMinCartCents: form.triggerMinCartCents,
      triggerMaxCartCents: form.triggerMaxCartCents,
      targetProductId: form.targetProductId,
      targetVariantId: null,
      actionMode: form.actionMode,
      preserveModifiers: Boolean(form.preserveModifiers),
      headline: form.headline.trim() ? form.headline.trim().slice(0, 120) : null,
      ...(isUpdate && form.expectedRevision ? { expectedRevision: form.expectedRevision } : {}),
    },
  };
}

export function buildStorefrontMenuUrl(
  slug: string,
  baseUrl?: string,
): string {
  const cleanSlug = slug.trim().replace(/^\/+|\/+$/g, "");
  const cleanBase = (baseUrl || "https://menu.pedehub.com.br").replace(/\/+$/g, "");
  return cleanSlug ? `${cleanBase}/${cleanSlug}` : cleanBase;
}

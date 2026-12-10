export type PizzaStatus = "draft" | "published" | "paused" | "archived";
export type PizzaPricingPolicy = "highest" | "proportional";
export type PizzaPartCount = 1 | 2 | 3 | 4;
export type PizzaEditorTab = "info" | "sizes" | "complements" | "store";

export interface PizzaSizeFlavorDraft {
  flavorId: string;
  priceCents: number;
  recipeVariantId: string | null;
}

export interface PizzaSizeDraft {
  id: string;
  variantId: string;
  name: string;
  description: string | null;
  diameterCm: number | null;
  slices: number | null;
  divisions: PizzaPartCount[];
  flavors: PizzaSizeFlavorDraft[];
  modifierProductId: string | null;
  modifierGroupIds: string[];
}

export interface PizzaStoreConfigDraft {
  expectedRevision: number;
  available: boolean;
  pricingPolicy: PizzaPricingPolicy;
  unavailableSizeIds: string[];
  unavailableFlavorIds: string[];
  prices: Array<{ sizeId: string; flavorId: string; priceCents: number }>;
}

export interface PizzaFlavorItem {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  position?: number;
  updated_at?: string;
  linked_pizzas_count?: number;
  linked_pizza_names?: string[];
}

export interface PizzaDetailResponse {
  product_id: string;
  revision: number;
  published_version: number;
  status: PizzaStatus;
  draft: {
    sizes?: PizzaSizeDraft[];
    name?: string;
    description?: string | null;
    categoryId?: string;
  };
  published_snapshot: {
    sizes?: PizzaSizeDraft[];
  } | null;
  product: {
    id?: string;
    name: string;
    description: string | null;
    category_id: string;
    image_path?: string | null;
  };
  store: {
    revision: number;
    available: boolean;
    pricing_policy: PizzaPricingPolicy;
    config: Partial<PizzaStoreConfigDraft>;
  } | null;
  imageUrl?: string | null;
  image_url?: string | null;
}

export interface PizzaListItem {
  product_id: string;
  revision: number;
  published_version: number;
  status: PizzaStatus;
  product?: {
    id: string;
    name: string;
    description: string | null;
    category_id: string;
    image_path?: string | null;
  };
  store: {
    available: boolean;
    pricing_policy: PizzaPricingPolicy;
  } | null;
}

export const PIZZA_SIZE_PRESETS: ReadonlyArray<{
  name: string;
  diameterCm: number;
  slices: number;
  divisions: PizzaPartCount[];
}> = [
  { name: "Broto", diameterCm: 25, slices: 4, divisions: [1, 2] },
  { name: "Média", diameterCm: 30, slices: 6, divisions: [1, 2] },
  { name: "Grande", diameterCm: 35, slices: 8, divisions: [1, 2, 3, 4] },
  { name: "Família", diameterCm: 45, slices: 12, divisions: [1, 2, 3, 4] },
];

export function pizzaStatusLabel(status: PizzaStatus): {
  text: string;
  tone: "ok" | "warn" | "off";
} {
  switch (status) {
    case "published":
      return { text: "Publicada", tone: "ok" };
    case "draft":
      return { text: "Rascunho", tone: "warn" };
    case "paused":
      return { text: "Pausada", tone: "off" };
    case "archived":
      return { text: "Arquivada", tone: "off" };
  }
}

export function toStoreConfigDraft(
  row: PizzaDetailResponse | null,
  defaultAvailable = false,
): PizzaStoreConfigDraft {
  return {
    expectedRevision: row?.store?.revision ?? 0,
    available: row?.store?.available ?? defaultAvailable,
    pricingPolicy: row?.store?.pricing_policy ?? "highest",
    unavailableSizeIds: [...(row?.store?.config?.unavailableSizeIds ?? [])],
    unavailableFlavorIds: [...(row?.store?.config?.unavailableFlavorIds ?? [])],
    prices: [...(row?.store?.config?.prices ?? [])],
  };
}

export function validatePizzaDefinition(input: {
  name: string;
  categoryId: string;
  sizes: readonly PizzaSizeDraft[];
}): { ok: true } | { ok: false; message: string; jumpTab: PizzaEditorTab } {
  if (input.name.trim().length < 2) {
    return {
      ok: false,
      message: "Informe o nome da pizza (entre 2 e 120 caracteres).",
      jumpTab: "info",
    };
  }
  if (!input.categoryId) {
    return {
      ok: false,
      message: "Selecione uma categoria para a pizza.",
      jumpTab: "info",
    };
  }
  if (input.sizes.length < 1 || input.sizes.length > 20) {
    return {
      ok: false,
      message: "Cadastre ao menos 1 tamanho para a pizza.",
      jumpTab: "sizes",
    };
  }
  const seenIds = new Set<string>();
  const seenVariants = new Set<string>();
  for (let i = 0; i < input.sizes.length; i++) {
    const s = input.sizes[i]!;
    const num = i + 1;
    if (seenIds.has(s.id) || seenVariants.has(s.variantId)) {
      return {
        ok: false,
        message: "Há tamanhos ou variações duplicados.",
        jumpTab: "sizes",
      };
    }
    seenIds.add(s.id);
    seenVariants.add(s.variantId);

    if (!s.name.trim()) {
      return {
        ok: false,
        message: `Informe o nome do tamanho #${num}.`,
        jumpTab: "sizes",
      };
    }
    if (!s.divisions.length) {
      return {
        ok: false,
        message: `Selecione ao menos uma divisão comercial no tamanho "${s.name.trim()}".`,
        jumpTab: "sizes",
      };
    }
    if (!s.flavors.length) {
      return {
        ok: false,
        message: `Habilite ao menos 1 sabor no tamanho "${s.name.trim()}".`,
        jumpTab: "sizes",
      };
    }
    for (const f of s.flavors) {
      if (!Number.isInteger(f.priceCents) || f.priceCents < 0) {
        return {
          ok: false,
          message: `Informe um preço válido em centavos no tamanho "${s.name.trim()}".`,
          jumpTab: "sizes",
        };
      }
    }
    if (s.modifierProductId && s.modifierGroupIds.length > 0) {
      return {
        ok: false,
        message: `Tamanho "${s.name.trim()}": escolha grupos próprios ou reutilize de outro produto, nunca ambos.`,
        jumpTab: "complements",
      };
    }
  }
  return { ok: true };
}

export function buildPizzaDefinitionPayload(input: {
  expectedRevision: number;
  name: string;
  description: string | null;
  categoryId: string;
  sizes: readonly PizzaSizeDraft[];
}) {
  return {
    expectedRevision: input.expectedRevision,
    name: input.name.trim(),
    description: input.description?.trim() ? input.description.trim() : null,
    categoryId: input.categoryId,
    sizes: input.sizes.map((s) => ({
      id: s.id,
      variantId: s.variantId,
      name: s.name.trim(),
      description: s.description?.trim() ? s.description.trim() : null,
      diameterCm: s.diameterCm,
      slices: s.slices,
      divisions: [...new Set(s.divisions)].sort((a, b) => a - b),
      flavors: s.flavors.map((f) => ({
        flavorId: f.flavorId,
        priceCents: Math.max(0, Math.round(f.priceCents)),
        recipeVariantId: f.recipeVariantId ?? null,
      })),
      modifierProductId: s.modifierProductId ?? null,
      modifierGroupIds: s.modifierProductId ? [] : [...new Set(s.modifierGroupIds)],
    })),
  };
}

export function toggleSizeFlavor(
  size: PizzaSizeDraft,
  flavorId: string,
  defaultPriceCents = 0,
): PizzaSizeDraft {
  const exists = size.flavors.some((f) => f.flavorId === flavorId);
  if (exists) {
    return {
      ...size,
      flavors: size.flavors.filter((f) => f.flavorId !== flavorId),
    };
  }
  return {
    ...size,
    flavors: [
      ...size.flavors,
      { flavorId, priceCents: Math.max(0, Math.round(defaultPriceCents)), recipeVariantId: null },
    ],
  };
}

export function setSizeFlavorPrice(
  size: PizzaSizeDraft,
  flavorId: string,
  priceCents: number,
): PizzaSizeDraft {
  const safe = Math.max(0, Math.round(priceCents));
  const exists = size.flavors.some((f) => f.flavorId === flavorId);
  if (!exists) {
    return {
      ...size,
      flavors: [...size.flavors, { flavorId, priceCents: safe, recipeVariantId: null }],
    };
  }
  return {
    ...size,
    flavors: size.flavors.map((f) =>
      f.flavorId === flavorId ? { ...f, priceCents: safe } : f,
    ),
  };
}

export function setStoreOverridePrice(
  config: PizzaStoreConfigDraft,
  sizeId: string,
  flavorId: string,
  priceCents: number | null,
): PizzaStoreConfigDraft {
  const filtered = config.prices.filter(
    (p) => !(p.sizeId === sizeId && p.flavorId === flavorId),
  );
  if (priceCents == null) {
    return { ...config, prices: filtered };
  }
  return {
    ...config,
    prices: [
      ...filtered,
      { sizeId, flavorId, priceCents: Math.max(0, Math.round(priceCents)) },
    ],
  };
}

export function toggleListId(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

export function filterFlavors(
  flavors: readonly PizzaFlavorItem[],
  statusFilter: "all" | "active" | "paused",
  search: string,
): PizzaFlavorItem[] {
  const needle = search.trim().toLowerCase();
  return flavors.filter((f) => {
    if (statusFilter === "active" && !f.active) return false;
    if (statusFilter === "paused" && f.active) return false;
    if (needle) {
      const hay = `${f.name} ${f.description ?? ""} ${(f.linked_pizza_names ?? []).join(" ")}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function mapPizzaErrorJumpTab(message: string): PizzaEditorTab | null {
  if (/tamanho|sabor|fração|divis|preço/i.test(message)) return "sizes";
  if (/complemento|grupo/i.test(message)) return "complements";
  if (/nome|categoria/i.test(message)) return "info";
  return null;
}

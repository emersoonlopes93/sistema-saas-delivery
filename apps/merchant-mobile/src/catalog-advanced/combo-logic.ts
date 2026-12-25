export type ComboStatus = "draft" | "published" | "paused" | "archived";

export type ComboPricingMode =
  | "fixed"
  | "fixed_plus_surcharges"
  | "sum_discount_fixed"
  | "sum_discount_percent";

export interface ScheduleDraft {
  validFrom: string;
  validUntil: string;
  daysOfWeek: number[];
  timeStart: string;
  timeEnd: string;
}

export interface ApiSchedule {
  validFrom: string | null;
  validUntil: string | null;
  daysOfWeek: number[] | null;
  timeStart: string | null;
  timeEnd: string | null;
}

export interface ComboGroupItemDraft {
  key: string;
  componentProductId: string;
  componentVariantId: string;
  componentKind?: "simple" | "pizza";
  pizzaSizeId?: string | null;
  pizzaMaxParts?: 1 | 2 | 3 | 4 | null;
  pizzaAllowedFlavorIds?: string[] | null;
  quantity: number;
  surchargeCents: number;
  maxPicks: number | null;
  isDefault: boolean;
  modifiersIncluded: boolean;
}

export interface ComboGroupDraft {
  key: string;
  name: string;
  kind: "fixed" | "choice";
  minQuantity: number;
  maxQuantity: number;
  items: ComboGroupItemDraft[];
}

export interface ComboListItem {
  productId: string;
  name: string;
  categoryId: string | null;
  status: ComboStatus;
  pricingMode: ComboPricingMode;
  discountValue: number;
  draftRevision: number;
  publishedVersion: number;
  hasUnpublishedChanges: boolean;
  basePriceCents: number;
  store: { available: boolean; priceOverrideCents: number | null };
  sellableNow: boolean;
  minPriceCents: number | null;
  savingsCents: number;
  schedule: ApiSchedule;
  updatedAt: string;
}

export interface ComboDetailResponse {
  productId: string;
  name: string;
  description: string | null;
  categoryId: string;
  imagePath: string | null;
  comboVariantId?: string;
  status: ComboStatus;
  pricingMode: ComboPricingMode;
  discountValue: number;
  draftRevision: number;
  publishedVersion: number;
  hasUnpublishedChanges: boolean;
  basePriceCents: number;
  store: { available: boolean; priceOverrideCents: number | null };
  schedule: ApiSchedule;
  groups: Array<{
    id: string;
    name: string;
    kind: "fixed" | "choice";
    minQuantity: number;
    maxQuantity: number;
    items: Array<{
      id: string;
      componentProductId: string;
      componentVariantId: string;
      componentKind?: "simple" | "pizza";
      pizzaSizeId?: string | null;
      pizzaMaxParts?: 1 | 2 | 3 | 4 | null;
      pizzaAllowedFlavorIds?: string[] | null;
      componentName?: string;
      componentStatus?: string;
      variantName?: string;
      variantPriceCents?: number;
      quantity: number;
      surchargeCents: number;
      maxPicks: number | null;
      isDefault: boolean;
      modifiersIncluded: boolean;
    }>;
  }>;
}

export function comboStatusLabel(status: ComboStatus): {
  text: string;
  tone: "ok" | "warn" | "off";
} {
  switch (status) {
    case "published":
      return { text: "Publicado", tone: "ok" };
    case "draft":
      return { text: "Rascunho", tone: "warn" };
    case "paused":
      return { text: "Pausado", tone: "off" };
    case "archived":
      return { text: "Arquivado", tone: "off" };
  }
}

export function comboPricingModeLabel(mode: ComboPricingMode): string {
  switch (mode) {
    case "fixed":
      return "Preço fixo";
    case "fixed_plus_surcharges":
      return "Preço fixo + acréscimos";
    case "sum_discount_fixed":
      return "Soma dos itens − desconto fixo";
    case "sum_discount_percent":
      return "Soma dos itens − desconto %";
  }
}

export function filterCombos(
  items: readonly ComboListItem[],
  statusFilter: "all" | ComboStatus,
  search: string,
): ComboListItem[] {
  const needle = search.trim().toLowerCase();
  return items.filter((item) => {
    if (statusFilter !== "all" && item.status !== statusFilter) return false;
    if (needle && !item.name.toLowerCase().includes(needle)) return false;
    return true;
  });
}

export function toLocalDateTimeInput(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromApiSchedule(schedule?: Partial<ApiSchedule> | null): ScheduleDraft {
  return {
    validFrom: toLocalDateTimeInput(schedule?.validFrom),
    validUntil: toLocalDateTimeInput(schedule?.validUntil),
    daysOfWeek: Array.isArray(schedule?.daysOfWeek) ? [...schedule.daysOfWeek] : [],
    timeStart: schedule?.timeStart ? schedule.timeStart.slice(0, 5) : "",
    timeEnd: schedule?.timeEnd ? schedule.timeEnd.slice(0, 5) : "",
  };
}

export function toApiSchedule(draft: ScheduleDraft): {
  ok: true;
  value: ApiSchedule;
} | {
  ok: false;
  message: string;
} {
  const validFrom = draft.validFrom.trim()
    ? new Date(draft.validFrom).toISOString()
    : null;
  const validUntil = draft.validUntil.trim()
    ? new Date(draft.validUntil).toISOString()
    : null;
  const timeStart = draft.timeStart.trim() ? draft.timeStart.trim() : null;
  const timeEnd = draft.timeEnd.trim() ? draft.timeEnd.trim() : null;

  if ((timeStart === null) !== (timeEnd === null)) {
    return {
      ok: false,
      message: "Informe horário inicial e final juntos no agendamento.",
    };
  }
  if (timeStart && timeStart === timeEnd) {
    return {
      ok: false,
      message: "Horário inicial e final devem ser diferentes.",
    };
  }
  if (validFrom && validUntil && new Date(validUntil) <= new Date(validFrom)) {
    return {
      ok: false,
      message: "A data final de vigência deve ser posterior à data inicial.",
    };
  }
  const uniqueDays = [...new Set(draft.daysOfWeek)]
    .filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)
    .sort((a, b) => a - b);

  return {
    ok: true,
    value: {
      validFrom,
      validUntil,
      daysOfWeek: uniqueDays.length > 0 ? uniqueDays : null,
      timeStart,
      timeEnd,
    },
  };
}

export function validateComboDraft(input: {
  name: string;
  categoryId: string;
  pricingMode: ComboPricingMode;
  basePriceCents: number;
  discountValue: number;
  groups: readonly ComboGroupDraft[];
}): { ok: true } | { ok: false; message: string; tab: "general" | "groups" | "price" } {
  if (input.name.trim().length < 2 || !input.categoryId) {
    return {
      ok: false,
      message: "Informe nome (mínimo 2 caracteres) e categoria do combo.",
      tab: "general",
    };
  }
  if (!Number.isInteger(input.basePriceCents) || input.basePriceCents < 0) {
    return {
      ok: false,
      message: "Preço base inválido.",
      tab: "price",
    };
  }
  if (!Number.isInteger(input.discountValue) || input.discountValue < 0) {
    return {
      ok: false,
      message: "Valor de desconto inválido.",
      tab: "price",
    };
  }
  if (input.pricingMode === "sum_discount_percent" && input.discountValue > 100) {
    return {
      ok: false,
      message: "Desconto percentual deve ser de 0 a 100.",
      tab: "price",
    };
  }
  if (input.groups.length < 1 || input.groups.length > 20) {
    return {
      ok: false,
      message: "Cadastre entre 1 e 20 grupos de itens no combo.",
      tab: "groups",
    };
  }

  for (let i = 0; i < input.groups.length; i++) {
    const g = input.groups[i]!;
    if (!g.name.trim()) {
      return {
        ok: false,
        message: `Informe o nome do grupo #${i + 1}.`,
        tab: "groups",
      };
    }
    if (g.items.length < 1) {
      return {
        ok: false,
        message: `Adicione ao menos 1 item no grupo "${g.name.trim()}".`,
        tab: "groups",
      };
    }
    if (g.kind === "choice" && g.minQuantity > g.maxQuantity) {
      return {
        ok: false,
        message: `No grupo "${g.name.trim()}", o mínimo não pode exceder o máximo.`,
        tab: "groups",
      };
    }
    const seenVariants = new Set<string>();
    for (const item of g.items) {
      if (!item.componentProductId || !item.componentVariantId) {
        return {
          ok: false,
          message: `Selecione produto e variação em todos os itens de "${g.name.trim()}".`,
          tab: "groups",
        };
      }
      if (seenVariants.has(item.componentVariantId)) {
        return {
          ok: false,
          message: `Variante repetida no grupo "${g.name.trim()}".`,
          tab: "groups",
        };
      }
      seenVariants.add(item.componentVariantId);
    }
  }

  return { ok: true };
}

export function buildComboDefinitionPayload(input: {
  expectedRevision: number;
  pricingMode: ComboPricingMode;
  discountValue: number;
  groups: readonly ComboGroupDraft[];
}) {
  return {
    expectedRevision: Math.max(1, input.expectedRevision),
    pricingMode: input.pricingMode,
    discountValue: input.discountValue,
    groups: input.groups.map((g) => ({
      name: g.name.trim(),
      kind: g.kind,
      minQuantity: g.kind === "fixed" ? 0 : Number(g.minQuantity),
      maxQuantity: g.kind === "fixed" ? 1 : Number(g.maxQuantity),
      items: g.items.map((it) => ({
        componentProductId: it.componentProductId,
        componentVariantId: it.componentVariantId,
        ...(it.componentKind === "pizza"
          ? {
              componentKind: "pizza" as const,
              pizzaSizeId: it.pizzaSizeId ?? null,
              ...(it.pizzaMaxParts ? { pizzaMaxParts: it.pizzaMaxParts } : {}),
              ...(it.pizzaAllowedFlavorIds?.length
                ? { pizzaAllowedFlavorIds: it.pizzaAllowedFlavorIds }
                : {}),
            }
          : {}),
        quantity: g.kind === "choice" ? 1 : Math.max(1, Math.min(30, Number(it.quantity) || 1)),
        surchargeCents: input.pricingMode === "fixed" ? 0 : Math.max(0, Math.round(it.surchargeCents)),
        maxPicks: it.maxPicks != null && it.maxPicks >= 1 ? Math.min(30, Math.round(it.maxPicks)) : null,
        isDefault: Boolean(it.isDefault),
        modifiersIncluded: Boolean(it.modifiersIncluded),
      })),
    })),
  };
}

/**
 * Pure domain & form helpers for store settings in merchant-mobile.
 * Zero React/DOM/runtime dependencies so node:test runs directly.
 */

export const BR_UFS = [
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO",
  "MA", "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI",
  "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
] as const;

export const DAY_NAMES_PT = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
] as const;

export interface DraftSyncState<T> {
  draft: T;
  dirty: boolean;
  loadedVersion: string | number | null;
  staleInBackground: boolean;
}

/**
 * Preserves local edits during silent background revalidation.
 * Only replaces `draft` when the form is clean or uninitialized.
 */
export function mergeServerDraft<T>(
  current: DraftSyncState<T>,
  serverDraft: T,
  serverVersion: string | number | null,
): DraftSyncState<T> {
  if (!current.dirty || current.loadedVersion === null) {
    return {
      draft: serverDraft,
      dirty: false,
      loadedVersion: serverVersion,
      staleInBackground: false,
    };
  }
  return {
    ...current,
    staleInBackground:
      serverVersion !== null &&
      current.loadedVersion !== null &&
      serverVersion !== current.loadedVersion,
  };
}

export function onlyDigits(value: string): string {
  return value.replace(/\D/g, "");
}

export function isValidCpf(raw: string): boolean {
  const d = onlyDigits(raw);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (let t = 9; t < 11; t++) {
    let sum = 0;
    for (let i = 0; i < t; i++) sum += Number(d[i]) * (t + 1 - i);
    const digit = ((sum * 10) % 11) % 10;
    if (Number(d[t]) !== digit) return false;
  }
  return true;
}

export function isValidCnpj(raw: string): boolean {
  const d = onlyDigits(raw);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (len: number) => {
    const weights =
      len === 12
        ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
        : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * weights[i]!;
    const rem = sum % 11;
    return rem < 2 ? 0 : 11 - rem;
  };
  return Number(d[12]) === calc(12) && Number(d[13]) === calc(13);
}

export function isValidCpfOrCnpj(raw: string): boolean {
  const d = onlyDigits(raw);
  if (d.length === 11) return isValidCpf(d);
  if (d.length === 14) return isValidCnpj(d);
  return false;
}

export function normalizeBrPhone(raw: string): string | null {
  const d = onlyDigits(raw);
  if (d.length === 10 || d.length === 11) return d;
  return null;
}

export function normalizeCep(raw: string): string | null {
  const d = onlyDigits(raw);
  return d.length === 8 ? d : null;
}

export function formatCep(raw: string): string {
  const d = onlyDigits(raw).slice(0, 8);
  if (d.length <= 5) return d;
  return `${d.slice(0, 5)}-${d.slice(5)}`;
}

export interface TenantDraft {
  name: string;
  document: string;
}

export function buildTenantPatch(
  draft: TenantDraft,
  initial: TenantDraft,
  expectedUpdatedAt: string,
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  const name = draft.name.trim();
  const doc = draft.document.trim();
  const initName = initial.name.trim();
  const initDoc = initial.document.trim();

  if (name.length < 2 || name.length > 120) {
    return { ok: false, error: "O nome da empresa deve ter entre 2 e 120 caracteres." };
  }
  if (doc && !isValidCpfOrCnpj(doc)) {
    return { ok: false, error: "Informe um CPF ou CNPJ válido." };
  }
  const payload: Record<string, unknown> = { expectedUpdatedAt };
  let changed = false;
  if (name !== initName) {
    payload.name = name;
    changed = true;
  }
  const normalizedDoc = doc ? onlyDigits(doc) : null;
  const normalizedInitDoc = initDoc ? onlyDigits(initDoc) : null;
  if (normalizedDoc !== normalizedInitDoc) {
    payload.document = normalizedDoc;
    changed = true;
  }
  if (!changed) {
    return { ok: false, error: "Nenhuma alteração para salvar." };
  }
  return { ok: true, payload };
}

export interface AddressDraft {
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  zipCode: string;
}

export interface StoreDraft {
  name: string;
  phone: string;
  document: string;
  address: AddressDraft;
  minOrderAmount?: number;
  defaultPrepTimeMinutes?: number;
}

export function buildStorePatch(
  draft: StoreDraft,
  initial: StoreDraft,
  expectedUpdatedAt: string,
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  const name = draft.name.trim();
  if (name.length < 2 || name.length > 120) {
    return { ok: false, error: "O nome da unidade deve ter entre 2 e 120 caracteres." };
  }
  const phone = normalizeBrPhone(draft.phone);
  if (!phone && draft.phone.trim() !== initial.phone.trim()) {
    return { ok: false, error: "Informe um telefone com DDD (10 ou 11 dígitos)." };
  }
  const doc = draft.document.trim();
  if (doc && !isValidCpfOrCnpj(doc)) {
    return { ok: false, error: "Informe um CPF ou CNPJ válido." };
  }
  const uf = draft.address.state.trim().toUpperCase();
  if (uf && !(BR_UFS as readonly string[]).includes(uf)) {
    return { ok: false, error: "UF inválida. Use 2 letras (ex.: SP)." };
  }
  const zipRaw = draft.address.zipCode.trim();
  const zip = zipRaw ? normalizeCep(zipRaw) : null;
  if (zipRaw && !zip) {
    return { ok: false, error: "CEP deve conter 8 dígitos." };
  }

  const payload: Record<string, unknown> = { expectedUpdatedAt };
  let changed = false;
  const settings: Record<string, number> = {};
  if (draft.minOrderAmount !== initial.minOrderAmount && draft.minOrderAmount !== undefined) {
    if (!Number.isFinite(draft.minOrderAmount) || draft.minOrderAmount < 0 || draft.minOrderAmount > 1000000 || Math.abs(draft.minOrderAmount * 100 - Math.round(draft.minOrderAmount * 100)) > 1e-7) return { ok: false, error: "Pedido mínimo inválido." };
    settings.minOrderAmount = draft.minOrderAmount;
  }
  if (draft.defaultPrepTimeMinutes !== initial.defaultPrepTimeMinutes && draft.defaultPrepTimeMinutes !== undefined) {
    if (!Number.isInteger(draft.defaultPrepTimeMinutes) || draft.defaultPrepTimeMinutes < 1 || draft.defaultPrepTimeMinutes > 1440) return { ok: false, error: "Tempo de preparo deve ser entre 1 e 1440 minutos." };
    settings.defaultPrepTimeMinutes = draft.defaultPrepTimeMinutes;
  }
  if (Object.keys(settings).length) { payload.settings = settings; changed = true; }

  if (name !== initial.name.trim()) {
    payload.name = name;
    changed = true;
  }
  const initPhone = normalizeBrPhone(initial.phone);
  if (phone && phone !== initPhone) {
    payload.phone = phone;
    changed = true;
  }
  const normDoc = doc ? onlyDigits(doc) : null;
  const normInitDoc = initial.document.trim() ? onlyDigits(initial.document.trim()) : null;
  if (normDoc !== normInitDoc) {
    payload.document = normDoc;
    changed = true;
  }

  const addrPatch: Record<string, string | null> = {};
  const keys: (keyof AddressDraft)[] = [
    "street",
    "number",
    "complement",
    "neighborhood",
    "city",
    "state",
    "zipCode",
  ];
  for (const k of keys) {
    let cur = draft.address[k].trim();
    let prev = initial.address[k].trim();
    if (k === "state") {
      cur = cur.toUpperCase();
      prev = prev.toUpperCase();
    } else if (k === "zipCode") {
      cur = cur ? onlyDigits(cur) : "";
      prev = prev ? onlyDigits(prev) : "";
    }
    if (cur !== prev) {
      addrPatch[k] = cur === "" ? null : cur;
    }
  }
  if (Object.keys(addrPatch).length > 0) {
    payload.address = addrPatch;
    changed = true;
  }

  if (!changed) {
    return { ok: false, error: "Nenhuma alteração para salvar." };
  }
  return { ok: true, payload };
}

export interface OperatingBreakDraft {
  startTime: string;
  endTime: string;
  spansNextDay: boolean;
}

export interface OperatingShiftDraft {
  openTime: string;
  closeTime: string;
  spansNextDay: boolean;
  breaks: OperatingBreakDraft[];
}

export interface OperatingDayDraft {
  dayOfWeek: number;
  shifts: OperatingShiftDraft[];
}

function toMinutes(hhmm: string): number {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateOperatingShift(shift: OperatingShiftDraft): string | null {
  if (!TIME_RE.test(shift.openTime) || !TIME_RE.test(shift.closeTime)) {
    return "Horário deve estar no formato HH:MM.";
  }
  if (
    (!shift.spansNextDay && shift.openTime >= shift.closeTime) ||
    (shift.spansNextDay && shift.closeTime > shift.openTime)
  ) {
    return shift.spansNextDay
      ? "Em turno que vira a madrugada, o fechamento deve ser menor ou igual à abertura."
      : "Horário de fechamento deve ser após a abertura (ou marque 'vira madrugada').";
  }
  const shiftOpen = toMinutes(shift.openTime);
  const shiftClose = toMinutes(shift.closeTime) + (shift.spansNextDay ? 1440 : 0);
  const ranges: Array<[number, number]> = [];
  for (const br of shift.breaks) {
    if (!TIME_RE.test(br.startTime) || !TIME_RE.test(br.endTime)) {
      return "Intervalo deve estar no formato HH:MM.";
    }
    if (
      (!br.spansNextDay && br.startTime >= br.endTime) ||
      (br.spansNextDay && br.endTime > br.startTime)
    ) {
      return "Intervalo inválido.";
    }
    let start = toMinutes(br.startTime);
    let end = toMinutes(br.endTime) + (br.spansNextDay ? 1440 : 0);
    if (!br.spansNextDay && shift.spansNextDay && start < shiftOpen) {
      start += 1440;
      end += 1440;
    }
    if (end <= start || start <= shiftOpen || end >= shiftClose) {
      return "Intervalo fora dos limites do turno.";
    }
    if (ranges.some(([s, e]) => start < e && s < end)) {
      return "Intervalos sobrepostos no mesmo turno.";
    }
    ranges.push([start, end]);
  }
  return null;
}

export function sanitizeOperatingStatusInput(input: {
  expectedVersion: number;
  manualOverride: "none" | "open" | "closed";
  manualOverrideReason?: string | null;
  isPaused: boolean;
  pauseReason?: string | null;
}) {
  const overrideReason = input.manualOverrideReason?.trim() || null;
  const pauseReason = input.pauseReason?.trim() || null;
  return {
    expectedVersion: input.expectedVersion,
    manualOverride: input.manualOverride,
    manualOverrideReason: input.manualOverride === "none" ? null : overrideReason,
    manualOverrideUntil: null,
    isPaused: input.isPaused,
    pauseReason: input.isPaused ? pauseReason : null,
    pauseUntil: null,
  };
}

export interface OrderSettingsState {
  deliveryEnabled: boolean;
  pickupEnabled: boolean;
  cashEnabled: boolean;
  cardEnabled: boolean;
  pixEnabled: boolean;
}

export function validateOrderSettings(s: OrderSettingsState): string | null {
  if (!s.deliveryEnabled && !s.pickupEnabled) {
    return "Habilite pelo menos entrega ou retirada.";
  }
  if (!s.cashEnabled && !s.cardEnabled && !s.pixEnabled) {
    return "Habilite pelo menos uma forma de pagamento.";
  }
  return null;
}

export function validateDeliveryZoneInput(name: string, feeCents: number): string | null {
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 100) {
    return "O nome da zona deve ter entre 2 e 100 caracteres.";
  }
  if (!Number.isInteger(feeCents) || feeCents < 0 || feeCents > 100_000_000) {
    return "Taxa de entrega inválida.";
  }
  return null;
}

import { buildPublicMenuUrl } from "@saas/contracts";

export function buildMenuUrl(
  baseOrigin: string,
  tenantSlug: string,
  storeSlug: string,
  publicSlug?: string | null,
): string {
  return buildPublicMenuUrl(baseOrigin, { tenantSlug, storeSlug, publicSlug });
}

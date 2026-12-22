import type {
  PrintJobSummary,
  SetOperatingStatusInput,
  StoreOperatingState,
  StorePrinterSummary,
} from "@saas/contracts";

export type ThemePreference = "light" | "dark" | "auto";

export function getThemePreference(): ThemePreference {
  const raw = typeof localStorage !== "undefined" ? localStorage.getItem("pedehub-theme") : null;
  if (raw === "light" || raw === "dark" || raw === "auto") return raw;
  return "auto";
}

export function isDarkEffective(pref: ThemePreference): boolean {
  if (pref === "dark") return true;
  if (pref === "light") return false;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
}

export function toggleLightDark(current: ThemePreference): ThemePreference {
  return isDarkEffective(current) ? "light" : "dark";
}

export function persistThemePreference(
  pref: ThemePreference,
  onApply?: (preference: ThemePreference) => void,
): void {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem("pedehub-theme", pref);
  }
  onApply?.(pref);
}

export type PauseDurationMinutes = 15 | 30 | 60 | null;

export function buildPauseUntilIso(minutes: PauseDurationMinutes, nowMs = Date.now()): string | null {
  if (!minutes) return null;
  return new Date(nowMs + minutes * 60_000).toISOString();
}

export type StoreStatusActionKind = "open" | "pause" | "close" | "resume";

export function buildStoreStatusPayload(
  operating: Pick<StoreOperatingState, "version">,
  action: StoreStatusActionKind,
  pauseMinutes: PauseDurationMinutes = 30,
  nowMs = Date.now(),
): SetOperatingStatusInput {
  switch (action) {
    case "open":
      return {
        expectedVersion: operating.version,
        manualOverride: "open",
        isPaused: false,
      };
    case "pause":
      return {
        expectedVersion: operating.version,
        manualOverride: "none",
        isPaused: true,
        pauseUntil: buildPauseUntilIso(pauseMinutes, nowMs),
      };
    case "close":
      return {
        expectedVersion: operating.version,
        manualOverride: "closed",
        isPaused: false,
      };
    case "resume":
      return {
        expectedVersion: operating.version,
        manualOverride: "none",
        isPaused: false,
      };
  }
}

export function getAllowedStoreActions(
  operating: Pick<StoreOperatingState, "status" | "isPaused" | "manualOverride">,
): StoreStatusActionKind[] {
  if (operating.isPaused || operating.status === "paused") {
    return ["resume", "close"];
  }
  if (operating.status === "open") {
    return ["pause", "close"];
  }
  return ["open", "resume"];
}

export type TransportOrigin = "bluetooth_classic" | "windows" | "unknown";

export function classifyPrinterTransport(
  printer: Pick<StorePrinterSummary, "connectionType"> | null | undefined,
): TransportOrigin {
  if (!printer) return "unknown";
  if (printer.connectionType === "bluetooth_classic") return "bluetooth_classic";
  if (
    printer.connectionType === "tcp_raw" ||
    printer.connectionType === "windows_spooler" ||
    printer.connectionType === "simulator"
  ) {
    return "windows";
  }
  return "unknown";
}

export function splitPrintersByPlatform(printers: StorePrinterSummary[]): {
  bluetooth: StorePrinterSummary[];
  windows: StorePrinterSummary[];
} {
  const bluetooth: StorePrinterSummary[] = [];
  const windows: StorePrinterSummary[] = [];
  for (const p of printers) {
    if (p.connectionType === "bluetooth_classic") bluetooth.push(p);
    else windows.push(p);
  }
  return { bluetooth, windows };
}

export function classifyJobTransport(
  job: Pick<PrintJobSummary, "printerId">,
  printersById: Map<string, StorePrinterSummary>,
): TransportOrigin {
  const printer = printersById.get(job.printerId);
  return classifyPrinterTransport(printer);
}

export type QueueScopeFilter = "bluetooth" | "selected" | "unit";

export function filterJobsByScopeAndStatus(
  jobs: PrintJobSummary[],
  printersById: Map<string, StorePrinterSummary>,
  scopeFilter: QueueScopeFilter,
  selectedPrinterId: string | null | undefined,
  statusFilter: "all" | "pending" | "processing" | "completed" | "failed" | "indeterminate",
): PrintJobSummary[] {
  return jobs.filter((job) => {
    const origin = classifyJobTransport(job, printersById);
    if (scopeFilter === "bluetooth" && origin !== "bluetooth_classic") {
      return false;
    }
    if (scopeFilter === "selected") {
      if (!selectedPrinterId || job.printerId !== selectedPrinterId) return false;
    }
    if (statusFilter === "all") return true;
    if (statusFilter === "indeterminate") return job.isIndeterminate;
    if (statusFilter === "failed") return job.status === "failed" && !job.isIndeterminate;
    return job.status === statusFilter;
  });
}

export type MerchantWebEnvironment = "dev" | "test" | "production";

export const TRUSTED_MERCHANT_WEB_ORIGINS: Record<MerchantWebEnvironment, readonly string[]> = {
  dev: ["https://pedehub.vercel.app"],
  test: ["https://pedehub.vercel.app", "http://127.0.0.1:3000", "http://localhost:3000"],
  production: ["https://app.pedehub.com"],
};

export const ALLOWED_MERCHANT_WEB_PATHS = new Set<string>([
  "/pos",
  "/cash",
  "/kds",
  "/deliveries/drivers",
  "/deliveries/remuneration",
  "/settings/team",
  "/integrations",
  "/support",
]);

export type MerchantWebOriginResolution =
  | { ok: true; origin: string; env: MerchantWebEnvironment }
  | { ok: false; reason: string; env: MerchantWebEnvironment };

export function normalizeAppEnv(rawEnv?: string): MerchantWebEnvironment {
  const normalized = (rawEnv || "").trim().toLowerCase();
  if (normalized === "production" || normalized === "prod") return "production";
  if (normalized === "test") return "test";
  if (normalized === "dev" || normalized === "") return "dev";
  return "production";
}

export function resolveMerchantWebOrigin(
  configuredUrl?: string,
  rawEnv?: string,
): MerchantWebOriginResolution {
  const env = normalizeAppEnv(
    rawEnv ??
      (typeof import.meta !== "undefined"
        ? (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_APP_ENV
        : undefined),
  );
  const rawUrl =
    configuredUrl ??
    (typeof import.meta !== "undefined"
      ? (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_MERCHANT_WEB_URL
      : undefined);

  if (!rawUrl || !rawUrl.trim()) {
    return {
      ok: false,
      env,
      reason: `Origem do Painel Web não configurada para o ambiente ${env}.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      ok: false,
      env,
      reason: "Origem do Painel Web inválida.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      env,
      reason: "A URL do Painel Web não pode conter credenciais.",
    };
  }

  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    return {
      ok: false,
      env,
      reason: "A origem do Painel Web deve conter apenas protocolo, host e porta.",
    };
  }

  if (env !== "test" && parsed.protocol !== "https:") {
    return {
      ok: false,
      env,
      reason: "A URL do Painel Web deve utilizar HTTPS.",
    };
  }

  const allowedOrigins = TRUSTED_MERCHANT_WEB_ORIGINS[env];
  if (!allowedOrigins.includes(parsed.origin)) {
    return {
      ok: false,
      env,
      reason: `Origem ${parsed.origin} não é confiável para o ambiente ${env}.`,
    };
  }

  return { ok: true, origin: parsed.origin, env };
}

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MerchantWebExpectedContext {
  tenantId: string;
  storeId: string;
  userId?: string;
}

export function hasEntitledModule(
  status: string,
  activeModules: readonly string[] | undefined,
  mod: string,
): boolean {
  if (status !== "success" || !Array.isArray(activeModules)) {
    return false;
  }
  return activeModules.includes(mod);
}

export function buildMerchantWebUrl(
  path: string,
  configuredOrigin?: string,
  rawEnv?: string,
  expectedContext?: MerchantWebExpectedContext,
): string {
  const resolved = resolveMerchantWebOrigin(configuredOrigin, rawEnv);
  if (!resolved.ok) {
    throw new Error(resolved.reason);
  }
  if (path.includes("?") || path.includes("#") || path.startsWith("//")) {
    throw new Error("Destino inválido para o Painel Web.");
  }
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  if (!ALLOWED_MERCHANT_WEB_PATHS.has(normalizedPath)) {
    throw new Error(`Destino não autorizado para o Painel Web: ${normalizedPath}`);
  }
  if (!expectedContext) {
    return `${resolved.origin}${normalizedPath}`;
  }
  if (
    !UUID_PATTERN.test(expectedContext.tenantId) ||
    !UUID_PATTERN.test(expectedContext.storeId) ||
    (expectedContext.userId !== undefined && !UUID_PATTERN.test(expectedContext.userId))
  ) {
    throw new Error("Contexto esperado inválido para o Painel Web.");
  }
  const params = new URLSearchParams({
    expectedTenantId: expectedContext.tenantId,
    expectedStoreId: expectedContext.storeId,
  });
  if (expectedContext.userId) {
    params.set("expectedUserId", expectedContext.userId);
  }
  return `${resolved.origin}${normalizedPath}?${params.toString()}`;
}

export function tryBuildMerchantWebUrl(
  path: string,
  configuredOrigin?: string,
  rawEnv?: string,
  expectedContext?: MerchantWebExpectedContext,
): { ok: true; url: string } | { ok: false; reason: string } {
  try {
    return {
      ok: true,
      url: buildMerchantWebUrl(path, configuredOrigin, rawEnv, expectedContext),
    };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "Origem do Painel Web indisponível.",
    };
  }
}

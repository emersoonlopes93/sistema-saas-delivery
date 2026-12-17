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

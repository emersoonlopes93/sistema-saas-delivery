import type {
  EnqueueOrderPrintInput,
  PrintJobSummary,
  StorePrinterSummary,
} from "@saas/contracts";

export type BluetoothQueueStatusFilter =
  | "all"
  | "pending"
  | "processing"
  | "completed"
  | "failed"
  | "indeterminate";

/** Returns true strictly for native Android Bluetooth Classic (ESC/POS) printers. */
export function isBluetoothPrinter(
  printer: Pick<StorePrinterSummary, "connectionType"> | null | undefined,
): boolean {
  return Boolean(printer && printer.connectionType === "bluetooth_classic");
}

/**
 * Resolves the target Bluetooth printer for local Android printing.
 * Never falls back to Windows/TCP/Simulator printers.
 */
export function resolveTargetBluetoothPrinter(
  printers: readonly StorePrinterSummary[],
  selectedPrinterId?: string | null,
): StorePrinterSummary | null {
  const activeBluetooth = printers.filter(
    (p) => p.isActive && isBluetoothPrinter(p),
  );
  if (activeBluetooth.length === 0) return null;

  if (selectedPrinterId) {
    const selected = activeBluetooth.find((p) => p.id === selectedPrinterId);
    if (selected) return selected;
  }

  const defaultBt = activeBluetooth.find((p) => p.isDefaultForDestination);
  if (defaultBt) return defaultBt;

  return activeBluetooth.length === 1 ? activeBluetooth[0]! : null;
}

/**
 * Builds an isolated order print payload bound strictly to a Bluetooth printer.
 * The idempotency key includes orderId and printerId so mobile retries never
 * collide with or duplicate jobs owned by the desktop Print Agent.
 */
export function buildBluetoothOrderPrintPayload(
  orderId: string,
  printer: StorePrinterSummary,
): EnqueueOrderPrintInput {
  if (!isBluetoothPrinter(printer)) {
    throw new Error(
      "Apenas impressoras Bluetooth podem ser usadas para impressão local neste aplicativo.",
    );
  }
  if (!printer.isActive) {
    throw new Error("A impressora Bluetooth selecionada está inativa.");
  }
  return {
    printerId: printer.id,
    idempotencyKey: `mobile-bt-order-${orderId}-${printer.id}`,
  };
}

/**
 * Filters printing activity strictly to Bluetooth printers.
 * Desktop/Windows Print Agent jobs and unknown/deleted printers are excluded.
 */
export function filterBluetoothOnlyJobs(
  jobs: readonly PrintJobSummary[],
  printersById: ReadonlyMap<string, StorePrinterSummary>,
  selectedPrinterId: string | null | undefined,
  onlySelected: boolean,
  statusFilter: BluetoothQueueStatusFilter,
): PrintJobSummary[] {
  return jobs.filter((job) => {
    const printer = printersById.get(job.printerId);
    if (!isBluetoothPrinter(printer)) return false;
    if (
      onlySelected &&
      (!selectedPrinterId || job.printerId !== selectedPrinterId)
    ) {
      return false;
    }
    if (statusFilter === "all") return true;
    if (statusFilter === "indeterminate") return job.isIndeterminate;
    if (statusFilter === "failed") {
      return job.status === "failed" && !job.isIndeterminate;
    }
    return job.status === statusFilter;
  });
}

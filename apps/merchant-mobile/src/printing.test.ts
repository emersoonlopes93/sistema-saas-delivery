import test from "node:test";
import assert from "node:assert/strict";
import type { PrintJobSummary, StorePrinterSummary } from "@saas/contracts";
import {
  buildBluetoothOrderPrintPayload,
  filterBluetoothOnlyJobs,
  isBluetoothPrinter,
  resolveTargetBluetoothPrinter,
} from "./printing-logic.ts";

function makePrinter(overrides: Partial<StorePrinterSummary>): StorePrinterSummary {
  return {
    id: "prn-bt-1",
    tenantId: "t-1",
    storeId: "s-1",
    name: "Cozinha BT",
    destination: "kitchen",
    paperWidth: "80mm",
    charactersPerLine: 48,
    connectionType: "bluetooth_classic",
    connectionTarget: "AA:BB:CC:DD:EE:FF",
    supportsBidirectionalAck: false,
    cutPaper: true,
    beepOnPrint: false,
    copies: 1,
    autoPrintOnOrderCreated: false,
    autoPrintOnOrderAccepted: false,
    autoPrintOnOrderReady: false,
    autoPrintOnPosOrder: false,
    autoPrintOnCashClose: false,
    isDefaultForDestination: false,
    isActive: true,
    templateHeader: null,
    templateFooter: null,
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
    ...overrides,
  };
}

function makeJob(overrides: Partial<PrintJobSummary>): PrintJobSummary {
  return {
    id: "job-1",
    tenantId: "t-1",
    storeId: "s-1",
    printerId: "prn-bt-1",
    printerName: "Cozinha BT",
    orderId: "ord-1",
    cashSessionId: null,
    destination: "kitchen",
    documentType: "kitchen_ticket",
    paperWidth: "80mm",
    triggerSource: "manual",
    isReprint: false,
    reprintSequence: 0,
    reprintOfJobId: null,
    copies: 1,
    status: "pending",
    attemptPhase: "none",
    isIndeterminate: false,
    indeterminateReason: null,
    indeterminateAt: null,
    dispatchAuthorizedAt: null,
    resolvedAt: null,
    resolutionAction: null,
    deliveryConfirmation: "none",
    attemptCount: 0,
    maxAttempts: 3,
    nextRetryAt: null,
    hardwareStatusNote: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    renderedText: "ORDER",
    payloadSha256: "a".repeat(64),
    completedAt: null,
    canceledAt: null,
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
    ...overrides,
  };
}

test("isBluetoothPrinter accepts strictly bluetooth_classic printers", () => {
  assert.equal(isBluetoothPrinter(makePrinter({ connectionType: "bluetooth_classic" })), true);
  assert.equal(isBluetoothPrinter(makePrinter({ connectionType: "windows_spooler" })), false);
  assert.equal(isBluetoothPrinter(makePrinter({ connectionType: "tcp_raw" })), false);
  assert.equal(isBluetoothPrinter(makePrinter({ connectionType: "simulator" })), false);
  assert.equal(isBluetoothPrinter(null), false);
});

test("resolveTargetBluetoothPrinter never falls back to desktop Windows printers", () => {
  const winOnly = [
    makePrinter({ id: "prn-win", connectionType: "windows_spooler", isDefaultForDestination: true }),
    makePrinter({ id: "prn-tcp", connectionType: "tcp_raw" }),
    makePrinter({ id: "prn-sim", connectionType: "simulator" }),
  ];
  assert.equal(resolveTargetBluetoothPrinter(winOnly, "prn-win"), null);
  assert.equal(resolveTargetBluetoothPrinter(winOnly, null), null);

  const inactiveBt = makePrinter({ id: "prn-bt-off", isActive: false });
  assert.equal(resolveTargetBluetoothPrinter([...winOnly, inactiveBt], "prn-bt-off"), null);

  const bt1 = makePrinter({ id: "prn-bt-1", name: "BT 1" });
  const bt2 = makePrinter({ id: "prn-bt-2", name: "BT 2", isDefaultForDestination: true });
  // Selected on device wins
  assert.equal(resolveTargetBluetoothPrinter([...winOnly, bt1, bt2], "prn-bt-1")?.id, "prn-bt-1");
  // Falls back to default Bluetooth printer when device selection is absent
  assert.equal(resolveTargetBluetoothPrinter([...winOnly, bt1, bt2], null)?.id, "prn-bt-2");
  // Single active Bluetooth printer resolves directly
  assert.equal(resolveTargetBluetoothPrinter([...winOnly, bt1], null)?.id, "prn-bt-1");
  // Ambiguous multiple non-default Bluetooth printers return null
  const bt3 = makePrinter({ id: "prn-bt-3", name: "BT 3" });
  assert.equal(resolveTargetBluetoothPrinter([bt1, bt3], null), null);
});

test("buildBluetoothOrderPrintPayload rejects non-Bluetooth or inactive printers and scopes idempotency key", () => {
  const bt = makePrinter({ id: "bt-123" });
  const payload = buildBluetoothOrderPrintPayload("ord-999", bt);
  assert.deepEqual(payload, {
    printerId: "bt-123",
    idempotencyKey: "mobile-bt-order-ord-999-bt-123",
  });

  // Different Bluetooth printers produce distinct idempotency keys (no accidental collision)
  const btOther = makePrinter({ id: "bt-456" });
  assert.notEqual(
    buildBluetoothOrderPrintPayload("ord-999", bt).idempotencyKey,
    buildBluetoothOrderPrintPayload("ord-999", btOther).idempotencyKey,
  );

  assert.throws(
    () => buildBluetoothOrderPrintPayload("ord-999", makePrinter({ connectionType: "windows_spooler" })),
    /Apenas impressoras Bluetooth/,
  );
  assert.throws(
    () => buildBluetoothOrderPrintPayload("ord-999", makePrinter({ connectionType: "tcp_raw" })),
    /Apenas impressoras Bluetooth/,
  );
  assert.throws(
    () => buildBluetoothOrderPrintPayload("ord-999", makePrinter({ isActive: false })),
    /inativa/,
  );
});

test("filterBluetoothOnlyJobs strictly excludes Windows, TCP, Simulator and deleted printer jobs", () => {
  const bt1 = makePrinter({ id: "bt-1" });
  const bt2 = makePrinter({ id: "bt-2" });
  const win = makePrinter({ id: "win-1", connectionType: "windows_spooler" });
  const tcp = makePrinter({ id: "tcp-1", connectionType: "tcp_raw" });
  const map = new Map([
    [bt1.id, bt1],
    [bt2.id, bt2],
    [win.id, win],
    [tcp.id, tcp],
  ]);

  const jobs = [
    makeJob({ id: "j-bt1-pending", printerId: bt1.id, status: "pending" }),
    makeJob({ id: "j-bt1-failed", printerId: bt1.id, status: "failed" }),
    makeJob({ id: "j-bt1-indet", printerId: bt1.id, status: "failed", isIndeterminate: true }),
    makeJob({ id: "j-bt2-done", printerId: bt2.id, status: "completed" }),
    makeJob({ id: "j-win", printerId: win.id, status: "pending" }),
    makeJob({ id: "j-tcp", printerId: tcp.id, status: "completed" }),
    makeJob({ id: "j-deleted", printerId: "missing", status: "pending" }),
  ];

  assert.deepEqual(
    filterBluetoothOnlyJobs(jobs, map, bt1.id, false, "all").map((j) => j.id),
    ["j-bt1-pending", "j-bt1-failed", "j-bt1-indet", "j-bt2-done"],
  );
  assert.deepEqual(
    filterBluetoothOnlyJobs(jobs, map, bt1.id, true, "all").map((j) => j.id),
    ["j-bt1-pending", "j-bt1-failed", "j-bt1-indet"],
  );
  assert.deepEqual(
    filterBluetoothOnlyJobs(jobs, map, bt1.id, true, "failed").map((j) => j.id),
    ["j-bt1-failed"],
  );
  assert.deepEqual(
    filterBluetoothOnlyJobs(jobs, map, bt1.id, true, "indeterminate").map((j) => j.id),
    ["j-bt1-indet"],
  );
});

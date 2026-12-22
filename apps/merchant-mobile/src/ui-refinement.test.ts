import test from "node:test";
import assert from "node:assert/strict";
import type { PrintJobSummary, StorePrinterSummary } from "@saas/contracts";
import {
  buildPauseUntilIso,
  buildMerchantWebUrl,
  buildStoreStatusPayload,
  hasEntitledModule,
  resolveMerchantWebOrigin,
  tryBuildMerchantWebUrl,
  classifyJobTransport,
  filterJobsByScopeAndStatus,
  getAllowedStoreActions,
  splitPrintersByPlatform,
  toggleLightDark,
} from "./ui-refinement.ts";

function makePrinter(overrides: Partial<StorePrinterSummary>): StorePrinterSummary {
  return {
    id: "prn-1",
    tenantId: "t-1",
    storeId: "s-1",
    name: "Impressora",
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
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
    ...overrides,
  };
}

function makeJob(overrides: Partial<PrintJobSummary>): PrintJobSummary {
  return {
    id: "job-1",
    tenantId: "t-1",
    storeId: "s-1",
    printerId: "prn-bt",
    printerName: "Cozinha",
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
    renderedText: "TEST",
    payloadSha256: "a".repeat(64),
    completedAt: null,
    canceledAt: null,
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
    ...overrides,
  };
}

test("buildMerchantWebUrl and resolveMerchantWebOrigin enforce trusted origin per environment, allowlist, and block open redirects or tokens", () => {
  assert.equal(buildMerchantWebUrl("/pos", "https://pedehub.vercel.app", "dev"), "https://pedehub.vercel.app/pos");
  assert.equal(buildMerchantWebUrl("/cash", "https://pedehub.vercel.app", "dev"), "https://pedehub.vercel.app/cash");
  assert.equal(buildMerchantWebUrl("/kds", "https://pedehub.vercel.app", "dev"), "https://pedehub.vercel.app/kds");
  assert.equal(buildMerchantWebUrl("/settings/team", "https://pedehub.vercel.app", "dev"), "https://pedehub.vercel.app/settings/team");
  assert.equal(buildMerchantWebUrl("/integrations", "https://pedehub.vercel.app", "dev"), "https://pedehub.vercel.app/integrations");
  assert.equal(buildMerchantWebUrl("/support", "https://pedehub.vercel.app", "dev"), "https://pedehub.vercel.app/support");
  assert.equal(buildMerchantWebUrl("/pos", "http://127.0.0.1:3000", "test"), "http://127.0.0.1:3000/pos");
  assert.equal(buildMerchantWebUrl("/pos", "https://app.pedehub.com", "production"), "https://app.pedehub.com/pos");

  // Missing or untrusted origins must fail safely without silent fallback
  assert.equal(resolveMerchantWebOrigin("", "dev").ok, false);
  assert.equal(resolveMerchantWebOrigin("https://pedehub.vercel.app", "production").ok, false);
  assert.equal(resolveMerchantWebOrigin("https://evil.example.com", "dev").ok, false);
  assert.equal(tryBuildMerchantWebUrl("/pos", "", "dev").ok, false);

  assert.throws(() => buildMerchantWebUrl("/pos?token=secret", "https://pedehub.vercel.app", "dev"), /Destino inválido/);
  assert.throws(() => buildMerchantWebUrl("/pos#jwt=123", "https://pedehub.vercel.app", "dev"), /Destino inválido/);
  assert.throws(() => buildMerchantWebUrl("//evil.example.com/pos", "https://pedehub.vercel.app", "dev"), /Destino inválido/);
  assert.throws(() => buildMerchantWebUrl("/admin", "https://pedehub.vercel.app", "dev"), /Destino não autorizado/);
  assert.throws(() => buildMerchantWebUrl("/kds", "http://insecure.example.com", "dev"), /HTTPS/);
  assert.throws(() => buildMerchantWebUrl("/kds", "https://user:pass@pedehub.vercel.app", "dev"), /credenciais/);

  // Expected context query params (only validated UUIDs, never tokens/credentials)
  const tId = "11111111-1111-4111-8111-000000000001";
  const sId = "22222222-2222-4222-8222-000000000001";
  const uId = "33333333-3333-4333-8333-000000000001";
  assert.equal(
    buildMerchantWebUrl("/pos", "https://pedehub.vercel.app", "dev", {
      tenantId: tId,
      storeId: sId,
      userId: uId,
    }),
    `https://pedehub.vercel.app/pos?expectedTenantId=${tId}&expectedStoreId=${sId}&expectedUserId=${uId}`,
  );
  assert.throws(
    () =>
      buildMerchantWebUrl("/pos", "https://pedehub.vercel.app", "dev", {
        tenantId: "bad-id",
        storeId: sId,
      }),
    /Contexto esperado inválido/,
  );

  // Entitlements fail-closed check
  assert.equal(hasEntitledModule("pending", undefined, "pos"), false);
  assert.equal(hasEntitledModule("error", ["pos", "orders"], "pos"), false);
  assert.equal(hasEntitledModule("success", undefined, "pos"), false);
  assert.equal(hasEntitledModule("success", ["catalog"], "pos"), false);
  assert.equal(hasEntitledModule("success", ["catalog", "pos"], "pos"), true);
});

test("toggleLightDark switches deterministically between light and dark", () => {
  assert.equal(toggleLightDark("light"), "dark");
  assert.equal(toggleLightDark("dark"), "light");
});

test("store status actions and payloads match backend setOperatingStatusSchema", () => {
  assert.deepEqual(
    getAllowedStoreActions({ status: "open", isPaused: false, manualOverride: "none" }),
    ["pause", "close"],
  );
  assert.deepEqual(
    getAllowedStoreActions({ status: "paused", isPaused: true, manualOverride: "none" }),
    ["resume", "close"],
  );
  assert.deepEqual(
    getAllowedStoreActions({ status: "closed", isPaused: false, manualOverride: "closed" }),
    ["open", "resume"],
  );

  const now = Date.UTC(2026, 11, 16, 20, 0, 0);
  const pausePayload = buildStoreStatusPayload({ version: 7 }, "pause", 30, now);
  assert.equal(pausePayload.expectedVersion, 7);
  assert.equal(pausePayload.isPaused, true);
  assert.equal(pausePayload.manualOverride, "none");
  assert.equal(pausePayload.pauseUntil, buildPauseUntilIso(30, now));

  const closePayload = buildStoreStatusPayload({ version: 7 }, "close");
  assert.equal(closePayload.manualOverride, "closed");
  assert.equal(closePayload.isPaused, false);

  const openPayload = buildStoreStatusPayload({ version: 7 }, "open");
  assert.equal(openPayload.manualOverride, "open");
  assert.equal(openPayload.isPaused, false);
});

test("printers and jobs classify strictly by real connectionType, never by printer name", () => {
  const bt = makePrinter({ id: "prn-bt", name: "Balcão WindowsFake", connectionType: "bluetooth_classic" });
  const win = makePrinter({
    id: "prn-win",
    name: "Bluetooth Fake Name",
    connectionType: "windows_spooler",
    connectionTarget: "EPSON-TM",
    isActive: false,
  });

  const split = splitPrintersByPlatform([bt, win]);
  assert.equal(split.bluetooth.length, 1);
  assert.equal(split.bluetooth[0]?.id, "prn-bt");
  assert.equal(split.windows.length, 1);
  assert.equal(split.windows[0]?.id, "prn-win");

  const map = new Map([
    [bt.id, bt],
    [win.id, win],
  ]);

  const btJob = makeJob({ id: "j-bt", printerId: bt.id, printerName: bt.name });
  const winJob = makeJob({ id: "j-win", printerId: win.id, printerName: win.name, status: "completed" });
  const deletedJob = makeJob({ id: "j-del", printerId: "prn-deleted", printerName: "Bluetooth Antiga" });

  assert.equal(classifyJobTransport(btJob, map), "bluetooth_classic");
  assert.equal(classifyJobTransport(winJob, map), "windows");
  assert.equal(classifyJobTransport(deletedJob, map), "unknown");

  const btOnly = filterJobsByScopeAndStatus([btJob, winJob, deletedJob], map, "bluetooth", bt.id, "all");
  assert.deepEqual(
    btOnly.map((j) => j.id),
    ["j-bt"],
  );

  const unitCompleted = filterJobsByScopeAndStatus([btJob, winJob, deletedJob], map, "unit", bt.id, "completed");
  assert.deepEqual(
    unitCompleted.map((j) => j.id),
    ["j-win"],
  );
});

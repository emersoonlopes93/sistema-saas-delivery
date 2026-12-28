import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluatePushDiagnostic,
  executeBindingWithConsentPreserved,
  shouldReconcileRegistration,
  type PushDiagnosticInput,
  type PushRegistrationState,
} from "./push-diagnostic.ts";

const base: PushDiagnosticInput = {
  isNative: true,
  fcmAvailable: true,
  supported: true,
  permission: "granted",
  osEnabled: true,
  online: true,
  configEnabled: true,
  workerEnabled: true,
  consent: true,
  installationId: "inst-1",
  expectedGeneration: 3,
  serverActiveGeneration: 3,
  nativeBound: true,
  nativeBoundInstallationId: "inst-1",
  nativeBoundGeneration: 3,
  alertEnabled: true,
  alertContextKey: "u1:t1:s1",
  expectedContextKey: "u1:t1:s1",
};

test("evaluatePushDiagnostic returns active only when permission, worker, server and local binding all match", () => {
  assert.equal(evaluatePushDiagnostic(base).status, "active");
  assert.equal(evaluatePushDiagnostic({ ...base, workerEnabled: false }).status, "unavailable");
  assert.equal(evaluatePushDiagnostic({ ...base, configEnabled: false }).status, "unavailable");
  assert.equal(evaluatePushDiagnostic({ ...base, nativeBound: false }).status, "pending");
  assert.equal(evaluatePushDiagnostic({ ...base, nativeBoundGeneration: 2 }).status, "pending");
  assert.equal(evaluatePushDiagnostic({ ...base, alertContextKey: "u1:t1:s2" }).status, "pending");
  assert.equal(evaluatePushDiagnostic({ ...base, serverActiveGeneration: null }).status, "pending");
  assert.equal(evaluatePushDiagnostic({ ...base, serverActiveGeneration: 2 }).status, "pending");
  assert.equal(evaluatePushDiagnostic({ ...base, online: false }).status, "temporary_error");
  assert.equal(evaluatePushDiagnostic({ ...base, permission: "blocked", osEnabled: false }).status, "blocked");
  assert.equal(evaluatePushDiagnostic({ ...base, permission: "blocked", osEnabled: false }).canOpenSettings, true);
  assert.equal(evaluatePushDiagnostic({ ...base, permission: "denied" }).status, "denied");
  assert.equal(evaluatePushDiagnostic({ ...base, permission: "prompt" }).status, "prompt");
  assert.equal(evaluatePushDiagnostic({ ...base, isNative: false }).status, "unavailable");
});

test("executeBindingWithConsentPreserved keeps consent=true on bind failure so automatic reconcile recovers", async () => {
  let state: PushRegistrationState = { consent: true, bindState: "bound" };
  let staleCalls = 0;

  // 1. Bind fails: consent MUST remain true and bindState MUST be pending (never cleared to false).
  await assert.rejects(
    executeBindingWithConsentPreserved({
      capturedEpoch: 1,
      currentEpoch: () => 1,
      saveState: async (next) => {
        state = next;
      },
      nativeBind: async () => {
        throw new Error("bind failed");
      },
      onStaleBind: async () => {
        staleCalls++;
      },
    }),
    /bind failed/,
  );
  assert.deepEqual(state, { consent: true, bindState: "pending" });
  assert.equal(shouldReconcileRegistration(state), true);
  assert.equal(staleCalls, 0);

  // 2. Automatic retry succeeds without manual click -> bindState becomes bound.
  const ok = await executeBindingWithConsentPreserved({
    capturedEpoch: 1,
    currentEpoch: () => 1,
    saveState: async (next) => {
      state = next;
    },
    nativeBind: async () => undefined,
    onStaleBind: async () => {
      staleCalls++;
    },
  });
  assert.equal(ok, "bound");
  assert.deepEqual(state, { consent: true, bindState: "bound" });
  assert.equal(staleCalls, 0);

  // 3. Explicit opt-out sets consent=false -> reconcile MUST NOT re-register.
  assert.equal(shouldReconcileRegistration({ consent: false, bindState: "pending" }), false);

  // 4. Context/logout rotation during Native.bind -> never marks bound, invokes revocation.
  let epochNow = 2;
  const stale = await executeBindingWithConsentPreserved({
    capturedEpoch: 2,
    currentEpoch: () => epochNow,
    saveState: async (next) => {
      state = next;
    },
    nativeBind: async () => {
      epochNow = 3; // logout/store switch raced mid-bind
    },
    onStaleBind: async () => {
      staleCalls++;
    },
  });
  assert.equal(stale, "stale");
  assert.deepEqual(state, { consent: true, bindState: "pending" });
  assert.equal(staleCalls, 1);

  // 5. Native.bind resolves silently with { bound: false } (stale_revision) -> MUST stay pending, never bound.
  const silentNoBind = await executeBindingWithConsentPreserved({
    capturedEpoch: 4,
    currentEpoch: () => 4,
    expectedInstallationId: "inst-1",
    expectedGeneration: 5,
    saveState: async (next) => {
      state = next;
    },
    nativeBind: async () => ({ bound: false, reason: "stale_revision" }),
    verifyNativeBound: async () => ({
      bound: true,
      boundInstallationId: "inst-1",
      boundGeneration: 5,
    }),
    onStaleBind: async () => {
      staleCalls++;
    },
  });
  assert.equal(silentNoBind, "pending");
  assert.deepEqual(state, { consent: true, bindState: "pending" });
  assert.equal(shouldReconcileRegistration(state), true);

  // 6. Native.bind resolves, but getNotificationStatus reports mismatched generation -> MUST stay pending.
  const mismatchStatus = await executeBindingWithConsentPreserved({
    capturedEpoch: 4,
    currentEpoch: () => 4,
    expectedInstallationId: "inst-1",
    expectedGeneration: 5,
    saveState: async (next) => {
      state = next;
    },
    nativeBind: async () => ({ bound: true, installationId: "inst-1", generation: 5 }),
    verifyNativeBound: async () => ({
      bound: true,
      boundInstallationId: "inst-1",
      boundGeneration: 4,
    }),
    onStaleBind: async () => {
      staleCalls++;
    },
  });
  assert.equal(mismatchStatus, "pending");
  assert.deepEqual(state, { consent: true, bindState: "pending" });

  // 7. Native.bind AND getNotificationStatus confirm matching id+generation -> bound.
  const confirmed = await executeBindingWithConsentPreserved({
    capturedEpoch: 4,
    currentEpoch: () => 4,
    expectedInstallationId: "inst-1",
    expectedGeneration: 5,
    saveState: async (next) => {
      state = next;
    },
    nativeBind: async () => ({ bound: true, installationId: "inst-1", generation: 5 }),
    verifyNativeBound: async () => ({
      bound: true,
      boundInstallationId: "inst-1",
      boundGeneration: 5,
    }),
    onStaleBind: async () => {
      staleCalls++;
    },
  });
  assert.equal(confirmed, "bound");
  assert.deepEqual(state, { consent: true, bindState: "bound" });
});

import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePushDiagnostic, type PushDiagnosticInput } from "./push-diagnostic.ts";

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

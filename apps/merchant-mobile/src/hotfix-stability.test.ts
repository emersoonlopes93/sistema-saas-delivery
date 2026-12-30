import test from "node:test";
import assert from "node:assert/strict";
import { classifyAuthError, isInvalidSessionError, isSessionExpiringSoon } from "./runtime.ts";
import { alertAllowed } from "./alert-policy.ts";
import { formatCep } from "./settings/settings-logic.ts";
import {
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  type OperationalNotificationRecord,
} from "@saas/contracts";

test("classifyAuthError separates transient network errors from revoked sessions", () => {
  assert.equal(classifyAuthError(new TypeError("Failed to fetch")), "transient");
  assert.equal(classifyAuthError({ name: "AuthRetryableFetchError", status: 0, message: "network" }), "transient");
  assert.equal(classifyAuthError({ status: 503, message: "Service unavailable" }), "transient");
  assert.equal(classifyAuthError({ status: 502, message: "Bad gateway" }), "transient");
  assert.equal(classifyAuthError({ status: 429, message: "Too many requests" }), "transient");
  assert.equal(isInvalidSessionError({ name: "AuthRetryableFetchError", status: 0, message: "network" }), false);

  assert.equal(classifyAuthError({ status: 400, code: "refresh_token_not_found", message: "Invalid Refresh Token" }), "invalid_session");
  assert.equal(classifyAuthError({ status: 403, code: "user_banned", message: "User is banned" }), "invalid_session");
  assert.equal(classifyAuthError({ status: 401, message: "JWT expired" }), "invalid_session");
  assert.equal(isInvalidSessionError({ status: 401, message: "JWT expired" }), true);
});

test("isSessionExpiringSoon detects expired, soon-expiring and missing expires_at", () => {
  const nowSec = Math.floor(Date.now() / 1000);
  assert.equal(isSessionExpiringSoon(null), false);
  assert.equal(isSessionExpiringSoon({ expires_at: null }), true);
  assert.equal(isSessionExpiringSoon({ expires_at: nowSec - 10 }), true);
  assert.equal(isSessionExpiringSoon({ expires_at: nowSec + 30 }, 90_000), true);
  assert.equal(isSessionExpiringSoon({ expires_at: nowSec + 600 }, 90_000), false);
});

test("alertAllowed respects independent eventModes and snooze", () => {
  const baseNotification = (eventType: OperationalNotificationRecord["eventType"]): OperationalNotificationRecord => ({
    id: "00000000-0000-4000-8000-000000000001",
    tenantId: "t1",
    storeId: "s1",
    eventType,
    origin: "storefront",
    priority: "high",
    orderId: null,
    orderNumber: 101,
    connectionId: null,
    provider: null,
    title: "Teste",
    message: "Teste",
    targetPath: "/orders",
    idempotencyKey: "k1",
    dedupeScopeKey: null,
    operationalState: "active",
    requiresAcknowledgment: false,
    acknowledgedAt: null,
    acknowledgedByUserId: null,
    resolvedAt: null,
    resolvedReason: null,
    isRead: false,
    readAt: null,
    metadataSanitized: null,
    occurredAt: "2026-12-28T03:00:00.000Z",
    expiresAt: null,
    createdAt: "2026-12-28T03:00:00.000Z",
    updatedAt: "2026-12-28T03:00:00.000Z",
  });

  const prefs = {
    ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
    soundEnabled: false,
    eventModes: {
      "courier.arrived_at_store": "voice_only" as const,
      "order.canceled": "off" as const,
    },
  };

  assert.equal(alertAllowed(baseNotification("courier.arrived_at_store"), prefs), true);
  assert.equal(alertAllowed(baseNotification("order.canceled"), prefs), false);
  assert.equal(
    alertAllowed(baseNotification("courier.arrived_at_store"), {
      ...prefs,
      snoozedUntil: new Date(Date.now() + 60_000).toISOString(),
    }),
    false,
  );
});

test("formatCep applies 00000-000 mask safely", () => {
  assert.equal(formatCep(""), "");
  assert.equal(formatCep("11730"), "11730");
  assert.equal(formatCep("11730000"), "11730-000");
  assert.equal(formatCep("11730-000999"), "11730-000");
});

test("client.ts keeps renewed session on mutation 401 without replaying or logging out and unifies single-flight refresh", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./client.ts", import.meta.url), "utf8");
  assert.match(src, /refreshFlight = new SingleFlight<SessionRefreshResult>\(\)/);
  assert.match(src, /return force \? refreshFlight\.run\(runCheck\) : runCheck\(\)/);
  assert.match(src, /"session_refreshed"/);
});

test("new_order.wav is 3-5s identical across mobile/android/web and non-order.created events do not route to R.raw.new_order", async () => {
  const { readFileSync } = await import("node:fs");
  const mobileWav = readFileSync(new URL("../public/sounds/new_order.wav", import.meta.url));
  const rawWav = readFileSync(new URL("../android/app/src/main/res/raw/new_order.wav", import.meta.url));
  const webWav = readFileSync(new URL("../../merchant-web/public/sounds/new_order.wav", import.meta.url));
  assert.equal(mobileWav.equals(rawWav), true);
  assert.equal(mobileWav.equals(webWav), true);
  const byteRate = mobileWav.readUInt32LE(28);
  const durSec = (mobileWav.length - 44) / byteRate;
  assert.ok(durSec >= 3.0 && durSec <= 5.0, `Expected 3-5s WAV, got ${durSec}s`);

  const chimeWav = readFileSync(new URL("../android/app/src/main/res/raw/alert_chime.wav", import.meta.url));
  const chimeDur = (chimeWav.length - 44) / chimeWav.readUInt32LE(28);
  assert.ok(chimeDur > 0.2 && chimeDur <= 1.5, `Expected short chime WAV, got ${chimeDur}s`);

  for (const toneFile of [
    "tone_courier_arrived.wav",
    "tone_order_canceled.wav",
    "tone_order_ready.wav",
    "tone_order_acceptance_delayed.wav",
    "tone_order_preparation_delayed.wav",
    "tone_courier_waiting_delayed.wav",
    "tone_integration_degraded.wav",
    "tone_integration_recovered.wav",
    "tone_printing_failed.wav",
    "tone_inventory_alert.wav",
  ]) {
    const buf = readFileSync(new URL(`../android/app/src/main/res/raw/${toneFile}`, import.meta.url));
    const dur = (buf.length - 44) / buf.readUInt32LE(28);
    assert.ok(dur > 0.2 && dur <= 1.5, `Expected short event WAV ${toneFile}, got ${dur}s`);
  }

  const alertsSrc = readFileSync(new URL("./alerts.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(alertsSrc, /setTimeout\(resolve,\s*550\)/);
  assert.match(alertsSrc, /eventType === "order\.created"/);
  assert.match(alertsSrc, /MAX_VOICE_DURATION_MS = 12000/);
  assert.match(alertsSrc, /MOBILE_EVENT_SPECIFIC_TONES/);
  assert.match(alertsSrc, /windowState\.untrack\(n\.id\)/);

  const pluginSrc = readFileSync(
    new URL("../android/app/src/main/java/com/pedehub/gestor/PedeHubSecurePlugin.java", import.meta.url),
    "utf8",
  );
  assert.match(pluginSrc, /toneRawResForEvent/);
  assert.match(pluginSrc, /FOREGROUND_ALERT_QUEUE/);
  assert.match(pluginSrc, /enqueueWithResult/);
});

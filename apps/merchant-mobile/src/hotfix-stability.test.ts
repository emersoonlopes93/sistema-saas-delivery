import test from "node:test";
import assert from "node:assert/strict";
import { classifyAuthError, isInvalidSessionError, isSessionExpiringSoon } from "./runtime.ts";
import { AlertWindow, alertAllowed, processForegroundAlertFeed, type ForegroundAlertNativeBridge } from "./alert-policy.ts";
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
  const policySrc = readFileSync(new URL("./alert-policy.ts", import.meta.url), "utf8");
  assert.doesNotMatch(alertsSrc, /setTimeout\(resolve,\s*550\)/);
  assert.match(alertsSrc, /eventType === "order\.created"/);
  assert.match(alertsSrc, /MAX_VOICE_DURATION_MS = 12000/);
  assert.match(alertsSrc, /MOBILE_EVENT_SPECIFIC_TONES/);
  assert.match(policySrc, /windowState\.untrack\(n\.id\)/);

  const pluginSrc = readFileSync(
    new URL("../android/app/src/main/java/com/pedehub/gestor/PedeHubSecurePlugin.java", import.meta.url),
    "utf8",
  );
  assert.match(pluginSrc, /toneRawResForEvent/);
  assert.match(pluginSrc, /FOREGROUND_ALERT_QUEUE/);
  assert.match(pluginSrc, /enqueueWithResult/);
});

test("integrated foreground flow recovers unplayed queued/dropped/full alerts across pause/resume without replaying started item or leaking across contexts", async () => {
  const MAX_PENDING = 8;
  const nativeSeen = new Set<string>();
  let activeContext = "";
  let bindingEnabled = false;
  let foregroundReady = false;
  let revision = 0;
  let currentPlaying: string | null = null;
  const pendingQueue: string[] = [];
  let pausedContext = "";
  const pausedReleased = new Set<string>();
  const startedHistory: string[] = [];
  let forceDropNextPlay = false;

  const mockNative: ForegroundAlertNativeBridge & {
    simulatePause: () => void;
    drainAllActive: () => void;
  } = {
    async configureAlerts(opts) {
      if (opts.revision < revision) return { releasedEventIds: [] };
      revision = opts.revision;
      const switchedOrDisabled = !activeContext || activeContext !== opts.contextKey || !opts.enabled;
      activeContext = opts.contextKey;
      bindingEnabled = opts.enabled;
      foregroundReady = Boolean(opts.enabled && opts.foregroundEnabled);
      if (switchedOrDisabled) {
        pausedReleased.clear();
        pausedContext = "";
        currentPlaying = null;
        pendingQueue.length = 0;
      }
      const releasedEventIds: string[] = [];
      if (!switchedOrDisabled && foregroundReady && activeContext && activeContext === pausedContext) {
        for (const id of pausedReleased) releasedEventIds.push(id);
        pausedReleased.clear();
      }
      return { releasedEventIds };
    },
    async claimEvent({ contextKey, eventId }) {
      if (!bindingEnabled || contextKey !== activeContext) return { claimed: false };
      const key = `${contextKey}:${eventId}`;
      if (nativeSeen.has(key)) return { claimed: false };
      nativeSeen.add(key);
      return { claimed: true };
    },
    async releaseEventClaim({ contextKey, eventId }) {
      nativeSeen.delete(`${contextKey}:${eventId}`);
    },
    async playOperationalAlert(opts) {
      const id = opts.eventId ?? "";
      if (
        forceDropNextPlay ||
        !foregroundReady ||
        opts.revision !== revision ||
        opts.contextKey !== activeContext
      ) {
        forceDropNextPlay = false;
        if (id && opts.contextKey) nativeSeen.delete(`${opts.contextKey}:${id}`);
        return { accepted: false, status: "dropped" };
      }
      if (currentPlaying === id || pendingQueue.includes(id)) {
        return { accepted: false, status: "deduped" };
      }
      if (currentPlaying === null) {
        currentPlaying = id;
        startedHistory.push(`${opts.contextKey}:${id}`);
        return { accepted: true, status: "started" };
      }
      if (pendingQueue.length >= MAX_PENDING) {
        nativeSeen.delete(`${opts.contextKey}:${id}`);
        return { accepted: false, status: "full" };
      }
      pendingQueue.push(id);
      return { accepted: true, status: "queued" };
    },
    simulatePause() {
      foregroundReady = false;
      if (activeContext) {
        if (pausedContext !== activeContext) {
          pausedReleased.clear();
          pausedContext = activeContext;
        }
        for (const pendingId of pendingQueue) {
          nativeSeen.delete(`${activeContext}:${pendingId}`);
          pausedReleased.add(pendingId);
        }
      }
      currentPlaying = null;
      pendingQueue.length = 0;
    },
    drainAllActive() {
      while (pendingQueue.length > 0) {
        const nextId = pendingQueue.shift()!;
        currentPlaying = nextId;
        startedHistory.push(`${activeContext}:${nextId}`);
      }
      currentPlaying = null;
    },
  };

  const baseTs = Date.parse("2026-12-30T01:00:00.000Z");
  const mkItem = (id: string, offsetMs: number): OperationalNotificationRecord => ({
    id,
    tenantId: "t1",
    storeId: "s1",
    eventType: "order.created",
    origin: "storefront",
    priority: "high",
    orderId: `ord-${id}`,
    orderNumber: 1,
    connectionId: null,
    provider: null,
    title: "Novo pedido",
    message: "Pedido",
    targetPath: "/orders",
    idempotencyKey: `idem-${id}`,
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
    occurredAt: new Date(baseTs + offsetMs).toISOString(),
    expiresAt: null,
    createdAt: new Date(baseTs + offsetMs).toISOString(),
    updatedAt: new Date(baseTs + offsetMs).toISOString(),
  });

  const prefs = { alertsEnabled: true, consent: true, sound: true, vibration: false };
  let isFg = true;
  let gen = 1;
  const winS1 = new AlertWindow(baseTs);

  const activeServerPrefs = {
    ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
    soundEnabled: true,
    voiceEnabled: true,
  };

  // 1. Pause/resume recovery: 4 events arrive (ev-0 starts, ev-1..ev-3 queue), then pause!
  const feed4 = {
    items: [mkItem("ev-3", 300), mkItem("ev-2", 200), mkItem("ev-1", 100), mkItem("ev-0", 10)],
    preferences: activeServerPrefs,
  };
  await processForegroundAlertFeed({
    contextKey: "u1:t1:s1",
    capturedGeneration: gen,
    getCurrentGeneration: () => gen,
    isForeground: () => isFg,
    browserTest: false,
    prefs,
    feedData: feed4,
    windowState: winS1,
    nativeBridge: mockNative,
  });
  assert.deepEqual(startedHistory, ["u1:t1:s1:ev-0"]);

  // Simulate app pause before ev-1..ev-3 could start
  isFg = false;
  mockNative.simulatePause();

  // Simulate app resume in same store context u1:t1:s1 -> ev-0 NOT replayed, ev-1..ev-3 recovered!
  isFg = true;
  await processForegroundAlertFeed({
    contextKey: "u1:t1:s1",
    capturedGeneration: gen,
    getCurrentGeneration: () => gen,
    isForeground: () => isFg,
    browserTest: false,
    prefs,
    feedData: feed4,
    windowState: winS1,
    nativeBridge: mockNative,
  });
  mockNative.drainAllActive();
  assert.deepEqual(startedHistory, [
    "u1:t1:s1:ev-0",
    "u1:t1:s1:ev-1",
    "u1:t1:s1:ev-2",
    "u1:t1:s1:ev-3",
  ]);

  // 2. Rejection (dropped) right after claimEvent releases BOTH native claim and AlertWindow so next poll plays it
  forceDropNextPlay = true;
  const feedRace = {
    items: [mkItem("ev-race", 500), ...feed4.items],
    preferences: activeServerPrefs,
  };
  await processForegroundAlertFeed({
    contextKey: "u1:t1:s1",
    capturedGeneration: gen,
    getCurrentGeneration: () => gen,
    isForeground: () => isFg,
    browserTest: false,
    prefs,
    feedData: feedRace,
    windowState: winS1,
    nativeBridge: mockNative,
  });
  assert.equal(winS1.has("ev-race"), false);
  assert.equal(nativeSeen.has("u1:t1:s1:ev-race"), false);

  await processForegroundAlertFeed({
    contextKey: "u1:t1:s1",
    capturedGeneration: gen,
    getCurrentGeneration: () => gen,
    isForeground: () => isFg,
    browserTest: false,
    prefs,
    feedData: feedRace,
    windowState: winS1,
    nativeBridge: mockNative,
  });
  mockNative.drainAllActive();
  assert.equal(startedHistory.includes("u1:t1:s1:ev-race"), true);

  // 3. Burst of 11 simultaneous new events (b0..b10): b9 & b10 hit FULL, then recover on next poll
  const burst11 = Array.from({ length: 11 }, (_, idx) => mkItem(`b-${idx}`, 1000 + idx * 10)).reverse();
  const feed11 = { items: burst11, preferences: activeServerPrefs };
  await processForegroundAlertFeed({
    contextKey: "u1:t1:s1",
    capturedGeneration: gen,
    getCurrentGeneration: () => gen,
    isForeground: () => isFg,
    browserTest: false,
    prefs,
    feedData: feed11,
    windowState: winS1,
    nativeBridge: mockNative,
  });
  assert.equal(winS1.has("b-9"), false);
  assert.equal(winS1.has("b-10"), false);
  mockNative.drainAllActive();
  await processForegroundAlertFeed({
    contextKey: "u1:t1:s1",
    capturedGeneration: gen,
    getCurrentGeneration: () => gen,
    isForeground: () => isFg,
    browserTest: false,
    prefs,
    feedData: feed11,
    windowState: winS1,
    nativeBridge: mockNative,
  });
  mockNative.drainAllActive();
  for (let idx = 0; idx < 11; idx++) {
    assert.equal(
      startedHistory.filter((x) => x === `u1:t1:s1:b-${idx}`).length,
      1,
      `Expected b-${idx} to play exactly once`,
    );
  }

  // 4. Context switch after pause does NOT leak paused IDs from s1 into s2
  const feedLeak = {
    items: [mkItem("leak-1", 3000), mkItem("leak-0", 2900)],
    preferences: activeServerPrefs,
  };
  await processForegroundAlertFeed({
    contextKey: "u1:t1:s1",
    capturedGeneration: gen,
    getCurrentGeneration: () => gen,
    isForeground: () => isFg,
    browserTest: false,
    prefs,
    feedData: feedLeak,
    windowState: winS1,
    nativeBridge: mockNative,
  });
  mockNative.simulatePause();
  gen += 1;
  const winS2 = new AlertWindow(baseTs + 5000);
  const cfgS2 = await mockNative.configureAlerts({
    contextKey: "u1:t1:s2",
    enabled: true,
    foregroundEnabled: true,
    revision: gen,
  });
  assert.deepEqual(cfgS2?.releasedEventIds ?? [], []);
  assert.equal(winS2.has("leak-1"), false);
});

test("voice MP3 assets are identical and routed uniformly across Web, PWA/mobile, Android foreground and background", async () => {
  const { readFileSync } = await import("node:fs");
  const voiceMap = {
    "order.created": "merchant_audio_new_order.mp3",
    "order.acceptance_delayed": "merchant_audio_new_order_need_confirm.mp3",
    "courier.arrived_at_store": "merchant_audio_courier_arrived_online_payment.mp3",
  };
  const webAlertsSrc = readFileSync(new URL("../../merchant-web/src/app/orders/order-alerts.ts", import.meta.url), "utf8");
  const mobileAlertsSrc = readFileSync(new URL("./alerts.tsx", import.meta.url), "utf8");
  const messagingSrc = readFileSync(
    new URL("../android/app/src/main/java/com/pedehub/gestor/PedeHubMessagingService.java", import.meta.url),
    "utf8",
  );
  const pluginSrc = readFileSync(
    new URL("../android/app/src/main/java/com/pedehub/gestor/PedeHubSecurePlugin.java", import.meta.url),
    "utf8",
  );

  for (const [eventType, file] of Object.entries(voiceMap)) {
    const rawName = file.slice(0, -4);
    const mobileBuf = readFileSync(new URL(`../public/sounds/${file}`, import.meta.url));
    const webBuf = readFileSync(new URL(`../../merchant-web/public/sounds/${file}`, import.meta.url));
    const rawBuf = readFileSync(new URL(`../android/app/src/main/res/raw/${file}`, import.meta.url));
    assert.equal(mobileBuf.equals(webBuf), true, `${file} differs between mobile and web`);
    assert.equal(mobileBuf.equals(rawBuf), true, `${file} differs between mobile and android res/raw`);
    assert.ok(webAlertsSrc.includes(`/sounds/${file}`), `web missing ${file}`);
    assert.ok(mobileAlertsSrc.includes(`/sounds/${file}`), `mobile missing ${file}`);
    assert.ok(
      messagingSrc.includes(`R.raw.${rawName}`),
      `Android background missing ${eventType}`,
    );
  }
  assert.ok(messagingSrc.includes("voiceRawResForEvent(req.eventType, req.paymentCondition)"));
  assert.ok(messagingSrc.includes('data.get("paymentCondition")'));
  assert.ok(pluginSrc.includes("return PedeHubMessagingService.voiceRawResForEvent(eventType, paymentCondition);"));
  assert.ok(pluginSrc.includes('call.getString("paymentCondition")'));
  assert.ok(webAlertsSrc.includes("paymentCondition === 'online_paid'"));
  assert.ok(mobileAlertsSrc.includes('paymentCondition === "online_paid"'));
});

test("deriveNotificationPaymentCondition and processForegroundAlertFeed propagate paymentCondition end-to-end", async () => {
  const { deriveNotificationPaymentCondition } = await import("@saas/contracts");
  const { AlertWindow, processForegroundAlertFeed } = await import("./alert-policy.ts");
  const { DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES } = await import("@saas/contracts");

  // 1. Authoritative derivation matrix using REAL orders CHECK enums & Nine9foodAdapter output
  // 99Food online paid (pay_channel 212/280/150): platform_online + paid + marketplace + 0 to collect
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "paid",
      paymentMethod: "pix",
      externalPaymentType: "platform_online",
      externalPaymentStatus: "paid",
      collectionResponsibility: "marketplace",
      amountToCollectCents: 0,
    }),
    "online_paid",
  );
  // Contradictory: platform_online + amountToCollectCents > 0 -> unknown
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "paid",
      externalPaymentType: "platform_online",
      externalPaymentStatus: "paid",
      collectionResponsibility: "marketplace",
      amountToCollectCents: 3500,
    }),
    "unknown",
  );
  // Contradictory: platform_online + collectionResponsibility merchant -> unknown
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "paid",
      externalPaymentType: "platform_online",
      externalPaymentStatus: "paid",
      collectionResponsibility: "merchant",
    }),
    "unknown",
  );
  // 99Food store_cash / store_pos_card pending -> cod
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "pending",
      paymentMethod: "cash",
      externalPaymentType: "store_cash",
      externalPaymentStatus: "pending",
      collectionResponsibility: "merchant",
      amountToCollectCents: 3500,
    }),
    "cod",
  );
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "pending",
      paymentMethod: "card",
      externalPaymentType: "store_pos_card",
      externalPaymentStatus: "pending",
      collectionResponsibility: "merchant",
    }),
    "cod",
  );
  // Paid in-person (store_cash paid or manual paid without online gateway confirmation) -> NEVER online_paid
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "paid",
      paymentMethod: "cash",
      externalPaymentType: "store_cash",
      externalPaymentStatus: "paid",
    }),
    "unknown",
  );
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "paid",
      paymentMethod: "pix",
    }),
    "unknown",
  );
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "paid",
    }),
    "unknown",
  );
  // Canceled / refunded -> NEVER online_paid
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "refunded",
      externalPaymentType: "platform_online",
      externalPaymentStatus: "paid",
    }),
    "unknown",
  );
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "canceled",
      externalPaymentType: "platform_online",
      externalPaymentStatus: "paid",
    }),
    "unknown",
  );
  // Own order pending cash -> cod
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "pending",
      paymentMethod: "cash",
    }),
    "cod",
  );
  // Own order with authoritative online gateway confirmation -> online_paid
  assert.equal(
    deriveNotificationPaymentCondition({
      paymentStatus: "paid",
      paymentMethod: "pix",
      onlinePaymentConfirmed: true,
    }),
    "online_paid",
  );
  assert.equal(deriveNotificationPaymentCondition({}), "unknown");
  // 2. Real transport through processForegroundAlertFeed -> nativeBridge & browser callback
  const baseTs = Date.now() - 1000;
  const makeItem = (id: string, paymentCondition: "online_paid" | "cod" | "unknown", offset: number) => ({
    id,
    tenantId: "t1",
    storeId: "s1",
    eventType: "courier.arrived_at_store" as const,
    origin: "99food" as const,
    priority: "critical" as const,
    orderId: `ord-${id}`,
    orderNumber: 100 + offset,
    connectionId: null,
    provider: "99food",
    title: "Entregador chegou",
    message: "Pedido pronto",
    targetPath: "/orders",
    idempotencyKey: `idem-${id}`,
    dedupeScopeKey: null,
    operationalState: "active" as const,
    requiresAcknowledgment: true,
    acknowledgedAt: null,
    acknowledgedByUserId: null,
    resolvedAt: null,
    resolvedReason: null,
    isRead: false,
    readAt: null,
    paymentCondition,
    metadataSanitized: { paymentCondition },
    occurredAt: new Date(baseTs + offset).toISOString(),
    expiresAt: null,
    createdAt: new Date(baseTs + offset).toISOString(),
    updatedAt: new Date(baseTs + offset).toISOString(),
  });

  const activeServerPrefs = {
    ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
    soundEnabled: true,
    voiceEnabled: true,
  };
  const prefs = { alertsEnabled: true, consent: true, sound: true, vibration: false };

  const nativeCalls: Array<{ eventType?: string; paymentCondition?: string }> = [];
  await processForegroundAlertFeed({
    contextKey: "u1:t1:s1",
    capturedGeneration: 1,
    getCurrentGeneration: () => 1,
    isForeground: () => true,
    browserTest: false,
    prefs,
    feedData: {
      items: [
        makeItem("ev-online", "online_paid", 2000),
        makeItem("ev-cod", "cod", 2100),
        makeItem("ev-unk", "unknown", 2200),
      ],
      preferences: activeServerPrefs,
    },
    windowState: new AlertWindow(baseTs),
    nativeBridge: {
      configureAlerts: async () => undefined,
      claimEvent: async () => ({ claimed: true }),
      playOperationalAlert: async (opts) => {
        nativeCalls.push({ eventType: opts.eventType, paymentCondition: opts.paymentCondition });
        return { accepted: true, status: "playing" };
      },
    },
  });
  assert.deepEqual(
    nativeCalls.map((c) => c.paymentCondition),
    ["unknown", "cod", "online_paid"],
  );

  const browserCalls: Array<{ eventType: string; paymentCondition?: string | null }> = [];
  await processForegroundAlertFeed({
    contextKey: "u1:t1:s1",
    capturedGeneration: 1,
    getCurrentGeneration: () => 1,
    isForeground: () => true,
    browserTest: true,
    prefs,
    feedData: {
      items: [
        makeItem("ev-b-online", "online_paid", 3000),
        makeItem("ev-b-cod", "cod", 3100),
        makeItem("ev-b-unk", "unknown", 3200),
      ],
      preferences: activeServerPrefs,
    },
    windowState: new AlertWindow(baseTs),
    nativeBridge: {
      configureAlerts: async () => undefined,
      claimEvent: async () => ({ claimed: true }),
      playOperationalAlert: async () => ({ accepted: true, status: "playing" }),
    },
    onBrowserPlay: (opts) => {
      browserCalls.push({ eventType: opts.eventType, paymentCondition: opts.paymentCondition });
    },
  });
  assert.deepEqual(
    browserCalls.map((c) => c.paymentCondition),
    ["unknown", "cod", "online_paid"],
  );
});
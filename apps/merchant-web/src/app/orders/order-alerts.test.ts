import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_SOUND_PROFILES,
  getOperationalVoiceAnnouncement,
  type OperationalNotificationRecord,
} from '@saas/contracts';
import {
  buildOperationalAlertDedupeKey,
  claimBrowserNotificationDedupeKey,
  claimOperationalSoundDedupeKey,
  clearSharedInTabDedupeForTesting,
  detectNewOperationalNotifications,
  getAlertToneSequence,
  getBrowserNotificationCapability,
  getNotificationPollDecision,
  HIDDEN_NOTIFICATION_POLL_INTERVAL_MS,
  isAlertSnoozed,
  isEventSoundEnabled,
  loadCachedOperationalAlertPreferences,
  OrderAlertController,
  resolveDeviceNotificationUiState,
  saveCachedOperationalAlertPreferences,
  shouldEmitNativeBrowserNotification,
  showNativeBrowserNotification,
  VISIBLE_NOTIFICATION_POLL_INTERVAL_MS,
  type SpeechPlaybackAdapter,
  type StorageLike,
} from './order-alerts.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function makeFakeAudioWindow() {
  const scheduledOscs: Array<{ type: string; frequency: number; startAt: number; stopAt: number }> = [];

  class FakeAudioContext {
    state: AudioContextState = 'running';
    currentTime = 1;
    destination = {};
    async resume() {
      this.state = 'running';
    }
    async close() {
      this.state = 'closed';
    }
    createOscillator() {
      const record = { type: 'sine', frequency: 0, startAt: 0, stopAt: 0 };
      scheduledOscs.push(record);
      return {
        get type() {
          return record.type;
        },
        set type(value: string) {
          record.type = value;
        },
        frequency: {
          setValueAtTime(val: number) {
            record.frequency = val;
          },
        },
        connect() {},
        start(when = 0) {
          record.startAt = when;
        },
        stop(when = 0) {
          record.stopAt = when;
        },
      };
    }
    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          linearRampToValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
      };
    }
  }

  return {
    scheduledOscs,
    windowStub: {
      AudioContext: FakeAudioContext,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
    },
  };
}

async function withFakeWindow<T>(
  windowStub: Record<string, unknown>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = windowStub;
  try {
    return await fn();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
}

function makeNotification(
  overrides: Partial<OperationalNotificationRecord>,
): OperationalNotificationRecord {
  return {
    id: overrides.id ?? '10000000-0000-4000-8000-000000000001',
    tenantId: overrides.tenantId ?? 'tenant-a',
    storeId: overrides.storeId ?? 'store-a1',
    eventType: overrides.eventType ?? 'order.created',
    origin: overrides.origin ?? '99food',
    priority: overrides.priority ?? 'high',
    orderId: overrides.orderId ?? 'ord-1',
    orderNumber: overrides.orderNumber ?? 101,
    connectionId: overrides.connectionId ?? null,
    provider: overrides.provider ?? '99food',
    title: overrides.title ?? 'Novo pedido #101',
    message: overrides.message ?? '99Food · Entrega',
    targetPath: overrides.targetPath ?? '/orders?orderId=ord-1',
    idempotencyKey: overrides.idempotencyKey ?? `key-${overrides.id ?? '1'}`,
    dedupeScopeKey: overrides.dedupeScopeKey ?? null,
    operationalState: overrides.operationalState ?? 'active',
    requiresAcknowledgment: overrides.requiresAcknowledgment ?? true,
    acknowledgedAt: overrides.acknowledgedAt ?? null,
    acknowledgedByUserId: overrides.acknowledgedByUserId ?? null,
    resolvedAt: overrides.resolvedAt ?? null,
    resolvedReason: overrides.resolvedReason ?? null,
    isRead: overrides.isRead ?? false,
    readAt: overrides.readAt ?? null,
    metadataSanitized: overrides.metadataSanitized ?? null,
    occurredAt: overrides.occurredAt ?? '2026-11-16T12:00:00.000Z',
    expiresAt: overrides.expiresAt ?? null,
    createdAt: overrides.createdAt ?? '2026-11-16T12:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-11-16T12:00:00.000Z',
  };
}

test('all 4 sound profiles and event types map to distinct Web Audio tone signatures', () => {
  const profileSignatures = ALERT_SOUND_PROFILES.map((profile) =>
    getAlertToneSequence('order.created', profile)
      .map((note) => `${note.frequency}:${note.type}`)
      .join(','),
  );
  assert.equal(new Set(profileSignatures).size, 4);

  const eventSignatures = (
    [
      'order.created',
      'courier.arrived_at_store',
      'order.canceled',
      'order.ready',
      'integration.degraded',
      'integration.recovered',
    ] as const
  ).map((eventType) =>
    getAlertToneSequence(eventType, 'classic_chime')
      .map((note) => `${note.frequency}:${note.offsetSec}`)
      .join(','),
  );
  assert.equal(new Set(eventSignatures).size, 6);
});

test('detectNewOperationalNotifications avoids initial-load sound storm and orders arrivals chronologically', () => {
  const existing1 = makeNotification({
    id: 'n-1',
    occurredAt: '2026-11-16T12:00:00.000Z',
  });
  const existing2 = makeNotification({
    id: 'n-2',
    occurredAt: '2026-11-16T12:01:00.000Z',
  });

  const initial = detectNewOperationalNotifications(null, [existing2, existing1]);
  assert.equal(initial.isInitialLoad, true);
  assert.deepEqual(initial.newlyArrived, []);
  assert.equal(initial.nextSeenIds.has('n-1'), true);
  assert.equal(initial.nextSeenIds.has('n-2'), true);

  const newLater = makeNotification({
    id: 'n-4',
    eventType: 'courier.arrived_at_store',
    occurredAt: '2026-11-16T12:05:00.000Z',
  });
  const newEarlier = makeNotification({
    id: 'n-3',
    eventType: 'order.created',
    occurredAt: '2026-11-16T12:03:00.000Z',
  });
  const alreadyRead = makeNotification({
    id: 'n-5',
    isRead: true,
    occurredAt: '2026-11-16T12:04:00.000Z',
  });
  const resolved = makeNotification({
    id: 'n-6',
    operationalState: 'resolved',
    occurredAt: '2026-11-16T12:04:30.000Z',
  });

  const poll = detectNewOperationalNotifications(initial.nextSeenIds, [
    newLater,
    resolved,
    alreadyRead,
    newEarlier,
    existing1,
  ]);
  assert.equal(poll.isInitialLoad, false);
  assert.deepEqual(
    poll.newlyArrived.map((item) => item.id),
    ['n-3', 'n-4'],
  );
});

test('snooze and per-event toggles suppress or allow notifications accurately', async () => {
  clearSharedInTabDedupeForTesting();
  const storage = createMemoryStorage();
  let currentNow = Date.parse('2026-11-16T12:00:00.000Z');
  const { scheduledOscs, windowStub } = makeFakeAudioWindow();

  assert.equal(isAlertSnoozed('2026-11-16T12:15:00.000Z', currentNow), true);
  assert.equal(isAlertSnoozed('2026-11-16T11:59:59.000Z', currentNow), false);
  assert.equal(isAlertSnoozed(null, currentNow), false);

  await withFakeWindow(windowStub, async () => {
    const controller = new OrderAlertController({
      storage,
      nowMs: () => currentNow,
      useSharedInTabDedupe: false,
    });
    controller.syncOperationalPreferences({
      soundEnabled: true,
      soundVolume: 0.7,
      courierArrivedSoundEnabled: false,
      snoozedUntil: '2026-11-16T12:10:00.000Z',
    });

    const snoozedOrder = makeNotification({ id: 'snoozed-1', orderId: 'ord-s1' });
    const resSnoozed = await controller.playOperationalNotificationAlert(snoozedOrder, {
      tenantId: 't1',
      storeId: 's1',
    });
    assert.equal(resSnoozed.played, false);
    assert.equal(scheduledOscs.length, 0);

    // Expirar soneca
    currentNow = Date.parse('2026-11-16T12:11:00.000Z');

    // Courier desativado por tipo
    const arrival = makeNotification({
      id: 'arr-disabled',
      eventType: 'courier.arrived_at_store',
      orderId: 'ord-s2',
    });
    assert.equal(isEventSoundEnabled(controller.getOperationalPreferences(), arrival.eventType), false);
    const resDisabledType = await controller.playOperationalNotificationAlert(arrival, {
      tenantId: 't1',
      storeId: 's1',
    });
    assert.equal(resDisabledType.played, false);

    const allowedOrder = makeNotification({ id: 'allowed-1', orderId: 'ord-s3' });
    const resAllowed = await controller.playOperationalNotificationAlert(allowedOrder, {
      tenantId: 't1',
      storeId: 's1',
    });
    assert.equal(resAllowed.played, true);
    assert.equal(scheduledOscs.length > 0, true);
    controller.dispose();
  });
});

test('deduplication coordinates in-tab controllers and multiple browser tabs without dropping distinct events', async () => {
  clearSharedInTabDedupeForTesting();
  const sharedStorage = createMemoryStorage();
  let currentNow = 10_000;

  // Chaves distintas nunca colidem no mesmo storage
  const kOrder = buildOperationalAlertDedupeKey('order.created', 't1', 's1', 'ord-1');
  const kArrival = buildOperationalAlertDedupeKey('courier.arrived_at_store', 't1', 's1', 'notif-1');
  assert.equal(claimOperationalSoundDedupeKey(kOrder, { storage: sharedStorage, nowMs: currentNow }), true);
  assert.equal(claimOperationalSoundDedupeKey(kArrival, { storage: sharedStorage, nowMs: currentNow }), true);
  assert.equal(claimOperationalSoundDedupeKey(kOrder, { storage: sharedStorage, nowMs: currentNow + 1000 }), false);
  // Expira após janela de dedupe (15s)
  assert.equal(claimOperationalSoundDedupeKey(kOrder, { storage: sharedStorage, nowMs: currentNow + 20_000 }), true);

  const { scheduledOscs, windowStub } = makeFakeAudioWindow();
  await withFakeWindow(windowStub, async () => {
    // Mesmo tab: OrdersPage controller e NotificationCenter controller
    const ordersPageCtrl = new OrderAlertController({ storage: sharedStorage, nowMs: () => currentNow });
    const bellCtrl = new OrderAlertController({ storage: sharedStorage, nowMs: () => currentNow });
    ordersPageCtrl.syncOperationalPreferences({ soundEnabled: true, soundVolume: 0.8 });
    bellCtrl.syncOperationalPreferences({ soundEnabled: true, soundVolume: 0.8 });

    const r1 = await ordersPageCtrl.playNewOrderAlertForOrders('t1', 's1', ['ord-shared']);
    const r2 = await bellCtrl.playOperationalNotificationAlert(
      makeNotification({ id: 'notif-shared', eventType: 'order.created', orderId: 'ord-shared' }),
      { tenantId: 't1', storeId: 's1' },
    );
    assert.equal(r1.played, true);
    assert.equal(r1.deduplicated, false);
    assert.equal(r2.played, false);
    assert.equal(r2.deduplicated, true);

    // Duas abas distintas compartilhando localStorage
    currentNow += 30_000;
    const tab1 = new OrderAlertController({
      storage: sharedStorage,
      tabId: 'tab-1',
      useSharedInTabDedupe: false,
      nowMs: () => currentNow,
    });
    const tab2 = new OrderAlertController({
      storage: sharedStorage,
      tabId: 'tab-2',
      useSharedInTabDedupe: false,
      nowMs: () => currentNow,
    });
    tab1.syncOperationalPreferences({ soundEnabled: true });
    tab2.syncOperationalPreferences({ soundEnabled: true });

    const t1 = await tab1.playNewOrderAlertForOrders('t1', 's1', ['ord-cross-tab']);
    const t2 = await tab2.playNewOrderAlertForOrders('t1', 's1', ['ord-cross-tab']);
    assert.equal(t1.played, true);
    assert.equal(t2.played, false);
    assert.equal(t2.deduplicated, true);
    assert.equal(scheduledOscs.length > 0, true);

    ordersPageCtrl.dispose();
    bellCtrl.dispose();
    tab1.dispose();
    tab2.dispose();
  });
});

test('pt-BR voice queue speaks strictly sequentially without PII and falls back to Web Audio when speech fails', async () => {
  clearSharedInTabDedupeForTesting();
  const storage = createMemoryStorage();

  // Confirma zero PII nas frases de voz
  const phrases = [
    getOperationalVoiceAnnouncement('order.created', '99food'),
    getOperationalVoiceAnnouncement('courier.arrived_at_store', '99food'),
    getOperationalVoiceAnnouncement('courier.arrived_at_store', 'ifood'),
    getOperationalVoiceAnnouncement('order.canceled', 'pos'),
    getOperationalVoiceAnnouncement('order.ready', 'storefront'),
    getOperationalVoiceAnnouncement('integration.degraded', '99food'),
  ];
  assert.deepEqual(phrases, [
    'Novo pedido recebido.',
    'Entregador da 99Food chegou.',
    'Entregador do iFood chegou.',
    'Pedido cancelado.',
    'Pedido pronto.',
    'Atenção: integração precisa de verificação.',
  ]);

  const timeline: string[] = [];
  const fakeSpeech: SpeechPlaybackAdapter = {
    async speak(text, opts) {
      assert.equal(opts.lang, 'pt-BR');
      timeline.push(`start:${text}`);
      await new Promise((r) => setTimeout(r, 15));
      timeline.push(`end:${text}`);
      return true;
    },
  };

  const controller = new OrderAlertController({
    storage,
    useSharedInTabDedupe: false,
    speechAdapter: fakeSpeech,
  });
  controller.syncOperationalPreferences({ soundEnabled: true, voiceEnabled: true, voiceVolume: 0.9 });

  await Promise.all([
    controller.enqueueVoiceAnnouncement('Novo pedido recebido.'),
    controller.enqueueVoiceAnnouncement('Entregador da 99Food chegou.'),
  ]);
  assert.deepEqual(timeline, [
    'start:Novo pedido recebido.',
    'end:Novo pedido recebido.',
    'start:Entregador da 99Food chegou.',
    'end:Entregador da 99Food chegou.',
  ]);
  controller.dispose();

  // Fallback para Web Audio quando speechSynthesis está indisponível ou retorna false
  const { scheduledOscs, windowStub } = makeFakeAudioWindow();
  await withFakeWindow(windowStub, async () => {
    const fallbackCtrl = new OrderAlertController({
      storage,
      useSharedInTabDedupe: false,
      speechAdapter: null,
    });
    fallbackCtrl.syncOperationalPreferences({
      soundEnabled: false,
      newOrderSoundEnabled: true,
      voiceEnabled: true,
    });

    const voiceRes = await fallbackCtrl.testVoice();
    assert.equal(voiceRes.spoke, false);
    assert.equal(voiceRes.fallbackPlayed, true);
    assert.equal(scheduledOscs.length > 0, true);
    fallbackCtrl.dispose();
  });
});

test('bounded repeat scheduler stops after maxRepeatCount and cancels immediately when order leaves pending or disposes', async () => {
  clearSharedInTabDedupeForTesting();
  const storage = createMemoryStorage();
  const { scheduledOscs, windowStub } = makeFakeAudioWindow();

  await withFakeWindow(windowStub, async () => {
    const controller = new OrderAlertController({
      storage,
      useSharedInTabDedupe: false,
      repeatIntervalMsOverride: 10,
      speechAdapter: null,
    });
    controller.syncOperationalPreferences({
      soundEnabled: true,
      soundVolume: 0.5,
      repeatNewOrderUntilAccepted: true,
      repeatIntervalSeconds: 15,
      maxRepeatCount: 2,
    });

    // Inicia repetição para 2 pedidos
    assert.equal(controller.scheduleOrderRepeat('ord-r1'), true);
    assert.equal(controller.scheduleOrderRepeat('ord-r2'), true);
    assert.deepEqual(controller.getActiveRepeatOrderIds().sort(), ['ord-r1', 'ord-r2']);

    // Aceita ord-r2 imediatamente
    assert.equal(controller.stopOrderRepeat('ord-r2'), true);
    assert.deepEqual(controller.getActiveRepeatOrderIds(), ['ord-r1']);

    // Aguarda 2 repetições de ord-r1 (~35ms total porque minRepeatIntervalMs=10 no teste)
    await new Promise((r) => setTimeout(r, 45));
    assert.deepEqual(controller.getActiveRepeatOrderIds(), []);
    assert.equal(scheduledOscs.length > 0, true);

    // Testa reconcileActiveOrderRepeats + dispose sem timers pendentes
    controller.scheduleOrderRepeat('ord-r3');
    controller.scheduleOrderRepeat('ord-r4');
    controller.reconcileActiveOrderRepeats(['ord-r4']);
    assert.deepEqual(controller.getActiveRepeatOrderIds(), ['ord-r4']);
    controller.dispose();
    assert.deepEqual(controller.getActiveRepeatOrderIds(), []);
  });
});

test('operational alert preferences cache is strictly scoped per userId/tenantId/storeId', () => {
  const storage = createMemoryStorage();
  saveCachedOperationalAlertPreferences(
    { userId: 'u1', tenantId: 't1', storeId: 's1' },
    { soundEnabled: true, soundProfile: 'urgent_pulse', voiceEnabled: true },
    storage,
  );

  const s1 = loadCachedOperationalAlertPreferences({ userId: 'u1', tenantId: 't1', storeId: 's1' }, storage);
  const s2 = loadCachedOperationalAlertPreferences({ userId: 'u1', tenantId: 't1', storeId: 's2' }, storage);
  const u2 = loadCachedOperationalAlertPreferences({ userId: 'u2', tenantId: 't1', storeId: 's1' }, storage);

  assert.equal(s1.soundEnabled, true);
  assert.equal(s1.soundProfile, 'urgent_pulse');
  assert.equal(s1.voiceEnabled, true);

  assert.equal(s2.soundEnabled, false);
  assert.equal(s2.soundProfile, 'classic_chime');
  assert.equal(u2.soundEnabled, false);
});

test('MVP-10.3: estrategia controlada de polling em aba visivel, aba oculta, retorno de visibilidade e sem permissao', () => {
  const basePrefs = {
    browserNotificationsEnabled: true,
    soundEnabled: false,
    voiceEnabled: false,
    snoozedUntil: null,
  };

  // 1. Aba visivel: polling a cada 8s e nao duplica toast nativo do SO no polling comum
  const visibleWait = getNotificationPollDecision({
    documentHidden: false,
    elapsedSinceLastPollMs: 4_000,
    preferences: basePrefs,
    notificationPermission: 'granted',
  });
  assert.equal(visibleWait.mode, 'visible');
  assert.equal(visibleWait.effectiveIntervalMs, VISIBLE_NOTIFICATION_POLL_INTERVAL_MS);
  assert.equal(visibleWait.shouldPoll, false);

  const visibleDue = getNotificationPollDecision({
    documentHidden: false,
    elapsedSinceLastPollMs: VISIBLE_NOTIFICATION_POLL_INTERVAL_MS,
    preferences: basePrefs,
    notificationPermission: 'granted',
  });
  assert.equal(visibleDue.shouldPoll, true);
  assert.equal(
    shouldEmitNativeBrowserNotification({
      preferences: basePrefs,
      notificationPermission: 'granted',
      documentHidden: false,
      isVisibilityReturnCatchUp: false,
    }),
    false,
  );

  // 2. Aba oculta com permissao concedida: cadencia reduzida (30s) e permissao para Notification nativa
  const hiddenThrottledEarly = getNotificationPollDecision({
    documentHidden: true,
    elapsedSinceLastPollMs: VISIBLE_NOTIFICATION_POLL_INTERVAL_MS,
    preferences: basePrefs,
    notificationPermission: 'granted',
  });
  assert.equal(hiddenThrottledEarly.mode, 'hidden_throttled');
  assert.equal(hiddenThrottledEarly.effectiveIntervalMs, HIDDEN_NOTIFICATION_POLL_INTERVAL_MS);
  assert.equal(hiddenThrottledEarly.shouldPoll, false);

  const hiddenThrottledDue = getNotificationPollDecision({
    documentHidden: true,
    elapsedSinceLastPollMs: HIDDEN_NOTIFICATION_POLL_INTERVAL_MS,
    preferences: basePrefs,
    notificationPermission: 'granted',
  });
  assert.equal(hiddenThrottledDue.shouldPoll, true);
  assert.equal(
    shouldEmitNativeBrowserNotification({
      preferences: basePrefs,
      notificationPermission: 'granted',
      documentHidden: true,
    }),
    true,
  );

  // 3. Retorno de visibilidade (catch-up imediato apos throttling/suspensao de timer do navegador)
  assert.equal(
    shouldEmitNativeBrowserNotification({
      preferences: basePrefs,
      notificationPermission: 'granted',
      documentHidden: false,
      isVisibilityReturnCatchUp: true,
    }),
    true,
  );

  // Dedupe entre abas ocultas impede duplicacao de Web Notification nativa
  const storage = createMemoryStorage();
  assert.equal(
    claimBrowserNotificationDedupeKey('browser-notif:t1:s1:ord-1', { storage, nowMs: 1000, tabId: 'tab-1' }),
    true,
  );
  assert.equal(
    claimBrowserNotificationDedupeKey('browser-notif:t1:s1:ord-1', { storage, nowMs: 1500, tabId: 'tab-2' }),
    false,
  );

  // 4. Navegador sem permissao (denied / default / unsupported): nunca emite Notification nativa e suspende polling oculto quando audio/voz desligados
  for (const perm of ['denied', 'default', 'unsupported'] as const) {
    assert.equal(
      shouldEmitNativeBrowserNotification({
        preferences: basePrefs,
        notificationPermission: perm,
        documentHidden: true,
        isVisibilityReturnCatchUp: true,
      }),
      false,
    );
    const hiddenNoPerm = getNotificationPollDecision({
      documentHidden: true,
      elapsedSinceLastPollMs: 60_000,
      preferences: basePrefs,
      notificationPermission: perm,
    });
    assert.equal(hiddenNoPerm.mode, 'hidden_suspended');
    assert.equal(hiddenNoPerm.shouldPoll, false);
    assert.equal(hiddenNoPerm.effectiveIntervalMs, null);
  }

  // Silenciado bloqueia notificacao nativa mesmo com permissao concedida e aba oculta
  assert.equal(
    shouldEmitNativeBrowserNotification({
      preferences: { ...basePrefs, snoozedUntil: new Date(50_000).toISOString() },
      notificationPermission: 'granted',
      documentHidden: true,
      nowMs: 10_000,
    }),
    false,
  );
});

test('per-device browser notification states, Service Worker mobile delivery, and audio unlock isolation', async () => {
  // 1. Desktop com preferência true + permissão granted
  assert.equal(
    resolveDeviceNotificationUiState({ accountEnabled: true, permission: 'granted' }),
    'granted_account_on',
  );
  // 2. Celular novo com mesma conta: preferência true + permissão default
  assert.equal(
    resolveDeviceNotificationUiState({ accountEnabled: true, permission: 'default' }),
    'account_on_device_default',
  );
  // 3. Permissão denied ou navegador sem suporte
  assert.equal(
    resolveDeviceNotificationUiState({ accountEnabled: true, permission: 'denied' }),
    'denied',
  );
  assert.equal(
    resolveDeviceNotificationUiState({ accountEnabled: true, permission: 'unsupported' }),
    'unsupported',
  );

  // 4. Navegador móvel com Service Worker ativo -> usa ServiceWorkerRegistration.showNotification
  const prevWindow = (globalThis as any).window;
  const prevNotification = (globalThis as any).Notification;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const swCalls: Array<{ title: string; body: string; targetPath: string }> = [];
  const winCalls: Array<{ title: string; body: string }> = [];

  try {
    class DesktopNotif {
      onclick: (() => void) | null = null;
      constructor(title: string, opts: { body?: string }) {
        winCalls.push({ title, body: opts?.body ?? '' });
      }
      close() {}
      static permission: NotificationPermission = 'granted';
    }

    (globalThis as any).window = { focus() {} };
    (globalThis as any).Notification = DesktopNotif;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: {
        serviceWorker: {
          async getRegistration() {
            return {
              async showNotification(title: string, opts: { body?: string; data?: { targetPath?: string } }) {
                swCalls.push({
                  title,
                  body: opts?.body ?? '',
                  targetPath: opts?.data?.targetPath ?? '',
                });
              },
            };
          },
        },
      },
    });

    const swCap = getBrowserNotificationCapability();
    assert.equal(swCap.supported, true);
    assert.equal(swCap.hasServiceWorker, true);
    assert.equal(swCap.deliveryMode, 'service_worker');

    const swRes = await showNativeBrowserNotification({
      title: 'Novo pedido #10',
      body: '99Food',
      tag: 'ord-10',
      targetPath: '/orders?orderId=ord-10',
    });
    assert.equal(swRes.shown, true);
    assert.equal(swRes.mode, 'service_worker');
    assert.equal(swCalls.length, 1);
    assert.equal(swCalls[0].targetPath, '/orders?orderId=ord-10');
    assert.equal(winCalls.length, 0);

    // 5. Desktop sem Service Worker -> fallback seguro para new Notification()
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: {},
    });
    const winRes = await showNativeBrowserNotification({
      title: 'Novo pedido #11',
      body: '99Food',
      tag: 'ord-11',
    });
    assert.equal(winRes.shown, true);
    assert.equal(winRes.mode, 'window_notification');
    assert.equal(winCalls.length, 1);

    // 6. Mobile onde new Notification lança Illegal constructor e não há SW -> retorna erro explícito (sem falso sucesso)
    class MobileThrowingNotif {
      static permission: NotificationPermission = 'granted';
      constructor() {
        throw new TypeError('Illegal constructor');
      }
    }
    (globalThis as any).Notification = MobileThrowingNotif;
    const failRes = await showNativeBrowserNotification({
      title: 'Novo pedido #12',
      body: '99Food',
    });
    assert.equal(failRes.shown, false);
    assert.equal(failRes.mode, 'none');
    assert.ok(failRes.errorMessage && failRes.errorMessage.includes('Illegal constructor'));

    // 7. Navegador sem suporte (Notification undefined)
    (globalThis as any).Notification = undefined;
    const unsupCap = getBrowserNotificationCapability();
    assert.equal(unsupCap.supported, false);
    assert.equal(unsupCap.permission, 'unsupported');
    const unsupRes = await showNativeBrowserNotification({ title: 'X', body: 'Y' });
    assert.equal(unsupRes.shown, false);
    assert.equal(unsupRes.mode, 'none');
  } finally {
    (globalThis as any).window = prevWindow;
    (globalThis as any).Notification = prevNotification;
    if (prevNavDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    }
  }

  // 8. Áudio bloqueado por autoplay no celular -> unlockFromGesture desbloqueia localmente sem alterar preferências globais
  let ctxState: 'suspended' | 'running' = 'suspended';
  const storage = createMemoryStorage();
  const audioWindowStub = {
    AudioContext: class {
      get state() {
        return ctxState;
      }
      async resume() {
        ctxState = 'running';
      }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime() {} },
          connect() {},
          start() {},
          stop() {},
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
      }
      get currentTime() {
        return 0;
      }
      get destination() {
        return {};
      }
      async close() {}
    },
  };
  await withFakeWindow(audioWindowStub, async () => {
    const ctrl = new OrderAlertController({ storage, useSharedInTabDedupe: false });
    const initialState = ctrl.syncOperationalPreferences({ soundEnabled: true });
    assert.equal(initialState, 'blocked');
    const unlockRes = await ctrl.unlockFromGesture(false);
    assert.equal(unlockRes.unlocked, true);
    assert.equal(unlockRes.state, 'ready');
    ctrl.dispose();
  });
});

test('event-to-sound/voice routing: new_order.wav exclusively for order.created, serialized without overlap or leak', async () => {
  const eventsPlayed: Array<{ kind: 'asset' | 'osc' | 'voice'; label: string; volume?: number }> = [];
  let ctxClosed = 0;
  const createdAssets: string[] = [];

  class FakeAudio {
    src: string;
    volume = 1;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    paused = false;
    constructor(url: string) {
      this.src = url;
      createdAssets.push(url);
    }
    async play() {
      eventsPlayed.push({ kind: 'asset', label: this.src, volume: this.volume });
      setTimeout(() => {
        if (!this.paused) this.onended?.();
      }, 15);
    }
    pause() {
      this.paused = true;
    }
  }

  const audioStub = {
    Audio: FakeAudio,
    AudioContext: class {
      state = 'running';
      currentTime = 0;
      destination = {};
      async resume() {}
      createOscillator() {
        return {
          type: 'sine',
          frequency: {
            setValueAtTime: (freq: number) => {
              eventsPlayed.push({ kind: 'osc', label: String(freq) });
            },
          },
          connect() {},
          start() {},
          stop() {},
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
      }
      async close() {
        ctxClosed += 1;
      }
    },
  };

  await withFakeWindow(audioStub, async () => {
    const prevAudio = (globalThis as Record<string, unknown>).Audio;
    (globalThis as Record<string, unknown>).Audio = FakeAudio;
    const storage = createMemoryStorage();
    const ctrl = new OrderAlertController({
      storage,
      useSharedInTabDedupe: false,
      speechAdapter: {
        speak: async (text, opts) => {
          eventsPlayed.push({ kind: 'voice', label: text, volume: opts.volume });
          return true;
        },
      },
    });
    try {
      ctrl.syncOperationalPreferences({
        soundEnabled: true,
        voiceEnabled: true,
        soundVolume: 0.65,
        voiceVolume: 0.9,
        eventModes: {
          'order.created': 'sound_and_voice',
          'courier.arrived_at_store': 'sound_and_voice',
          'order.canceled': 'sound_only',
          'order.ready': 'voice_only',
          'inventory.low_stock': 'silent',
          'pricing.negative_contribution': 'off',
        },
      });

      const mk = (id: string, eventType: Parameters<typeof getAlertToneSequence>[0]) => ({
        id,
        tenantId: 't1',
        storeId: 's1',
        eventType,
        origin: '99food' as const,
        priority: 'high' as const,
        orderId: eventType === 'order.created' ? `ord-${id}` : null,
        orderNumber: 201,
        connectionId: null,
        provider: null,
        title: 'Teste',
        message: 'Teste',
        targetPath: '/orders',
        idempotencyKey: `idem-${id}`,
        dedupeScopeKey: null,
        operationalState: 'active' as const,
        requiresAcknowledgment: false,
        acknowledgedAt: null,
        acknowledgedByUserId: null,
        resolvedAt: null,
        resolvedReason: null,
        isRead: false,
        readAt: null,
        metadataSanitized: null,
        occurredAt: '2026-12-29T12:00:00.000Z',
        expiresAt: null,
        createdAt: '2026-12-29T12:00:00.000Z',
        updatedAt: '2026-12-29T12:00:00.000Z',
      });

      // Burst of new order, duplicate new order, courier arrival, canceled, ready, silent, off
      await ctrl.playOperationalNotificationAlert(mk('e1', 'order.created'), { tenantId: 't1', storeId: 's1' });
      const dup = await ctrl.playOperationalNotificationAlert(mk('e1', 'order.created'), { tenantId: 't1', storeId: 's1' });
      assert.equal(dup.deduplicated, true);
      await ctrl.playOperationalNotificationAlert(mk('e2', 'courier.arrived_at_store'), { tenantId: 't1', storeId: 's1' });
      await ctrl.playOperationalNotificationAlert(mk('e3', 'order.canceled'), { tenantId: 't1', storeId: 's1' });
      await ctrl.playOperationalNotificationAlert(mk('e4', 'order.ready'), { tenantId: 't1', storeId: 's1' });
      await ctrl.playOperationalNotificationAlert(mk('e5', 'inventory.low_stock'), { tenantId: 't1', storeId: 's1' });
      await ctrl.playOperationalNotificationAlert(mk('e6', 'pricing.negative_contribution'), { tenantId: 't1', storeId: 's1' });

      // Only e1 (order.created) used /sounds/new_order.wav!
      const wavAssets = createdAssets.filter((u) => u.includes('new_order.wav'));
      assert.equal(wavAssets.length, 1);

      // Verify order.created played new_order.wav BEFORE its voice asset (no overlap)
      const wavIdx = eventsPlayed.findIndex((e) => e.kind === 'asset' && e.label === '/sounds/new_order.wav');
      const voiceNewOrderIdx = eventsPlayed.findIndex((e) => e.kind === 'asset' && e.label === '/sounds/merchant_audio_new_order.mp3');
      assert.ok(wavIdx >= 0 && voiceNewOrderIdx > wavIdx);

      // Verify non-order.created events use EVENT_SPECIFIC_TONES oscillators (e.g. 587.33 for courier, 659.25 for canceled)
      assert.ok(eventsPlayed.some((e) => e.kind === 'osc' && e.label === '587.33'));
      assert.ok(eventsPlayed.some((e) => e.kind === 'osc' && e.label === '659.25'));

      // Verify all non-order.created tone sequences are non-empty and distinct from new_order.wav
      for (const evt of [
        'courier.arrived_at_store',
        'order.canceled',
        'order.ready',
        'order.acceptance_delayed',
        'order.preparation_delayed',
        'courier.waiting_pickup_delayed',
        'integration.degraded',
        'integration.recovered',
        'printing.job_failed',
        'inventory.low_stock',
        'pricing.margin_below_target',
      ] as const) {
        assert.ok(getAlertToneSequence(evt, 'classic_chime').length > 0);
      }

      ctrl.dispose();
      assert.equal(ctxClosed, 1);
    } finally {
      ctrl.dispose();
      (globalThis as Record<string, unknown>).Audio = prevAudio;
    }
  });
});

test('concurrent burst serializes [sound -> voice] pairs strictly without overlap and dispose prevents late TTS', async () => {
  let activeAudioCount = 0;
  let maxConcurrentAudio = 0;
  const timeline: string[] = [];

  class TrackedAudio {
    src: string;
    volume = 1;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    paused = false;
    constructor(url: string) {
      this.src = url;
    }
    async play() {
      activeAudioCount += 1;
      if (activeAudioCount > maxConcurrentAudio) maxConcurrentAudio = activeAudioCount;
      timeline.push(`start:${this.src}`);
      setTimeout(() => {
        if (!this.paused) {
          activeAudioCount -= 1;
          timeline.push(`end:${this.src}`);
          this.onended?.();
        }
      }, 20);
    }
    pause() {
      if (!this.paused) {
        this.paused = true;
        if (activeAudioCount > 0) activeAudioCount -= 1;
      }
    }
  }

  const audioStub = {
    Audio: TrackedAudio,
    AudioContext: class {
      state = 'running';
      currentTime = 0;
      destination = {};
      async resume() {}
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime() {} },
          connect() {},
          start() {},
          stop() {},
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
      }
      async close() {}
    },
  };

  await withFakeWindow(audioStub, async () => {
    const prevAudio = (globalThis as Record<string, unknown>).Audio;
    (globalThis as Record<string, unknown>).Audio = TrackedAudio;
    const ctrl = new OrderAlertController({
      storage: createMemoryStorage(),
      useSharedInTabDedupe: false,
      speechAdapter: {
        speak: async (text) => {
          activeAudioCount += 1;
          if (activeAudioCount > maxConcurrentAudio) maxConcurrentAudio = activeAudioCount;
          timeline.push(`start:tts:${text}`);
          await new Promise((r) => setTimeout(r, 15));
          activeAudioCount -= 1;
          timeline.push(`end:tts:${text}`);
          return true;
        },
      },
    });
    try {
      ctrl.syncOperationalPreferences({
        soundEnabled: true,
        voiceEnabled: true,
        repeatNewOrderUntilAccepted: false,
        eventModes: {
          'order.created': 'sound_and_voice',
          'order.ready': 'sound_and_voice',
        },
      });
      const mk = (id: string, eventType: 'order.created' | 'order.ready') => ({
        id,
        tenantId: 't1',
        storeId: 's1',
        eventType,
        origin: 'storefront' as const,
        priority: 'high' as const,
        orderId: eventType === 'order.created' ? `ord-${id}` : null,
        orderNumber: 301,
        connectionId: null,
        provider: null,
        title: 'T',
        message: 'M',
        targetPath: '/orders',
        idempotencyKey: `k-${id}`,
        dedupeScopeKey: null,
        operationalState: 'active' as const,
        requiresAcknowledgment: false,
        acknowledgedAt: null,
        acknowledgedByUserId: null,
        resolvedAt: null,
        resolvedReason: null,
        isRead: false,
        readAt: null,
        metadataSanitized: null,
        occurredAt: '2026-12-29T12:00:00.000Z',
        expiresAt: null,
        createdAt: '2026-12-29T12:00:00.000Z',
        updatedAt: '2026-12-29T12:00:00.000Z',
      });

      // Fire 3 concurrent events simultaneously
      await Promise.all([
        ctrl.playOperationalNotificationAlert(mk('c1', 'order.created'), { tenantId: 't1', storeId: 's1' }),
        ctrl.playOperationalNotificationAlert(mk('c2', 'order.created'), { tenantId: 't1', storeId: 's1' }),
        ctrl.playOperationalNotificationAlert(mk('c3', 'order.ready'), { tenantId: 't1', storeId: 's1' }),
      ]);

      assert.equal(maxConcurrentAudio, 1, `Expected strict non-overlap (maxConcurrentAudio=1), got ${maxConcurrentAudio}`);
      // c1 WAV must end before c1 voice starts, and c1 voice must end before c2 WAV starts
      const endWav1 = timeline.indexOf('end:/sounds/new_order.wav');
      const startVoice1 = timeline.indexOf('start:/sounds/merchant_audio_new_order.mp3');
      const endVoice1 = timeline.indexOf('end:/sounds/merchant_audio_new_order.mp3');
      const startWav2 = timeline.indexOf('start:/sounds/new_order.wav', endWav1 + 1);
      assert.ok(endWav1 >= 0 && startVoice1 > endWav1 && endVoice1 > startVoice1 && startWav2 > endVoice1);

      // Dispose mid-tone must prevent late TTS
      const beforeCount = timeline.length;
      const p4 = ctrl.playOperationalNotificationAlert(mk('c4', 'order.created'), { tenantId: 't1', storeId: 's1' });
      ctrl.dispose();
      await p4;
      await new Promise((r) => setTimeout(r, 35));
      const afterSlice = timeline.slice(beforeCount);
      assert.equal(afterSlice.some((e) => e.includes('merchant_audio_new_order.mp3')), false);
    } finally {
      ctrl.dispose();
      (globalThis as Record<string, unknown>).Audio = prevAudio;
    }
  });
});

test('multi-controller mixed burst (OrdersPage.playNewOrderAlertForOrders + NotificationCenter.playOperationalNotificationAlert + playNewOrderAlert) shares tab serialization without overlap', async () => {
  clearSharedInTabDedupeForTesting();
  let activePhases = 0;
  let maxConcurrentPhases = 0;
  const timeline: string[] = [];

  class SharedTrackedAudio {
    src: string;
    volume = 1;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    paused = false;
    constructor(url: string) {
      this.src = url;
    }
    async play() {
      activePhases += 1;
      if (activePhases > maxConcurrentPhases) maxConcurrentPhases = activePhases;
      timeline.push(`start:${this.src}`);
      setTimeout(() => {
        if (!this.paused) {
          activePhases -= 1;
          timeline.push(`end:${this.src}`);
          this.onended?.();
        }
      }, 25);
    }
    pause() {
      if (!this.paused) {
        this.paused = true;
        if (activePhases > 0) activePhases -= 1;
      }
    }
  }

  let oscBatchTimer: ReturnType<typeof setTimeout> | null = null;
  let oscBatchMaxEndSec = 0;

  const audioStub = {
    Audio: SharedTrackedAudio,
    AudioContext: class {
      state = 'running';
      currentTime = 0;
      destination = {};
      async resume() {}
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime() {} },
          connect() {},
          start: () => {
            if (!oscBatchTimer) {
              activePhases += 1;
              if (activePhases > maxConcurrentPhases) maxConcurrentPhases = activePhases;
              timeline.push('start:osc-sequence');
            }
          },
          stop: (whenSec: number) => {
            if (whenSec > oscBatchMaxEndSec) oscBatchMaxEndSec = whenSec;
            if (oscBatchTimer) clearTimeout(oscBatchTimer);
            const waitMs = Math.max(5, Math.floor(oscBatchMaxEndSec * 1000) - 5);
            oscBatchTimer = setTimeout(() => {
              oscBatchTimer = null;
              oscBatchMaxEndSec = 0;
              if (activePhases > 0) activePhases -= 1;
              timeline.push('end:osc-sequence');
            }, waitMs);
          },
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
      }
      async close() {}
    },
  };

  await withFakeWindow(audioStub, async () => {
    const prevAudio = (globalThis as Record<string, unknown>).Audio;
    (globalThis as Record<string, unknown>).Audio = SharedTrackedAudio;
    const sharedStorage = createMemoryStorage();
    // Default useSharedInTabDedupe=true mirrors OrdersPage (orders/page.tsx) + NotificationCenter (notification-center.tsx)
    const ordersPageCtrl = new OrderAlertController({
      storage: sharedStorage,
      speechAdapter: {
        speak: async (text) => {
          activePhases += 1;
          if (activePhases > maxConcurrentPhases) maxConcurrentPhases = activePhases;
          timeline.push(`start:tts:${text}`);
          await new Promise((r) => setTimeout(r, 15));
          activePhases -= 1;
          timeline.push(`end:tts:${text}`);
          return true;
        },
      },
    });
    const bellCtrl = new OrderAlertController({
      storage: sharedStorage,
      speechAdapter: {
        speak: async (text) => {
          activePhases += 1;
          if (activePhases > maxConcurrentPhases) maxConcurrentPhases = activePhases;
          timeline.push(`start:tts:${text}`);
          await new Promise((r) => setTimeout(r, 15));
          activePhases -= 1;
          timeline.push(`end:tts:${text}`);
          return true;
        },
      },
    });

    try {
      const prefs = {
        soundEnabled: true,
        voiceEnabled: true,
        repeatNewOrderUntilAccepted: false,
        eventModes: {
          'order.created': 'sound_and_voice' as const,
          'courier.arrived_at_store': 'sound_and_voice' as const,
        },
      };
      ordersPageCtrl.syncOperationalPreferences(prefs);
      bellCtrl.syncOperationalPreferences(prefs);

      const courierNotification = {
        id: 'notif-courier-1',
        tenantId: 't1',
        storeId: 's1',
        eventType: 'courier.arrived_at_store' as const,
        origin: '99food' as const,
        priority: 'high' as const,
        orderId: null,
        orderNumber: 410,
        connectionId: null,
        provider: null,
        title: 'Entregador',
        message: 'Chegou',
        targetPath: '/orders',
        idempotencyKey: 'idem-c1',
        dedupeScopeKey: null,
        operationalState: 'active' as const,
        requiresAcknowledgment: false,
        acknowledgedAt: null,
        acknowledgedByUserId: null,
        resolvedAt: null,
        resolvedReason: null,
        isRead: false,
        readAt: null,
        metadataSanitized: null,
        occurredAt: '2026-12-30T01:00:00.000Z',
        expiresAt: null,
        createdAt: '2026-12-30T01:00:00.000Z',
        updatedAt: '2026-12-30T01:00:00.000Z',
      };
      const duplicateOrderNotification = {
        ...courierNotification,
        id: 'notif-ord-77',
        eventType: 'order.created' as const,
        orderId: 'ord-77',
        idempotencyKey: 'idem-o77',
      };

      // Concurrent mixed burst across BOTH controllers and ALL 3 entrypoints
      const [resOrdersPage, resBellCourier, resBellDup, resLegacy] = await Promise.all([
        ordersPageCtrl.playNewOrderAlertForOrders('t1', 's1', ['ord-77']),
        bellCtrl.playOperationalNotificationAlert(courierNotification, { tenantId: 't1', storeId: 's1' }),
        bellCtrl.playOperationalNotificationAlert(duplicateOrderNotification, { tenantId: 't1', storeId: 's1' }),
        ordersPageCtrl.playNewOrderAlert('manual-order-88'),
      ]);

      assert.equal(resOrdersPage.played, true);
      assert.equal(resBellCourier.played, true);
      assert.equal(resBellCourier.spoke, true);
      assert.equal(resBellDup.deduplicated, true);
      assert.equal(resLegacy.played, true);
      assert.equal(
        maxConcurrentPhases,
        1,
        `Expected shared tab serialization across controllers (maxConcurrentPhases=1), got ${maxConcurrentPhases} (${timeline.join(', ')})`,
      );

      // Disposing ordersPageCtrl mid-playback cancels ONLY ordersPageCtrl without breaking bellCtrl
      const pDisposed = ordersPageCtrl.playNewOrderAlertForOrders('t1', 's1', ['ord-99']);
      ordersPageCtrl.dispose();
      const pSurviving = bellCtrl.playOperationalNotificationAlert(
        { ...courierNotification, id: 'notif-courier-2', idempotencyKey: 'idem-c2' },
        { tenantId: 't1', storeId: 's1' },
      );
      const [, survivingRes] = await Promise.all([pDisposed, pSurviving]);
      assert.equal(survivingRes.played, true);
      assert.equal(survivingRes.spoke, true);
    } finally {
      ordersPageCtrl.dispose();
      bellCtrl.dispose();
      clearSharedInTabDedupeForTesting();
      (globalThis as Record<string, unknown>).Audio = prevAudio;
    }
  });
});

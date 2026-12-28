import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  getEffectiveEventAlertMode,
  MERCHANT_NATIVE_PUSH_CATEGORIES,
  OPERATIONAL_NOTIFICATION_EVENT_TYPES,
  resolveEventAlertBehavior,
  updateUserOperationalAlertPreferencesSchema,
} from './notifications.js';

test('resolveEventAlertBehavior decouples voice_only from soundEnabled=false', () => {
  const prefs = {
    ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
    soundEnabled: false,
    voiceEnabled: false,
    eventModes: {
      'order.created': 'sound_and_voice' as const,
      'courier.arrived_at_store': 'voice_only' as const,
      'order.ready': 'voice_only' as const,
      'order.canceled': 'voice_only' as const,
      'integration.degraded': 'sound_only' as const,
      'inventory.low_stock': 'silent' as const,
      'pricing.margin_below_target': 'off' as const,
    },
  };

  assert.deepEqual(resolveEventAlertBehavior('order.created', prefs), {
    mode: 'sound_and_voice',
    enabled: true,
    visual: true,
    sound: true,
    voice: true,
  });
  assert.deepEqual(resolveEventAlertBehavior('courier.arrived_at_store', prefs), {
    mode: 'voice_only',
    enabled: true,
    visual: true,
    sound: false,
    voice: true,
  });
  assert.deepEqual(resolveEventAlertBehavior('order.ready', prefs), {
    mode: 'voice_only',
    enabled: true,
    visual: true,
    sound: false,
    voice: true,
  });
  assert.deepEqual(resolveEventAlertBehavior('order.canceled', prefs), {
    mode: 'voice_only',
    enabled: true,
    visual: true,
    sound: false,
    voice: true,
  });
  assert.deepEqual(resolveEventAlertBehavior('integration.degraded', prefs), {
    mode: 'sound_only',
    enabled: true,
    visual: true,
    sound: true,
    voice: false,
  });
  assert.deepEqual(resolveEventAlertBehavior('inventory.low_stock', prefs), {
    mode: 'silent',
    enabled: true,
    visual: true,
    sound: false,
    voice: false,
  });
  assert.deepEqual(resolveEventAlertBehavior('pricing.margin_below_target', prefs), {
    mode: 'off',
    enabled: false,
    visual: false,
    sound: false,
    voice: false,
  });
});

test('resolveEventAlertBehavior preserves legacy preferences without eventModes', () => {
  const legacy = {
    ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
    soundEnabled: true,
    voiceEnabled: false,
    newOrderSoundEnabled: true,
    orderCanceledSoundEnabled: false,
  };
  assert.equal(getEffectiveEventAlertMode('order.created', legacy), 'sound_only');
  assert.equal(getEffectiveEventAlertMode('order.canceled', legacy), 'off');
});

test('updateUserOperationalAlertPreferencesSchema validates eventModes strictly', () => {
  const ok = updateUserOperationalAlertPreferencesSchema.safeParse({
    eventModes: {
      'order.created': 'sound_and_voice',
      'courier.arrived_at_store': 'voice_only',
    },
  });
  assert.equal(ok.success, true);

  const bad = updateUserOperationalAlertPreferencesSchema.safeParse({
    eventModes: {
      'unknown.event': 'voice_only',
    },
  });
  assert.equal(bad.success, false);
});

test('MERCHANT_NATIVE_PUSH_CATEGORIES excludes driver-only events and covers all merchant events', () => {
  assert.ok(!MERCHANT_NATIVE_PUSH_CATEGORIES.includes('delivery.assigned'));
  assert.ok(!MERCHANT_NATIVE_PUSH_CATEGORIES.includes('delivery.unassigned'));
  assert.equal(
    MERCHANT_NATIVE_PUSH_CATEGORIES.length,
    OPERATIONAL_NOTIFICATION_EVENT_TYPES.length - 2,
  );
});

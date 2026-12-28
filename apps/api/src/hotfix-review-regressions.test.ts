import test from 'node:test';
import assert from 'node:assert/strict';
import { NotificationsService } from './modules/notifications/notifications.service.js';
import { WebPushService } from './modules/notifications/web-push.service.js';

test('NotificationsService.updatePreferences deep-merges eventModes without mutating global flags or other events', async () => {
  let savedRow: Record<string, any> | null = {
    id: 'pref-1',
    tenant_id: 't1',
    store_id: 's1',
    user_id: 'u1',
    preferences: {
      soundEnabled: false,
      voiceEnabled: false,
      eventModes: {
        'order.created': 'sound_and_voice',
      },
    },
  };

  const fakeDb = {
    from: () => ({
      select: () => fakeDb.from(),
      eq: () => fakeDb.from(),
      maybeSingle: async () => ({ data: savedRow, error: null }),
      update: (payload: any) => ({
        eq: () => ({
          eq: () => ({
            eq: async () => {
              savedRow = { ...savedRow, ...payload };
              return { error: null };
            },
          }),
        }),
      }),
      insert: async () => ({ error: null }),
    }),
  };

  const service = new NotificationsService({ getAdminClient: () => fakeDb } as any);
  const updated = await service.updatePreferences('t1', 's1', 'u1', {
    eventModes: { 'courier.arrived_at_store': 'voice_only' },
  });

  assert.equal(updated.soundEnabled, false);
  assert.equal(updated.voiceEnabled, false);
  assert.equal(updated.eventModes?.['order.created'], 'sound_and_voice');
  assert.equal(updated.eventModes?.['courier.arrived_at_store'], 'voice_only');
});

test('WebPushService respects snoozedUntil and explicit eventModes=off', async () => {
  let prefData: any = {
    browserNotificationsEnabled: true,
    snoozedUntil: new Date(Date.now() + 60_000).toISOString(),
  };
  const fakeDb: any = {
    from(table: string) {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => {
          if (table === 'user_operational_alert_preferences') {
            return { data: { preferences: prefData }, error: null };
          }
          if (table === 'tenant_memberships') {
            return { data: { status: 'active', roles: { code: 'owner' }, tenants: { status: 'active' } }, error: null };
          }
          if (table === 'stores') {
            return { data: { id: 's1', status: 'active' }, error: null };
          }
          return { data: { id: 'ok' }, error: null };
        },
        single: async () => ({ data: { id: 'ok' }, error: null }),
      };
      return chain;
    },
    rpc: async () => ({ data: true, error: null }),
  };
  const wp = new WebPushService({ getAdminClient: () => fakeDb } as any);
  (wp as any).entitlements = { checkTenantModules: async () => ({ ok: true }) };

  const check = (wp as any).checkRecipientAuthorization.bind(wp);
  const params = {
    userId: '10000000-0000-4000-8000-000000000001',
    authSessionId: '20000000-0000-4000-8000-000000000001',
    tenantId: '30000000-0000-4000-8000-000000000001',
    storeId: '40000000-0000-4000-8000-000000000001',
    subCategories: ['order.created'],
    notifRow: {
      event_type: 'order.created',
      tenant_id: '30000000-0000-4000-8000-000000000001',
      store_id: '40000000-0000-4000-8000-000000000001',
      metadata_sanitized: {},
    },
  };
  assert.equal(await check(params), 'skip_notification');

  prefData = {
    browserNotificationsEnabled: true,
    snoozedUntil: null,
    eventModes: { 'order.created': 'off' },
  };
  assert.equal(await check(params), 'skip_notification');

  prefData = {
    browserNotificationsEnabled: true,
    snoozedUntil: null,
    eventModes: { 'order.created': 'voice_only' },
  };
  assert.equal(await check(params), 'authorized');
});

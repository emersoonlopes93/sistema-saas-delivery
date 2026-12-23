import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permissions } from '@saas/permissions';
import { Nine9FoodAdapter } from './modules/integrations/nine9food.adapter.js';
import { IntegrationCatalogResolver } from './modules/integrations/integration-catalog-resolver.js';
import { IntegrationsService } from './modules/integrations/integrations.service.js';
import { DeliveriesService } from './modules/deliveries/deliveries.service.js';
import { IntegrationsController } from './modules/integrations/integrations.controller.js';
import { IntegrationsWebhookController } from './modules/integrations/integrations-webhook.controller.js';
import { CatalogService } from './modules/catalog/catalog.service.js';
import {
  decryptIntegrationSecret,
  encryptIntegrationSecret,
  isEncryptedIntegrationSecret,
  reencryptIntegrationSecret,
} from './modules/integrations/integration-secrets.crypto.js';
import { MODULE_KEY } from './core/guards/entitlements.guard.js';
import { PERMISSIONS_KEY } from './core/guards/permissions.guard.js';

const TEST_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_ENC_KEY_NEXT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
process.env.INTEGRATIONS_ENCRYPTION_KEY = TEST_ENC_KEY;

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const STORE_ID = '22222222-2222-4222-8222-222222222222';
const CONN_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const PRODUCT_ID = '55555555-5555-4555-8555-555555555555';
const VARIANT_ID = '66666666-6666-4666-8666-666666666666';

function createBuilder(result: { data: any; error: any; count?: number | null }) {
  const b: any = {
    select: () => b,
    insert: () => b,
    update: () => b,
    upsert: () => b,
    delete: () => b,
    eq: () => b,
    is: () => b,
    neq: () => b,
    in: () => b,
    or: () => b,
    gte: () => b,
    lte: () => b,
    lt: () => b,
    order: () => b,
    range: () => b,
    limit: () => b,
    maybeSingle: async () => result,
    single: async () => result,
    then: (resolve: (v: any) => void) => resolve(result),
  };
  return b;
}

test('Nine9FoodAdapter verifies HMAC-SHA256 webhook signatures cleanly and rejects tampering/missing/expired headers', () => {
  const adapter = new Nine9FoodAdapter();
  const secret = 'super-webhook-secret-99food';
  const rawBody = JSON.stringify({ eventId: 'evt-1', eventType: 'ORDER_CREATED' });
  const nowTs = String(Math.floor(Date.now() / 1000));
  const sig = adapter.computeWebhookSignature(rawBody, secret, nowTs);

  assert.equal(
    adapter.verifyWebhookSignature({
      rawBody,
      signatureHeader: sig,
      timestampHeader: nowTs,
      secret,
    }).valid,
    true,
  );

  // Tampered body
  assert.deepEqual(
    adapter.verifyWebhookSignature({
      rawBody: rawBody.replace('evt-1', 'evt-2'),
      signatureHeader: sig,
      timestampHeader: nowTs,
      secret,
    }),
    { valid: false, reason: 'signature_mismatch' },
  );

  // Missing signature
  assert.deepEqual(
    adapter.verifyWebhookSignature({ rawBody, secret }),
    { valid: false, reason: 'missing_signature_header' },
  );

  // Missing secret
  assert.deepEqual(
    adapter.verifyWebhookSignature({ rawBody, signatureHeader: sig, secret: '' }),
    { valid: false, reason: 'webhook_secret_not_configured' },
  );

  // Expired timestamp
  const expiredTs = String(Math.floor(Date.now() / 1000) - 900);
  const expiredSig = adapter.computeWebhookSignature(rawBody, secret, expiredTs);
  assert.deepEqual(
    adapter.verifyWebhookSignature({
      rawBody,
      signatureHeader: expiredSig,
      timestampHeader: expiredTs,
      secret,
    }),
    { valid: false, reason: 'expired_webhook_timestamp' },
  );
});

test('Nine9FoodAdapter maps internal order statuses and handles live_api OAuth & transient failure without throwing', async () => {
  const adapter = new Nine9FoodAdapter();
  assert.equal(adapter.mapInternalStatusTo99FoodAction('pending'), null);
  assert.equal(adapter.mapInternalStatusTo99FoodAction('accepted'), 'confirm');
  assert.equal(adapter.mapInternalStatusTo99FoodAction('preparing'), 'preparing');
  assert.equal(adapter.mapInternalStatusTo99FoodAction('ready'), 'readyForPickup');
  assert.equal(adapter.mapInternalStatusTo99FoodAction('dispatched'), 'dispatch');
  assert.equal(adapter.mapInternalStatusTo99FoodAction('delivered'), 'delivered');
  assert.equal(adapter.mapInternalStatusTo99FoodAction('canceled'), 'cancel');

  const creds = {
    id: CONN_ID,
    environment: 'sandbox' as const,
    mode: 'live_api' as const,
    externalStoreId: 'ext-store-1',
    clientId: 'client-123',
    clientSecret: 'secret-456',
    webhookSecret: 'wh-789',
    oauthAccessToken: 'tok-abc',
    oauthTokenExpiresAt: null,
  };

  const prevSandboxUrl = process.env.NINE9FOOD_SANDBOX_BASE_URL;
  process.env.NINE9FOOD_SANDBOX_BASE_URL = 'https://sandbox.openapi.99food.com';
  try {
    const failingFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ message: 'Service Unavailable' }), { status: 503 });

    const failRes = await adapter.dispatchOrderStatusSync(
      creds,
      { externalOrderId: '99F-100', internalStatus: 'accepted' },
      failingFetch,
    );
    assert.equal(failRes.ok, false);
    assert.equal(failRes.httpStatus, 503);
    assert.equal(failRes.externalAction, 'confirm');

    const okFetch: typeof fetch = async (url) => {
      assert.ok(String(url).startsWith('https://sandbox.openapi.99food.com/'));
      return new Response(null, { status: 204 });
    };
    const okRes = await adapter.dispatchOrderStatusSync(
      creds,
      { externalOrderId: '99F-100', internalStatus: 'ready' },
      okFetch,
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.externalAction, 'readyForPickup');
  } finally {
    if (prevSandboxUrl === undefined) delete process.env.NINE9FOOD_SANDBOX_BASE_URL;
    else process.env.NINE9FOOD_SANDBOX_BASE_URL = prevSandboxUrl;
  }
});

test('IntegrationsService never leaks secrets in sanitized connection responses and validates live_api requirements', async () => {
  const savedRow = {
    id: CONN_ID,
    tenant_id: TENANT_ID,
    store_id: STORE_ID,
    provider: '99food',
    status: 'connected',
    environment: 'sandbox',
    mode: 'sandbox_simulation',
    enabled: true,
    external_store_id: '99f-kigula',
    external_store_name: 'Kigula 99Food',
    client_id: 'cid-99food-production-1234',
    client_secret_enc: 'top-secret-client-secret',
    webhook_secret_enc: 'top-secret-webhook-secret',
    oauth_access_token_enc: 'oauth-token-should-never-leak',
    oauth_token_expires_at: null,
    auto_accept_orders: false,
    polling_enabled: true,
    sync_menu_availability: true,
    default_delivery_fee_cents: 500,
    provider_fee_rate_bps: 1200,
    last_sync_at: null,
    last_error: null,
    updated_at: new Date().toISOString(),
  };

  const db = {
    from: (table: string) => {
      if (table === 'integration_connections') {
        return {
          select: () => createBuilder({ data: null, error: null }),
          upsert: () => createBuilder({ data: savedRow, error: null }),
        };
      }
      return createBuilder({ data: null, error: null });
    },
  };

  const svc = new IntegrationsService(
    { getAdminClient: () => db } as any,
    new Nine9FoodAdapter(),
  );

  await assert.rejects(
    () =>
      svc.upsert99FoodConnection(TENANT_ID, STORE_ID, USER_ID, {
        enabled: true,
        environment: 'production',
        mode: 'live_api',
        externalStoreId: '99f-kigula',
        autoAcceptOrders: false,
        pollingEnabled: true,
        syncMenuAvailability: true,
        defaultDeliveryFeeCents: 0,
        providerFeeRateBps: 1200,
      }),
    BadRequestException,
  );

  const summary = await svc.upsert99FoodConnection(TENANT_ID, STORE_ID, USER_ID, {
    enabled: true,
    environment: 'sandbox',
    mode: 'sandbox_simulation',
    externalStoreId: '99f-kigula',
    externalStoreName: 'Kigula 99Food',
    clientId: 'cid-99food-production-1234',
    clientSecret: 'top-secret-client-secret',
    webhookSecret: 'top-secret-webhook-secret',
    autoAcceptOrders: false,
    pollingEnabled: true,
    syncMenuAvailability: true,
    defaultDeliveryFeeCents: 500,
    providerFeeRateBps: 1200,
    markAuthorized: true,
  });

  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes('top-secret-client-secret'), false);
  assert.equal(serialized.includes('top-secret-webhook-secret'), false);
  assert.equal(serialized.includes('oauth-token-should-never-leak'), false);
  assert.equal(summary.hasClientSecret, true);
  assert.equal(summary.hasWebhookSecret, true);
  assert.equal(summary.hasOAuthToken, true);
});

test('IntegrationsService webhook enforces HMAC signature, rejects disabled connections, and handles idempotent duplicate events', async () => {
  const adapter = new Nine9FoodAdapter();
  const webhookSecret = 'wh-secret-99food-e2e';
  const connRow = {
    id: CONN_ID,
    tenant_id: TENANT_ID,
    store_id: STORE_ID,
    provider: '99food',
    status: 'connected',
    environment: 'sandbox',
    mode: 'sandbox_simulation',
    enabled: true,
    external_store_id: '99f-store-01',
    webhook_secret_enc: encryptIntegrationSecret(webhookSecret, {
      tenantId: TENANT_ID,
      storeId: STORE_ID,
      provider: '99food',
      field: 'webhook_secret_enc',
    }),
    auto_accept_orders: false,
    provider_fee_rate_bps: 1200,
  };

  let existingEvent: any = null;
  let capturedRpcArgs: any = null;
  const eventUpdates: any[] = [];

  const db = {
    from: (table: string) => {
      if (table === 'integration_connections') {
        return {
          select: () => createBuilder({ data: connRow, error: null }),
          update: () => createBuilder({ data: connRow, error: null }),
        };
      }
      if (table === 'integration_events') {
        return {
          select: () => createBuilder({ data: existingEvent, error: null }),
          insert: () =>
            createBuilder({
              data: { id: 'evt-row-1' },
              error: null,
            }),
          update: (patch: any) => {
            eventUpdates.push(patch);
            return createBuilder({ data: { id: 'evt-row-1', ...patch }, error: null });
          },
        };
      }
      if (table === 'integration_product_mappings') {
        return createBuilder({
          data: [
            {
              external_product_id: 'EXT-BURGER',
              external_variant_id: null,
              external_modifier_option_id: null,
              product_id: PRODUCT_ID,
              variant_id: VARIANT_ID,
              modifier_option_id: null,
              products: { name: 'Burger Artesanal' },
              product_variants: { name: 'Padrão' },
              catalog_products: { name: 'Burger Artesanal' },
              catalog_variants: { name: 'Padrão' },
            },
          ],
          error: null,
        });
      }
      return createBuilder({ data: null, error: null });
    },
    rpc: async (fnName: string, args: any) => {
      assert.equal(fnName, 'import_external_marketplace_order');
      capturedRpcArgs = args;
      return {
        data: {
          orderId: '77777777-7777-4777-8777-777777777777',
          orderNumber: 42,
          operationalStatus: 'pending',
          paymentStatus: 'paid',
          hasUnmappedItems: Boolean(args.p_payload.hasUnmappedItems),
          idempotentHit: false,
        },
        error: null,
      };
    },
  };

  const svc = new IntegrationsService({ getAdminClient: () => db } as any, adapter);

  const payload = {
    eventId: 'evt-99f-100',
    eventType: 'ORDER_CREATED',
    externalStoreId: '99f-store-01',
    occurredAt: new Date().toISOString(),
    order: {
      externalOrderId: 'ORD-99F-100',
      displayId: '99F100',
      fulfillmentType: 'delivery',
      paymentType: 'platform_online',
      paymentMethod: 'pix',
      customerName: 'Maria 99Food',
      subtotalCents: 4500,
      deliveryFeeCents: 0,
      discountCents: 0,
      totalCents: 4500,
      items: [
        {
          externalProductId: 'EXT-BURGER',
          name: 'Burger 99Food',
          quantity: 1,
          unitPriceCents: 3000,
          totalCents: 3000,
          modifiers: [],
        },
        {
          externalProductId: 'EXT-UNMAPPED',
          name: 'Batata Externa Sem Cadastro',
          quantity: 1,
          unitPriceCents: 1500,
          totalCents: 1500,
          modifiers: [],
        },
      ],
    },
  };
  const rawBody = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const validSig = adapter.computeWebhookSignature(rawBody, webhookSecret, ts);

  // Invalid signature -> UnauthorizedException
  await assert.rejects(
    () =>
      svc.ingest99FoodWebhook({
        connectionId: CONN_ID,
        rawBody,
        signatureHeader: 'sha256=' + '0'.repeat(64),
        timestampHeader: ts,
        body: payload,
      }),
    UnauthorizedException,
  );

  // Valid signature -> imports 1 mapped item + surfaces unmapped item cleanly without silent substitution
  const res1 = await svc.ingest99FoodWebhook({
    connectionId: CONN_ID,
    rawBody,
    signatureHeader: validSig,
    timestampHeader: ts,
    body: payload,
  });

  assert.equal(res1.status, 'unmapped_pending');
  assert.equal(res1.orderNumber, 42);
  assert.equal(capturedRpcArgs.p_payload.items[0].productId, PRODUCT_ID);
  assert.equal(capturedRpcArgs.p_payload.items[0].isUnmapped, false);
  assert.equal(capturedRpcArgs.p_payload.items[1].productId, null);
  assert.equal(capturedRpcArgs.p_payload.items[1].isUnmapped, true);

  // Duplicate event replay -> duplicate_ignored without calling RPC again
  existingEvent = {
    id: 'evt-row-1',
    status: 'unmapped_pending',
    order_id: '77777777-7777-4777-8777-777777777777',
    attempt_count: 1,
  };
  capturedRpcArgs = null;

  const res2 = await svc.ingest99FoodWebhook({
    connectionId: CONN_ID,
    rawBody,
    signatureHeader: validSig,
    timestampHeader: ts,
    body: payload,
  });
  assert.equal(res2.status, 'duplicate_ignored');
  assert.equal(res2.idempotentHit, true);
  assert.equal(capturedRpcArgs, null);

  // Disabled connection -> ForbiddenException
  connRow.enabled = false;
  await assert.rejects(
    () =>
      svc.ingest99FoodWebhook({
        connectionId: CONN_ID,
        rawBody,
        signatureHeader: validSig,
        timestampHeader: ts,
        body: payload,
      }),
    ForbiddenException,
  );
});

test('IntegrationsService ignores out-of-order regressive webhook events without triggering transition RPC', async () => {
  let rpcCalled = false;
  const eventUpdates: any[] = [];

  const db = {
    from: (table: string) => {
      if (table === 'integration_events') {
        return {
          select: () => createBuilder({ data: null, error: null }),
          insert: () => createBuilder({ data: { id: 'evt-ooo-1' }, error: null }),
          update: (p: any) => {
            eventUpdates.push(p);
            return createBuilder({ data: p, error: null });
          },
        };
      }
      if (table === 'integration_external_orders') {
        return createBuilder({
          data: {
            id: 'ext-ord-1',
            order_id: 'ord-1',
            last_event_occurred_at: '2026-11-14T12:10:00.000Z',
          },
          error: null,
        });
      }
      if (table === 'orders') {
        return createBuilder({
          data: { id: 'ord-1', order_number: 99, operational_status: 'ready' },
          error: null,
        });
      }
      return createBuilder({ data: null, error: null });
    },
    rpc: async () => {
      rpcCalled = true;
      return { data: null, error: null };
    },
  };

  const svc = new IntegrationsService(
    { getAdminClient: () => db } as any,
    new Nine9FoodAdapter(),
  );

  const res = await svc.processInboundEvent({
    connection: { id: CONN_ID, tenant_id: TENANT_ID, store_id: STORE_ID },
    sourceChannel: 'webhook',
    eventId: 'evt-old-preparing',
    eventType: 'ORDER_PREPARING',
    occurredAt: '2026-11-14T12:05:00.000Z',
    orderPayload: { externalOrderId: 'ORD-99F-99' },
  });

  assert.equal(res.status, 'out_of_order_ignored');
  assert.equal(rpcCalled, false);
  assert.equal(eventUpdates.at(-1)?.status, 'out_of_order_ignored');
});

test('IntegrationsService outbound sync records transient failure safely and recovers on manual retry', async () => {
  let adapterShouldFail = true;
  const adapterStub = new Nine9FoodAdapter();
  adapterStub.dispatchOrderStatusSync = async () =>
    adapterShouldFail
      ? { ok: false, simulated: false, externalAction: 'confirm', httpStatus: 502, errorMessage: 'Bad Gateway 99Food' }
      : { ok: true, simulated: false, externalAction: 'confirm', httpStatus: 200 };

  let storedJob: any = null;
  const connRow = {
    id: CONN_ID,
    tenant_id: TENANT_ID,
    store_id: STORE_ID,
    provider: '99food',
    status: 'connected',
    environment: 'sandbox',
    mode: 'live_api',
    enabled: true,
    external_store_id: '99f-store',
  };

  const db = {
    from: (table: string) => {
      if (table === 'integration_external_orders') {
        return createBuilder({
          data: { id: 'ext-1', connection_id: CONN_ID, provider: '99food', external_order_id: '99F-77' },
          error: null,
        });
      }
      if (table === 'integration_connections') {
        return createBuilder({ data: connRow, error: null });
      }
      if (table === 'integration_sync_jobs') {
        return {
          select: () => createBuilder({ data: storedJob, error: null }),
          insert: (row: any) => {
            storedJob = { id: 'job-1', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...row };
            return createBuilder({ data: storedJob, error: null });
          },
          update: (patch: any) => {
            storedJob = { ...storedJob, ...patch, updated_at: new Date().toISOString() };
            return createBuilder({ data: storedJob, error: null });
          },
        };
      }
      return createBuilder({ data: null, error: null });
    },
  };

  const svc = new IntegrationsService({ getAdminClient: () => db } as any, adapterStub);
  const failedJob = await svc.enqueueOutboundOrderStatusSync(TENANT_ID, STORE_ID, 'ord-77', 'accepted');
  assert.ok(failedJob);
  assert.equal(failedJob.status, 'failed');
  assert.equal(failedJob.attemptCount, 1);
  assert.equal(failedJob.lastError, 'Bad Gateway 99Food');
  assert.ok(failedJob.nextRetryAt);

  adapterShouldFail = false;
  const retriedJob = await svc.retrySyncJob(TENANT_ID, STORE_ID, USER_ID, 'job-1');
  assert.equal(retriedJob.status, 'completed');
  assert.equal(retriedJob.attemptCount, 2);
  assert.equal(retriedJob.lastError, null);
});

test('IntegrationsController enforces @RequireModule("integrations") and granular RBAC permissions', () => {
  const reflector = new Reflector();
  const classModule = reflector.get(MODULE_KEY, IntegrationsController);
  assert.equal(classModule, 'integrations');

  const proto = IntegrationsController.prototype;
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.overview), [Permissions.INTEGRATIONS_VIEW]);
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.upsert99FoodConnection), [Permissions.INTEGRATIONS_MANAGE]);
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.trigger99FoodPoll), [Permissions.INTEGRATIONS_SYNC]);
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.retrySyncJob), [Permissions.INTEGRATIONS_SYNC]);
});

test('AES-256-GCM integration secrets: encrypts, decrypts, detects tampering/wrong key/AAD mismatch, fails closed without key, and supports rotation', () => {
  const ctx = {
    tenantId: TENANT_ID,
    storeId: STORE_ID,
    provider: '99food',
    field: 'client_secret_enc' as const,
  };
  const plaintext = '99food-real-client-secret-abc123';
  const encrypted = encryptIntegrationSecret(plaintext, ctx);
  assert.ok(encrypted);
  assert.ok(isEncryptedIntegrationSecret(encrypted));
  assert.equal(encrypted.includes(plaintext), false);
  assert.equal(decryptIntegrationSecret(encrypted, ctx), plaintext);

  // Tampering ciphertext fails
  const parts = encrypted.split(':');
  const tamperedCt = `${parts[0]}:${parts[1]}:${parts[2]}:${Buffer.from('tampered').toString('base64')}`;
  assert.throws(() => decryptIntegrationSecret(tamperedCt, ctx), InternalServerErrorException);

  // AAD mismatch (different tenant/field) fails
  assert.throws(
    () => decryptIntegrationSecret(encrypted, { ...ctx, field: 'webhook_secret_enc' }),
    InternalServerErrorException,
  );
  assert.throws(
    () => decryptIntegrationSecret(encrypted, { ...ctx, tenantId: '99999999-9999-4999-8999-999999999999' }),
    InternalServerErrorException,
  );

  // Plaintext stored without v1 envelope is rejected (fail-closed)
  assert.throws(() => decryptIntegrationSecret(plaintext, ctx), InternalServerErrorException);

  // Missing key fails closed
  delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
  assert.throws(() => encryptIntegrationSecret(plaintext, ctx), InternalServerErrorException);
  assert.throws(() => decryptIntegrationSecret(encrypted, ctx), InternalServerErrorException);

  // Wrong key fails
  process.env.INTEGRATIONS_ENCRYPTION_KEY = TEST_ENC_KEY_NEXT;
  assert.throws(() => decryptIntegrationSecret(encrypted, ctx), InternalServerErrorException);

  // Key rotation via INTEGRATIONS_ENCRYPTION_PREVIOUS_KEYS + reencrypt
  process.env.INTEGRATIONS_ENCRYPTION_PREVIOUS_KEYS = TEST_ENC_KEY;
  assert.equal(decryptIntegrationSecret(encrypted, ctx), plaintext);
  const rotated = reencryptIntegrationSecret(encrypted, ctx);
  assert.ok(rotated && rotated !== encrypted);
  delete process.env.INTEGRATIONS_ENCRYPTION_PREVIOUS_KEYS;
  assert.equal(decryptIntegrationSecret(rotated, ctx), plaintext);

  // Restore primary test key
  process.env.INTEGRATIONS_ENCRYPTION_KEY = TEST_ENC_KEY;
});

test('IntegrationsService persists encrypted secrets at rest (never plaintext) and requires store authorization in live_api', async () => {
  let savedRow: any = null;
  let auditPayload: any = null;

  const db: any = {
    from: (table: string) => {
      if (table === 'integration_connections') {
        return {
          select: () => createBuilder({ data: savedRow, error: null }),
          upsert: (row: any) => {
            savedRow = {
              id: CONN_ID,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              ...row,
            };
            return createBuilder({ data: savedRow, error: null });
          },
        };
      }
      if (table === 'integration_audit_logs') {
        return {
          insert: (row: any) => {
            auditPayload = row;
            return createBuilder({ data: row, error: null });
          },
        };
      }
      return createBuilder({ data: null, error: null });
    },
  };

  const adapterStub: any = {
    hasPlatformCredentials: () => false,
    obtainOAuthToken: async () => ({
      ok: true,
      simulated: false,
      accessToken: 'live-oauth-token-xyz',
      expiresInSeconds: 3600,
    }),
    verifyStoreAuthorization: async (creds: any) => ({
      authorized: creds.externalStoreId === '99food-authorized-store',
      simulated: false,
      errorMessage:
        creds.externalStoreId === '99food-authorized-store'
          ? undefined
          : 'Loja ainda não autorizada na 99Food',
    }),
  };

  const svc = new IntegrationsService({ getAdminClient: () => db } as any, adapterStub);
  const resPending = await svc.upsert99FoodConnection(TENANT_ID, STORE_ID, USER_ID, {
    environment: 'sandbox',
    mode: 'live_api',
    enabled: true,
    externalStoreId: '99food-unverified-store',
    clientId: 'client-id-123456',
    clientSecret: 'plain-client-secret-999',
    webhookSecret: 'plain-webhook-secret-888',
    markAuthorized: true,
    autoAcceptOrders: false,
    pollingEnabled: true,
    syncMenuAvailability: true,
    defaultDeliveryFeeCents: 0,
    providerFeeRateBps: 1200,
  });

  assert.equal(resPending.status, 'awaiting_authorization');
  assert.ok(isEncryptedIntegrationSecret(savedRow.client_secret_enc));
  assert.ok(isEncryptedIntegrationSecret(savedRow.webhook_secret_enc));
  assert.ok(isEncryptedIntegrationSecret(savedRow.oauth_access_token_enc));
  assert.equal(JSON.stringify(resPending).includes('plain-client-secret-999'), false);
  assert.equal(JSON.stringify(resPending).includes('plain-webhook-secret-888'), false);
  assert.equal(JSON.stringify(resPending).includes('live-oauth-token-xyz'), false);
  assert.equal(JSON.stringify(auditPayload).includes('plain-client-secret-999'), false);

  // Now authorize with verified store ID without re-sending secrets (keeps encrypted secrets!)
  const resConnected = await svc.upsert99FoodConnection(TENANT_ID, STORE_ID, USER_ID, {
    environment: 'sandbox',
    mode: 'live_api',
    enabled: true,
    externalStoreId: '99food-authorized-store',
    markAuthorized: true,
    autoAcceptOrders: false,
    pollingEnabled: true,
    syncMenuAvailability: true,
    defaultDeliveryFeeCents: 0,
    providerFeeRateBps: 1200,
  });

  assert.equal(resConnected.status, 'connected');
});

test('Nine9FoodAdapter signs openapi.99food.com MD5 contracts, preserves 64-bit shop_id, validates didi-header-sign and handles getUrl/getAuthorizedShops/shopBind', async () => {
  const prevAppId = process.env.NINE9FOOD_APP_ID;
  const prevSecret = process.env.NINE9FOOD_CLIENT_SECRET;
  const prevBase = process.env.NINE9FOOD_AUTHORIZATION_API_BASE_URL;
  process.env.NINE9FOOD_APP_ID = '900123456789012345';
  process.env.NINE9FOOD_CLIENT_SECRET = 'platform-app-secret-never-exposed';
  process.env.NINE9FOOD_AUTHORIZATION_API_BASE_URL = 'https://openapi.99food.com';

  try {
    const adapter = new Nine9FoodAdapter();
    assert.equal(adapter.hasPlatformCredentials(), true);

    // 1. Parameter MD5 signing with ASCII sort and Array literal
    const sign = adapter.signParameters(
      {
        timestamp: '1700000000',
        app_id: '900123456789012345',
        shop_infos: [{ shop_id: '72057594037927999', app_shop_id: CONN_ID }],
        empty_ignored: '',
      },
      'platform-app-secret-never-exposed',
    );
    assert.match(sign, /^[0-9a-f]{32}$/);

    // 2. Official webhook signature verification (didi-header-sign MD5)
    const rawWebhook = JSON.stringify({ order_id: '1234567890123456789', type: 'orderNew' });
    const didiSig = adapter.computeDidiWebhookSignature(rawWebhook, 'platform-app-secret-never-exposed');
    assert.deepEqual(
      adapter.verifyWebhookSignature({
        rawBody: rawWebhook,
        didiSignatureHeader: didiSig,
        secret: 'platform-app-secret-never-exposed',
      }),
      { valid: true },
    );
    assert.deepEqual(
      adapter.verifyWebhookSignature({
        rawBody: rawWebhook.replace('orderNew', 'orderCancel'),
        didiSignatureHeader: didiSig,
        secret: 'platform-app-secret-never-exposed',
      }),
      { valid: false, reason: 'signature_mismatch' },
    );

    // 3. getUrl on openapi.99food.com
    let capturedUrl = '';
    let capturedBody = '';
    const getUrlRes = await adapter.getAuthorizationUrl(
      { appShopId: CONN_ID, state: 'nonce-12345678', environment: 'production' },
      async (url, init) => {
        capturedUrl = String(url);
        capturedBody = String(init?.body ?? '');
        return new Response(
          JSON.stringify({ errno: 0, errmsg: 'ok', data: 'https://open.99food.com/auth?t=xyz' }),
          { status: 200 },
        );
      },
    );
    assert.equal(capturedUrl, 'https://openapi.99food.com/v1/auth/authorizationpage/getUrl');
    assert.equal(capturedBody, '{"app_id":900123456789012345}');
    assert.equal(getUrlRes.ok, true);
    assert.equal(getUrlRes.simulated, false);
    assert.equal(getUrlRes.authorizationUrl, 'https://open.99food.com/auth?t=xyz');

    // 4. getAuthorizedShops preserves 64-bit shop_id precision
    const shopsRes = await adapter.getAuthorizedShops({ environment: 'production' }, async (url) => {
      assert.equal(String(url), 'https://openapi.99food.com/v3/auth/authorization/getAuthorizedShops');
      return new Response(
        '{"errno":0,"errmsg":"ok","data":{"shops":[{"shop_id":72057594037927999,"shop_name":"Kigula Pizza 99","bound_flag":0}]}}',
        { status: 200 },
      );
    });
    assert.equal(shopsRes.ok, true);
    assert.equal(shopsRes.shops.length, 1);
    assert.equal(shopsRes.shops[0].shopId, '72057594037927999');
    assert.equal(shopsRes.shops[0].shopName, 'Kigula Pizza 99');

    // 5. shopBind returns encrypted-ready auth_token
    const bindRes = await adapter.bindShop(
      { appShopId: CONN_ID, shopId: '72057594037927999', environment: 'production' },
      async (url) => {
        assert.equal(String(url), 'https://openapi.99food.com/v3/auth/authorization/shopBind');
        return new Response(
          '{"errno":0,"errmsg":"ok","data":{"success_list":[{"shop_id":72057594037927999,"shop_name":"Kigula Pizza 99","auth_token":"shop-live-auth-tok-77","token_expiration_time":1893456000}]}}',
          { status: 200 },
        );
      },
    );
    assert.equal(bindRes.ok, true);
    assert.equal(bindRes.shopId, '72057594037927999');
    assert.equal(bindRes.authToken, 'shop-live-auth-tok-77');
  } finally {
    if (prevAppId === undefined) delete process.env.NINE9FOOD_APP_ID;
    else process.env.NINE9FOOD_APP_ID = prevAppId;
    if (prevSecret === undefined) delete process.env.NINE9FOOD_CLIENT_SECRET;
    else process.env.NINE9FOOD_CLIENT_SECRET = prevSecret;
    if (prevBase === undefined) delete process.env.NINE9FOOD_AUTHORIZATION_API_BASE_URL;
    else process.env.NINE9FOOD_AUTHORIZATION_API_BASE_URL = prevBase;
  }
});

test('IntegrationsService self-service 1-click flow supports auto-bind, multi-shop selection, denied/expired/CSRF/replay/cross-tenant guards, reconnect & disconnect without leaking platform secrets', async () => {
  const rows: any[] = [];
  let mode: 'single' | 'multiple' | 'cross_tenant' | 'api_error' = 'single';

  const makeRow = (patch: any) => ({
    id: CONN_ID,
    tenant_id: TENANT_ID,
    store_id: STORE_ID,
    provider: '99food',
    status: 'not_configured',
    environment: 'production',
    mode: 'live_api',
    enabled: true,
    external_store_id: null,
    external_store_name: null,
    client_id: null,
    client_secret_enc: null,
    webhook_secret_enc: null,
    oauth_access_token_enc: null,
    oauth_refresh_token_enc: null,
    oauth_token_expires_at: null,
    auto_accept_orders: false,
    polling_enabled: true,
    sync_menu_availability: true,
    default_delivery_fee_cents: 0,
    provider_fee_rate_bps: 1200,
    last_sync_at: null,
    last_error: null,
    updated_at: new Date().toISOString(),
    ...patch,
  });

  const otherTenantRow = makeRow({
    id: '99999999-9999-4999-8999-999999999999',
    tenant_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    store_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    status: 'connected',
    external_store_id: 'shop-owned-by-other-tenant',
    external_store_name: 'Concorrente 99Food',
  });

  const db: any = {
    from: (table: string) => {
      if (table === 'integration_connections') {
        return {
          select: (cols?: string) => {
            if (
              cols &&
              ((cols.includes('tenant_id') && cols.includes('external_store_id')) ||
                cols.includes('updated_at'))
            ) {
              return createBuilder({
                data: mode === 'cross_tenant' ? [otherTenantRow] : rows,
                error: null,
              });
            }
            return createBuilder({ data: rows[0] ?? null, error: null });
          },
          upsert: (payload: any) => {
            const next = rows[0] ? { ...rows[0], ...payload } : makeRow(payload);
            rows[0] = next;
            return createBuilder({ data: next, error: null });
          },
          update: (patch: any) => {
            rows[0] = { ...rows[0], ...patch, updated_at: new Date().toISOString() };
            return createBuilder({ data: rows[0], error: null });
          },
        };
      }
      return createBuilder({ data: null, error: null });
    },
  };

  const adapterStub: any = {
    hasPlatformCredentials: () => true,
    getPlatformCredentials: () => ({ appId: 'app-id-secret', appSecret: 'app-secret-platform' }),
    getAuthorizationUrl: async ({ state }: { state: string }) => ({
      ok: true,
      simulated: false,
      authorizationUrl: `https://openapi.99food.com/auth?state=${state}`,
    }),
    getAuthorizedShops: async () => {
      if (mode === 'api_error') {
        return { ok: false, simulated: false, shops: [], errorMessage: '99Food indisponível' };
      }
      if (mode === 'multiple') {
        return {
          ok: true,
          simulated: false,
          shops: [
            { shopId: 'shop-1', shopName: 'Matriz Centro', boundFlag: 0, appShopId: null },
            { shopId: 'shop-2', shopName: 'Filial Sul', boundFlag: 0, appShopId: null },
          ],
        };
      }
      if (mode === 'cross_tenant') {
        return {
          ok: true,
          simulated: false,
          shops: [
            {
              shopId: 'shop-owned-by-other-tenant',
              shopName: 'Concorrente 99Food',
              boundFlag: 0,
              appShopId: null,
            },
          ],
        };
      }
      return {
        ok: true,
        simulated: false,
        shops: [{ shopId: 'shop-single-1', shopName: 'Pizzaria Oficial', boundFlag: 0, appShopId: null }],
      };
    },
    bindShop: async ({ shopId }: { shopId: string }) => ({
      ok: true,
      shopId,
      shopName: shopId === 'shop-2' ? 'Filial Sul' : 'Pizzaria Oficial',
      authToken: `shop-token-${shopId}`,
      tokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    }),
    getOrRefreshShopAuthToken: async () => ({
      ok: true,
      authToken: 'refreshed-shop-token-ok',
      tokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    }),
  };

  const svc = new IntegrationsService({ getAdminClient: () => db } as any, adapterStub);

  // A. Start link generation
  const started = await svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    environment: 'production',
  });
  assert.equal(started.simulated, false);
  assert.ok(started.state.length >= 16);
  assert.ok(started.authorizationUrl.includes('https://openapi.99food.com/auth'));
  assert.equal(started.connection.status, 'awaiting_authorization');
  assert.equal(JSON.stringify(started).includes('app-id-secret'), false);
  assert.equal(JSON.stringify(started).includes('app-secret-platform'), false);

  // B. CSRF state mismatch blocked
  await assert.rejects(
    () =>
      svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
        state: 'tampered-state-value-1234',
      }),
    ForbiddenException,
  );

  // C. Denied & expired link errors
  await assert.rejects(
    () =>
      svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
        state: started.state,
        simulatedOutcome: 'expired',
      }),
    ConflictException,
  );
  await assert.rejects(
    () =>
      svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
        state: started.state,
        simulatedOutcome: 'denied',
      }),
    ConflictException,
  );

  // Re-start after denied cleared nonce
  const started2 = await svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    environment: 'production',
  });

  // D. Cross-tenant shop conflict blocked on verify and bind
  mode = 'cross_tenant';
  await assert.rejects(
    () =>
      svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
        state: started2.state,
      }),
    ConflictException,
  );
  await assert.rejects(
    () =>
      svc.bind99FoodSelfServiceShop(TENANT_ID, STORE_ID, USER_ID, {
        shopId: 'shop-owned-by-other-tenant',
        state: started2.state,
      }),
    ConflictException,
  );

  // E. API error handled gracefully
  mode = 'api_error';
  await assert.rejects(
    () => svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, { state: started2.state }),
    BadRequestException,
  );

  // F. Multiple authorized shops require explicit shop_id proof without leaking global list
  mode = 'multiple';
  const multiRes = await svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    state: started2.state,
  });
  assert.equal(multiRes.authorized, false);
  assert.equal(multiRes.state, 'AUTHORIZED_SHOP_SELECTION_REQUIRED');
  assert.equal(multiRes.requiresShopIdConfirmation, true);
  assert.equal(multiRes.candidates.length, 0);

  const boundRes = await svc.bind99FoodSelfServiceShop(TENANT_ID, STORE_ID, USER_ID, {
    shopId: 'shop-2',
    state: started2.state,
  });
  assert.equal(boundRes.authorized, true);
  assert.equal(boundRes.state, 'CONNECTED');
  assert.equal(boundRes.connection.externalStoreName, 'Filial Sul');
  assert.ok(isEncryptedIntegrationSecret(rows[0].oauth_access_token_enc));
  assert.equal(JSON.stringify(boundRes).includes('shop-token-shop-2'), false);

  // G. Replay blocked after bind consumes nonce
  await assert.rejects(
    () =>
      svc.bind99FoodSelfServiceShop(TENANT_ID, STORE_ID, USER_ID, {
        shopId: 'shop-2',
        state: started2.state,
      }),
    ConflictException,
  );

  // H. Disconnect & reconnect without re-entering credentials
  const disconnected = await svc.disconnect99Food(TENANT_ID, STORE_ID, USER_ID);
  assert.equal(disconnected.status, 'disconnected');

  const reconnected = await svc.reconnect99Food(TENANT_ID, STORE_ID, USER_ID);
  assert.equal(reconnected.status, 'connected');
  assert.equal(reconnected.externalStoreName, 'Filial Sul');

  // I. Single unbound shop in global app list auto-binds when exclusive turn is held (and blocks concurrent store)
  mode = 'single';
  rows[0].external_store_id = null;
  rows[0].external_store_name = null;
  rows[0].status = 'disconnected';
  const started3 = await svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    environment: 'production',
  });
  await assert.rejects(
    () =>
      svc.start99FoodSelfService('tenant-other', 'store-other', USER_ID, {
        environment: 'production',
      }),
    ConflictException,
  );
  const singleRes = await svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    state: started3.state,
  });
  assert.equal(singleRes.authorized, true);
  assert.equal(singleRes.state, 'CONNECTED');
  assert.equal(singleRes.connection.externalStoreId, 'shop-single-1');

  // J. RBAC permissions enforced on new self-service controller endpoints
  const reflector = new Reflector();
  const proto = IntegrationsController.prototype;
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.start99FoodSelfService), [
    Permissions.INTEGRATIONS_MANAGE,
  ]);
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.verify99FoodSelfService), [
    Permissions.INTEGRATIONS_MANAGE,
  ]);
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.bind99FoodSelfServiceShop), [
    Permissions.INTEGRATIONS_MANAGE,
  ]);
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.reconnect99Food), [
    Permissions.INTEGRATIONS_MANAGE,
  ]);
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.update99FoodSettings), [
    Permissions.INTEGRATIONS_MANAGE,
  ]);
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.listUnmappedItems), [
    Permissions.INTEGRATIONS_VIEW,
  ]);
  assert.deepEqual(reflector.get(PERMISSIONS_KEY, proto.resolveUnmappedItem), [
    Permissions.INTEGRATIONS_MANAGE,
  ]);
});

function createResolverDbHarness(seed: {
  products?: any[];
  variants?: any[];
  storeVariants?: any[];
  mappings?: any[];
  modifierOptions?: any[];
  productGroups?: any[];
}) {
  const insertedMappings: any[] = [];
  const dataMap: Record<string, any[]> = {
    catalog_products: seed.products ?? [],
    catalog_variants: seed.variants ?? [],
    catalog_store_variants: seed.storeVariants ?? [],
    integration_product_mappings: seed.mappings ?? [],
    catalog_modifier_options: seed.modifierOptions ?? [],
    catalog_product_groups: seed.productGroups ?? [],
  };

  function makeQuery(table: string) {
    const filters: Array<(row: any) => boolean> = [];
    const builder: any = {
      select: () => builder,
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      is: (col: string, val: any) => {
        filters.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      neq: (col: string, val: any) => {
        filters.push((r) => r[col] !== val);
        return builder;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      ilike: (col: string, pattern: string) => {
        const clean = pattern.replace(/\\(.)/g, '$1').toLowerCase();
        filters.push((r) => String(r[col] ?? '').toLowerCase() === clean);
        return builder;
      },
      limit: () => builder,
      insert: (payload: any) => {
        insertedMappings.push(payload);
        return builder;
      },
      upsert: (payload: any) => {
        insertedMappings.push(payload);
        return builder;
      },
      maybeSingle: async () => {
        const rows = (dataMap[table] ?? []).filter((row) => filters.every((fn) => fn(row)));
        return { data: rows[0] ?? null, error: null };
      },
      then: (resolve: (v: any) => void) => {
        const rows = (dataMap[table] ?? []).filter((row) => filters.every((fn) => fn(row)));
        resolve({ data: rows, error: null });
      },
    };
    return builder;
  }

  return {
    db: { from: (table: string) => makeQuery(table) },
    insertedMappings,
  };
}

test('IntegrationCatalogResolver resolves exact SKU (multi-variant Acai 330/440/550/770ml) & product internal_code cleanly', async () => {
  const P_ACAI = 'aaaaaaaa-0000-4000-8000-000000000001';
  const V_330 = 'bbbbbbbb-0000-4000-8000-000000000330';
  const V_440 = 'bbbbbbbb-0000-4000-8000-000000000440';
  const V_550 = 'bbbbbbbb-0000-4000-8000-000000000550';
  const V_770 = 'bbbbbbbb-0000-4000-8000-000000000770';
  const P_COCA = 'aaaaaaaa-0000-4000-8000-000000000002';
  const V_COCA = 'bbbbbbbb-0000-4000-8000-000000000002';
  const MOD_OPT = 'cccccccc-0000-4000-8000-000000000001';

  const { db, insertedMappings } = createResolverDbHarness({
    products: [
      { id: P_ACAI, tenant_id: TENANT_ID, name: 'Açaí Tradicional', internal_code: 'ACAI-BASE', status: 'active' },
      { id: P_COCA, tenant_id: TENANT_ID, name: 'Coca-Cola Lata', internal_code: 'COCA-LATA', status: 'active' },
    ],
    variants: [
      { id: V_330, tenant_id: TENANT_ID, product_id: P_ACAI, name: '330ml', sku: 'ACAI-330', active: true },
      { id: V_440, tenant_id: TENANT_ID, product_id: P_ACAI, name: '440ml', sku: 'ACAI-440', active: true },
      { id: V_550, tenant_id: TENANT_ID, product_id: P_ACAI, name: '550ml', sku: 'ACAI-550', active: true },
      { id: V_770, tenant_id: TENANT_ID, product_id: P_ACAI, name: '770ml', sku: 'ACAI-770', active: true },
      { id: V_COCA, tenant_id: TENANT_ID, product_id: P_COCA, name: 'Padrão', sku: null, active: true },
    ],
    storeVariants: [
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: V_330, available: true },
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: V_440, available: true },
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: V_550, available: true },
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: V_770, available: true },
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: V_COCA, available: true },
    ],
    mappings: [],
    modifierOptions: [
      { id: MOD_OPT, tenant_id: TENANT_ID, group_id: 'grp-1', name: 'Granola', active: true },
    ],
    productGroups: [
      { tenant_id: TENANT_ID, product_id: P_ACAI, group_id: 'grp-1' },
    ],
  });

  const resolver = new IntegrationCatalogResolver(db);
  const res = await resolver.resolveOrderItems({
    tenantId: TENANT_ID,
    storeId: STORE_ID,
    provider: '99food',
    items: [
      {
        externalProductId: 'ACAI-550',
        name: 'Copo de Açaí 550 ml',
        quantity: 1,
        unitPriceCents: 2800,
        modifiers: [
          {
            externalModifierOptionId: MOD_OPT,
            name: 'Granola extra',
            quantity: 1,
            unitPriceCents: 300,
          },
          {
            externalModifierOptionId: 'EXT-MOD-DESCONHECIDO',
            name: 'Adicional sem vínculo',
            quantity: 1,
            unitPriceCents: 200,
          },
        ],
      },
      {
        externalProductId: 'COCA-LATA',
        name: 'Refrigerante Coca 350ml',
        quantity: 2,
        unitPriceCents: 700,
      },
    ],
  });

  assert.equal(res.hasUnmappedItems, false);
  assert.equal(res.hasUnmappedModifiers, true);
  assert.equal(res.items[0].productId, P_ACAI);
  assert.equal(res.items[0].variantId, V_550);
  assert.equal(res.items[0].resolutionSource, 'auto_variant_sku');
  assert.equal(res.items[0].isUnmapped, false);
  // Modifiers: 1 resolved + 1 unmapped (without discarding price/order or inventory crash)
  assert.equal(res.items[0].modifiers[0].optionId, MOD_OPT);
  assert.equal(res.items[0].modifiers[0].isUnmapped, false);
  assert.equal(res.items[0].modifiers[1].optionId, null);
  assert.equal(res.items[0].modifiers[1].isUnmapped, true);
  // Single-variant product matched by internal_code
  assert.equal(res.items[1].productId, P_COCA);
  assert.equal(res.items[1].variantId, V_COCA);
  assert.equal(res.items[1].resolutionSource, 'auto_product_code');
  // Auto-mappings persisted safely for future lookup
  assert.equal(insertedMappings.length, 2);
});

test('IntegrationCatalogResolver enforces strict safety: rejects ambiguity, duplicates, inactive/unavailable items, missing codes, and cross-tenant SKUs', async () => {
  const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
  const { db } = createResolverDbHarness({
    products: [
      { id: 'p-multi', tenant_id: TENANT_ID, name: 'Açaí Multi', internal_code: 'ACAI-AMBIGUO', status: 'active' },
      { id: 'p-dup-1', tenant_id: TENANT_ID, name: 'Suco A', internal_code: 'DUP-01', status: 'active' },
      { id: 'p-dup-2', tenant_id: TENANT_ID, name: 'Suco B', internal_code: 'DUP-01', status: 'active' },
      { id: 'p-inact', tenant_id: TENANT_ID, name: 'Pizza Inativa', internal_code: 'PIZZA-OFF', status: 'inactive' },
      { id: 'p-unavail', tenant_id: TENANT_ID, name: 'Pastel', internal_code: 'PASTEL-1', status: 'active' },
      { id: 'p-other', tenant_id: OTHER_TENANT, name: 'Outro Tenant', internal_code: 'SKU-OUTRO-TENANT', status: 'active' },
    ],
    variants: [
      { id: 'v-m1', tenant_id: TENANT_ID, product_id: 'p-multi', name: '330ml', sku: 'M-330', active: true },
      { id: 'v-m2', tenant_id: TENANT_ID, product_id: 'p-multi', name: '440ml', sku: 'M-440', active: true },
      { id: 'v-d1', tenant_id: TENANT_ID, product_id: 'p-dup-1', name: 'Padrão', sku: 'DUP-V', active: true },
      { id: 'v-d2', tenant_id: TENANT_ID, product_id: 'p-dup-2', name: 'Padrão', sku: 'DUP-V', active: true },
      { id: 'v-inact', tenant_id: TENANT_ID, product_id: 'p-inact', name: 'Grande', sku: 'PIZZA-G', active: true },
      { id: 'v-unavail', tenant_id: TENANT_ID, product_id: 'p-unavail', name: 'Padrão', sku: 'PASTEL-1', active: true },
      { id: 'v-other', tenant_id: OTHER_TENANT, product_id: 'p-other', name: 'Padrão', sku: 'SKU-OUTRO-TENANT', active: true },
    ],
    storeVariants: [
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: 'v-m1', available: true },
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: 'v-m2', available: true },
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: 'v-d1', available: true },
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: 'v-d2', available: true },
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: 'v-unavail', available: false },
    ],
  });

  const resolver = new IntegrationCatalogResolver(db);
  const res = await resolver.resolveOrderItems({
    tenantId: TENANT_ID,
    storeId: STORE_ID,
    provider: '99food',
    items: [
      { externalProductId: 'ACAI-AMBIGUO', name: 'Açaí Multi', quantity: 1, unitPriceCents: 2000 },
      { externalProductId: 'DUP-01', name: 'Suco Duplicado', quantity: 1, unitPriceCents: 1000 },
      { externalProductId: 'PIZZA-OFF', name: 'Pizza Inativa', quantity: 1, unitPriceCents: 5000 },
      { externalProductId: 'PASTEL-1', name: 'Pastel Sem Estoque', quantity: 1, unitPriceCents: 1200 },
      { externalProductId: null, name: 'Item Sem Código', quantity: 1, unitPriceCents: 900 },
      { externalProductId: 'SKU-OUTRO-TENANT', name: 'Cross Tenant', quantity: 1, unitPriceCents: 1500 },
      { externalProductId: 'M-440', name: 'Açaí 440 válido parcial', quantity: 1, unitPriceCents: 2400 },
    ],
  });

  assert.equal(res.hasUnmappedItems, true);
  assert.equal(res.items[0].isUnmapped, true);
  assert.equal(res.items[0].resolutionReason, 'ambiguous_multiple_variants');
  assert.equal(res.items[1].isUnmapped, true);
  assert.equal(res.items[1].resolutionReason, 'duplicate_code');
  assert.equal(res.items[2].isUnmapped, true);
  assert.equal(res.items[2].resolutionReason, 'inactive_product');
  assert.equal(res.items[3].isUnmapped, true);
  assert.equal(res.items[3].resolutionReason, 'unavailable_in_store');
  assert.equal(res.items[4].isUnmapped, true);
  assert.equal(res.items[4].resolutionReason, 'missing_code');
  assert.equal(res.items[5].isUnmapped, true);
  assert.equal(res.items[5].resolutionReason, 'code_not_found');
  // Partial valid item resolves normally on the exact same order
  assert.equal(res.items[6].isUnmapped, false);
  assert.equal(res.items[6].variantId, 'v-m2');
});

test('IntegrationsService resolveUnmappedOrderItem resolves pending order item safely without mutating price and clears has_unmapped_items', async () => {
  const ORDER_ID = '88888888-8888-4888-8888-888888888888';
  const ITEM_ID = '99999999-9999-4999-8999-999999999991';
  const updatedOrderItems: any[] = [];
  const updatedOrders: any[] = [];
  const insertedMappings: any[] = [];
  let orderItemsSelectIdx = 0;

  const db = {
    from: (table: string) => {
      if (table === 'order_items') {
        return {
          select: () => {
            orderItemsSelectIdx += 1;
            if (orderItemsSelectIdx === 1) {
              return createBuilder({
                data: {
                  id: ITEM_ID,
                  order_id: ORDER_ID,
                  product_name: 'Combo Externo 99Food',
                  variant_name: 'Grande',
                  external_item_id: 'EXT-UNMAPPED-99',
                  is_unmapped: true,
                  orders: {
                    id: ORDER_ID,
                    tenant_id: TENANT_ID,
                    store_id: STORE_ID,
                    order_number: 105,
                    external_provider: '99food',
                    external_order_id: 'ORD-99-105',
                  },
                },
                error: null,
              });
            }
            // siblingItems (call 2) and remainingItems (call 3) both return empty []
            return createBuilder({ data: [], error: null });
          },
          update: (patch: any) => {
            updatedOrderItems.push(patch);
            return createBuilder({ data: { id: ITEM_ID, ...patch }, error: null });
          },
        };
      }
      if (table === 'catalog_variants') {
        return createBuilder({
          data: {
            id: VARIANT_ID,
            product_id: PRODUCT_ID,
            name: 'Grande',
            sku: 'COMBO-G',
            active: true,
            catalog_products: { id: PRODUCT_ID, tenant_id: TENANT_ID, name: 'Combo Casa', status: 'active' },
          },
          error: null,
        });
      }
      if (table === 'integration_product_mappings') {
        return {
          select: () => createBuilder({ data: null, error: null }),
          insert: (payload: any) => {
            insertedMappings.push(payload);
            return createBuilder({ data: payload, error: null });
          },
          update: (payload: any) => {
            insertedMappings.push(payload);
            return createBuilder({ data: payload, error: null });
          },
        };
      }
      if (table === 'orders') {
        return {
          update: (patch: any) => {
            updatedOrders.push(patch);
            return createBuilder({ data: { id: ORDER_ID, ...patch }, error: null });
          },
        };
      }
      return createBuilder({ data: null, error: null });
    },
  };

  const svc = new IntegrationsService({ getAdminClient: () => db } as any, new Nine9FoodAdapter());
  const result = await svc.resolveUnmappedOrderItem(TENANT_ID, STORE_ID, USER_ID, {
    orderItemId: ITEM_ID,
    productId: PRODUCT_ID,
    variantId: VARIANT_ID,
    saveMapping: true,
    updateVariantSku: false,
  });

  assert.equal(result.resolved, true);
  assert.equal(result.clearedOrdersCount, 1);
  assert.equal(updatedOrderItems.length, 1);
  assert.deepEqual(updatedOrderItems[0], {
    product_id: PRODUCT_ID,
    variant_id: VARIANT_ID,
    is_unmapped: false,
  });
  // Does not alter historical price/total
  assert.equal(Object.hasOwn(updatedOrderItems[0], 'unit_price_cents'), false);
  assert.equal(Object.hasOwn(updatedOrderItems[0], 'total_cents'), false);
  assert.equal(updatedOrders[0].has_unmapped_items, false);
  assert.equal(insertedMappings[0].external_product_id, 'EXT-UNMAPPED-99');
});

test('Nine9FoodAdapter enforces official openapi.99food.com over legacy openplatform.99app.com env override', () => {
  const prev = process.env.NINE9FOOD_OPENPLATFORM_BASE_URL;
  try {
    process.env.NINE9FOOD_OPENPLATFORM_BASE_URL = 'https://openplatform.99app.com';
    const adapter = new Nine9FoodAdapter();
    assert.equal(adapter.getBaseUrl('production'), 'https://openapi.99food.com');
    process.env.NINE9FOOD_OPENPLATFORM_BASE_URL = 'https://openapi.99food.com';
    assert.equal(adapter.getBaseUrl('production'), 'https://openapi.99food.com');
  } finally {
    if (prev === undefined) delete process.env.NINE9FOOD_OPENPLATFORM_BASE_URL;
    else process.env.NINE9FOOD_OPENPLATFORM_BASE_URL = prev;
  }
});

test('CatalogService enforces case-insensitive uniqueness on product internal_code and variant sku within tenant', async () => {
  const { db } = createResolverDbHarness({
    products: [
      { id: 'prod-existing', tenant_id: TENANT_ID, name: 'X-Bacon', internal_code: 'BURG-01', status: 'active' },
    ],
    variants: [
      { id: 'var-existing', tenant_id: TENANT_ID, product_id: 'prod-existing', name: 'Duplo', sku: 'ACAI-550', active: true },
    ],
  });
  const catalog = new CatalogService({ getAdminClient: () => db } as any);
  // bypass category lookup quickly via harness override:
  (catalog as any).get = async (table: string, _t: string, id: string) => {
    if (table === 'catalog_categories') return { id, active: true };
    if (table === 'catalog_variants') return { id, product_id: 'prod-other', sku: 'OLD' };
    return { id, tenant_id: TENANT_ID, name: 'Outro Produto', status: 'draft' };
  };

  await assert.rejects(
    () =>
      catalog.createProduct(TENANT_ID, {
        name: 'Outro Burger',
        category_id: 'cat-1',
        internal_code: 'burg-01',
      }),
    ConflictException,
  );

  await assert.rejects(
    () =>
      catalog.createVariant(TENANT_ID, 'prod-other', {
        name: '550ml',
        sku: 'acai-550',
        price_cents: 2500,
        active: true,
        position: 0,
      }),
    ConflictException,
  );
});

test('PR #19 security regressions: legacy project protection, single-use atomic CAS concurrency, expired/missing state, sandbox isolation, missing credentials, and legitimate reconnect', async () => {
  // 1. Sandbox without configured endpoint NEVER falls back to production
  const prevSandbox = process.env.NINE9FOOD_SANDBOX_BASE_URL;
  const prevAuthSandbox = process.env.NINE9FOOD_AUTHORIZATION_SANDBOX_BASE_URL;
  const prevAppId = process.env.NINE9FOOD_APP_ID;
  const prevSecret = process.env.NINE9FOOD_CLIENT_SECRET;
  try {
    delete process.env.NINE9FOOD_SANDBOX_BASE_URL;
    delete process.env.NINE9FOOD_AUTHORIZATION_SANDBOX_BASE_URL;
    const realAdapter = new Nine9FoodAdapter();
    assert.equal(realAdapter.hasSandboxEndpoint(), false);
    assert.throws(() => realAdapter.getBaseUrl('sandbox'), ConflictException);
    assert.throws(() => realAdapter.getAuthorizationBaseUrl('sandbox'), ConflictException);

    // Missing platform credentials -> hasPlatformCredentials() is false (simulation mode only)
    delete process.env.NINE9FOOD_APP_ID;
    delete process.env.NINE9FOOD_CLIENT_SECRET;
    assert.equal(realAdapter.hasPlatformCredentials(), false);
    const simUrl = await realAdapter.getAuthorizationUrl({
      appShopId: CONN_ID,
      state: 'sim-state-1234',
      environment: 'sandbox',
    });
    assert.equal(simUrl.ok, true);
    assert.equal(simUrl.simulated, true);
  } finally {
    if (prevSandbox === undefined) delete process.env.NINE9FOOD_SANDBOX_BASE_URL;
    else process.env.NINE9FOOD_SANDBOX_BASE_URL = prevSandbox;
    if (prevAuthSandbox === undefined) delete process.env.NINE9FOOD_AUTHORIZATION_SANDBOX_BASE_URL;
    else process.env.NINE9FOOD_AUTHORIZATION_SANDBOX_BASE_URL = prevAuthSandbox;
    if (prevAppId === undefined) delete process.env.NINE9FOOD_APP_ID;
    else process.env.NINE9FOOD_APP_ID = prevAppId;
    if (prevSecret === undefined) delete process.env.NINE9FOOD_CLIENT_SECRET;
    else process.env.NINE9FOOD_CLIENT_SECRET = prevSecret;
  }

  // 2. Live-mode service security harness with atomic CAS emulation
  let connRow: any = null;
  let bindCalls = 0;
  let sandboxConfigured = false;
  let shopsList: Array<{ shopId: string; shopName: string | null; boundFlag: 0 | 1; appShopId: string | null }> = [];

  const casDb: any = {
    from: (table: string) => {
      if (table === 'integration_connections') {
        let eqFilters: Array<[string, unknown]> = [];
        let pendingPatch: Record<string, unknown> | null = null;
        let isSelect = false;
        const builder: any = {
          select: () => {
            isSelect = true;
            return builder;
          },
          upsert: (payload: any) => {
            connRow = {
              id: CONN_ID,
              client_id: null,
              client_secret_enc: null,
              webhook_secret_enc: null,
              oauth_access_token_enc: null,
              oauth_token_expires_at: null,
              last_sync_at: null,
              updated_at: new Date().toISOString(),
              ...connRow,
              ...payload,
            };
            return builder;
          },
          update: (patch: any) => {
            pendingPatch = patch;
            return builder;
          },
          eq: (col: string, val: unknown) => {
            eqFilters.push([col, val]);
            return builder;
          },
          limit: () => builder,
          maybeSingle: async () => {
            if (pendingPatch) {
              if (!connRow) return { data: null, error: null };
              const matches = eqFilters.every(([col, val]) => (connRow[col] ?? null) === (val ?? null));
              if (!matches) return { data: null, error: null };
              connRow = { ...connRow, ...pendingPatch, updated_at: new Date().toISOString() };
              return { data: connRow, error: null };
            }
            return { data: connRow, error: null };
          },
          single: async () => {
            if (pendingPatch && connRow) {
              connRow = { ...connRow, ...pendingPatch, updated_at: new Date().toISOString() };
            }
            return { data: connRow, error: null };
          },
          then: (resolve: (val: any) => void) => {
            if (!isSelect && pendingPatch && connRow) {
              const matches = eqFilters.every(([col, val]) => (connRow[col] ?? null) === (val ?? null));
              if (matches) {
                connRow = { ...connRow, ...pendingPatch, updated_at: new Date().toISOString() };
              }
            }
            if (isSelect && eqFilters.some(([col]) => col === 'provider')) {
              resolve({ data: connRow ? [connRow] : [], error: null });
              return;
            }
            resolve({ data: connRow, error: null });
          },
        };
        return builder;
      }
      return createBuilder({ data: null, error: null });
    },
  };

  const liveAdapterStub: any = {
    hasPlatformCredentials: () => true,
    hasSandboxEndpoint: () => sandboxConfigured,
    getPlatformCredentials: () => ({ appId: 'app-id-123', appSecret: 'secret-123' }),
    getAuthorizationUrl: async () => ({
      ok: true,
      simulated: false,
      authorizationUrl: 'https://openapi.99food.com/auth',
    }),
    getAuthorizedShops: async () => ({
      ok: true,
      simulated: false,
      shops: shopsList,
    }),
    bindShop: async ({ shopId }: { shopId: string }) => {
      bindCalls += 1;
      return {
        ok: true,
        shopId,
        shopName: `Loja ${shopId}`,
        authToken: `tok-${shopId}`,
        tokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      };
    },
    getOrRefreshShopAuthToken: async () => ({
      ok: true,
      authToken: 'refreshed-legit-token',
      tokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    }),
  };

  const svc = new IntegrationsService({ getAdminClient: () => casDb } as any, liveAdapterStub);

  // 2a. Sandbox blocked when NINE9FOOD_SANDBOX_BASE_URL is not configured
  sandboxConfigured = false;
  await assert.rejects(
    () => svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, { environment: 'sandbox' }),
    ConflictException,
  );

  // 2b. Start in production (or sandbox when configured)
  const started = await svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    environment: 'production',
  });

  // 2c. Legacy project's bound shop (boundFlag=1, appShopId=null or other app_shop_id) is NEVER bound/reassigned
  shopsList = [{ shopId: 'legacy-shop-999', shopName: 'Projeto Antigo', boundFlag: 1, appShopId: null }];
  await assert.rejects(
    () =>
      svc.bind99FoodSelfServiceShop(TENANT_ID, STORE_ID, USER_ID, {
        shopId: 'legacy-shop-999',
        state: started.state,
      }),
    ConflictException,
  );
  assert.equal(bindCalls, 0);

  // 2d. Missing / expired state blocked
  await assert.rejects(
    () =>
      svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
        state: '' as any,
      }),
    ForbiddenException,
  );
  const savedEnc = connRow.oauth_refresh_token_enc;
  connRow.oauth_refresh_token_enc = encryptIntegrationSecret(
    JSON.stringify({ state: started.state, expiresAt: new Date(Date.now() - 10_000).toISOString() }),
    { tenantId: TENANT_ID, storeId: STORE_ID, provider: '99food', field: 'oauth_refresh_token_enc' },
  );
  await assert.rejects(
    () =>
      svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
        state: started.state,
      }),
    ConflictException,
  );
  connRow.oauth_refresh_token_enc = savedEnc;

  // 2e. Concurrent bind attempts: only 1 succeeds atomically, the other fails with ConflictException
  shopsList = [{ shopId: 'legit-shop-01', shopName: 'Minha Loja', boundFlag: 0, appShopId: null }];
  const [res1, res2] = await Promise.allSettled([
    svc.bind99FoodSelfServiceShop(TENANT_ID, STORE_ID, USER_ID, {
      shopId: 'legit-shop-01',
      state: started.state,
    }),
    svc.bind99FoodSelfServiceShop(TENANT_ID, STORE_ID, USER_ID, {
      shopId: 'legit-shop-01',
      state: started.state,
    }),
  ]);
  const fulfilled = [res1, res2].filter((r) => r.status === 'fulfilled');
  const rejected = [res1, res2].filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(bindCalls, 1);

  // 2f. Legitimate reconnection when 99Food already reports boundFlag=1 & appShopId=conn.id
  const startedReauth = await svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    environment: 'production',
  });
  shopsList = [{ shopId: 'legit-shop-01', shopName: 'Minha Loja', boundFlag: 1, appShopId: CONN_ID }];
  const reauthVerify = await svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    state: startedReauth.state,
  });
  assert.equal(reauthVerify.authorized, true);
  assert.equal(reauthVerify.state, 'CONNECTED');
  assert.equal(reauthVerify.connection.externalStoreId, 'legit-shop-01');
});

test('99Food stable app_shop_id recovery after local deletion, 10101 session preservation, 10102/10103 token handling, and historical audit recovery', async () => {
  let connRow: any = null;
  let currentConnId = '11111111-1111-4111-8111-111111111111';
  const auditRows: any[] = [];
  let shopsList: Array<{ shopId: string; shopName: string | null; boundFlag: 0 | 1; appShopId: string | null }> = [];
  let boundAppShopIds: string[] = [];
  let tokenOutcome: 'ok' | '10101' | '10102_refresh' | '10103_revoked' = 'ok';
  let bindFailsOnce = false;

  const db: any = {
    from: (table: string) => {
      if (table === 'integration_connections') {
        let eqFilters: Array<[string, unknown]> = [];
        let pendingPatch: Record<string, unknown> | null = null;
        let isSelect = false;
        const builder: any = {
          select: () => {
            isSelect = true;
            return builder;
          },
          upsert: (payload: any) => {
            connRow = {
              id: currentConnId,
              client_id: null,
              client_secret_enc: null,
              webhook_secret_enc: null,
              oauth_access_token_enc: null,
              oauth_token_expires_at: null,
              last_sync_at: null,
              updated_at: new Date().toISOString(),
              ...connRow,
              ...payload,
            };
            return builder;
          },
          update: (patch: any) => {
            pendingPatch = patch;
            return builder;
          },
          eq: (col: string, val: unknown) => {
            eqFilters.push([col, val]);
            return builder;
          },
          limit: () => builder,
          maybeSingle: async () => {
            if (pendingPatch) {
              if (!connRow) return { data: null, error: null };
              const matches = eqFilters.every(([col, val]) => (connRow[col] ?? null) === (val ?? null));
              if (!matches) return { data: null, error: null };
              connRow = { ...connRow, ...pendingPatch, updated_at: new Date().toISOString() };
              return { data: connRow, error: null };
            }
            return { data: connRow, error: null };
          },
          single: async () => {
            if (pendingPatch && connRow) {
              connRow = { ...connRow, ...pendingPatch, updated_at: new Date().toISOString() };
            }
            return { data: connRow, error: null };
          },
          then: (resolve: (val: any) => void) => {
            if (!isSelect && pendingPatch && connRow) {
              const matches = eqFilters.every(([col, val]) => (connRow[col] ?? null) === (val ?? null));
              if (matches) {
                connRow = { ...connRow, ...pendingPatch, updated_at: new Date().toISOString() };
              }
            }
            if (isSelect && eqFilters.some(([col]) => col === 'provider')) {
              resolve({ data: connRow ? [connRow] : [], error: null });
              return;
            }
            resolve({ data: connRow, error: null });
          },
        };
        return builder;
      }

      if (table === 'integration_audit_logs') {
        const filters: Array<[string, unknown]> = [];
        const builder: any = {
          insert: async (row: any) => {
            auditRows.push(row);
            return { error: null };
          },
          select: () => builder,
          eq: (col: string, val: unknown) => {
            filters.push([col, val]);
            return builder;
          },
          limit: () => builder,
          then: (resolve: (val: any) => void) => {
            const matched = auditRows.filter((r) => filters.every(([c, v]) => r[c] === v));
            resolve({ data: matched, error: null });
          },
        };
        return builder;
      }

      return createBuilder({ data: null, error: null });
    },
  };

  const adapterStub: any = {
    hasPlatformCredentials: () => true,
    hasSandboxEndpoint: () => false,
    getPlatformCredentials: () => ({ appId: 'app-id-123', appSecret: 'secret-123' }),
    getAuthorizationUrl: async () => ({
      ok: true,
      simulated: false,
      authorizationUrl: 'https://openapi.99food.com/auth',
    }),
    getAuthorizedShops: async () => ({
      ok: true,
      simulated: false,
      shops: shopsList,
    }),
    bindShop: async ({ appShopId, shopId }: { appShopId: string; shopId: string }) => {
      if (bindFailsOnce) {
        bindFailsOnce = false;
        return { ok: false, errorCode: 'SHOP_BIND_UNAVAILABLE', errorMessage: 'Timeout temporário 99Food' };
      }
      boundAppShopIds.push(appShopId);
      return {
        ok: true,
        shopId,
        shopName: 'Kigula Delivery',
        authToken: `tok-${appShopId}`,
        tokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      };
    },
    getOrRefreshShopAuthToken: async ({ appShopId }: { appShopId: string }) => {
      if (tokenOutcome === '10101') {
        return {
          ok: false,
          errorCode: 'AUTH_TOKEN_NOT_AVAILABLE',
          errorMessage: 'A 99Food ainda não disponibilizou o token da loja. Conclua a autorização e tente novamente.',
        };
      }
      if (tokenOutcome === '10103_revoked') {
        return {
          ok: false,
          errorCode: 'AUTH_TOKEN_REVOKED',
          errorMessage: 'Não foi possível validar o token da loja na 99Food.',
        };
      }
      return {
        ok: true,
        authToken: tokenOutcome === '10102_refresh' ? `refreshed-${appShopId}` : `tok-${appShopId}`,
        tokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      };
    },
  };

  const svc = new IntegrationsService({ getAdminClient: () => db } as any, adapterStub);

  // 1. Initial connection uses stable STORE_ID as app_shop_id (not transient conn.id)
  const s1 = await svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, { environment: 'production' });
  shopsList = [{ shopId: '5764608533723874210', shopName: 'Kigula Delivery', boundFlag: 0, appShopId: null }];

  // Recoverable bind failure preserves session for retry
  bindFailsOnce = true;
  await assert.rejects(
    () =>
      svc.bind99FoodSelfServiceShop(TENANT_ID, STORE_ID, USER_ID, {
        shopId: '5764608533723874210',
        state: s1.state,
      }),
    ConflictException,
  );
  assert.ok(connRow.oauth_refresh_token_enc, 'session must be restored after recoverable bind failure');

  // Retry succeeds with stable STORE_ID
  const b1 = await svc.bind99FoodSelfServiceShop(TENANT_ID, STORE_ID, USER_ID, {
    shopId: '5764608533723874210',
    state: s1.state,
  });
  assert.equal(b1.state, 'CONNECTED');
  assert.equal(boundAppShopIds[0], STORE_ID);

  // 2. Delete local integration_connections row and recreate with a brand new conn.id
  connRow = null;
  currentConnId = '22222222-2222-4222-8222-222222222222';
  const s2 = await svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, { environment: 'production' });

  // 99Food still reports shop bound to stable STORE_ID -> verify recovers seamlessly
  shopsList = [{ shopId: '5764608533723874210', shopName: 'Kigula Delivery', boundFlag: 1, appShopId: STORE_ID }];

  // Simulate 10101 on verify -> preserves session and returns AWAITING_AUTHORIZATION
  tokenOutcome = '10101';
  const v10101 = await svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, { state: s2.state });
  assert.equal(v10101.authorized, false);
  assert.equal(v10101.state, 'AWAITING_AUTHORIZATION');
  assert.ok(connRow.oauth_refresh_token_enc, 'session must stay valid after 10101');

  // Next retry succeeds (including refreshed token)
  tokenOutcome = '10102_refresh';
  const vOk = await svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, { state: s2.state });
  assert.equal(vOk.authorized, true);
  assert.equal(vOk.state, 'CONNECTED');
  assert.equal(vOk.connection.externalStoreId, '5764608533723874210');

  // 3. Historical audit recovery when an old deleted conn.id was used as app_shop_id
  connRow = null;
  currentConnId = '33333333-3333-4333-8333-333333333333';
  const OLD_DELETED_CONN_ID = '99999999-0000-4000-8000-000000000000';
  auditRows.push({
    tenant_id: TENANT_ID,
    store_id: STORE_ID,
    provider: '99food',
    action: 'self_service_shop_bound',
    details: { externalStoreId: '5764608533723874210', appShopId: OLD_DELETED_CONN_ID },
  });
  const s3 = await svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, { environment: 'production' });
  shopsList = [{ shopId: '5764608533723874210', shopName: 'Kigula Delivery', boundFlag: 1, appShopId: OLD_DELETED_CONN_ID }];
  tokenOutcome = 'ok';
  const recoveredHistorical = await svc.bind99FoodSelfServiceShop(TENANT_ID, STORE_ID, USER_ID, {
    shopId: '5764608533723874210',
    state: s3.state,
  });
  assert.equal(recoveredHistorical.authorized, true);
  assert.equal(recoveredHistorical.state, 'CONNECTED');

  // 4. Revoked authorization (10103) rejects reconnect without marking connected
  tokenOutcome = '10103_revoked';
  await assert.rejects(() => svc.reconnect99Food(TENANT_ID, STORE_ID, USER_ID), ConflictException);
  assert.equal(connRow.status, 'error');
});

function withEnv(overrides: Record<string, string | undefined>): () => void {
  const previous: Record<string, string | undefined> = {};
  for (const [key, val] of Object.entries(overrides)) {
    previous[key] = process.env[key];
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
  return () => {
    for (const [key, prev] of Object.entries(previous)) {
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  };
}

function createOperationalMockDb(initialConn?: Partial<any>) {
  const connId = initialConn?.id ?? CONN_ID;
  const tenantId = initialConn?.tenant_id ?? TENANT_ID;
  const storeId = initialConn?.store_id ?? STORE_ID;
  const connections: any[] = [
    {
      id: connId,
      tenant_id: tenantId,
      store_id: storeId,
      provider: '99food',
      status: 'connected',
      environment: 'production',
      mode: 'live_api',
      enabled: true,
      external_store_id: '5764608533723874210',
      external_store_name: 'Kigula Delivery',
      client_id: null,
      client_secret_enc: null,
      webhook_secret_enc: null,
      oauth_access_token_enc: encryptIntegrationSecret('initial-valid-token', {
        tenantId,
        storeId,
        provider: '99food',
        field: 'oauth_access_token_enc',
      }),
      oauth_refresh_token_enc: null,
      oauth_token_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      auto_accept_orders: false,
      polling_enabled: true,
      sync_menu_availability: true,
      default_delivery_fee_cents: 500,
      provider_fee_rate_bps: 1200,
      last_sync_at: '2026-11-14T10:00:00.000Z',
      last_error: null,
      updated_at: new Date().toISOString(),
      ...initialConn,
    },
  ];
  const integrationEvents: any[] = [];
  const externalOrders: any[] = [];
  const orders: any[] = [];
  const syncJobs: any[] = [];
  const auditLogs: any[] = [];
  const productMappings: any[] = [];
  const catalogProducts: any[] = [];
  const catalogVariants: any[] = [];
  const storeInventory: any[] = [];
  const modifierMappings: any[] = [];
  const modifierOptions: any[] = [];
  const productModGroups: any[] = [];
  const rpcCalls: Array<{ fn: string; args: any }> = [];

  const getRows = (table: string): any[] => {
    switch (table) {
      case 'integration_connections':
        return connections;
      case 'integration_events':
        return integrationEvents;
      case 'integration_external_orders':
        return externalOrders;
      case 'orders':
        return orders;
      case 'integration_sync_jobs':
        return syncJobs;
      case 'integration_audit_logs':
        return auditLogs;
      case 'integration_product_mappings':
        return productMappings;
      case 'catalog_products':
        return catalogProducts;
      case 'catalog_variants':
        return catalogVariants;
      case 'store_variant_inventory':
        return storeInventory;
      case 'integration_modifier_mappings':
        return modifierMappings;
      case 'catalog_modifier_options':
        return modifierOptions;
      case 'catalog_product_modifier_groups':
        return productModGroups;
      default:
        return [];
    }
  };

  const makeQuery = (table: string) => {
    const filters: Array<(row: any) => boolean> = [];
    let pendingUpdate: Record<string, unknown> | null = null;
    let pendingInsert: any[] | null = null;
    let pendingUpsertResult: any[] | null = null;
    let limitCount: number | null = null;

    const applyFilters = () => getRows(table).filter((r) => filters.every((fn) => fn(r)));

    const execute = (singleMode: 'none' | 'single' | 'maybeSingle' = 'none') => {
      if (pendingUpsertResult) {
        return {
          data: singleMode === 'none' ? pendingUpsertResult : pendingUpsertResult[0] ?? null,
          error: null,
        };
      }
      if (pendingInsert) {
        for (const item of pendingInsert) {
          if (table === 'integration_events') {
            const dup = integrationEvents.find(
              (e) =>
                e.tenant_id === item.tenant_id &&
                e.store_id === item.store_id &&
                e.provider === item.provider &&
                e.external_event_id === item.external_event_id,
            );
            if (dup) {
              return { data: null, error: { code: '23505', message: 'duplicate' } };
            }
          }
          const created = {
            id: item.id ?? `id-${table}-${getRows(table).length + 1}`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...item,
          };
          getRows(table).push(created);
        }
        const inserted = pendingInsert.map((_, i) => getRows(table)[getRows(table).length - pendingInsert!.length + i]);
        return { data: singleMode === 'none' ? inserted : inserted[0] ?? null, error: null };
      }

      if (pendingUpdate) {
        const matched = applyFilters();
        for (const row of matched) {
          Object.assign(row, pendingUpdate, { updated_at: new Date().toISOString() });
        }
        return { data: singleMode === 'none' ? matched : matched[0] ?? null, error: null };
      }

      let matched = applyFilters().map((r) => ({ ...r }));
      if (limitCount !== null) matched = matched.slice(0, limitCount);
      if (singleMode === 'single' || singleMode === 'maybeSingle') {
        return { data: matched[0] ?? null, error: null };
      }
      return { data: matched, error: null, count: matched.length };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: any) => {
        pendingInsert = Array.isArray(payload) ? payload : [payload];
        return builder;
      },
      upsert: (payload: any) => {
        const rows = Array.isArray(payload) ? payload : [payload];
        const results: any[] = [];
        for (const item of rows) {
          if (table === 'integration_connections') {
            const existing = connections.find(
              (c) =>
                c.tenant_id === item.tenant_id &&
                c.store_id === item.store_id &&
                c.provider === item.provider,
            );
            if (existing) {
              Object.assign(existing, item, { updated_at: new Date().toISOString() });
              results.push(existing);
              continue;
            }
          }
          const created = {
            id: item.id ?? `id-${table}-${getRows(table).length + 1}`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...item,
          };
          getRows(table).push(created);
          results.push(created);
        }
        pendingUpsertResult = results;
        return builder;
      },
      update: (patch: Record<string, unknown>) => {
        pendingUpdate = patch;
        return builder;
      },
      eq: (col: string, val: unknown) => {
        filters.push((r) => String(r?.[col] ?? '') === String(val ?? ''));
        return builder;
      },
      in: (col: string, vals: unknown[]) => {
        const set = new Set(vals.map((v) => String(v)));
        filters.push((r) => set.has(String(r?.[col] ?? '')));
        return builder;
      },
      is: (col: string, val: unknown) => {
        filters.push((r) => (val === null ? r?.[col] == null : r?.[col] === val));
        return builder;
      },
      gte: (col: string, val: string) => {
        filters.push((r) => String(r?.[col] ?? '') >= String(val));
        return builder;
      },
      order: () => builder,
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      single: async () => execute('single'),
      maybeSingle: async () => execute('maybeSingle'),
      then: (resolve: any) => resolve(execute('none')),
    };
    return builder;
  };

  const db: any = {
    connections,
    integrationEvents,
    externalOrders,
    orders,
    syncJobs,
    auditLogs,
    productMappings,
    catalogProducts,
    catalogVariants,
    storeInventory,
    rpcCalls,
    from: (table: string) => makeQuery(table),
    rpc: async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      if (fn === 'import_external_marketplace_order') {
        const existingExt = externalOrders.find(
          (e) =>
            e.tenant_id === args.p_tenant_id &&
            e.store_id === args.p_store_id &&
            e.provider === args.p_provider &&
            e.external_order_id === args.p_external_order_id,
        );
        if (existingExt) {
          return {
            data: { orderId: existingExt.order_id, orderNumber: 100, idempotentHit: true },
            error: null,
          };
        }
        const orderId = `order-${orders.length + 1}`;
        const orderNumber = 100 + orders.length + 1;
        orders.push({
          id: orderId,
          tenant_id: args.p_tenant_id,
          store_id: args.p_store_id,
          order_number: orderNumber,
          operational_status: args.p_payload?.autoAccept ? 'accepted' : 'pending',
          payload: args.p_payload,
        });
        externalOrders.push({
          id: `ext-${externalOrders.length + 1}`,
          tenant_id: args.p_tenant_id,
          store_id: args.p_store_id,
          connection_id: args.p_connection_id,
          provider: args.p_provider,
          external_order_id: args.p_external_order_id,
          order_id: orderId,
          has_unmapped_items: Boolean(args.p_payload?.hasUnmappedItems),
          last_event_occurred_at: new Date().toISOString(),
        });
        return { data: { orderId, orderNumber, idempotentHit: false }, error: null };
      }
      if (fn === 'transition_order_status') {
        const order = orders.find((o) => o.id === args.p_order_id);
        if (!order) return { data: null, error: { message: 'order not found' } };
        order.operational_status = args.p_next_status;
        return { data: order, error: null };
      }
      if (fn === 'reconcile_external_marketplace_order_status') {
        const order = orders.find(
          (o) =>
            o.id === args.p_order_id &&
            o.tenant_id === args.p_tenant_id &&
            o.store_id === args.p_store_id,
        );
        if (!order) return { data: { transitioned: false, reason: 'order_not_found' }, error: null };
        const prev = order.operational_status;
        if (prev === args.p_next_status) {
          return {
            data: {
              transitioned: false,
              idempotent: true,
              previousStatus: prev,
              newStatus: args.p_next_status,
            },
            error: null,
          };
        }
        order.operational_status = args.p_next_status;
        return {
          data: {
            transitioned: true,
            orderId: order.id,
            previousStatus: prev,
            newStatus: args.p_next_status,
            appliedAt: new Date().toISOString(),
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };
  return db;
}

test('MVP-10.1 (1-2): Nine9FoodAdapter authtoken/get and errno 10102 -> authtoken/refresh recovery', async () => {
  const restoreEnv = withEnv({
    NINE9FOOD_APP_ID: '999000111',
    NINE9FOOD_CLIENT_SECRET: 'sec-test-99food',
    NINE9FOOD_API_BASE_URL: 'https://openapi.99food.com',
  });

  try {
    const adapter = new Nine9FoodAdapter();
    const calls: string[] = [];

    // 1. Normal get
    const res1 = await adapter.getOrRefreshShopAuthToken(
      { appShopId: STORE_ID, environment: 'production' },
      async (input) => {
        const u = String(input);
        calls.push(u);
        return new Response(
          JSON.stringify({
            errno: 0,
            data: { auth_token: 'tok-fresh-01', token_expiration_time: 1893456000 },
          }),
          { status: 200 },
        );
      },
    );
    assert.equal(res1.ok, true);
    assert.equal(res1.authToken, 'tok-fresh-01');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('/v1/auth/authtoken/get'));

    // 2. Expired 10102 -> refresh -> get
    const seqCalls: string[] = [];
    let getCount = 0;
    const res2 = await adapter.getOrRefreshShopAuthToken(
      { appShopId: STORE_ID, environment: 'production' },
      async (input) => {
        const u = String(input);
        seqCalls.push(u);
        if (u.includes('/v1/auth/authtoken/refresh')) {
          return new Response(JSON.stringify({ errno: 0, errmsg: 'ok' }), { status: 200 });
        }
        getCount += 1;
        if (getCount === 1) {
          return new Response(JSON.stringify({ errno: 10102, errmsg: 'expired' }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            errno: 0,
            data: { auth_token: 'tok-renewed-02', token_expiration_time: 1893459999 },
          }),
          { status: 200 },
        );
      },
    );
    assert.equal(res2.ok, true);
    assert.equal(res2.refreshed, true);
    assert.equal(res2.authToken, 'tok-renewed-02');
    assert.ok(seqCalls[0].includes('/v1/auth/authtoken/get'));
    assert.ok(seqCalls[1].includes('/v1/auth/authtoken/refresh'));
    assert.ok(seqCalls[2].includes('/v1/auth/authtoken/get'));
  } finally {
    restoreEnv();
  }
});

test('MVP-10.1 (3-7): polling recovers from 401, reconciles JWT segment error with native V1, sends params/204/429, fetches order detail on 10100, and ACKs only after persistence with event_ack fallback', async () => {
  const restoreEnv = withEnv({
    INTEGRATIONS_ENCRYPTION_KEY: TEST_ENC_KEY,
    NINE9FOOD_APP_ID: '999000111',
    NINE9FOOD_CLIENT_SECRET: 'sec-test-99food',
  });
  const origFetch = globalThis.fetch;

  try {
    const adapter = new Nine9FoodAdapter();

    // (5a) pollRemoteEvents sends eventType + fromTime and handles 204 cleanly without calling ACK
    const seenUrls: string[] = [];
    const poll204 = await adapter.pollRemoteEvents(
      {
        id: CONN_ID,
        appShopId: STORE_ID,
        environment: 'production',
        mode: 'live_api',
        externalStoreId: '5764608533723874210',
        clientId: null,
        clientSecret: null,
        webhookSecret: null,
        oauthAccessToken: 'tok-123',
        oauthTokenExpiresAt: null,
      },
      { fromTime: '2026-11-14T12:00:00.000Z' },
      async (url) => {
        seenUrls.push(String(url));
        return new Response(null, { status: 204 });
      },
    );
    assert.equal(poll204.ok, true);
    assert.equal(poll204.httpStatus, 204);
    assert.equal(seenUrls.length, 1);
    assert.ok(seenUrls[0].includes('eventType=CREATED'));
    assert.ok(seenUrls[0].includes('fromTime=2026-11-14T12%3A00%3A00.000Z'));

    // (5b) pollRemoteEvents 429 Retry-After parsing
    const poll429 = await adapter.pollRemoteEvents(
      {
        id: CONN_ID,
        appShopId: STORE_ID,
        environment: 'production',
        mode: 'live_api',
        externalStoreId: '5764608533723874210',
        clientId: null,
        clientSecret: null,
        webhookSecret: null,
        oauthAccessToken: 'tok-123',
        oauthTokenExpiresAt: null,
      },
      {},
      async () => new Response('too many', { status: 429, headers: { 'Retry-After': '42' } }),
    );
    assert.equal(poll429.ok, false);
    assert.equal(poll429.errorCode, 'RATE_LIMITED');
    assert.equal(poll429.retryAfterSeconds, 42);

    // (4) OpenDelivery 401 "Wrong number of segments" reconciles cleanly via /v1/shop/shop/detail
    const dbNative = createOperationalMockDb({ last_error: 'Polling 99Food falhou com HTTP 401' });
    const svcNative = new IntegrationsService({ getAdminClient: () => dbNative } as any, adapter);
    globalThis.fetch = (async (input: any) => {
      const u = String(input);
      if (u.includes('/v4/opendelivery/v1/events:polling')) {
        return new Response(JSON.stringify({ title: 'Wrong number of segments', status: 401 }), {
          status: 401,
        });
      }
      if (u.includes('/v1/auth/authtoken/get')) {
        return new Response(
          JSON.stringify({
            errno: 0,
            data: { auth_token: 'refreshed-v1-hex-token', token_expiration_time: 1893456000 },
          }),
          { status: 200 },
        );
      }
      if (u.includes('/v1/shop/shop/detail')) {
        return new Response(
          JSON.stringify({
            errno: 0,
            errmsg: 'ok',
            data: { shop_id: 5764608533723874210n.toString(), shop_name: 'Kigula Delivery' },
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL ${u}`);
    }) as typeof fetch;

    const nativePollRes: any = await svcNative.triggerPolling(TENANT_ID, STORE_ID, USER_ID, {});
    assert.equal(nativePollRes.mode, 'native_v1_webhook');
    assert.equal(dbNative.connections[0].last_error, null);
    assert.equal(dbNative.connections[0].status, 'connected');

    // (3, 6, 7) Polling 401 recovery + PLC detail fetch (with 10100 retry) + post-persistence ACK failure -> event_ack job
    const dbPoll = createOperationalMockDb();
    dbPoll.catalogProducts.push({
      id: PRODUCT_ID,
      tenant_id: TENANT_ID,
      name: 'Pizza Calabresa',
      status: 'active',
      internal_code: 'PIZ-CAL',
    });
    dbPoll.catalogVariants.push({
      id: VARIANT_ID,
      tenant_id: TENANT_ID,
      product_id: PRODUCT_ID,
      name: 'Grande',
      sku: 'PIZ-CAL',
      active: true,
    });
    dbPoll.storeInventory.push({
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      variant_id: VARIANT_ID,
      available: true,
    });

    const svcPoll = new IntegrationsService({ getAdminClient: () => dbPoll } as any, adapter);
    const callOrder: string[] = [];
    let pollCalls = 0;
    let detailCalls = 0;

    globalThis.fetch = (async (input: any) => {
      const u = String(input);
      callOrder.push(u.split('?')[0]);
      if (u.includes('/v4/opendelivery/v1/events:polling')) {
        pollCalls += 1;
        if (pollCalls === 1) {
          return new Response(JSON.stringify({ title: 'Unauthorized', status: 401 }), { status: 401 });
        }
        return new Response(
          JSON.stringify([
            {
              id: 'od-ev-100',
              eventType: 'PLC',
              orderId: '9876543210987654321',
              createdAt: '2026-11-14T15:00:00.000Z',
            },
          ]),
          { status: 200 },
        );
      }
      if (u.includes('/v1/auth/authtoken/get')) {
        return new Response(
          JSON.stringify({
            errno: 0,
            data: { auth_token: `tok-rotated-${pollCalls}-${detailCalls}`, token_expiration_time: 1893459999 },
          }),
          { status: 200 },
        );
      }
      if (u.includes('/v1/order/order/detail')) {
        detailCalls += 1;
        if (detailCalls === 1) {
          return new Response(JSON.stringify({ errno: 10100, errmsg: 'invalid token' }), { status: 200 });
        }
        return new Response(
          '{"errno":0,"errmsg":"ok","data":{"order_id":9876543210987654321,"order_index":77,"pay_channel":212,"delivery_type":1,"receive_address":{"first_name":"privacy protection","last_name":"privacy protection","phone":"privacy protection","street_name":"Rua das Flores","street_number":"123","district":"Centro","city":"SP","state":"SP"},"price":{"order_price":4500,"delivery_price":500,"real_pay_price":5000,"customer_need_paying_money":0,"others_fees":{"coupon_discount":0}},"order_items":[{"item_id":12345678901234567,"app_item_id":"PIZ-CAL","name":"Pizza Calabresa","amount":1,"sku_price":4500,"total_price":4500,"sub_item_list":[]}]}}',
          { status: 200 },
        );
      }
      if (u.includes('/v4/opendelivery/v1/events/acknowledgment')) {
        // Simula falha do ACK APÓS pedido já salvo no banco
        return new Response('upstream error', { status: 503 });
      }
      throw new Error(`Unexpected fetch ${u}`);
    }) as typeof fetch;

    const pollRes = await svcPoll.triggerPolling(TENANT_ID, STORE_ID, USER_ID, {});
    assert.equal(pollRes.processedCount, 1);
    assert.equal(pollRes.importedCount, 1);
    assert.equal(dbPoll.orders.length, 1);
    assert.equal(dbPoll.externalOrders[0].external_order_id, '9876543210987654321');
    assert.equal(dbPoll.orders[0].payload.customerName, 'Cliente 99Food');
    assert.equal(dbPoll.orders[0].payload.platformFeeCents, null);
    assert.equal(dbPoll.orders[0].payload.platformCommissionCents, null);
    // ACK ocorreu depois da busca de detalhe + persistência, e falha enfileirou event_ack
    const detailIdx = callOrder.findIndex((u) => u.includes('/v1/order/order/detail'));
    const ackIdx = callOrder.findIndex((u) => u.includes('/v4/opendelivery/v1/events/acknowledgment'));
    assert.ok(ackIdx > detailIdx);
    const ackJob = dbPoll.syncJobs.find((j: any) => j.job_type === 'event_ack');
    assert.ok(ackJob);
    assert.equal(ackJob.status, 'failed');

    // Teste rápido do lock concorrente de polling por conexão
    let releaseFirstPoll!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirstPoll = resolve;
    });
    const dbLock = createOperationalMockDb();
    const svcLock = new IntegrationsService({ getAdminClient: () => dbLock } as any, adapter);
    globalThis.fetch = (async () => {
      await gate;
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const p1 = svcLock.triggerPolling(TENANT_ID, STORE_ID, USER_ID, {});
    await new Promise((r) => setTimeout(r, 15));
    await assert.rejects(() => svcLock.triggerPolling(TENANT_ID, STORE_ID, USER_ID, {}), ConflictException);
    releaseFirstPoll();
    await p1;
  } finally {
    globalThis.fetch = origFetch;
    restoreEnv();
  }
});

test('MVP-10.1 (8-18): global webhook signature, 64-bit JSON preservation, native orderNew normalization, catalog/SKU matching, deduplication, lifecycle events & tenant isolation', async () => {
  const restoreEnv = withEnv({
    INTEGRATIONS_ENCRYPTION_KEY: TEST_ENC_KEY,
    NINE9FOOD_APP_ID: '999000111',
    NINE9FOOD_CLIENT_SECRET: 'sec-webhook-global-123',
  });

  try {
    const adapter = new Nine9FoodAdapter();
    const db = createOperationalMockDb({
      id: CONN_ID,
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      external_store_id: '5764608533723874210',
    });
    // Outra loja / outro tenant para validar roteamento e isolamento cruzado
    const OTHER_TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const OTHER_STORE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const OTHER_CONN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    db.connections.push({
      id: OTHER_CONN,
      tenant_id: OTHER_TENANT,
      store_id: OTHER_STORE,
      provider: '99food',
      status: 'connected',
      environment: 'production',
      mode: 'live_api',
      enabled: true,
      external_store_id: '9900000000000000002',
      external_store_name: 'Loja Outro Tenant',
      oauth_access_token_enc: null,
      oauth_refresh_token_enc: null,
      auto_accept_orders: false,
      polling_enabled: true,
      sync_menu_availability: true,
      default_delivery_fee_cents: 0,
      provider_fee_rate_bps: 1200,
    });

    // Produto mapeado por item_id + produto auto-resolvido por SKU
    const PROD_2 = '77777777-7777-4777-8777-777777777777';
    const VAR_2 = '88888888-8888-4888-8888-888888888888';
    db.productMappings.push({
      id: 'map-by-itemid',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      provider: '99food',
      external_product_id: '9007199254740993111',
      external_variant_id: null,
      product_id: PRODUCT_ID,
      variant_id: VARIANT_ID,
      active: true,
      catalog_products: { name: 'X-Bacon', status: 'active' },
      catalog_variants: { name: 'Duplo', sku: 'XBACON', active: true },
    });
    db.catalogProducts.push(
      { id: PRODUCT_ID, tenant_id: TENANT_ID, name: 'X-Bacon', status: 'active', internal_code: 'XBACON' },
      { id: PROD_2, tenant_id: TENANT_ID, name: 'Refrigerante Lata', status: 'active', internal_code: 'REFRI-350' },
    );
    db.catalogVariants.push(
      { id: VARIANT_ID, tenant_id: TENANT_ID, product_id: PRODUCT_ID, name: 'Duplo', sku: 'XBACON', active: true },
      { id: VAR_2, tenant_id: TENANT_ID, product_id: PROD_2, name: '350ml', sku: 'REFRI-350', active: true },
    );
    db.storeInventory.push(
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: VARIANT_ID, available: true },
      { tenant_id: TENANT_ID, store_id: STORE_ID, variant_id: VAR_2, available: true },
    );

    const svc = new IntegrationsService({ getAdminClient: () => db } as any, adapter);
    const webhookController = new IntegrationsWebhookController(svc);

    // (9) Assinatura inválida é rejeitada com 401
    await assert.rejects(
      () =>
        svc.ingest99FoodGlobalWebhook({
          rawBody: '{"type":"orderNew"}',
          didiSignatureHeader: 'deadbeefdeadbeefdeadbeefdeadbeef',
          body: { type: 'orderNew' },
        }),
      UnauthorizedException,
    );

    // (10-15) orderNew completo nativo com IDs 64-bit, sub_item_list recursivo, privacy protection, pay_channel e sem inventar taxa
    const baseTs = Math.floor(Date.now() / 1000);
    const rawOrderNew = `{
      "app_id": 999000111,
      "app_shop_id": "${STORE_ID}",
      "type": "orderNew",
      "timestamp": ${baseTs},
      "data": {
        "order_id": 9876543210987654321,
        "order_info": {
          "order_id": 9876543210987654321,
          "order_index": 512,
          "uid": 9007199254740993999,
          "status": 100,
          "pay_channel": 153,
          "pay_type": 2,
          "delivery_type": 2,
          "remark": "Sem cebola, ligar para: 11999999999999999",
          "shop": { "shop_id": 5764608533723874210, "shop_name": "Kigula Delivery" },
          "receive_address": {
            "first_name": "privacy protection",
            "last_name": "privacy protection",
            "phone": "privacy protection",
            "poi_address": "Av. Brasil, 500",
            "district": "Centro",
            "city": "Goiânia",
            "state": "GO"
          },
          "price": {
            "order_price": 4200,
            "delivery_price": 600,
            "items_discount": 300,
            "delivery_discount": 0,
            "real_pay_price": 4500,
            "customer_need_paying_money": 4500,
            "others_fees": { "coupon_discount": 0 }
          },
          "order_items": [
            {
              "item_id": 9007199254740993111,
              "app_item_id": "UNSPEC-LOCAL",
              "name": "X-Bacon Especial",
              "amount": 1,
              "sku_price": 3000,
              "total_price": 3500,
              "sub_item_list": [
                {
                  "app_item_id": "MOD-CHEESE",
                  "name": "Queijo Extra",
                  "amount": 1,
                  "sku_price": 500,
                  "sub_item_list": [
                    {
                      "app_item_id": "MOD-SUB",
                      "name": "Cheddar Cremoso",
                      "amount": 1,
                      "sku_price": 0
                    }
                  ]
                }
              ]
            },
            {
              "item_id": 9007199254740993222,
              "app_item_id": "REFRI-350",
              "name": "Refri",
              "amount": 1,
              "sku_price": 700,
              "total_price": 700,
              "sub_item_list": []
            }
          ]
        }
      }
    }`;
    const validDidiSig = adapter.computeDidiWebhookSignature(rawOrderNew, 'sec-webhook-global-123');
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    const { Inbox, foodReplayInput } = require(path.resolve(__dirname, '../../../scripts/infra-dev01-inbox.cjs'));
    const inboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mvp18c-food-replay-'));
    const inbox = new Inbox(inboxDir, require('node:crypto').randomBytes(32), {foodPlatformSecret:'sec-webhook-global-123'});
    let webhookRes: any;
    try {
      const receipt = inbox.capture('/api/public/integrations/99food/webhook', rawOrderNew, {'didi-header-sign':validDidiSig}, {});
      assert.equal(receipt.accepted, true);
      await inbox.replay(async (event: any) => {
        const input = foodReplayInput(event);
        webhookRes = await webhookController.receiveGlobalWebhook(undefined, input.didiSignatureHeader, undefined, undefined, undefined, {rawBody:Buffer.from(input.rawBody), body:input.body} as any);
        return webhookRes;
      }, true);
      assert.equal(inbox.db.prepare('SELECT status FROM events WHERE id=?').get(receipt.id).status, 'processed');
    } finally { inbox.close(); fs.rmSync(inboxDir, {recursive:true,force:true}); }

    assert.equal(webhookRes.errno, 0);
    assert.equal(webhookRes.errmsg, 'ok');
    assert.equal(webhookRes.status, 'processed');
    assert.equal(db.orders.length, 1);

    const savedPayload = db.orders[0].payload;
    assert.equal(db.externalOrders[0].external_order_id, '9876543210987654321');
    assert.equal(savedPayload.displayId, '512');
    assert.equal(savedPayload.customerName, 'Cliente 99Food');
    assert.equal(savedPayload.customerPhone, null);
    assert.equal(savedPayload.paymentMethod, 'cash');
    assert.equal(savedPayload.paymentType, 'store_cash');
    assert.equal(savedPayload.fulfillmentType, 'delivery');
    assert.equal(savedPayload.subtotalCents, 4200);
    assert.equal(savedPayload.deliveryFeeCents, 600);
    assert.equal(savedPayload.discountCents, 300);
    // Nunca inventou taxa de 12% nem confundiu com comissão desconhecida
    assert.equal(savedPayload.platformFeeCents, null);
    assert.equal(savedPayload.platformCommissionCents, null);
    assert.equal(savedPayload.serviceFeeCents, null);
    assert.equal(savedPayload.items.length, 2);
    assert.equal(savedPayload.items[0].productId, PRODUCT_ID);
    assert.equal(savedPayload.items[0].modifiers.length, 2);
    assert.equal(savedPayload.items[1].productId, PROD_2);

    // Garante que remark com número longo não foi corrompido
    assert.ok(savedPayload.notes.includes('11999999999999999'));

    // (16) Entrega duplicada idempotente
    const dupRes: any = await webhookController.receiveGlobalWebhook(
      undefined,
      validDidiSig,
      undefined,
      undefined,
      undefined,
      { rawBody: Buffer.from(rawOrderNew, 'utf8'), body: JSON.parse(rawOrderNew) } as any,
    );
    assert.equal(dupRes.errno, 0);
    assert.equal(dupRes.status, 'duplicate_ignored');
    assert.equal(db.orders.length, 1);

    // (18) Spoofing / divergência entre app_shop_id e shop_id bloqueada entre tenants
    const crossPayload = JSON.stringify({
      app_id: '999000111',
      app_shop_id: OTHER_STORE,
      type: 'orderConfirm',
      timestamp: 1763130010,
      data: {
        order_id: '9876543210987654321',
        shop_id: '5764608533723874210',
      },
    });
    const crossSig = adapter.computeDidiWebhookSignature(crossPayload, 'sec-webhook-global-123');
    await assert.rejects(
      () =>
        svc.ingest99FoodGlobalWebhook({
          rawBody: crossPayload,
          didiSignatureHeader: crossSig,
          body: JSON.parse(crossPayload),
        }),
      ForbiddenException,
    );

    // (17) Ciclo de vida: orderConfirm -> orderReady -> deliveryStatus(400) -> orderPartialCancel (não cancela) -> orderFinish
    const sendLifecycle = async (type: string, ts: number, extraData: Record<string, unknown> = {}) => {
      const bodyStr = JSON.stringify({
        app_id: '999000111',
        app_shop_id: STORE_ID,
        type,
        timestamp: ts,
        data: {
          order_id: '9876543210987654321',
          shop_id: '5764608533723874210',
          ...extraData,
        },
      });
      const sig = adapter.computeDidiWebhookSignature(bodyStr, 'sec-webhook-global-123');
      return svc.ingest99FoodGlobalWebhook({
        rawBody: bodyStr,
        didiSignatureHeader: sig,
        body: JSON.parse(bodyStr),
      });
    };

    await sendLifecycle('orderConfirm', baseTs + 20);
    assert.equal(db.orders[0].operational_status, 'accepted');
    await sendLifecycle('orderReady', baseTs + 30);
    assert.equal(db.orders[0].operational_status, 'ready');
    await sendLifecycle('deliveryStatus', baseTs + 40, { status: 400 });
    assert.equal(db.orders[0].operational_status, 'dispatched');
    await sendLifecycle('orderPartialCancel', baseTs + 45);
    assert.equal(db.orders[0].operational_status, 'dispatched');
    await sendLifecycle('orderFinish', baseTs + 50);
    assert.equal(db.orders[0].operational_status, 'delivered');

    // Pedido sem mapeamento importa com hasUnmappedItems = true sem perder o pedido
    const unmappedRaw = JSON.stringify({
      app_id: '999000111',
      app_shop_id: STORE_ID,
      type: 'orderNew',
      timestamp: baseTs + 100,
      data: {
        order_id: '9876543210987654999',
        order_info: {
          order_id: '9876543210987654999',
          pay_channel: 280,
          delivery_type: 3,
          shop: { shop_id: '5764608533723874210' },
          price: { order_price: 2000, delivery_price: 0, real_pay_price: 2000 },
          order_items: [
            { item_id: '99999999999999991', app_item_id: 'SEM-MAPA', name: 'Novo Prato', amount: 1, sku_price: 2000, total_price: 2000 },
          ],
        },
      },
    });
    const unmappedSig = adapter.computeDidiWebhookSignature(unmappedRaw, 'sec-webhook-global-123');
    const unmappedRes: any = await svc.ingest99FoodGlobalWebhook({
      rawBody: unmappedRaw,
      didiSignatureHeader: unmappedSig,
      body: JSON.parse(unmappedRaw),
    });
    assert.equal(unmappedRes.status, 'unmapped_pending');
    assert.equal(unmappedRes.hasUnmappedItems, true);
    assert.equal(db.orders[1].payload.fulfillmentType, 'pickup');
    assert.equal(db.orders[1].payload.paymentMethod, 'pix');
    assert.equal(db.orders[1].payload.paymentType, 'platform_online');

    // orderCancel no segundo pedido transiciona para canceled
    const cancelRaw = JSON.stringify({
      app_id: '999000111',
      app_shop_id: STORE_ID,
      type: 'orderCancel',
      timestamp: baseTs + 120,
      data: {
        order_id: '9876543210987654999',
        shop_id: '5764608533723874210',
        cancel_reason: 'Cliente solicitou cancelamento',
      },
    });
    const cancelSig = adapter.computeDidiWebhookSignature(cancelRaw, 'sec-webhook-global-123');
    await svc.ingest99FoodGlobalWebhook({
      rawBody: cancelRaw,
      didiSignatureHeader: cancelSig,
      body: JSON.parse(cancelRaw),
    });
    assert.equal(db.orders[1].operational_status, 'canceled');
  } finally {
    restoreEnv();
  }
});

test('MVP-10.1 (19-20): authorizationBindStatus webhook enables 1-click self-service bind & runBackgroundTick executes event_ack/status_sync jobs with 10100 refresh', async () => {
  const restoreEnv = withEnv({
    INTEGRATIONS_ENCRYPTION_KEY: TEST_ENC_KEY,
    NINE9FOOD_APP_ID: '999000111',
    NINE9FOOD_CLIENT_SECRET: 'sec-selfservice-123',
  });
  const origFetch = globalThis.fetch;

  try {
    const adapter = new Nine9FoodAdapter();
    const db = createOperationalMockDb({
      status: 'not_configured',
      external_store_id: null,
      external_store_name: null,
      oauth_access_token_enc: null,
    });
    const svc = new IntegrationsService({ getAdminClient: () => db } as any, adapter);

    let step = 'start';
    let tokenGen = 0;
    let statusSyncAttempt = 0;
    let ackCalled = false;

    globalThis.fetch = (async (input: any) => {
      const u = String(input);
      if (u.includes('/v1/auth/authorizationpage/getUrl')) {
        return new Response(
          JSON.stringify({ errno: 0, data: 'https://developer-food.99app.com/oauth?mock=1' }),
          { status: 200 },
        );
      }
      if (u.includes('/v3/auth/authorization/getAuthorizedShops')) {
        return new Response(
          JSON.stringify({
            errno: 0,
            data: {
              shops: [
                {
                  shop_id: 5764608533723874210n.toString(),
                  shop_name: 'Kigula Matriz',
                  bound_flag: 0,
                  app_shop_id: null,
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (u.includes('/v3/auth/authorization/shopBind')) {
        return new Response(
          JSON.stringify({
            errno: 0,
            data: {
              success_list: [
                {
                  shop_id: '5764608533723874210',
                  shop_name: 'Kigula Matriz',
                  auth_token: 'shop-live-token-v1',
                  token_expiration_time: 1893459999,
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (u.includes('/v1/auth/authtoken/get')) {
        if (step === 'start') {
          return new Response(JSON.stringify({ errno: 10101, errmsg: 'not bound yet' }), { status: 200 });
        }
        tokenGen += 1;
        return new Response(
          JSON.stringify({
            errno: 0,
            data: { auth_token: `renewed-worker-token-${tokenGen}`, token_expiration_time: 1893460000 },
          }),
          { status: 200 },
        );
      }
      if (u.includes('/v1/auth/authtoken/refresh')) {
        return new Response(JSON.stringify({ errno: 0, errmsg: 'ok' }), { status: 200 });
      }
      if (u.includes('/v4/opendelivery/v1/events/acknowledgment')) {
        ackCalled = true;
        return new Response(null, { status: 202 });
      }
      if (u.includes('/v1/order/order/confirm')) {
        statusSyncAttempt += 1;
        if (statusSyncAttempt === 1) {
          return new Response(JSON.stringify({ errno: 10100, errmsg: 'token invalid' }), { status: 200 });
        }
        return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
      }
      throw new Error(`Unexpected fetch ${u}`);
    }) as typeof fetch;

    // 19a. Sem webhook de correlação mas com outra loja em turno concorrente, pede confirmação do shop_id
    db.connections.push({
      id: 'conn-concurrent-other',
      tenant_id: 'tenant-other',
      store_id: 'store-other',
      provider: '99food',
      status: 'awaiting_authorization',
      environment: 'production',
      mode: 'live_api',
      enabled: true,
      updated_at: new Date(Date.now() - 4 * 60_000).toISOString(),
    });
    const started = await svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
      environment: 'production',
    });
    const noWebhookVerify = await svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
      state: started.state,
    });
    assert.equal(noWebhookVerify.authorized, false);
    assert.equal(noWebhookVerify.state, 'AUTHORIZED_SHOP_SELECTION_REQUIRED');

    // 19b. Webhook authorizationBindStatus assinado correlaciona appShopIDList + shop_id e libera 1-click automático
    const bindCbPayload = JSON.stringify({
      app_id: '999000111',
      type: 'authorizationBindStatus',
      timestamp: Math.floor(Date.now() / 1000),
      data: {
        bindStatus: 'success',
        shop_id: 5764608533723874210n.toString(),
        appShopIDList: [STORE_ID],
      },
    });
    const bindCbSig = adapter.computeDidiWebhookSignature(bindCbPayload, 'sec-selfservice-123');
    await svc.ingest99FoodGlobalWebhook({
      rawBody: bindCbPayload,
      didiSignatureHeader: bindCbSig,
      body: JSON.parse(bindCbPayload),
    });

    const oneClickVerify = await svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
      state: started.state,
    });
    assert.equal(oneClickVerify.authorized, true);
    assert.equal(oneClickVerify.state, 'CONNECTED');
    assert.equal(oneClickVerify.connection.externalStoreId, '5764608533723874210');

    // 20. runBackgroundTick executa job pendente event_ack + job status_sync com refresh automático em 10100
    step = 'worker';
    db.syncJobs.push(
      {
        id: 'job-ack-1',
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        connection_id: CONN_ID,
        provider: '99food',
        order_id: null,
        external_order_id: '9876543210987654321',
        job_type: 'event_ack',
        status: 'failed',
        attempt_count: 1,
        max_attempts: 5,
        next_retry_at: new Date(Date.now() - 1000).toISOString(),
        payload_json: { events: [{ id: 'od-ev-100', orderId: '9876543210987654321', eventType: 'PLC' }] },
      },
      {
        id: 'job-sync-1',
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        connection_id: CONN_ID,
        provider: '99food',
        order_id: 'order-1',
        external_order_id: '9876543210987654321',
        job_type: 'status_sync',
        target_external_status: 'CONFIRMED',
        internal_status: 'accepted',
        status: 'pending',
        attempt_count: 0,
        max_attempts: 5,
        next_retry_at: null,
        payload_json: {},
      },
    );

    const tickRes = await svc.runBackgroundTick();
    assert.equal(tickRes.jobsProcessed, 2);
    assert.equal(ackCalled, true);
    assert.equal(statusSyncAttempt, 2);
    assert.equal(db.syncJobs[0].status, 'completed');
    assert.equal(db.syncJobs[1].status, 'completed');

    // Valida normalização explícita de service_price, pay_channel/pay_type e CAND não-destrutivo
    const feeNormalized = adapter.normalize99FoodOrderPayload({
      order_id: '9007199254740998888',
      pay_channel: 262,
      delivery_type: 1,
      price: {
        order_price: 5000,
        delivery_price: 700,
        items_discount: 200,
        delivery_discount: 100,
        real_pay_price: 5400,
        customer_need_paying_money: 5400,
        others_fees: { coupon_discount: 0, service_price: 350 },
      },
      order_items: [{ app_item_id: 'SKU-X', name: 'Combo', amount: 1, sku_price: 5000, total_price: 5000 }],
    });
    assert.equal(feeNormalized.serviceFeeCents, 350);
    assert.equal(feeNormalized.platformCommissionCents, null);
    assert.equal(feeNormalized.platformFeeCents, null);
    assert.equal(feeNormalized.paymentMethod, 'card');
    assert.equal(feeNormalized.paymentType, 'store_pos_card');
    assert.equal(feeNormalized.discountCents, 300);

    const candParsed = adapter.parseWebhookOrPollingPayload({
      id: 'od-cand-1',
      eventType: 'CAND',
      orderId: '9007199254740998888',
    });
    assert.equal(candParsed?.kind, 'informational_event');
    assert.equal(candParsed?.eventType, 'STORE_AVAILABILITY_CHECK');
  } finally {
    globalThis.fetch = origFetch;
    restoreEnv();
  }
});

function createMvp102MockDb(options?: { useReconcileRpc?: boolean; initialOrders?: any[] }) {
  const useReconcileRpc = options?.useReconcileRpc ?? false;
  const tables: Record<string, any[]> = {
    integration_connections: [
      {
        id: CONN_ID,
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        provider: '99food',
        status: 'connected',
        environment: 'sandbox',
        mode: 'sandbox_simulation',
        enabled: true,
        external_store_id: 'shop-99f-mvp102',
        external_store_name: 'Kigula Delivery',
        client_id: null,
        client_secret_enc: null,
        webhook_secret_enc: null,
        oauth_access_token_enc: null,
        oauth_refresh_token_enc: null,
        oauth_token_expires_at: null,
        auto_accept_orders: false,
        polling_enabled: true,
        sync_menu_availability: true,
        default_delivery_fee_cents: 500,
        provider_fee_rate_bps: 1200,
        last_sync_at: '2026-11-14T10:00:00.000Z',
        last_error: null,
        updated_at: new Date().toISOString(),
      },
    ],
    integration_events: [],
    integration_external_orders: [],
    orders: [...(options?.initialOrders ?? [])],
    order_items: [],
    order_status_history: [],
    payment_records: [],
    payment_events: [],
    integration_sync_jobs: [],
    integration_audit_logs: [],
    integration_product_mappings: [],
    catalog_products: [],
    catalog_variants: [],
    store_variant_inventory: [],
    integration_modifier_mappings: [],
    catalog_modifier_options: [],
    catalog_product_modifier_groups: [],
    tenant_memberships: [],
    store_memberships: [],
    profiles: [],
    order_driver_assignments: [],
  };

  const rpcCalls: Array<{ fn: string; args: any }> = [];

  const getRows = (table: string) => {
    if (!tables[table]) tables[table] = [];
    return tables[table];
  };

  const makeQuery = (table: string) => {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: any[] | null = null;
    let pendingUpdate: Record<string, unknown> | null = null;
    let limitCount: number | null = null;

    const applyFilters = () => getRows(table).filter((r) => filters.every((fn) => fn(r)));

    const execute = (singleMode: 'none' | 'single' | 'maybeSingle' = 'none') => {
      if (pendingInsert) {
        const inserted: any[] = [];
        for (const item of pendingInsert) {
          if (table === 'integration_events') {
            const dup = getRows(table).find(
              (e) =>
                e.tenant_id === item.tenant_id &&
                e.store_id === item.store_id &&
                e.provider === item.provider &&
                e.external_event_id === item.external_event_id,
            );
            if (dup) {
              return { data: null, error: { code: '23505', message: 'duplicate' } };
            }
          }
          const created = {
            id: item.id ?? `${table}-${getRows(table).length + 1}`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...item,
          };
          getRows(table).push(created);
          inserted.push(created);
        }
        return {
          data: singleMode === 'none' ? inserted : inserted[0] ?? null,
          error: null,
        };
      }

      if (pendingUpdate) {
        const rows = applyFilters();
        for (const r of rows) {
          Object.assign(r, pendingUpdate, { updated_at: new Date().toISOString() });
        }
        return {
          data: singleMode === 'none' ? rows : rows[0] ?? null,
          error: null,
        };
      }

      let rows = applyFilters();
      if (limitCount !== null) rows = rows.slice(0, limitCount);
      return {
        data: singleMode === 'none' ? rows : rows[0] ?? null,
        error: null,
      };
    };

    const q: any = {
      select: () => q,
      insert: (payload: any) => {
        pendingInsert = Array.isArray(payload) ? payload : [payload];
        return q;
      },
      update: (patch: Record<string, unknown>) => {
        pendingUpdate = patch;
        return q;
      },
      upsert: (payload: any) => q.insert(payload),
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return q;
      },
      neq: (col: string, val: unknown) => {
        filters.push((r) => r[col] !== val);
        return q;
      },
      in: (col: string, vals: unknown[]) => {
        filters.push((r) => vals.includes(r[col]));
        return q;
      },
      is: (col: string, val: unknown) => {
        filters.push((r) => (r[col] ?? null) === val);
        return q;
      },
      or: () => q,
      order: () => q,
      range: () => q,
      limit: (n: number) => {
        limitCount = n;
        return q;
      },
      maybeSingle: async () => execute('maybeSingle'),
      single: async () => execute('single'),
      then: (resolve: (v: any) => void) => resolve(execute('none')),
    };
    return q;
  };

  return {
    tables,
    rpcCalls,
    from: (table: string) => makeQuery(table),
    rpc: async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      if (fn === 'reconcile_external_marketplace_order_status') {
        if (!useReconcileRpc) {
          return {
            data: null,
            error: {
              code: 'PGRST202',
              message: 'Could not find the function public.reconcile_external_marketplace_order_status in the schema cache',
            },
          };
        }
        const order = tables.orders.find(
          (o) => o.id === args.p_order_id && o.tenant_id === args.p_tenant_id && o.store_id === args.p_store_id,
        );
        if (!order) return { data: { transitioned: false, reason: 'order_not_found' }, error: null };
        const rank: Record<string, number> = { pending: 1, accepted: 2, preparing: 3, ready: 4, dispatched: 5, delivered: 6 };
        if (order.operational_status === 'delivered' || order.operational_status === 'canceled') {
          return { data: { transitioned: false, reason: 'terminal_status_locked', previousStatus: order.operational_status }, error: null };
        }
        if (order.operational_status === args.p_next_status) {
          return { data: { transitioned: false, idempotent: true, previousStatus: order.operational_status, newStatus: order.operational_status }, error: null };
        }
        if (args.p_next_status !== 'canceled' && (rank[args.p_next_status] ?? 0) < (rank[order.operational_status] ?? 0)) {
          return { data: { transitioned: false, reason: 'regression_blocked', previousStatus: order.operational_status }, error: null };
        }
        const prev = order.operational_status;
        order.operational_status = args.p_next_status;
        tables.order_status_history.push({
          id: `hist-${tables.order_status_history.length + 1}`,
          order_id: order.id,
          tenant_id: TENANT_ID,
          store_id: STORE_ID,
          previous_status: prev,
          new_status: args.p_next_status,
          source: 'system',
          performed_by_user_id: null,
          reason: args.p_reason ?? null,
        });
        return {
          data: {
            transitioned: true,
            orderId: order.id,
            previousStatus: prev,
            newStatus: args.p_next_status,
            appliedAt: new Date().toISOString(),
          },
          error: null,
        };
      }

      if (fn === 'apply_order_inventory_consumption' || fn === 'reverse_order_inventory_consumption') {
        return { data: { applied: true }, error: null };
      }
      if (fn === 'assign_order_driver') {
        const order = tables.orders.find((o) => o.id === args.p_order_id);
        if (!order) return { data: { assigned: false, reason: 'order_not_found' }, error: null };
        order.assigned_driver_id = args.p_driver_id;
        order.assignment_version = (order.assignment_version ?? 0) + 1;
        return {
          data: {
            assigned: true,
            assignmentId: 'assign-1',
            orderId: order.id,
            orderNumber: order.order_number,
            previousDriverId: null,
            driverId: args.p_driver_id,
            driverName: 'Entregador Loja',
            driverEmail: 'driver@loja.local',
            assignmentVersion: order.assignment_version,
            assignedAt: new Date().toISOString(),
            isReassignment: false,
            operationalStatus: order.operational_status,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };
}

test('MVP-10.2: Nine9FoodAdapter distingue deliveryOwnership (marketplace vs merchant vs unknown) e preserva deliveryStatus 130', () => {
  const adapter = new Nine9FoodAdapter();

  const platformOrder = adapter.normalize99FoodOrderPayload({
    order_id: '991000001',
    delivery_type: 1,
    pay_channel: 212,
    price: { order_price: 4000, delivery_price: 500, real_pay_price: 4500 },
    order_items: [{ app_item_id: 'SKU-1', name: 'X-Tudo', amount: 1, sku_price: 4000, total_price: 4000 }],
  });
  assert.equal(platformOrder.fulfillmentType, 'delivery');
  assert.equal(platformOrder.deliveryOwnership, 'marketplace');

  const merchantOrder = adapter.normalize99FoodOrderPayload({
    order_id: '991000002',
    delivery_type: 2,
    pay_channel: 212,
    price: { order_price: 4000, delivery_price: 500, real_pay_price: 4500 },
    order_items: [{ app_item_id: 'SKU-1', name: 'X-Tudo', amount: 1, sku_price: 4000, total_price: 4000 }],
  });
  assert.equal(merchantOrder.fulfillmentType, 'delivery');
  assert.equal(merchantOrder.deliveryOwnership, 'merchant');

  const unknownOrder = adapter.normalize99FoodOrderPayload({
    order_id: '991000003',
    pay_channel: 212,
    price: { order_price: 4000, delivery_price: 500, real_pay_price: 4500 },
    order_items: [{ app_item_id: 'SKU-1', name: 'X-Tudo', amount: 1, sku_price: 4000, total_price: 4000 }],
  });
  assert.equal(unknownOrder.deliveryOwnership, 'unknown');

  const arrivedEvent = adapter.parseWebhookOrPollingPayload({
    eventId: 'evt-courier-130',
    type: 'orderStatusChange',
    data: {
      order_id: '991000001',
      delivery_status: 130,
      delivery_type: 1,
    },
  });
  assert.ok(arrivedEvent);
  assert.equal(arrivedEvent.deliveryStatusCode, '130');
  assert.equal(arrivedEvent.courierArrivedAtStore, true);
  assert.equal(arrivedEvent.deliveryOwnership, 'marketplace');
});

test('MVP-10.2: reconciliação externa exige RPC transacional (sem fallback parcial), suporta saltos, bloqueia terminais/regressões e recupera backlog', async () => {
  const restoreEnv = withEnv({ INTEGRATIONS_ENCRYPTION_KEY: TEST_ENC_KEY });
  try {
    const adapter = new Nine9FoodAdapter();

    // A) Caminho RPC: salta pending -> accepted, accepted -> delivered, pending -> delivered, preparing -> delivered, ready -> delivered, accepted -> canceled
    const jumpCases: Array<{ from: string; eventType: string; expected: string }> = [
      { from: 'pending', eventType: 'ORDER_CONFIRMED', expected: 'accepted' },
      { from: 'accepted', eventType: 'ORDER_DELIVERED', expected: 'delivered' },
      { from: 'pending', eventType: 'ORDER_DELIVERED', expected: 'delivered' },
      { from: 'preparing', eventType: 'ORDER_DELIVERED', expected: 'delivered' },
      { from: 'ready', eventType: 'ORDER_DELIVERED', expected: 'delivered' },
      { from: 'accepted', eventType: 'ORDER_CANCELLED', expected: 'canceled' },
    ];

    for (let i = 0; i < jumpCases.length; i++) {
      const c = jumpCases[i];
      const orderId = `ord-rpc-${i}`;
      const extOrderId = `ext-rpc-${i}`;
      const dbRpc = createMvp102MockDb({
        useReconcileRpc: true,
        initialOrders: [
          {
            id: orderId,
            tenant_id: TENANT_ID,
            store_id: STORE_ID,
            order_number: 500 + i,
            fulfillment_type: 'delivery',
            operational_status: c.from,
            payment_status: 'paid',
            source: '99food',
          },
        ],
      });
      dbRpc.tables.integration_external_orders.push({
        id: `ext-row-${i}`,
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        connection_id: CONN_ID,
        provider: '99food',
        external_order_id: extOrderId,
        order_id: orderId,
        external_status: c.from,
        raw_payload_sanitized: {},
        last_event_occurred_at: '2026-11-14T10:00:00.000Z',
      });

      const svcRpc = new IntegrationsService({ getAdminClient: () => dbRpc } as any, adapter);
      const res: any = await svcRpc.processInboundEvent({
        connection: dbRpc.tables.integration_connections[0],
        sourceChannel: 'webhook',
        eventId: `evt-rpc-${i}`,
        eventType: c.eventType as any,
        externalOrderId: extOrderId,
        occurredAt: '2026-11-14T11:00:00.000Z',
      });

      assert.equal(res.status, 'processed');
      assert.equal(dbRpc.tables.orders[0].operational_status, c.expected);
      assert.equal(dbRpc.tables.order_status_history.length, 1);
      assert.equal(dbRpc.tables.order_status_history[0].source, 'system');
      assert.equal(dbRpc.tables.integration_sync_jobs.length, 0);
      assert.ok(
        dbRpc.rpcCalls.some(
          (call) =>
            call.fn === 'reconcile_external_marketplace_order_status' &&
            call.args.p_order_id === orderId &&
            call.args.p_next_status === c.expected &&
            call.args.p_external_event_id === `evt-rpc-${i}`,
        ),
      );
    }

    // B) RPC ausente (PGRST202): PROIBIDO executar fallback multi-step em service_role!
    // Deve falhar com ServiceUnavailableException, manter evento como 'failed' (não out_of_order_ignored),
    // sem mutar orders/payment_records/order_status_history/estoque, e recuperar quando RPC existir.
    let rpcEnabled = false;
    const dbNoRpc = createMvp102MockDb({
      useReconcileRpc: true,
      initialOrders: [
        {
          id: 'ord-norpc-1',
          tenant_id: TENANT_ID,
          store_id: STORE_ID,
          order_number: 599,
          fulfillment_type: 'delivery',
          operational_status: 'accepted',
          payment_status: 'pending',
          source: '99food',
        },
      ],
    });
    const origRpc = dbNoRpc.rpc.bind(dbNoRpc);
    dbNoRpc.rpc = async (fn: string, args: any) => {
      if (fn === 'reconcile_external_marketplace_order_status' && !rpcEnabled) {
        dbNoRpc.rpcCalls.push({ fn, args });
        return {
          data: null,
          error: {
            code: 'PGRST202',
            message: 'Could not find the function public.reconcile_external_marketplace_order_status in the schema cache',
          },
        };
      }
      return origRpc(fn, args);
    };
    dbNoRpc.tables.payment_records.push({
      id: 'pay-norpc-1',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      order_id: 'ord-norpc-1',
      status: 'pending',
    });
    dbNoRpc.tables.integration_external_orders.push({
      id: 'ext-norpc-1',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      connection_id: CONN_ID,
      provider: '99food',
      external_order_id: 'ext-norpc-ord-1',
      order_id: 'ord-norpc-1',
      external_status: 'ORDER_CONFIRMED',
      raw_payload_sanitized: { deliveryOwnership: 'marketplace' },
      last_event_occurred_at: '2026-11-14T10:00:00.000Z',
    });

    const svcNoRpc = new IntegrationsService({ getAdminClient: () => dbNoRpc } as any, adapter);
    await assert.rejects(
      () =>
        svcNoRpc.processInboundEvent({
          connection: dbNoRpc.tables.integration_connections[0],
          sourceChannel: 'webhook',
          eventId: 'evt-norpc-1',
          eventType: 'ORDER_DELIVERED',
          externalOrderId: 'ext-norpc-ord-1',
          occurredAt: '2026-11-14T11:00:00.000Z',
          orderPayload: { eventId: 'evt-norpc-1', externalOrderId: 'ext-norpc-ord-1' },
        }),
      ServiceUnavailableException,
    );
    assert.equal(dbNoRpc.tables.orders[0].operational_status, 'accepted');
    assert.equal(dbNoRpc.tables.order_status_history.length, 0);
    assert.equal(dbNoRpc.tables.payment_records[0].status, 'pending');
    assert.equal(
      dbNoRpc.rpcCalls.filter((c) => c.fn === 'apply_order_inventory_consumption').length,
      0,
    );
    const failedEvent = dbNoRpc.tables.integration_events.find((e) => e.external_event_id === 'evt-norpc-1');
    assert.equal(failedEvent?.status, 'failed');

    // Agora ativa a RPC e reprocessa o evento 'failed' -> deve concluir limpo!
    rpcEnabled = true;
    const recoveredNoRpc: any = await svcNoRpc.reprocessEvent(TENANT_ID, STORE_ID, USER_ID, failedEvent.id);
    assert.equal(recoveredNoRpc.status, 'processed');
    assert.equal(dbNoRpc.tables.orders[0].operational_status, 'delivered');

    // C) Transações via RPC: idempotência, bloqueio terminal/regressão, cancelamento pós-pagamento sem estorno em dinheiro local, 130 sem inventar unknown, e backlog recovery
    const dbTx = createMvp102MockDb({
      useReconcileRpc: true,
      initialOrders: [
        {
          id: 'ord-tx-delivered',
          tenant_id: TENANT_ID,
          store_id: STORE_ID,
          order_number: 601,
          fulfillment_type: 'delivery',
          operational_status: 'accepted',
          payment_status: 'paid',
          external_payment_type: 'platform_online',
          external_payment_status: 'paid',
          source: '99food',
        },
        {
          id: 'ord-tx-cancel',
          tenant_id: TENANT_ID,
          store_id: STORE_ID,
          order_number: 602,
          fulfillment_type: 'delivery',
          operational_status: 'accepted',
          payment_status: 'paid',
          external_payment_type: 'platform_online',
          external_payment_status: 'paid',
          source: '99food',
        },
        {
          id: 'ord-tx-active',
          tenant_id: TENANT_ID,
          store_id: STORE_ID,
          order_number: 603,
          fulfillment_type: 'delivery',
          delivery_ownership: 'unknown',
          operational_status: 'accepted',
          payment_status: 'paid',
          source: '99food',
        },
      ],
    });
    dbTx.tables.payment_records.push({
      id: 'pay-tx-cancel',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      order_id: 'ord-tx-cancel',
      status: 'paid',
      method: 'pix',
    });
    dbTx.tables.integration_external_orders.push(
      {
        id: 'ext-tx-1',
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        connection_id: CONN_ID,
        provider: '99food',
        external_order_id: 'ext-tx-delivered',
        order_id: 'ord-tx-delivered',
        external_status: 'ORDER_CONFIRMED',
        raw_payload_sanitized: { deliveryOwnership: 'marketplace' },
        last_event_occurred_at: '2026-11-14T10:00:00.000Z',
      },
      {
        id: 'ext-tx-2',
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        connection_id: CONN_ID,
        provider: '99food',
        external_order_id: 'ext-tx-cancel',
        order_id: 'ord-tx-cancel',
        external_status: 'ORDER_CONFIRMED',
        raw_payload_sanitized: { deliveryOwnership: 'marketplace' },
        last_event_occurred_at: '2026-11-14T10:00:00.000Z',
      },
      {
        id: 'ext-tx-3',
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        connection_id: CONN_ID,
        provider: '99food',
        external_order_id: 'ext-tx-active',
        order_id: 'ord-tx-active',
        external_status: 'ORDER_CONFIRMED',
        raw_payload_sanitized: { deliveryOwnership: 'unknown' },
        last_event_occurred_at: '2026-11-14T10:00:00.000Z',
      },
    );

    const svcTx = new IntegrationsService({ getAdminClient: () => dbTx } as any, adapter);

    // 1. accepted -> delivered via RPC
    const deliveredRes: any = await svcTx.processInboundEvent({
      connection: dbTx.tables.integration_connections[0],
      sourceChannel: 'webhook',
      eventId: 'evt-tx-del-1',
      eventType: 'ORDER_DELIVERED',
      externalOrderId: 'ext-tx-delivered',
      occurredAt: '2026-11-14T11:00:00.000Z',
      deliveryStatusCode: '160',
    });
    assert.equal(deliveredRes.status, 'processed');
    assert.equal(dbTx.tables.orders[0].operational_status, 'delivered');
    assert.equal(dbTx.tables.order_status_history.filter((h) => h.order_id === 'ord-tx-delivered').length, 1);

    // 2. Replay mesmo status (idempotente) NÃO duplica histórico
    const replaySameStatus: any = await svcTx.processInboundEvent({
      connection: dbTx.tables.integration_connections[0],
      sourceChannel: 'webhook',
      eventId: 'evt-tx-del-2',
      eventType: 'ORDER_DELIVERED',
      externalOrderId: 'ext-tx-delivered',
      occurredAt: '2026-11-14T11:01:00.000Z',
    });
    assert.equal(replaySameStatus.status, 'processed');
    assert.equal(replaySameStatus.idempotentHit, true);
    assert.equal(dbTx.tables.order_status_history.filter((h) => h.order_id === 'ord-tx-delivered').length, 1);

    // 3. Bloqueio terminal (delivered -> canceled) e regressão (delivered -> accepted)
    const terminalBlocked: any = await svcTx.processInboundEvent({
      connection: dbTx.tables.integration_connections[0],
      sourceChannel: 'webhook',
      eventId: 'evt-tx-term-cancel',
      eventType: 'ORDER_CANCELLED',
      externalOrderId: 'ext-tx-delivered',
      occurredAt: '2026-11-14T11:05:00.000Z',
    });
    assert.equal(terminalBlocked.status, 'out_of_order_ignored');
    assert.equal(dbTx.tables.orders[0].operational_status, 'delivered');

    const regressionBlocked: any = await svcTx.processInboundEvent({
      connection: dbTx.tables.integration_connections[0],
      sourceChannel: 'webhook',
      eventId: 'evt-tx-regress',
      eventType: 'ORDER_CONFIRMED',
      externalOrderId: 'ext-tx-delivered',
      occurredAt: '2026-11-14T11:06:00.000Z',
    });
    assert.equal(regressionBlocked.status, 'out_of_order_ignored');
    assert.equal(dbTx.tables.orders[0].operational_status, 'delivered');

    // 4. Cancelamento externo delegado totalmente à RPC transacional (sem gerar payment_events sintéticos fora da RPC)
    const cancelRes: any = await svcTx.processInboundEvent({
      connection: dbTx.tables.integration_connections[0],
      sourceChannel: 'webhook',
      eventId: 'evt-tx-cancel-1',
      eventType: 'ORDER_CANCELLED',
      externalOrderId: 'ext-tx-cancel',
      occurredAt: '2026-11-14T11:10:00.000Z',
    });
    assert.equal(cancelRes.status, 'processed');
    assert.equal(dbTx.tables.orders[1].operational_status, 'canceled');
    assert.equal(dbTx.tables.payment_events.length, 0);

    // Reabrir cancelado bloqueado
    const reopenBlocked: any = await svcTx.processInboundEvent({
      connection: dbTx.tables.integration_connections[0],
      sourceChannel: 'webhook',
      eventId: 'evt-tx-reopen',
      eventType: 'ORDER_DELIVERED',
      externalOrderId: 'ext-tx-cancel',
      occurredAt: '2026-11-14T11:12:00.000Z',
    });
    assert.equal(reopenBlocked.status, 'out_of_order_ignored');
    assert.equal(dbTx.tables.orders[1].operational_status, 'canceled');

    // 5. DeliveryStatus === '130' em pedido com deliveryOwnership 'unknown' preserva '130', mas NÃO promove 'unknown' para 'marketplace'
    const courier130Res: any = await svcTx.processInboundEvent({
      connection: dbTx.tables.integration_connections[0],
      sourceChannel: 'webhook',
      eventId: 'evt-tx-courier-130',
      eventType: 'STORE_AVAILABILITY_CHECK',
      externalOrderId: 'ext-tx-active',
      nativeType: 'orderStatusChange',
      deliveryStatusCode: '130',
      courierArrivedAtStore: false,
      deliveryOwnership: 'unknown',
      occurredAt: '2026-11-14T11:15:00.000Z',
    });
    assert.equal(courier130Res.status, 'processed');
    const activeExtAfter130 = dbTx.tables.integration_external_orders.find(
      (o) => o.external_order_id === 'ext-tx-active',
    );
    assert.equal(activeExtAfter130?.raw_payload_sanitized?.logistics?.deliveryStatus, '130');
    assert.equal(activeExtAfter130?.raw_payload_sanitized?.deliveryOwnership, 'unknown');
    assert.equal(
      dbTx.tables.orders.find((o) => o.id === 'ord-tx-active')?.delivery_ownership,
      'unknown',
    );

    // 6. Recuperação de backlog out_of_order_ignored por 'Transição externa ignorada' vs regressão legítima
    dbTx.tables.integration_events.push(
      {
        id: 'ev-recover-jump',
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        connection_id: CONN_ID,
        provider: '99food',
        external_event_id: 'ext-ev-jump-1',
        event_type: 'ORDER_DELIVERED',
        direction: 'inbound',
        external_order_id: 'ext-tx-active',
        status: 'out_of_order_ignored',
        error_message: 'Transição externa ignorada (accepted -> delivered): invalid_order_transition',
        payload_sanitized: {
          order_id: 'ext-tx-active',
          type: 'orderStatusChange',
          data: { order_id: 'ext-tx-active', order_status: 160 },
        },
        occurred_at: '2026-11-14T11:20:00.000Z',
      },
      {
        id: 'ev-ignore-regression',
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        connection_id: CONN_ID,
        provider: '99food',
        external_event_id: 'ext-ev-reg-1',
        event_type: 'ORDER_CONFIRMED',
        direction: 'inbound',
        external_order_id: 'ext-tx-delivered',
        status: 'out_of_order_ignored',
        error_message: 'Transição externa ignorada (delivered -> accepted): regression_blocked',
        payload_sanitized: {
          order_id: 'ext-tx-delivered',
          type: 'orderStatusChange',
          data: { order_id: 'ext-tx-delivered', order_status: 120 },
        },
        occurred_at: '2026-11-14T10:30:00.000Z',
      },
    );

    const recoverRes: any = await svcTx.reprocessEvent(TENANT_ID, STORE_ID, USER_ID, 'ev-recover-jump');
    assert.equal(recoverRes.status, 'processed');
    assert.equal(dbTx.tables.orders.find((o) => o.id === 'ord-tx-active')?.operational_status, 'delivered');

    const ignoreRegRes: any = await svcTx.reprocessEvent(TENANT_ID, STORE_ID, USER_ID, 'ev-ignore-regression');
    assert.equal(ignoreRegRes.status, 'out_of_order_ignored');
    assert.equal(dbTx.tables.orders[0].operational_status, 'delivered');
  } finally {
    restoreEnv();
  }
});

test('MVP-10.2: DeliveriesService isola logística Flex por pedido (marketplace, merchant e unknown)', async () => {
  const driverId = '99999999-9999-4999-8999-999999999999';
  const platformOrderId = '77777777-0000-4000-8000-000000000001';
  const merchantOrderId = '77777777-0000-4000-8000-000000000002';
  const unknownOrderId = '77777777-0000-4000-8000-000000000003';
  const db = createMvp102MockDb({
    initialOrders: [
      {
        id: platformOrderId,
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        order_number: 701,
        customer_name: 'Cliente Plataforma',
        customer_phone: '11999990001',
        fulfillment_type: 'delivery',
        source: '99food',
        delivery_ownership: 'marketplace',
        delivery_ownership_source: 'provider_payload',
        delivery_zone_name: 'Entrega 99Food',
        delivery_address: { street: 'Rua X' },
        delivery_fee_cents: 500,
        total_cents: 4500,
        payment_method: 'pix',
        payment_status: 'paid',
        operational_status: 'ready',
        assigned_driver_id: null,
        assigned_at: null,
        assignment_version: 0,
        notes: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: merchantOrderId,
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        order_number: 702,
        customer_name: 'Cliente Própria',
        customer_phone: '11999990002',
        fulfillment_type: 'delivery',
        source: '99food',
        delivery_ownership: 'merchant',
        delivery_ownership_source: 'provider_payload',
        delivery_zone_name: 'Entrega própria 99Food',
        delivery_address: { street: 'Rua Y' },
        delivery_fee_cents: 600,
        total_cents: 5000,
        payment_method: 'card',
        payment_status: 'paid',
        operational_status: 'ready',
        assigned_driver_id: null,
        assigned_at: null,
        assignment_version: 0,
        notes: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: unknownOrderId,
        tenant_id: TENANT_ID,
        store_id: STORE_ID,
        order_number: 703,
        customer_name: 'Cliente Logística Desconhecida',
        customer_phone: null,
        fulfillment_type: 'delivery',
        source: '99food',
        delivery_ownership: 'unknown',
        delivery_ownership_source: 'provider_payload',
        delivery_zone_name: 'Entrega 99Food',
        delivery_address: { street: 'Rua Z' },
        delivery_fee_cents: 0,
        total_cents: 3200,
        payment_method: 'pix',
        payment_status: 'paid',
        operational_status: 'ready',
        assigned_driver_id: null,
        assigned_at: null,
        assignment_version: 0,
        notes: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
  });
  db.tables.profiles.push({ id: driverId, email: 'driver@loja.local', full_name: 'Entregador Loja' });
  db.tables.tenant_memberships.push({
    tenant_id: TENANT_ID,
    user_id: driverId,
    status: 'active',
    roles: { code: 'driver' },
  });
  db.tables.store_memberships.push({
    store_id: STORE_ID,
    user_id: driverId,
    status: 'active',
  });

  const integrationsSpy = {
    enqueueOutboundOrderStatusSync: async () => { },
  };
  const deliveriesService = new DeliveriesService({ getAdminClient: () => db } as any, integrationsSpy as any);

  const overview = await deliveriesService.getOverview(TENANT_ID, STORE_ID, USER_ID, 'owner');
  assert.equal(overview.awaitingAssignment.some((o) => o.id === platformOrderId), false);
  assert.equal(overview.awaitingAssignment.some((o) => o.id === unknownOrderId), false);
  assert.equal(overview.awaitingAssignment.some((o) => o.id === merchantOrderId), true);
  assert.equal(overview.unknownOwnershipDeliveries?.some((o) => o.id === unknownOrderId) ?? false, true);

  await assert.rejects(
    () =>
      deliveriesService.assignDriver(TENANT_ID, STORE_ID, platformOrderId, USER_ID, {
        driverId,
        expectedAssignmentVersion: 0,
      }),
    BadRequestException,
  );
  await assert.rejects(
    () =>
      deliveriesService.assignDriver(TENANT_ID, STORE_ID, unknownOrderId, USER_ID, {
        driverId,
        expectedAssignmentVersion: 0,
      }),
    BadRequestException,
  );

  const assignedMerchant = await deliveriesService.assignDriver(TENANT_ID, STORE_ID, merchantOrderId, USER_ID, {
    driverId,
    expectedAssignmentVersion: 0,
  });
  assert.equal(assignedMerchant.orderId, merchantOrderId);
  assert.equal(assignedMerchant.driverId, driverId);
  assert.equal(assignedMerchant.assignmentVersion, 1);
});

test('MVP-10.2 Hardening: financeira 99Food (Pedido #3/#4, COD delivery_type=1, pay_channel desconhecido e privacidade)', () => {
  const adapter = new Nine9FoodAdapter();

  // Pedido #3: service_price (105) != comissão (null); delivery_type=1 -> marketplace; endereço privado preservado
  const order3 = adapter.normalize99FoodOrderPayload({
    order_id: '9003',
    delivery_type: 1,
    pay_channel: 212,
    price: {
      order_price: 3500,
      delivery_price: 500,
      real_pay_price: 4000,
      real_price: 3200,
      others_fees: { service_price: 105 },
    },
    receive_address: {
      name: 'Pedido 3',
      privacy_protection: 1,
    },
    order_items: [{ app_item_id: 'SKU-1', name: 'Burger', amount: 1, sku_price: 3500, total_price: 3500 }],
  });
  assert.equal(order3.serviceFeeCents, 105);
  assert.equal(order3.platformCommissionCents, null);
  assert.equal(order3.platformFeeCents, null);
  assert.equal(order3.expectedPayoutCents, 3200);
  assert.equal(order3.confirmedPayoutCents, null);
  assert.equal(order3.externalPaymentStatus, 'paid');
  assert.equal(order3.collectionResponsibility, 'marketplace');
  assert.equal(order3.deliveryOwnership, 'marketplace');
  assert.equal(order3.deliveryAddressStructured?.privacyProtected, true);
  assert.ok(order3.financialSnapshot);

  // Pedido #4: cupom 100% subsidiado pela plataforma (customerPaid = 0, subtotal = 3599, real_price = 3100)
  const order4 = adapter.normalize99FoodOrderPayload({
    order_id: '9004',
    delivery_type: 1,
    pay_channel: 212,
    promotions: [],
    price: {
      order_price: 3599,
      delivery_price: 0,
      real_pay_price: 0,
      real_price: 3100,
      others_fees: { coupon_discount: 3599, service_price: 0 },
    },
    order_items: [{ app_item_id: 'SKU-1', name: 'Combo', amount: 1, sku_price: 3599, total_price: 3599 }],
  });
  assert.equal(order4.subtotalCents, 3599);
  assert.equal(order4.discountCents, 3599);
  assert.equal(order4.platformFundedDiscountCents, 3599);
  assert.equal(order4.merchantFundedDiscountCents, 0);
  assert.equal(order4.customerPaidCents, 0);
  assert.equal(order4.totalCents, 0);
  assert.equal(order4.expectedPayoutCents, 3100);

  // Sem promotions no payload -> não presume rateio de subsídio (fica null)
  const order4NoPromo = adapter.normalize99FoodOrderPayload({
    order_id: '9004b',
    delivery_type: 1,
    pay_channel: 212,
    price: {
      order_price: 3599,
      delivery_price: 0,
      real_pay_price: 0,
      others_fees: { coupon_discount: 3599, service_price: 0 },
    },
    order_items: [{ app_item_id: 'SKU-1', name: 'Combo', amount: 1, sku_price: 3599, total_price: 3599 }],
  });
  assert.equal(order4NoPromo.platformFundedDiscountCents, null);
  assert.equal(order4NoPromo.merchantFundedDiscountCents, null);

  // COD delivery_type=1 (pay_channel 153 / pay_type 2) usa shop_paid_money para amountToCollectCents (!== totalCents)
  const codPlatform = adapter.normalize99FoodOrderPayload({
    order_id: '9005',
    delivery_type: 1,
    pay_channel: 153,
    pay_type: 2,
    price: {
      order_price: 4000,
      delivery_price: 800,
      real_pay_price: 4800,
      shop_paid_money: 3900,
      customer_need_paying_money: 4800,
    },
    order_items: [{ app_item_id: 'SKU-1', name: 'Combo', amount: 1, sku_price: 4000, total_price: 4000 }],
  });
  assert.equal(codPlatform.paymentType, 'store_cash');
  assert.equal(codPlatform.collectionResponsibility, 'merchant');
  assert.equal(codPlatform.amountToCollectCents, 3900);
  assert.equal(codPlatform.externalPaymentStatus, 'pending');

  // pay_channel desconhecido -> externalPaymentStatus = 'unknown', externalPaymentType = 'unknown'
  const unknownPay = adapter.normalize99FoodOrderPayload({
    order_id: '9006',
    delivery_type: 2,
    pay_channel: 999999,
    price: { order_price: 2500, delivery_price: 0, real_pay_price: 2500 },
    order_items: [{ app_item_id: 'SKU-1', name: 'Combo', amount: 1, sku_price: 2500, total_price: 2500 }],
  });
  assert.equal(unknownPay.paymentType, 'unknown');
  assert.equal(unknownPay.externalPaymentStatus, 'unknown');
  assert.equal(unknownPay.collectionResponsibility, 'unknown');
});

test('MVP-10.2 Hardening: polling NÃO envia ACK quando processInboundEvent falha tecnicamente', async () => {
  const restoreEnv = withEnv({
    INTEGRATIONS_ENCRYPTION_KEY: TEST_ENC_KEY,
    NINE9FOOD_OPEN_DELIVERY_ENABLED: 'true',
    NINE9FOOD_SANDBOX_CLIENT_ID: 'cid-poll',
    NINE9FOOD_SANDBOX_CLIENT_SECRET: 'csec-poll',
    NINE9FOOD_SANDBOX_BASE_URL: 'https://sandbox.openapi.99food.com',
  });
  try {
    const adapter = new Nine9FoodAdapter();
    const db = createMvp102MockDb({ useReconcileRpc: false });
    db.tables.orders.push({
      id: 'ord-poll-fail',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      order_number: 801,
      fulfillment_type: 'delivery',
      operational_status: 'accepted',
      payment_status: 'paid',
      source: '99food',
    });
    db.tables.integration_external_orders.push({
      id: 'ext-poll-fail',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      connection_id: CONN_ID,
      provider: '99food',
      external_order_id: '99887766',
      order_id: 'ord-poll-fail',
      external_status: 'ORDER_CONFIRMED',
      raw_payload_sanitized: {},
      last_event_occurred_at: '2026-11-14T10:00:00.000Z',
    });
    db.tables.integration_connections[0].mode = 'live_api';
    db.tables.integration_connections[0].environment = 'sandbox';
    db.tables.integration_connections[0].external_store_id = 'shop-99';
    db.tables.integration_connections[0].oauth_access_token_enc = encryptIntegrationSecret(
      'tok-valid',
      {
        tenantId: TENANT_ID,
        storeId: STORE_ID,
        provider: '99food',
        field: 'oauth_access_token_enc',
      },
    );

    const ackedUrls: string[] = [];
    const svc = new IntegrationsService({ getAdminClient: () => db } as any, adapter);
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL) => {
      const u = String(input);
      if (u.includes('/v4/opendelivery/v1/events:polling')) {
        return new Response(
          JSON.stringify([
            {
              id: 'poll-evt-fail-1',
              eventType: 'CON',
              orderId: '99887766',
              createdAt: '2026-11-14T11:30:00.000Z',
              fullCode: 'DELIVERED',
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (u.includes('/acknowledgment')) {
        ackedUrls.push(u);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      throw new Error(`Unexpected URL ${u}`);
    }) as typeof fetch;

    try {
      // força ORDER_DELIVERED no polling
      const parsedOrig = adapter.parseWebhookOrPollingPayload.bind(adapter);
      adapter.parseWebhookOrPollingPayload = (payload: any) => ({
        kind: 'order_event',
        format: 'opendelivery',
        rawPayload: payload,
        eventId: 'poll-evt-fail-1',
        eventType: 'ORDER_DELIVERED',
        externalOrderId: '99887766',
        occurredAt: '2026-11-14T11:30:00.000Z',
      });
      await assert.rejects(
        () => svc.triggerPolling(TENANT_ID, STORE_ID, USER_ID, {}),
        ServiceUnavailableException,
      );
      adapter.parseWebhookOrPollingPayload = parsedOrig;
      assert.equal(ackedUrls.length, 0);
      assert.equal(db.tables.integration_events[0]?.status, 'failed');
      assert.equal(db.tables.orders[0].operational_status, 'accepted');
    } finally {
      globalThis.fetch = prevFetch;
    }
  } finally {
    restoreEnv();
  }
});

test('Gate Final MVP-10.2: cancelamento 99Food não infere estorno sem comprovação oficial e permite confirmação oficial posterior', async () => {
  const adapter = new Nine9FoodAdapter();

    // 1. Webhook nativo `orderCancel` e OpenDelivery `CANCELLED` sem prova oficial -> refundConfirmed = false
    const nativeCancel = adapter.parseWebhookOrPollingPayload({
      app_id: 'app-99',
      app_shop_id: 'conn-1',
      type: 'orderCancel',
      timestamp: '1763120000',
      data: {
        order_id: 7001,
        cancel_reason: 'Cliente solicitou cancelamento',
        order: { order_id: 7001, shop: { shop_id: 'shop-99' }, status: 170 },
      },
    });
    assert.ok(nativeCancel);
    assert.equal(nativeCancel.eventType, 'ORDER_CANCELLED');
    assert.equal(Boolean(nativeCancel.refundConfirmed), false);

    const odCancel = adapter.parseWebhookOrPollingPayload({
      eventId: 'od-cancel-7001',
      eventType: 'CANCELLED',
      orderId: '7001',
      merchantId: 'shop-99',
      createdAt: '2026-11-14T12:00:00.000Z',
    });
    assert.ok(odCancel);
    assert.equal(odCancel.eventType, 'ORDER_CANCELLED');
    assert.equal(Boolean(odCancel.refundConfirmed), false);

    // 2. Payload oficial com indicador explícito de estorno confirmado -> refundConfirmed = true
    const officialRefund = adapter.parseWebhookOrPollingPayload({
      app_id: 'app-99',
      app_shop_id: 'conn-1',
      type: 'orderCancel',
      timestamp: '1763120100',
      data: {
        order_id: 7001,
        refund_status: 'refunded',
        order: { order_id: 7001, shop: { shop_id: 'shop-99' }, status: 170 },
      },
    });
    assert.ok(officialRefund);
    assert.equal(officialRefund.refundConfirmed, true);

    // 3. Fluxo completo no service:
    //    (a) ORDER_CANCELLED sem prova envia p_refund_confirmed=false;
    //    (b) Duplicata de cancelamento em pedido já canceled com p_refund_confirmed=false fica idempotente (no-op);
    //    (c) Confirmação oficial posterior para pedido pago online em refund_pending reconcilia p_refund_confirmed=true.
    const db = createMvp102MockDb();
    db.tables.orders.push({
      id: 'ord-refund-gate-1',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      order_number: 901,
      fulfillment_type: 'delivery',
      operational_status: 'accepted',
      payment_status: 'paid',
      external_payment_type: 'platform_online',
      external_payment_status: 'paid',
      collection_responsibility: 'marketplace',
      financial_reconciliation_status: 'pending_settlement',
      source: '99food',
      total_cents: 4500,
    });
    db.tables.integration_external_orders.push({
      id: 'ext-refund-gate-1',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      connection_id: CONN_ID,
      provider: '99food',
      external_order_id: '7001',
      order_id: 'ord-refund-gate-1',
      external_status: 'ORDER_CONFIRMED',
      raw_payload_sanitized: {},
      last_event_occurred_at: '2026-11-14T11:50:00.000Z',
    });

    const rpcOrig = db.rpc.bind(db);
    (db as any).rpc = async (fn: string, args: any) => {
      if (fn === 'reconcile_external_marketplace_order_status') {
        db.rpcCalls.push({ fn, args });
        const order = db.tables.orders.find((o: any) => o.id === args.p_order_id);
        if (order.operational_status === 'canceled' && args.p_refund_confirmed) {
          order.payment_status = 'refunded';
          order.external_payment_status = 'refunded';
          order.financial_reconciliation_status = 'refunded';
          return { data: { id: order.id, operationalStatus: 'canceled', noOp: false }, error: null };
        }
        order.operational_status = args.p_next_status;
        order.payment_status = 'canceled';
        order.external_payment_status = 'refund_pending';
        order.financial_reconciliation_status = 'refund_pending';
        return { data: { id: order.id, operationalStatus: 'canceled', noOp: false }, error: null };
      }
      return rpcOrig(fn, args);
    };

    const svc = new IntegrationsService({ getAdminClient: () => db } as any, adapter);
    const r1 = await svc.processInboundEvent({
      connection: db.tables.integration_connections[0],
      sourceChannel: 'webhook',
      eventId: 'evt-gate-cancel-1',
      eventType: 'ORDER_CANCELLED',
      occurredAt: '2026-11-14T12:00:00.000Z',
      externalOrderId: '7001',
      refundConfirmed: false,
    });
    assert.equal(r1.status, 'processed');
    const c1 = db.rpcCalls.find((c) => c.args?.p_external_event_id === 'evt-gate-cancel-1');
    assert.equal(c1?.args.p_refund_confirmed, false);
    assert.equal(db.tables.orders[0].external_payment_status, 'refund_pending');
    assert.equal(db.tables.orders[0].financial_reconciliation_status, 'refund_pending');

    // Repetição sem prova oficial: não chama RPC novamente, retorna idempotente
    const callsBeforeDup = db.rpcCalls.length;
    const r2 = await svc.processInboundEvent({
      connection: db.tables.integration_connections[0],
      sourceChannel: 'webhook',
      eventId: 'evt-gate-cancel-dup',
      eventType: 'ORDER_CANCELLED',
      occurredAt: '2026-11-14T12:01:00.000Z',
      externalOrderId: '7001',
      refundConfirmed: false,
    });
    assert.equal(r2.status, 'processed');
    assert.equal(r2.idempotentHit, true);
    assert.equal(db.rpcCalls.length, callsBeforeDup);

    // Chegada oficial posterior comprovando o estorno do pagamento online
    const r3 = await svc.processInboundEvent({
      connection: db.tables.integration_connections[0],
      sourceChannel: 'webhook',
      eventId: 'evt-gate-refund-ok',
      eventType: 'ORDER_CANCELLED',
      occurredAt: '2026-11-14T12:05:00.000Z',
      externalOrderId: '7001',
      refundConfirmed: true,
    });
    assert.equal(r3.status, 'processed');
    assert.equal(r3.idempotentHit, false);
    const c3 = db.rpcCalls.find((c) => c.args?.p_external_event_id === 'evt-gate-refund-ok');
    assert.equal(c3?.args.p_refund_confirmed, true);
    assert.equal(db.tables.orders[0].payment_status, 'refunded');
    assert.equal(db.tables.orders[0].external_payment_status, 'refunded');
    assert.equal(db.tables.orders[0].financial_reconciliation_status, 'refunded');
});

test('MVP-10.4 Fase 2A: extração financeira oficial 99Food (#349004 sanitizado, ausentes/zero/inválidos, promoções, real_price e bloqueio de liquidação sintética)', async () => {
  const adapter = new Nine9FoodAdapter();

  // 1. Fixture sanitizada fiel à estrutura real de GET /v1/order/order/detail (#349004)
  const order349004 = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168157',
    order_index: 349004,
    status: 600,
    delivery_type: 1,
    pay_type: 1,
    pay_channel: 212,
    logistics_cost: 949,
    price: {
      order_price: 6199,
      others_fees: {
        meal_top_up_price: 0,
        service_price: 151,
      },
      refund_price: 0,
      store_charged_delivery_price: 1799,
      in_sale_refund_to_c_fee: 0,
      commission_price: 387,
      items_discount: 3460,
      delivery_discount: 1799,
    },
    promotions: [
      { promo_type: 2, promo_discount: 1860, shop_subside_price: 1860 },
      { promo_type: 11, promo_discount: 1600, shop_subside_price: 0 },
      { promo_type: 3, promo_discount: 1000, shop_subside_price: 500 },
      { promo_type: 12, promo_discount: 799, shop_subside_price: 0 },
    ],
    order_items: [
      {
        name: 'Açaí Ninho Trufado 770ml',
        amount: 1,
        sku_price: 6199,
        total_price: 6199,
        real_price: 4339,
        promotion_detail: { promo_type: 2, promo_discount: 1860, shop_subside_price: 1860 },
        promo_list: [{ promo_type: 2, promo_discount: 1860, shop_subside_price: 1860 }],
      },
    ],
    receive_address: {
      name: '[REDACTED]',
      phone: '[REDACTED]',
    },
  });

  // Valores oficiais extraídos com precisão em centavos inteiros
  assert.equal(order349004.subtotalCents, 6199);
  assert.equal(order349004.platformCommissionCents, 387);
  assert.equal(order349004.logisticsCostCents, 949);
  assert.equal(order349004.storeChargedDeliveryPriceCents, 1799);
  assert.equal(order349004.deliveryFeeCents, 0); // store_charged_delivery_price não sobrescreve delivery_fee_cents
  assert.equal(order349004.serviceFeeCents, 151);
  assert.equal(order349004.discountCents, 5259);
  assert.equal(order349004.merchantItemDiscountCents, 1860);
  assert.equal(order349004.platformItemDiscountCents, 1600);
  assert.equal(order349004.merchantDeliverySubsidyCents, 500);
  assert.equal(order349004.platformDeliverySubsidyCents, 1299);
  assert.equal(order349004.merchantFundedDiscountCents, 2360);
  assert.equal(order349004.platformFundedDiscountCents, 2899);

  // Sem duplicação entre promoções e totais
  assert.equal(
    (order349004.merchantItemDiscountCents ?? 0) + (order349004.platformItemDiscountCents ?? 0),
    3460,
  );
  assert.equal(
    (order349004.merchantDeliverySubsidyCents ?? 0) +
      (order349004.platformDeliverySubsidyCents ?? 0),
    1799,
  );

  // Total comercial preservado (reconstruído), mas pagamento comprovado pelo cliente = null quando real_pay_price ausente
  assert.equal(order349004.totalCents, 940);
  assert.equal(order349004.reconstructedCustomerPayableCents, 940);
  assert.equal(order349004.customerPaidCents, null);

  // Nunca fabrica taxa de processamento (R$ 1,39), nem usa order_items[].real_price como repasse, nem liquidação
  assert.equal(order349004.paymentProcessingFeeCents, null);
  assert.equal(order349004.expectedPayoutCents, null);
  assert.equal(order349004.demonstratedPayoutCents, null);
  assert.equal(order349004.confirmedPayoutCents, null);

  // Conferência matemática do subtotal parcial R$ 25,03 (explicitamente NÃO oficial)
  assert.equal(order349004.partialNetBeforeProcessingFeeCents, 2503);
  const bd = order349004.financialBreakdown!;
  assert.equal(bd.provider, '99food');
  assert.equal(bd.isOfficialPayoutConfirmed, false);
  assert.equal(bd.isPartialSubtotalOfficialPayout, false);
  assert.equal(bd.components.platform_commission.source, 'official_order_api');
  assert.equal(bd.components.platform_commission.nativeField, 'price.commission_price');
  assert.equal(bd.components.platform_commission.presence, 'present_valid');
  assert.equal(bd.components.logistics_cost.source, 'official_order_api');
  assert.equal(bd.components.logistics_cost.nativeField, 'data.logistics_cost');
  assert.equal(bd.components.customer_paid_official.valueCents, null);
  assert.equal(bd.components.customer_paid_official.presence, 'missing');
  assert.equal(bd.components.reconstructed_customer_payable.source, 'internally_calculated');
  assert.equal(bd.components.reconstructed_customer_payable.valueCents, 940);
  assert.equal(bd.components.partial_net_before_processing_fee.source, 'internally_calculated');
  assert.equal(bd.components.partial_net_before_processing_fee.valueCents, 2503);
  assert.equal(bd.components.payment_processing_fee.valueCents, null);
  assert.equal(bd.components.demonstrated_payout.valueCents, null);
  assert.equal(bd.components.confirmed_payout.valueCents, null);
  assert.equal(bd.itemFinancials[0]?.itemRealPriceCents, 4339);
  assert.ok(bd.missingOfficialComponents.includes('payment_processing_fee'));
  assert.ok(bd.missingOfficialComponents.includes('customer_paid_official'));
  assert.equal(JSON.stringify(order349004.financialSnapshot).includes('[REDACTED]'), false);

  // 2. commission_price ausente -> null (nunca estima 8.9% ou 12%) e subtotal parcial = null
  const missingCommission = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168158',
    delivery_type: 1,
    pay_channel: 212,
    logistics_cost: 949,
    promotions: [{ promo_type: 2, promo_discount: 500, shop_subside_price: 500 }],
    price: { order_price: 5000, items_discount: 500, delivery_discount: 0 },
    order_items: [{ name: 'Item', amount: 1, sku_price: 5000, total_price: 5000 }],
  });
  assert.equal(missingCommission.platformCommissionCents, null);
  assert.equal(missingCommission.financialBreakdown?.components.platform_commission.presence, 'missing');
  assert.equal(missingCommission.partialNetBeforeProcessingFeeCents, null);

  // 3. logistics_cost ausente -> null e subtotal parcial = null
  const missingLogistics = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168159',
    delivery_type: 1,
    pay_channel: 212,
    promotions: [],
    price: { order_price: 5000, commission_price: 400, items_discount: 0, delivery_discount: 0 },
    order_items: [{ name: 'Item', amount: 1, sku_price: 5000, total_price: 5000 }],
  });
  assert.equal(missingLogistics.logisticsCostCents, null);
  assert.equal(missingLogistics.financialBreakdown?.components.logistics_cost.presence, 'missing');
  assert.equal(missingLogistics.partialNetBeforeProcessingFeeCents, null);

  // 4. Campo explicitamente igual a zero (preserva zero legítimo vs missing)
  const explicitZeros = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168160',
    delivery_type: 2,
    pay_channel: 212,
    logistics_cost: 0,
    promotions: [],
    price: {
      order_price: 3000,
      delivery_price: 0,
      commission_price: 0,
      items_discount: 0,
      delivery_discount: 0,
      others_fees: { service_price: 0 },
    },
    order_items: [{ name: 'Item', amount: 1, sku_price: 3000, total_price: 3000 }],
  });
  assert.equal(explicitZeros.platformCommissionCents, 0);
  assert.equal(explicitZeros.logisticsCostCents, 0);
  assert.equal(explicitZeros.serviceFeeCents, 0);
  assert.equal(explicitZeros.financialBreakdown?.components.platform_commission.presence, 'present_zero');
  assert.equal(explicitZeros.financialBreakdown?.components.platform_commission.source, 'official_order_api');
  assert.equal(explicitZeros.financialBreakdown?.components.logistics_cost.presence, 'present_zero');
  assert.equal(explicitZeros.partialNetBeforeProcessingFeeCents, 3000);

  // 5. Valores inválidos (negativos, decimais, strings não numéricas, objetos) -> invalid + null
  const invalidValues = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168161',
    delivery_type: 1,
    pay_channel: 212,
    logistics_cost: -100,
    promotions: [{ promo_type: 2, promo_discount: 500, shop_subside_price: -10 }],
    price: {
      order_price: 3000,
      commission_price: 'abc',
      store_charged_delivery_price: 12.5,
      real_pay_price: '',
      others_fees: { service_price: { invalid: true } },
    },
    order_items: [{ name: 'Item', amount: 1, sku_price: 3000, total_price: 3000 }],
  });
  assert.equal(invalidValues.platformCommissionCents, null);
  assert.equal(invalidValues.logisticsCostCents, null);
  assert.equal(invalidValues.storeChargedDeliveryPriceCents, null);
  assert.equal(invalidValues.serviceFeeCents, null);
  assert.equal(invalidValues.customerPaidCents, null);
  assert.equal(invalidValues.merchantFundedDiscountCents, null);
  assert.equal(invalidValues.financialBreakdown?.components.platform_commission.presence, 'invalid');
  assert.equal(invalidValues.financialBreakdown?.components.logistics_cost.presence, 'invalid');
  assert.equal(invalidValues.financialBreakdown?.components.store_charged_delivery_price.presence, 'invalid');
  assert.equal(invalidValues.financialBreakdown?.components.customer_paid_official.presence, 'invalid');

  // 6. Promoções com código desconhecido -> preserva promo_type original sem inferir semântica
  const unknownPromo = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168162',
    delivery_type: 1,
    pay_channel: 212,
    logistics_cost: 700,
    promotions: [{ promo_type: 99, promo_discount: 800, shop_subside_price: 300 }],
    price: { order_price: 4000, commission_price: 320, items_discount: 800, delivery_discount: 0 },
    order_items: [{ name: 'Item', amount: 1, sku_price: 4000, total_price: 4000 }],
  });
  assert.equal(unknownPromo.financialBreakdown?.hasUnknownPromotionSemantics, true);
  assert.equal(unknownPromo.financialBreakdown?.promotions[0]?.promoType, 99);
  assert.equal(unknownPromo.financialBreakdown?.promotions[0]?.scope, 'unknown');
  assert.equal(unknownPromo.financialBreakdown?.promotions[0]?.knownSemantics, false);
  assert.equal(unknownPromo.merchantItemDiscountCents, null);
  assert.equal(unknownPromo.platformItemDiscountCents, null);
  assert.equal(unknownPromo.merchantDeliverySubsidyCents, null);
  assert.equal(unknownPromo.platformDeliverySubsidyCents, null);
  assert.equal(unknownPromo.partialNetBeforeProcessingFeeCents, null);

  // 7. Descontos parcialmente financiados pela plataforma (loja + plataforma no item e no frete)
  const splitPromos = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168163',
    delivery_type: 1,
    pay_channel: 212,
    logistics_cost: 600,
    promotions: [
      { promo_type: 2, promo_discount: 1500, shop_subside_price: 900 },
      { promo_type: 3, promo_discount: 1000, shop_subside_price: 400 },
    ],
    price: {
      order_price: 5000,
      commission_price: 400,
      items_discount: 1500,
      delivery_discount: 1000,
      real_pay_price: 3500,
    },
    order_items: [{ name: 'Item', amount: 1, sku_price: 5000, total_price: 5000 }],
  });
  assert.equal(splitPromos.merchantItemDiscountCents, 900);
  assert.equal(splitPromos.platformItemDiscountCents, 600);
  assert.equal(splitPromos.merchantDeliverySubsidyCents, 400);
  assert.equal(splitPromos.platformDeliverySubsidyCents, 600);
  assert.equal(splitPromos.customerPaidCents, 3500);
  assert.equal(splitPromos.financialBreakdown?.components.customer_paid_official.source, 'official_order_api');

  // 8. Retirada na loja (delivery_type=3)
  const pickupOrder = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168164',
    delivery_type: 3,
    pay_channel: 212,
    logistics_cost: 0,
    promotions: [],
    price: { order_price: 2500, commission_price: 200, real_pay_price: 2500 },
    order_items: [{ name: 'Retirada', amount: 1, sku_price: 2500, total_price: 2500 }],
  });
  assert.equal(pickupOrder.fulfillmentType, 'pickup');
  assert.equal(pickupOrder.deliveryOwnership, undefined);
  assert.equal(pickupOrder.logisticsCostCents, 0);
  assert.equal(pickupOrder.partialNetBeforeProcessingFeeCents, 2300);

  // 9. Entrega feita pela loja (delivery_type=2) e store_charged_delivery_price neutro
  const merchantDelivery = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168165',
    delivery_type: 2,
    pay_channel: 212,
    logistics_cost: 0,
    promotions: [],
    price: {
      order_price: 4000,
      delivery_price: 600,
      store_charged_delivery_price: 800,
      commission_price: 350,
    },
    order_items: [{ name: 'Pizza', amount: 1, sku_price: 4000, total_price: 4000 }],
  });
  assert.equal(merchantDelivery.deliveryOwnership, 'merchant');
  assert.equal(merchantDelivery.deliveryFeeCents, 600);
  assert.equal(merchantDelivery.storeChargedDeliveryPriceCents, 800);
  assert.equal(merchantDelivery.totalCents, 4600);
  assert.equal(merchantDelivery.customerPaidCents, null);

  // 10. real_price em diferentes posições do payload
  const realPriceTopLevel = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168166',
    delivery_type: 1,
    pay_channel: 212,
    real_price: 9999, // topo não é lido como expectedPayoutCents nem repasse
    price: { order_price: 3000 },
    order_items: [{ name: 'Item', amount: 1, sku_price: 3000, total_price: 3000, real_price: 2500 }],
  });
  assert.equal(realPriceTopLevel.expectedPayoutCents, null);
  assert.equal(realPriceTopLevel.demonstratedPayoutCents, null);
  assert.equal(realPriceTopLevel.confirmedPayoutCents, null);
  assert.equal(realPriceTopLevel.financialBreakdown?.itemFinancials[0]?.itemRealPriceCents, 2500);

  const realPriceInPrice = adapter.normalize99FoodOrderPayload({
    order_id: '5764700831228168167',
    delivery_type: 1,
    pay_channel: 212,
    price: { order_price: 3000, real_price: 2400 },
    order_items: [{ name: 'Item', amount: 1, sku_price: 3000, total_price: 3000 }],
  });
  assert.equal(realPriceInPrice.expectedPayoutCents, 2400); // mantido apenas como estimativa legada
  assert.equal(realPriceInPrice.demonstratedPayoutCents, null); // nunca promovido a repasse oficial
  assert.equal(realPriceInPrice.confirmedPayoutCents, null);
  assert.equal(realPriceInPrice.financialBreakdown?.providerRealPriceCents, 2400);
  assert.equal(realPriceInPrice.financialBreakdown?.isOfficialPayoutConfirmed, false);

  // 11. Integração com importNewExternalOrder preserva proveniência no snapshot sem fabricar liquidação
  const rpcPayloads: any[] = [];
  const statementRecoveryCalls: any[] = [];
  const mockDb: any = {
    from(table: string) {
      if (table === 'integration_product_mappings' || table === 'catalog_products' || table === 'catalog_variants') {
        return {
          select() { return this; },
          eq() { return this; },
          in() { return this; },
          then(resolve: any) { resolve({ data: [], error: null }); },
        };
      }
      if (table === 'integration_events') {
        return {
          update() { return this; },
          eq() { return Promise.resolve({ error: null }); },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    rpc: async (_fn: string, args: any) => {
      if (_fn === 'recover_marketplace_statement_orders') {
        statementRecoveryCalls.push(args);
        return { data: { processed: 0, failed: 0, reviewRequired: 0 }, error: null };
      }
      rpcPayloads.push(args);
      return {
        data: {
          orderId: 'ord-349004-sim',
          orderNumber: 4,
          operationalStatus: 'pending',
          paymentStatus: 'paid',
          deliveryOwnership: 'marketplace',
          hasUnmappedItems: true,
          idempotentHit: false,
        },
        error: null,
      };
    },
  };
  const svc = new IntegrationsService({ getAdminClient: () => mockDb } as any, adapter);
  await (svc as any).importNewExternalOrder({
    connection: {
      id: CONN_ID,
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      auto_accept_orders: false,
    },
    eventRowId: 'ev-349004',
    externalEventId: 'food99:ev-349004',
    orderPayload: order349004,
  });
  assert.equal(rpcPayloads.length, 1);
  assert.equal(statementRecoveryCalls.length, 1);
  assert.deepEqual(statementRecoveryCalls[0], {
    p_limit: 25, p_tenant_id: TENANT_ID, p_store_id: STORE_ID,
    p_external_order_id: order349004.externalOrderId, p_provider: '99food',
  });
  assert.equal(rpcPayloads[0].p_payload.platformCommissionCents, 387);
  assert.equal(rpcPayloads[0].p_payload.logisticsCostCents, 949);
  assert.equal(rpcPayloads[0].p_payload.storeChargedDeliveryPriceCents, 1799);
  assert.equal(rpcPayloads[0].p_payload.merchantItemDiscountCents, 1860);
  assert.equal(rpcPayloads[0].p_payload.platformItemDiscountCents, 1600);
  assert.equal(rpcPayloads[0].p_payload.merchantDeliverySubsidyCents, 500);
  assert.equal(rpcPayloads[0].p_payload.platformDeliverySubsidyCents, 1299);
  assert.equal(rpcPayloads[0].p_payload.customerPaidCents, null);
  assert.equal(rpcPayloads[0].p_payload.expectedPayoutCents, null);
  assert.equal(rpcPayloads[0].p_payload.confirmedPayoutCents, null);
  assert.equal(
    rpcPayloads[0].p_payload.financialProvenance.platform_commission.source,
    'official_order_api',
  );
  assert.equal(
    rpcPayloads[0].p_payload.financialProvenance.confirmed_payout.source,
    'unknown',
  );
  assert.equal(
    rpcPayloads[0].p_payload.financialSnapshot.structuredBreakdown.logisticsCostCents,
    949,
  );
  assert.equal(
    rpcPayloads[0].p_payload.financialSnapshot.structuredBreakdown.partialNetBeforeProcessingFeeCents,
    2503,
  );

  // Fase 2B: reconcileExternalOrderFinancials envia payload sanitizado com proveniência para RPC dedicada
  let reconcileRpcArgs: any = null;
  const recDb: any = {
    rpc: async (fn: string, args: any) => {
      reconcileRpcArgs = { fn, args };
      return {
        data: {
          orderId: 'ord-349004-sim',
          externalOrderId: '5764700831228168157',
          provider: '99food',
          appliedCount: 8,
          skippedCount: 0,
        },
        error: null,
      };
    },
  };
  const recSvc = new IntegrationsService({ getAdminClient: () => recDb } as any, adapter);
  const recRes = await recSvc.reconcileExternalOrderFinancials({
    tenantId: TENANT_ID,
    storeId: STORE_ID,
    provider: '99food',
    externalOrderId: '5764700831228168157',
    breakdown: order349004.financialBreakdown!,
  });
  assert.equal(recRes.appliedCount, 8);
  assert.equal(reconcileRpcArgs.fn, 'reconcile_external_order_financials');
  assert.equal(reconcileRpcArgs.args.p_payload.platformCommissionCents, 387);
  assert.equal(reconcileRpcArgs.args.p_payload.logisticsCostCents, 949);
  assert.equal(reconcileRpcArgs.args.p_payload.confirmedPayoutCents, undefined);
  assert.equal(reconcileRpcArgs.args.p_payload.demonstratedPayoutCents, undefined);

  // Fase 2B Hardening: propagação controlada de erro para fatura/lote/provider divergentes ou não comprovados
  const mismatchDb: any = {
    rpc: async () => ({
      data: null,
      error: { message: 'statement_not_found_or_provider_mismatch' },
    }),
  };
  const mismatchSvc = new IntegrationsService({ getAdminClient: () => mismatchDb } as any, adapter);
  await assert.rejects(
    () =>
      mismatchSvc.reconcileExternalOrderFinancials({
        tenantId: TENANT_ID,
        storeId: STORE_ID,
        provider: '99food',
        externalOrderId: '5764700831228168157',
        payloadOverride: {
          source: 'official_statement_import',
          statementId: '99999999-9999-4999-8999-999999999999',
          confirmedPayoutCents: 2364,
        },
      }),
    /Falha transacional ao conciliar financeiro externo/,
  );
});

test('MVP-10 Worker: multi-instance CAS claim prevents duplicate job execution, recovers stale processing jobs, and keeps polling disabled by default', async () => {
  const restoreEnv = withEnv({
    INTEGRATIONS_ENCRYPTION_KEY: TEST_ENC_KEY,
    NINE9FOOD_POLLING_ENABLED: undefined,
  });

  try {
    const db = createOperationalMockDb({
      mode: 'live_api',
      status: 'connected',
      enabled: true,
      polling_enabled: true,
    });
    let ackCalls = 0;
    const adapter = {
      acknowledgeEvents: async () => {
        ackCalls += 1;
        return { ok: true };
      },
    } as any;

    const workerA = new IntegrationsService({ getAdminClient: () => db } as any, adapter);
    const workerB = new IntegrationsService({ getAdminClient: () => db } as any, adapter);

    db.syncJobs.push({
      id: 'job-cas-1',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      connection_id: db.connections[0].id,
      provider: '99food',
      job_type: 'event_ack',
      status: 'pending',
      attempt_count: 0,
      max_attempts: 5,
      payload_json: { events: [{ eventId: 'evt-1' }] },
      updated_at: new Date().toISOString(),
    });

    const [resA, resB] = await Promise.all([
      workerA.runBackgroundTick(),
      workerB.runBackgroundTick(),
    ]);

    assert.equal(resA.jobsProcessed + resB.jobsProcessed, 1, JSON.stringify({ resA, resB, ackCalls, jobs: db.syncJobs }));
    assert.equal(ackCalls, 1);
    assert.equal(resA.pollsExecuted, 0);
    assert.equal(resB.pollsExecuted, 0);

    // Stale 'processing' job (> 5 min) after crash/restart is recovered and executed once
    db.syncJobs.push({
      id: 'job-stale-2',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      connection_id: db.connections[0].id,
      provider: '99food',
      job_type: 'event_ack',
      status: 'processing',
      attempt_count: 0,
      max_attempts: 5,
      payload_json: { events: [{ eventId: 'evt-2' }] },
      updated_at: new Date(Date.now() - 360_000).toISOString(),
    });

    const [resA2, resB2] = await Promise.all([
      workerA.runBackgroundTick(),
      workerB.runBackgroundTick(),
    ]);

    assert.equal(resA2.jobsProcessed + resB2.jobsProcessed, 1);
    assert.equal(ackCalls, 2);

    // 3) Adversarial Fencing: Worker A claims job, suspends, lease expires, Worker B reclaims & completes,
    //    then Worker A wakes up and tries to fail — durable result from B MUST remain intact!
    let releaseWorkerA!: () => void;
    const workerASuspended = new Promise<void>((resolve) => { releaseWorkerA = resolve; });
    let workerAClaimed = false;
    const fencingAdapterA = {
      acknowledgeEvents: async () => {
        workerAClaimed = true;
        await workerASuspended;
        return { ok: false, errorMessage: 'stale_timeout_from_worker_a' };
      },
    } as any;
    const fencingAdapterB = {
      acknowledgeEvents: async () => ({ ok: true }),
    } as any;
    const fencedWorkerA = new IntegrationsService({ getAdminClient: () => db } as any, fencingAdapterA);
    const fencedWorkerB = new IntegrationsService({ getAdminClient: () => db } as any, fencingAdapterB);

    db.syncJobs.push({
      id: 'job-fence-3',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      connection_id: db.connections[0].id,
      provider: '99food',
      job_type: 'event_ack',
      status: 'pending',
      attempt_count: 0,
      max_attempts: 5,
      payload_json: { events: [{ eventId: 'evt-3' }] },
      updated_at: new Date().toISOString(),
    });

    const promiseA = fencedWorkerA.runBackgroundTick();
    while (!workerAClaimed) {
      await new Promise((r) => setTimeout(r, 5));
    }
    // Simulate > 5 min lease expiration while Worker A is suspended
    const fencedRow = db.syncJobs.find((j: any) => j.id === 'job-fence-3');
    fencedRow.updated_at = new Date(Date.now() - 360_000).toISOString();

    const resFenceB = await fencedWorkerB.runBackgroundTick();
    assert.equal(resFenceB.jobsProcessed, 1);
    assert.equal(fencedRow.status, 'completed');
    assert.equal(fencedRow.attempt_count, 1);

    // Now Worker A wakes up and tries to write 'failed' — must be fenced out!
    releaseWorkerA();
    await promiseA;
    assert.equal(fencedRow.status, 'completed');
    assert.equal(fencedRow.attempt_count, 1);
    assert.equal(fencedRow.last_error, null);

    // 4) Concurrent manual retrySyncJob: only one executes, second gets ConflictException
    let releaseRetry!: () => void;
    const retryWait = new Promise<void>((resolve) => { releaseRetry = resolve; });
    let retryDispatches = 0;
    const retryAdapter = {
      dispatchOrderStatusSync: async () => {
        retryDispatches += 1;
        await retryWait;
        return { ok: true };
      },
    } as any;
    const retrySvc = new IntegrationsService({ getAdminClient: () => db } as any, retryAdapter);
    db.syncJobs.push({
      id: 'job-retry-4',
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      connection_id: db.connections[0].id,
      provider: '99food',
      external_order_id: 'ext-retry-4',
      internal_status: 'accepted',
      job_type: 'status_sync',
      status: 'failed',
      attempt_count: 1,
      max_attempts: 5,
      payload_json: {},
      updated_at: new Date().toISOString(),
    });
    const retryP1 = retrySvc.retrySyncJob(TENANT_ID, STORE_ID, 'actor-1', 'job-retry-4');
    while (retryDispatches === 0) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await assert.rejects(
      () => retrySvc.retrySyncJob(TENANT_ID, STORE_ID, 'actor-2', 'job-retry-4'),
      /já está em processamento/,
    );
    releaseRetry();
    const retryDone = await retryP1;
    assert.equal(retryDone.status, 'completed');
    assert.equal(retryDispatches, 1);

    // 5) Multi-instance background polling CAS lease on last_sync_at
    const restorePollEnv = withEnv({ NINE9FOOD_POLLING_ENABLED: 'true' });
    try {
      db.connections[0].last_sync_at = new Date(Date.now() - 60_000).toISOString();
      let pollCalls = 0;
      const pollAdapter = {
        pollRemoteEvents: async () => {
          pollCalls += 1;
          return { ok: true, events: [] };
        },
      } as any;
      const pollWorkerA = new IntegrationsService({ getAdminClient: () => db } as any, pollAdapter);
      const pollWorkerB = new IntegrationsService({ getAdminClient: () => db } as any, pollAdapter);
      const [pA, pB] = await Promise.all([
        pollWorkerA.runBackgroundTick(),
        pollWorkerB.runBackgroundTick(),
      ]);
      assert.equal(pA.pollsExecuted + pB.pollsExecuted, 1);
      assert.equal(pollCalls, 1);
      // Immediate second tick within 25s lease window skips polling
      const pAfter = await pollWorkerA.runBackgroundTick();
      assert.equal(pAfter.pollsExecuted, 0);
    } finally {
      restorePollEnv();
    }
  } finally {
    restoreEnv();
  }
});




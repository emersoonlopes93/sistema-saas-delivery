import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permissions } from '@saas/permissions';
import { Nine9FoodAdapter } from './modules/integrations/nine9food.adapter.js';
import { IntegrationCatalogResolver } from './modules/integrations/integration-catalog-resolver.js';
import { IntegrationsService } from './modules/integrations/integrations.service.js';
import { IntegrationsController } from './modules/integrations/integrations.controller.js';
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
            if (cols && cols.includes('tenant_id') && cols.includes('external_store_id')) {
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

  // D. Cross-tenant shop conflict blocked on bind (verify never exposes or auto-binds global shops)
  mode = 'cross_tenant';
  const crossVerifyRes = await svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    state: started2.state,
  });
  assert.equal(crossVerifyRes.authorized, false);
  assert.equal(crossVerifyRes.state, 'AUTHORIZED_SHOP_SELECTION_REQUIRED');
  assert.equal(crossVerifyRes.candidates.length, 0);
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

  // I. Single unbound shop in global app list NEVER auto-binds in live mode
  mode = 'single';
  const started3 = await svc.start99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    environment: 'production',
  });
  const singleRes = await svc.verify99FoodSelfService(TENANT_ID, STORE_ID, USER_ID, {
    state: started3.state,
  });
  assert.equal(singleRes.authorized, false);
  assert.equal(singleRes.state, 'AUTHORIZED_SHOP_SELECTION_REQUIRED');
  assert.equal(singleRes.requiresShopIdConfirmation, true);
  assert.equal(singleRes.candidates.length, 0);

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



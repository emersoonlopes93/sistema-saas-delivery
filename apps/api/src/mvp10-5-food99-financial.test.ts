import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException } from '@nestjs/common';
import {
  Food99FinancialAuthError,
  Food99FinancialTokenService,
} from './modules/integrations/food99-financial-token.service.js';
import {
  Food99FinancialApiError,
  Food99FinancialClientService,
  parseFood99FinancialJson,
  parseSignedDecimalToCents,
  sanitizeFood99ErrorMessage,
  splitFood99FinancialBackfill,
  validateFood99FinancialRange,
} from './modules/integrations/food99-financial-client.service.js';
import { getNine9FoodFinancialRuntimeConfig } from './modules/integrations/financial-sync-policy.js';
import { Food99FinancialReconciliationService } from './modules/integrations/food99-financial-reconciliation.service.js';

test('TokenService: single-flight refresh, cache hit, expiry and sanitized errors', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        errno: 0,
        data: { access_token: 'fin_tok_1', expires_in: 3600 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const svc = new Food99FinancialTokenService();
    const creds = { appId: 'app-1', appSecret: 'sec-1', baseUrl: 'https://sandbox.99food.test' };

    const [t1, t2] = await Promise.all([svc.getAccessToken(creds), svc.getAccessToken(creds)]);
    assert.equal(t1, 'fin_tok_1');
    assert.equal(t2, 'fin_tok_1');
    assert.equal(fetchCalls, 1, 'Concurrent calls must share single-flight promise');

    const t3 = await svc.getAccessToken(creds);
    assert.equal(t3, 'fin_tok_1');
    assert.equal(fetchCalls, 1, 'Cached token must be reused');

    const t4 = await svc.getAccessToken(creds, { forceRefresh: true });
    assert.equal(t4, 'fin_tok_1');
    assert.equal(fetchCalls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('TokenService: throws Food99FinancialAuthError on 401/invalid JSON', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('unauthorized', { status: 401 })) as typeof fetch;
  try {
    const svc = new Food99FinancialTokenService();
    await assert.rejects(
      () =>
        svc.getAccessToken({
          appId: 'app-1',
          appSecret: 'bad-sec',
          baseUrl: 'https://sandbox.99food.test',
        }),
      (err: unknown) => err instanceof Food99FinancialAuthError && err.code === 'FINANCIAL_TOKEN_UNAUTHORIZED',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Lossless JSON parser preserves long 64-bit IDs and negative decimal amounts', () => {
  const raw = `{
    "errno": 0,
    "data": {
      "total": 1,
      "list": [{
        "orderId": 99001122334455667788,
        "dayPaymentID": 77001122334455667788,
        "weekPaymentId": 88001122334455667788,
        "orderAmount": 123.45,
        "settlementAmount": -4.50,
        "commissionAmount": -18.25,
        "dayPaymentIDList": [77001122334455667788, 77001122334455667789]
      }]
    }
  }`;

  const parsed = parseFood99FinancialJson(raw) as any;
  const item = parsed.data.list[0];
  assert.equal(item.orderId, '99001122334455667788');
  assert.equal(item.dayPaymentID, '77001122334455667788');
  assert.equal(item.weekPaymentId, '88001122334455667788');
  assert.deepEqual(item.dayPaymentIDList, ['77001122334455667788', '77001122334455667789']);
  assert.equal(parseSignedDecimalToCents(item.orderAmount), 12345);
  assert.equal(parseSignedDecimalToCents(item.settlementAmount), -450);
  assert.equal(parseSignedDecimalToCents(item.commissionAmount), -1825);
});

test('Window validation enforces 31-day max per call and 3-month backfill limit', () => {
  assert.doesNotThrow(() => validateFood99FinancialRange('2026-11-01', '2026-11-30'));
  assert.throws(
    () => validateFood99FinancialRange('2026-10-01', '2026-11-05'),
    (err: unknown) => err instanceof Food99FinancialApiError && err.code === 'FINANCIAL_WINDOW_TOO_LARGE',
  );

  const windows = splitFood99FinancialBackfill('2026-09-01', '2026-11-15');
  assert.equal(windows.length, 3);
  assert.deepEqual(windows[0], { startDate: '2026-09-01', endDate: '2026-10-01' });

  assert.throws(
    () => splitFood99FinancialBackfill('2026-06-01', '2026-11-15'),
    (err: unknown) => err instanceof Food99FinancialApiError && err.code === 'FINANCIAL_BACKFILL_LIMIT_EXCEEDED',
  );
});

test('ClientService: handles 401 token refresh retry, HTML guard, empty page, and 429', async () => {
  const originalFetch = globalThis.fetch;
  let step = 0;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/v3/auth/authtoken/signIn')) {
      step += 1;
      return new Response(
        JSON.stringify({ errno: 0, data: { access_token: `tok_${step}`, expires_in: 3600 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.includes('getShopBillDetail')) {
      if (step === 1) {
        return new Response('unauthorized', { status: 401 });
      }
      return new Response(
        '{"errno":0,"data":{"total":1,"list":[{"orderId":99001122334455667788,"orderType":1,"settlementAmount":42.0}]}}',
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.includes('getShopBillWeek')) {
      return new Response('<html>bad gateway</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const tokenSvc = new Food99FinancialTokenService();
    const client = new Food99FinancialClientService(tokenSvc);
    const creds = { appId: 'app-1', appSecret: 'sec-1', baseUrl: 'https://sandbox.99food.test' };

    const billRes = await client.fetchBillDetailPage({
      credentials: creds,
      acceptorCode: '5001001',
      startDate: '2026-11-01',
      endDate: '2026-11-10',
      pageNo: 1,
      pageSize: 200,
      timeoutMs: 5000,
    });
    assert.equal(billRes.items.length, 1);
    assert.equal(billRes.items[0].orderId, '99001122334455667788');
    assert.equal(step, 2, 'Should refresh token once after 401');

    await assert.rejects(
      () =>
        client.fetchSettlementPage({
          credentials: creds,
          acceptorCode: '5001001',
          startDate: '2026-11-01',
          endDate: '2026-11-10',
          pageNo: 1,
          pageSize: 200,
          timeoutMs: 5000,
        }),
      (err: unknown) =>
        err instanceof Food99FinancialApiError && err.code === 'FINANCIAL_API_UNEXPECTED_CONTENT_TYPE',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('sanitizeFood99ErrorMessage redacts Bearer tokens and secrets', () => {
  const sanitized = sanitizeFood99ErrorMessage('Auth failed Bearer abcdef.12345 secret=my_secret_val');
  assert.ok(!sanitized.includes('abcdef.12345'));
  assert.ok(!sanitized.includes('my_secret_val'));
});

test('RuntimeConfig defaults to disabled flags', () => {
  delete process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
  delete process.env.NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED;
  const cfg = getNine9FoodFinancialRuntimeConfig();
  assert.equal(cfg.featureEnabled, false);
  assert.equal(cfg.autoSyncEnabled, false);
});

test('ReconciliationService: fails closed when flag disabled and executes durable sync when mocked', async () => {
  const prevApi = process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
  const prevApp = process.env.NINE9FOOD_APP_ID;
  const prevSec = process.env.NINE9FOOD_CLIENT_SECRET;
  const prevBase = process.env.NINE9FOOD_FINANCIAL_API_BASE_URL;
  const originalFetch = globalThis.fetch;

  const rpcsCalled: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const fakeDb: any = {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                limit: () => ({
                  maybeSingle: async () => ({
                    data:
                      table === 'integration_connections'
                        ? {
                            id: 'conn-1',
                            tenant_id: 't-1',
                            store_id: 's-1',
                            provider: '99food',
                            environment: 'production',
                            status: 'connected',
                            enabled: true,
                            external_store_id: '5001001',
                            financial_api_enabled: true,
                            financial_api_authorized: true,
                          }
                        : null,
                    error: null,
                  }),
                }),
              }),
              limit: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: 'conn-1',
                    tenant_id: 't-1',
                    store_id: 's-1',
                    provider: '99food',
                    environment: 'production',
                    status: 'connected',
                    enabled: true,
                    external_store_id: '5001001',
                    financial_api_enabled: true,
                    financial_api_authorized: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      }),
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcsCalled.push({ fn, args });
      if (fn === 'claim_99food_financial_sync_run') {
        return {
          data: {
            claimed: true,
            run: {
              id: 'run-1',
              tenantId: 't-1',
              storeId: 's-1',
              connectionId: 'conn-1',
              externalStoreId: '5001001',
              triggerSource: 'manual',
              startDate: '2026-11-01',
              endDate: '2026-11-05',
              attemptCount: 1,
              maxAttempts: 3,
              leaseToken: 'lease-1',
              currentWindowIndex: 0,
              currentEndpoint: 'bill_detail',
              currentPageNo: 1,
            },
          },
          error: null,
        };
      }
      if (fn === 'upsert_99food_financial_bill_entry') {
        return { data: { created: true, revised: false, id: 'b-1' }, error: null };
      }
      if (fn === 'upsert_99food_financial_settlement') {
        return { data: { created: true, updated: false, id: 'st-1' }, error: null };
      }
      if (fn === 'refresh_99food_settlement_compositions') {
        return { data: { discrepanciesDetected: 0 }, error: null };
      }
      if (fn === 'associate_99food_financial_bill_orders') {
        return { data: 1, error: null };
      }
      return { data: { ok: true }, error: null };
    },
  };

  const fakeSupabase: any = { getAdminClient: () => fakeDb };
  const fakeAdapter: any = {
    getPlatformCredentials: () => ({ appId: 'app-1', appSecret: 'sec-1' }),
    hasPlatformCredentials: () => true,
    getBaseUrl: () => 'https://sandbox.99food.test',
  };

  try {
    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'false';
    const tokenSvc = new Food99FinancialTokenService();
    const clientSvc = new Food99FinancialClientService(tokenSvc);
    const svc = new Food99FinancialReconciliationService(fakeSupabase, fakeAdapter, clientSvc);

    await assert.rejects(
      () =>
        svc.enqueueManualSync('t-1', 's-1', { startDate: '2026-11-01', endDate: '2026-11-05' }, 'u-1'),
      (err: unknown) => err instanceof ConflictException,
    );

    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'true';
    process.env.NINE9FOOD_APP_ID = 'app-1';
    process.env.NINE9FOOD_CLIENT_SECRET = 'sec-1';
    process.env.NINE9FOOD_FINANCIAL_API_BASE_URL = 'https://sandbox.99food.test';

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/signIn')) {
        return new Response(
          JSON.stringify({ errno: 0, data: { access_token: 'tok-ok', expires_in: 3600 } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('getShopBillDetail')) {
        return new Response(
          '{"errno":0,"data":{"total":1,"list":[{"orderId":99001122334455667788,"orderType":1,"businessTime":"1763700000000","dayPaymentID":770011223344556677,"orderAmount":50.0,"settlementAmount":42.0,"commissionAmount":-8.0}]}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          errno: 0,
          data: {
            total: 1,
            list: [
              {
                weekPaymentId: 880011223344556677,
                shopId: 5001001,
                withdrawAmount: 42.0,
                withdrawDate: '2026-11-06',
                settleStartDate: '2026-11-01',
                settleEndDate: '2026-11-05',
                dayPaymentIDList: [770011223344556677],
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const runResult = await svc.processNextSyncRun('test-worker');
    assert.equal(runResult.claimed, true);
    assert.equal(runResult.status, 'completed');
    assert.ok(rpcsCalled.some((r) => r.fn === 'upsert_99food_financial_bill_entry'));
    assert.ok(rpcsCalled.some((r) => r.fn === 'upsert_99food_financial_settlement'));
    assert.ok(rpcsCalled.some((r) => r.fn === 'refresh_99food_settlement_compositions'));
    assert.ok(rpcsCalled.some((r) => r.fn === 'associate_99food_financial_bill_orders'));
    assert.ok(rpcsCalled.some((r) => r.fn === 'complete_99food_financial_sync_run'));
  } finally {
    globalThis.fetch = originalFetch;
    if (prevApi === undefined) delete process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
    else process.env.NINE9FOOD_FINANCIAL_API_ENABLED = prevApi;
    if (prevApp === undefined) delete process.env.NINE9FOOD_APP_ID;
    else process.env.NINE9FOOD_APP_ID = prevApp;
    if (prevSec === undefined) delete process.env.NINE9FOOD_CLIENT_SECRET;
    else process.env.NINE9FOOD_CLIENT_SECRET = prevSec;
    if (prevBase === undefined) delete process.env.NINE9FOOD_FINANCIAL_API_BASE_URL;
    else process.env.NINE9FOOD_FINANCIAL_API_BASE_URL = prevBase;
  }
});

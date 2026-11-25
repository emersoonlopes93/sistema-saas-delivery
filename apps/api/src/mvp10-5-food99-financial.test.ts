import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import {
  Food99FinancialAuthError,
  Food99FinancialTokenService,
  validateTrustedFinancialUrl,
} from './modules/integrations/food99-financial-token.service.js';
import {
  Food99FinancialApiError,
  Food99FinancialClientService,
  parseFood99FinancialCents,
  parseFood99FinancialJson,
  resolveTrustedFinancialBaseUrl,
  sanitizeFood99ErrorMessage,
  sanitizeFood99FinancialPayload,
  splitFood99FinancialBackfill,
  validateFood99FinancialRange,
} from './modules/integrations/food99-financial-client.service.js';
import { nine9foodFinancialPreferenceRequestSchema } from '@saas/contracts';
import { getNine9FoodFinancialRuntimeConfig } from './modules/integrations/financial-sync-policy.js';
import { Food99FinancialReconciliationService } from './modules/integrations/food99-financial-reconciliation.service.js';
import { Food99FinancialSyncWorker } from './modules/integrations/food99-financial-sync.worker.js';
import { PlatformFood99FinancialService } from './modules/platform-admin/platform-food99-financial.service.js';

test('TokenService: supports legacy { accessToken, expiresIn }, single-flight, cache hit and rejects missing expiry', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    fetchCalls += 1;
    assert.equal(init?.method, 'POST');
    return new Response(
      JSON.stringify({ accessToken: 'fin_legacy_tok_1', expiresIn: 7200 }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const svc = new Food99FinancialTokenService();
    const creds = { appId: 'app-1', appSecret: 'sec-1', baseUrl: 'https://sandbox.99food.com' };

    const [t1, t2] = await Promise.all([svc.getAccessToken(creds), svc.getAccessToken(creds)]);
    assert.equal(t1, 'fin_legacy_tok_1');
    assert.equal(t2, 'fin_legacy_tok_1');
    assert.equal(fetchCalls, 1);

    const t3 = await svc.getAccessToken(creds);
    assert.equal(t3, 'fin_legacy_tok_1');
    assert.equal(fetchCalls, 1);

    const t4 = await svc.getAccessToken(creds, { forceRefresh: true });
    assert.equal(t4, 'fin_legacy_tok_1');
    assert.equal(fetchCalls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('TokenService: rejects response without reliable expiresIn instead of inventing TTL', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ accessToken: 'tok_no_exp' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;

  try {
    const svc = new Food99FinancialTokenService();
    await assert.rejects(
      () =>
        svc.getAccessToken({
          appId: 'app-1',
          appSecret: 'sec-1',
          baseUrl: 'https://sandbox.99food.com',
        }),
      (err: unknown) =>
        err instanceof Food99FinancialAuthError && err.code === 'FINANCIAL_TOKEN_INVALID_EXPIRY',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Lossless JSON parser preserves long 64-bit IDs and negative integer centavos (legacy contract)', () => {
  const raw = `{
    "errno": 0,
    "data": {
      "total_num": 1,
      "total_page": 1,
      "page_no": 1,
      "page_size": 200,
      "data": [{
        "orderId": 99001122334455667788,
        "dayPaymentID": 77001122334455667788,
        "weekPaymentId": 88001122334455667788,
        "orderAmount": 12345,
        "settlementAmount": -450,
        "commissionAmount": -1825,
        "dayPaymentIDList": [77001122334455667788, 77001122334455667789]
      }]
    }
  }`;

  const parsed = parseFood99FinancialJson(raw) as any;
  const item = parsed.data.data[0];
  assert.equal(item.orderId, '99001122334455667788');
  assert.equal(item.dayPaymentID, '77001122334455667788');
  assert.equal(item.weekPaymentId, '88001122334455667788');
  assert.deepEqual(item.dayPaymentIDList, ['77001122334455667788', '77001122334455667789']);
  assert.equal(parseFood99FinancialCents(item.orderAmount), 12345);
  assert.equal(parseFood99FinancialCents(item.settlementAmount), -450);
  assert.equal(parseFood99FinancialCents(item.commissionAmount), -1825);
  assert.throws(
    () => parseFood99FinancialCents('123.45'),
    (err: unknown) => err instanceof Food99FinancialApiError && err.code === 'FINANCIAL_INVALID_MONEY_VALUE',
  );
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

test('ClientService: sends POST JSON body/headers, handles multi-page data.data, empty pages and rejects invalid shapes', async () => {
  const originalFetch = globalThis.fetch;
  const capturedRequests: Array<{ url: string; method: string; headers: Record<string, string>; body: any }> = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    capturedRequests.push({ url, method, headers, body });

    if (url.includes('/v3/auth/authtoken/signIn')) {
      return new Response(
        JSON.stringify({ accessToken: 'tok_post_1', expiresIn: 3600 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/v3/finance/finance/getShopBillDetail')) {
      if (body.page_no === 1) {
        return new Response(
          '{"errno":0,"data":{"total_num":2,"total_page":2,"page_no":1,"page_size":200,"data":[{"orderId":99001122334455667788,"orderType":1,"orderAmount":50.0,"settlementAmount":42.0,"commissionAmount":-8.0}]}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        '{"errno":0,"data":{"total_num":2,"total_page":2,"page_no":2,"page_size":200,"data":[{"orderId":99001122334455667789,"orderType":2,"orderAmount":-10.0,"settlementAmount":-10.0,"commissionAmount":0}]}}',
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/v3/finance/finance/getShopBillWeek')) {
      // Legitimate empty settlement page with omitted data.data and consistent zero-count metadata
      if (body.acceptor_code === 'EMPTY_OMITTED') {
        return new Response(
          '{"errno":0,"data":{"total_num":0,"total_page":0,"page_no":1,"page_size":200}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (body.acceptor_code === 'MISSING_ERRNO') {
        return new Response(
          '{"data":{"total_num":0,"total_page":0,"page_no":1,"page_size":200,"data":[]}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (body.acceptor_code === 'CONTRADICTORY_META') {
        return new Response(
          '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":2,"page_size":200,"data":[]}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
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
    const creds = { appId: 'app-1', appSecret: 'sec-1', baseUrl: 'https://sandbox.99food.com' };

    const p1 = await client.fetchBillDetailPage({
      credentials: creds,
      acceptorCode: '5001001',
      startDate: '2026-11-01',
      endDate: '2026-11-10',
      pageNo: 1,
      pageSize: 200,
      timeoutMs: 5000,
    });
    assert.equal(p1.items.length, 1);
    assert.equal(p1.hasMore, true);
    assert.equal(p1.nextPageNo, 2);

    const billReq = capturedRequests.find((r) => r.url.endsWith('/getShopBillDetail'));
    assert.equal(billReq?.method, 'POST');
    assert.equal(billReq?.headers['content-type'], 'application/json');
    assert.equal(billReq?.headers.authorization, 'Bearer tok_post_1');
    assert.deepEqual(billReq?.body, {
      acceptor_code: '5001001',
      start_date: '20261101',
      end_date: '20261110',
      page_no: 1,
      page_size: 200,
    });

    const p2 = await client.fetchBillDetailPage({
      credentials: creds,
      acceptorCode: '5001001',
      startDate: '2026-11-01',
      endDate: '2026-11-10',
      pageNo: 2,
      pageSize: 200,
      timeoutMs: 5000,
    });
    assert.equal(p2.items.length, 1);
    assert.equal(p2.hasMore, false);

    const emptyRes = await client.fetchSettlementPage({
      credentials: creds,
      acceptorCode: 'EMPTY_OMITTED',
      startDate: '2026-11-01',
      endDate: '2026-11-10',
      pageNo: 1,
      pageSize: 200,
      timeoutMs: 5000,
    });
    assert.deepEqual(emptyRes.items, []);
    assert.equal(emptyRes.hasMore, false);

    await assert.rejects(
      () =>
        client.fetchSettlementPage({
          credentials: creds,
          acceptorCode: 'MISSING_ERRNO',
          startDate: '2026-11-01',
          endDate: '2026-11-10',
          pageNo: 1,
          pageSize: 200,
          timeoutMs: 5000,
        }),
      (err: unknown) => err instanceof Food99FinancialApiError,
    );

    await assert.rejects(
      () =>
        client.fetchSettlementPage({
          credentials: creds,
          acceptorCode: 'CONTRADICTORY_META',
          startDate: '2026-11-01',
          endDate: '2026-11-10',
          pageNo: 1,
          pageSize: 200,
          timeoutMs: 5000,
        }),
      (err: unknown) => err instanceof Food99FinancialApiError && err.code === 'INVALID_RESPONSE',
    );

    await assert.rejects(
      () =>
        client.fetchSettlementPage({
          credentials: creds,
          acceptorCode: 'HTML_ERR',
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

test('ReconciliationService: tenant preference never grants financial_api_authorized and status reports authorization_required', async () => {
  let updatedFields: Record<string, unknown> | null = null;
  const fakeDb: any = {
    from: (table: string) => {
      if (table === 'integration_audit_logs') {
        return { insert: async () => ({ error: null }) };
      }
      if (table === 'marketplace_financial_sync_runs') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      const connQuery: any = {
        eq: () => connQuery,
        limit: () => ({
          maybeSingle: async () => ({
            data: {
              id: 'conn-1',
              tenant_id: 't-1',
              store_id: 's-1',
              provider: '99food',
              status: 'connected',
              enabled: true,
              external_store_id: '5001001',
              financial_api_enabled: false,
              financial_api_authorized: false,
              financial_contract_version: null,
            },
            error: null,
          }),
        }),
      };
      return {
        select: () => connQuery,
        update: (payload: Record<string, unknown>) => {
          updatedFields = payload;
          return {
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    single: async () => ({
                      data: {
                        id: 'conn-1',
                        financial_api_enabled: payload.financial_api_enabled,
                        financial_api_authorized: false,
                        financial_contract_version: 'v3',
                      },
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          };
        },
      };
    },
  };

  const fakeSupabase: any = { getAdminClient: () => fakeDb };
  const fakeAdapter: any = {
    getPlatformCredentials: () => ({ appId: 'app-1', appSecret: 'sec-1' }),
    hasPlatformCredentials: () => true,
    getBaseUrl: () => 'https://sandbox.99food.com',
  };

  const prevApi = process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
  try {
    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'true';
    const svc = new Food99FinancialReconciliationService(
      fakeSupabase,
      fakeAdapter,
      new Food99FinancialClientService(new Food99FinancialTokenService()),
    );

    const pref = await svc.updateFinancialPreference(
      't-1',
      's-1',
      'conn-1',
      { financialApiEnabled: true },
      'u-1',
    );
    assert.equal(pref.financialApiEnabled, true);
    assert.equal(pref.financialApiAuthorized, false);
    assert.equal('financial_api_authorized' in (updatedFields ?? {}), false);
    assert.equal('financial_contract_version' in (updatedFields ?? {}), false);

    const status = await svc.getStatus('t-1', 's-1');
    assert.equal(status.authorizationState, 'authorization_required');
    assert.equal(status.storeFinancialAuthorized, false);
  } finally {
    if (prevApi === undefined) delete process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
    else process.env.NINE9FOOD_FINANCIAL_API_ENABLED = prevApi;
  }
});

test('ReconciliationService: enforces fencing on writes, rejects missing amounts/dates, and propagates completion errors', async () => {
  const prevApi = process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
  const prevApp = process.env.NINE9FOOD_APP_ID;
  const prevSec = process.env.NINE9FOOD_CLIENT_SECRET;
  const prevBase = process.env.NINE9FOOD_FINANCIAL_API_BASE_URL;
  const originalFetch = globalThis.fetch;

  let mode: 'ok' | 'lease_lost' | 'complete_error' | 'missing_amount' | 'missing_date' | 'shop_mismatch' = 'ok';
  let failRpcCalled = false;
  const rpcsCalled: Array<{ fn: string; args: Record<string, unknown> }> = [];

  const fakeDb: any = {
    from: () => {
      const connRow = {
        id: 'conn-1',
        tenant_id: 't-1',
        store_id: 's-1',
        provider: '99food',
        environment: 'production',
        status: 'connected',
        enabled: true,
        external_store_id: '5001001',
        financial_authorized_environment: 'production',
        financial_authorized_external_store_id: '5001001',
        financial_authorized_app_id: 'app-1',
        financial_contract_version: 'v3',
        financial_api_enabled: true,
        financial_api_authorized: true,
      };
      const queryChain: any = {
        eq: () => queryChain,
        order: () => queryChain,
        limit: () => queryChain,
        maybeSingle: async () => ({ data: connRow, error: null }),
      };
      return {
        select: () => queryChain,
      };
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcsCalled.push({ fn, args });
      if (fn === 'assert_99food_financial_run_active') {
        return { data: { active: true, leaseToken: 'lease-1' }, error: null };
      }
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
        assert.equal(args.p_run_id, 'run-1');
        assert.equal(args.p_lease_token, 'lease-1');
        if (mode === 'lease_lost') {
          return { data: null, error: { message: 'sync_run_lease_mismatch' } };
        }
        return { data: { created: true, revised: false, id: 'b-1' }, error: null };
      }
      if (fn === 'complete_99food_financial_sync_run') {
        if (mode === 'complete_error') {
          return { data: null, error: { message: 'db_write_failed' } };
        }
        return { data: { ok: true, runId: 'run-1', status: 'completed' }, error: null };
      }
      if (fn === 'fail_99food_financial_sync_run') {
        failRpcCalled = true;
        return { data: { ok: true, status: 'dead_letter' }, error: null };
      }
      return { data: { ok: true, discrepanciesDetected: 0 }, error: null };
    },
  };

  const fakeSupabase: any = { getAdminClient: () => fakeDb };
  const fakeAdapter: any = {
    getPlatformCredentials: () => ({ appId: 'app-1', appSecret: 'sec-1' }),
    hasPlatformCredentials: () => true,
    getBaseUrl: () => 'https://openapi.99food.com',
  };

  try {
    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'true';
    process.env.NINE9FOOD_APP_ID = 'app-1';
    process.env.NINE9FOOD_CLIENT_SECRET = 'sec-1';
    process.env.NINE9FOOD_FINANCIAL_API_BASE_URL = 'https://openapi.99food.com';

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/signIn')) {
        return new Response(
          JSON.stringify({ accessToken: 'tok-ok', expiresIn: 3600 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('getShopBillDetail')) {
        if (mode === 'missing_amount') {
          return new Response(
            '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":1,"page_size":200,"data":[{"orderId":99001122334455667788,"orderType":1,"businessTime":"1763700000000","dayPaymentID":770011223344556677,"orderAmount":5000}]}}',
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":1,"page_size":200,"data":[{"orderId":99001122334455667788,"orderType":1,"businessTime":"1763700000000","dayPaymentID":770011223344556677,"orderAmount":5000,"settlementAmount":4200,"commissionAmount":-800}]}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (mode === 'missing_date') {
        return new Response(
          '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":1,"page_size":200,"data":[{"weekPaymentId":880011223344556677,"shopId":5001001,"withdrawAmount":4200,"dayPaymentIDList":[770011223344556677]}]}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (mode === 'shop_mismatch') {
        return new Response(
          '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":1,"page_size":200,"data":[{"weekPaymentId":880011223344556677,"shopId":9999999,"withdrawAmount":4200,"withdrawDate":"2026-11-06","settleStartDate":"2026-11-01","settleEndDate":"2026-11-05"}]}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":1,"page_size":200,"data":[{"weekPaymentId":880011223344556677,"shopId":5001001,"withdrawAmount":4200,"withdrawDate":"2026-11-06","settleStartDate":"2026-11-01","settleEndDate":"2026-11-05","dayPaymentIDList":[770011223344556677]}]}}',
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const svc = new Food99FinancialReconciliationService(
      fakeSupabase,
      fakeAdapter,
      new Food99FinancialClientService(new Food99FinancialTokenService()),
    );

    mode = 'lease_lost';
    failRpcCalled = false;
    const lost = await svc.processNextSyncRun('worker-1');
    assert.equal(lost.status, 'lease_lost');
    assert.equal(failRpcCalled, false, 'Must not overwrite run state after losing lease');

    mode = 'missing_amount';
    failRpcCalled = false;
    const missAmt = await svc.processNextSyncRun('worker-1');
    assert.equal(missAmt.status, 'dead_letter');
    assert.equal(failRpcCalled, true);

    mode = 'missing_date';
    failRpcCalled = false;
    const missDate = await svc.processNextSyncRun('worker-1');
    assert.equal(missDate.status, 'dead_letter');
    assert.equal(failRpcCalled, true);

    mode = 'shop_mismatch';
    failRpcCalled = false;
    const mismatch = await svc.processNextSyncRun('worker-1');
    assert.equal(mismatch.status, 'dead_letter');
    assert.equal(failRpcCalled, true);

    mode = 'complete_error';
    failRpcCalled = false;
    const compFail = await svc.processNextSyncRun('worker-1');
    assert.notEqual(compFail.status, 'completed', 'Must never report completed when RPC fails');
    assert.equal(failRpcCalled, true);

    mode = 'ok';
    const okRes = await svc.processNextSyncRun('worker-1');
    assert.equal(okRes.status, 'completed');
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

test('sanitizeFood99FinancialPayload redacts nested secrets and consumer PII', () => {
  const dirty = {
    orderId: '991122',
    orderAmount: 5000,
    accessToken: 'secret-tok',
    customerName: 'Maria',
    customerPhone: '+5511999999999',
    nested: { authorization: 'Bearer abc', email: 'm@x.com', keepAmount: -200 },
  };
  const clean = sanitizeFood99FinancialPayload(dirty) as any;
  assert.equal(clean.orderId, '991122');
  assert.equal(clean.orderAmount, 5000);
  assert.equal(clean.accessToken, '[REDACTED]');
  assert.equal(clean.customerName, '[REDACTED]');
  assert.equal(clean.customerPhone, '[REDACTED]');
  assert.equal(clean.nested.authorization, '[REDACTED]');
  assert.equal(clean.nested.email, '[REDACTED]');
  assert.equal(clean.nested.keepAmount, -200);
});

test('Food99FinancialSyncWorker is isolated from IntegrationsService mutex and respects dedicated flags', async () => {
  const prevApi = process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
  const prevWorker = process.env.NINE9FOOD_FINANCIAL_WORKER_ENABLED;
  const prevAuto = process.env.NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED;
  let processed = 0;
  let scanned = 0;

  try {
    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'false';
    process.env.NINE9FOOD_FINANCIAL_WORKER_ENABLED = 'true';
    assert.equal(getNine9FoodFinancialRuntimeConfig().workerEnabled, false);

    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'true';
    process.env.NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED = 'true';
    assert.equal(getNine9FoodFinancialRuntimeConfig().workerEnabled, true);

    const fakeFinancial: any = {
      enqueueScheduledReconciliationAutoSync: async () => {
        scanned += 1;
        return 1;
      },
      processNextSyncRun: async () => {
        processed += 1;
        await new Promise((r) => setTimeout(r, 40));
        return { claimed: processed === 1, runId: 'r-1', status: 'completed' };
      },
    };

    const worker = new Food99FinancialSyncWorker(fakeFinancial);
    const [r1, r2] = await Promise.all([
      worker.runFinancialTick('w-a'),
      worker.runFinancialTick('w-b'),
    ]);
    assert.equal(r1.skipped, false);
    assert.equal(r1.enqueuedScheduled, 1);
    assert.equal(r1.runsProcessed, 1);
    assert.equal(r2.skipped, true);
    assert.equal(scanned, 1);
  } finally {
    if (prevApi === undefined) delete process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
    else process.env.NINE9FOOD_FINANCIAL_API_ENABLED = prevApi;
    if (prevWorker === undefined) delete process.env.NINE9FOOD_FINANCIAL_WORKER_ENABLED;
    else process.env.NINE9FOOD_FINANCIAL_WORKER_ENABLED = prevWorker;
    if (prevAuto === undefined) delete process.env.NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED;
    else process.env.NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED = prevAuto;
  }
});

test('PlatformFood99FinancialService calls Control Plane authorize/revoke RPCs and handles conflict', async () => {
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const fakeDb: any = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === 'admin_authorize_99food_financial_connection' && args.p_connection_id === '00000000-0000-4000-8000-000000000099') {
        return { data: null, error: { message: 'authorization_not_ready' } };
      }
      return { data: { financialApiAuthorized: fn.includes('authorize'), canceledRunsCount: 2 }, error: null };
    },
  };
  const svc = new PlatformFood99FinancialService({ getAdminClient: () => fakeDb } as any);
  const actor: any = {
    platformUserId: 'pu-1',
    userId: 'au-1',
    role: 'platform_owner',
    aal: 'aal2',
    mfaEnforced: true,
    email: 'owner@pedehub.test',
  };

  await assert.rejects(
    () =>
      svc.authorizeConnection(
        actor,
        '00000000-0000-4000-8000-000000000099',
        { contractVersion: 'v3', externalEvidenceRef: 'TICKET-1', reason: 'Aprovado em portal' },
        'corr-1',
      ),
    (err: unknown) => err instanceof ConflictException,
  );

  const authRes = await svc.authorizeConnection(
    actor,
    '00000000-0000-4000-8000-000000000001',
    { contractVersion: 'v3', externalEvidenceRef: 'TICKET-2', reason: 'Aprovado em portal' },
    'corr-2',
  );
  assert.equal((authRes as any).financialApiAuthorized, true);

  const revRes = await svc.revokeConnection(
    actor,
    '00000000-0000-4000-8000-000000000001',
    { reason: 'Revogação preventiva solicitada' },
    'corr-3',
  );
  assert.equal((revRes as any).canceledRunsCount, 2);
  assert.equal(rpcs.length, 3);
});

test('ReconciliationService aggregates KPIs server-side across pages and exposes comparison & bank confirm', async () => {
  const rpcCalls: string[] = [];
  const makeChain = (rows: any[], count: number | null = null) => {
    const chain: any = {
      eq: () => chain,
      not: () => chain,
      is: () => chain,
      gte: () => chain,
      lte: () => chain,
      or: () => chain,
      in: () => Promise.resolve({ data: [], error: null }),
      order: () => chain,
      limit: () => chain,
      range: () => Promise.resolve({ data: rows, count: count ?? rows.length, error: null }),
      maybeSingle: async () => ({ data: { timezone: 'America/Sao_Paulo' }, error: null }),
    };
    return chain;
  };

  const fakeDb: any = {
    from: (table: string) => ({
      select: () => {
        if (table === 'marketplace_financial_bill_entries') {
          return makeChain(
            [
              {
                id: 'b-page1',
                connection_id: 'c-1',
                external_store_id: '5001001',
                order_id: 'o-1',
                external_order_id: 'EXT-1',
                order_type: 1,
                business_ts: '1763700000000',
                day_payment_id: 'D-1',
                order_amount_cents: 5000,
                settlement_amount_cents: 4200,
                commission_amount_cents: -800,
                synced_at: '2026-11-24T00:00:00Z',
              },
            ],
            120, // Total across multiple pages
          );
        }
        return makeChain([]);
      },
    }),
    rpc: async (fn: string) => {
      rpcCalls.push(fn);
      if (fn === 'get_99food_financial_reconciliation_summary') {
        return {
          data: {
            totalBillsCount: 120,
            linkedOrderCount: 110,
            unlinkedOrderCount: 8,
            nonOrderExpenseCount: 2,
            grossSalesCents: 950000,
            grossOrderAmountCents: 960000,
            discountsAndSubsidiesCents: -15000,
            refundsAndAdjustmentsCents: -25000,
            apiReceivablesCents: 400000,
            apiSettlementNetCents: 780000,
            apiCommissionCents: -140000,
            settlementsTotalCount: 4,
            settlementsTotalWithdrawCents: 380000,
            confirmedSettlementCount: 1,
            confirmedBankAmountCents: 120000,
            pendingConfirmationWithdrawCents: 260000,
            settlementsDiscrepancyCount: 1,
          },
          error: null,
        };
      }
      if (fn === 'get_99food_api_vs_xlsx_comparison') {
        return {
          data: {
            summary: {
              totalCount: 2,
              matchedCount: 1,
              monetaryDivergenceCount: 1,
              apiOnlyCount: 0,
              xlsxOnlyCount: 0,
              unlinkedOrderCount: 0,
              revisedApiOrdersCount: 1,
              totalApiNetCents: 8400,
              totalXlsxNetCents: 8200,
              totalDeltaCents: 200,
              xlsxStatementsCount: 1,
              incompleteXlsxPeriod: false,
            },
            items: [
              {
                externalOrderId: 'EXT-1',
                orderId: 'o-1',
                comparisonStatus: 'monetary_divergence',
                inApi: true,
                inXlsx: true,
                apiEventCount: 1,
                xlsxEntryCount: 2,
                hasApiRevision: true,
                maxApiRevision: 2,
                maxDocRevision: 1,
                apiGrossCents: 5000,
                apiCommissionCents: -800,
                apiNetCents: 4200,
                xlsxGrossCents: 5000,
                xlsxFeesCents: -1000,
                xlsxNetCents: 4000,
                netDeltaCents: 200,
                eventAt: '2026-11-24T00:00:00Z',
              },
            ],
            limit: 50,
            offset: 0,
          },
          error: null,
        };
      }
      if (fn === 'confirm_99food_settlement_bank_receipt') {
        return { data: { replayed: false, confirmationId: 'conf-1', status: 'confirmed' }, error: null };
      }
      return { data: null, error: null };
    },
  };

  const svc = new Food99FinancialReconciliationService(
    { getAdminClient: () => fakeDb } as any,
    { hasPlatformCredentials: () => false, getBaseUrl: () => '' } as any,
    new Food99FinancialClientService(new Food99FinancialTokenService()),
  );

  const recon = await svc.getReconciliation('t-1', 's-1', { limit: 50, offset: 0 });
  assert.equal(recon.summary.billEntryCount, 120);
  assert.equal(recon.summary.grossOrderAmountCents, 960000, 'Must reflect server-side multi-page sum, not 5000 page row');
  assert.equal(recon.summary.confirmedBankCents, 120000);
  assert.equal(recon.bankConfirmed, true);

  const cmp = await svc.getApiVsXlsxComparison('t-1', 's-1', {});
  assert.equal(cmp.summary.monetaryDivergenceCount, 1);
  assert.equal(cmp.items[0].netDeltaCents, 200);

  const conf = await svc.confirmSettlementBankReceipt(
    't-1',
    's-1',
    'set-1',
    'u-1',
    {
      bankAccountId: '00000000-0000-4000-8000-000000000001',
      confirmedAmountCents: 120000,
      confirmedDate: '2026-11-24',
      bankReference: 'OFX-ITAU-01',
    },
    '11111111-1111-4111-8111-111111111111',
  );
  assert.equal((conf as any).confirmationId, 'conf-1');
  assert.ok(rpcCalls.includes('get_99food_financial_reconciliation_summary'));
});

test('parseFood99FinancialCents: rejects decimals, strings with fractional dots, and safe-int overflow while accepting signed integers', () => {
  assert.equal(parseFood99FinancialCents(0), 0);
  assert.equal(parseFood99FinancialCents(-0), 0);
  assert.equal(parseFood99FinancialCents('0'), 0);
  assert.equal(parseFood99FinancialCents('-0'), 0);
  assert.equal(parseFood99FinancialCents(-1825), -1825);
  assert.equal(parseFood99FinancialCents('12345'), 12345);
  assert.equal(parseFood99FinancialCents(null), null);
  assert.equal(parseFood99FinancialCents(''), null);

  assert.throws(
    () => parseFood99FinancialCents(10.5),
    (err: unknown) => err instanceof Food99FinancialApiError && err.code === 'FINANCIAL_INVALID_MONEY_VALUE',
  );
  assert.throws(
    () => parseFood99FinancialCents('10.50'),
    (err: unknown) => err instanceof Food99FinancialApiError && err.code === 'FINANCIAL_INVALID_MONEY_VALUE',
  );
  assert.throws(
    () => parseFood99FinancialCents('10.00'),
    (err: unknown) => err instanceof Food99FinancialApiError && err.code === 'FINANCIAL_INVALID_MONEY_VALUE',
  );
  assert.throws(
    () => parseFood99FinancialCents('999999999999999999'),
    (err: unknown) => err instanceof Food99FinancialApiError && err.code === 'FINANCIAL_MONEY_OVERFLOW',
  );
  assert.throws(
    () => parseFood99FinancialCents(Number.MAX_SAFE_INTEGER + 10),
    (err: unknown) => err instanceof Food99FinancialApiError && err.code === 'FINANCIAL_INVALID_MONEY_VALUE',
  );
});

test('SSRF & Sandbox Host Governance: separates sandbox vs production base URLs, blocks untrusted hosts/userinfo/HTTP before fetch, and uses redirect: error', async () => {
  const prevProd = process.env.NINE9FOOD_FINANCIAL_API_BASE_URL;
  const prevSandbox = process.env.NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL;
  const prevLegacySandbox = process.env.NINE9FOOD_SANDBOX_BASE_URL;
  const prevAllowed = process.env.NINE9FOOD_FINANCIAL_ALLOWED_HOSTS;
  const prevNodeEnv = process.env.NODE_ENV;
  const originalFetch = globalThis.fetch;
  let fetchCalled = 0;

  try {
    process.env.NINE9FOOD_FINANCIAL_API_BASE_URL = 'https://openapi.99food.com';
    delete process.env.NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL;
    delete process.env.NINE9FOOD_SANDBOX_BASE_URL;
    delete process.env.NINE9FOOD_FINANCIAL_ALLOWED_HOSTS;

    // Sandbox NEVER falls back to production API base URL
    assert.throws(
      () => resolveTrustedFinancialBaseUrl('sandbox'),
      (err: unknown) => err instanceof Food99FinancialApiError && err.code === 'FINANCIAL_SANDBOX_URL_REQUIRED',
    );

    process.env.NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL = 'https://sandbox.99food.com';
    assert.equal(resolveTrustedFinancialBaseUrl('sandbox'), 'https://sandbox.99food.com');
    assert.equal(resolveTrustedFinancialBaseUrl('production'), 'https://openapi.99food.com');

    // Reject HTTP in production even in test mode
    assert.throws(
      () => validateTrustedFinancialUrl('http://127.0.0.1:4100', 'production'),
      (err: unknown) => err instanceof Food99FinancialAuthError && err.code === 'FINANCIAL_INSECURE_PROTOCOL',
    );
    assert.throws(
      () => validateTrustedFinancialUrl('https://user:pass@openapi.99food.com', 'production'),
      (err: unknown) => err instanceof Food99FinancialAuthError && err.code === 'FINANCIAL_UNTRUSTED_BASE_URL',
    );
    assert.throws(
      () => validateTrustedFinancialUrl('https://evil.example.com', 'production'),
      (err: unknown) => err instanceof Food99FinancialAuthError && err.code === 'FINANCIAL_UNTRUSTED_HOST',
    );

    // Loopback HTTP allowed strictly in sandbox during test/harness
    process.env.NODE_ENV = 'test';
    assert.equal(validateTrustedFinancialUrl('http://127.0.0.1:4100/base', 'sandbox'), 'http://127.0.0.1:4100/base');

    let observedRedirect: string | undefined;
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      fetchCalled += 1;
      observedRedirect = init?.redirect;
      return new Response(JSON.stringify({ accessToken: 'tok-safe', expiresIn: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const tokenSvc = new Food99FinancialTokenService();
    await assert.rejects(
      () => tokenSvc.getAccessToken({ appId: 'a', appSecret: 'b', baseUrl: 'https://evil.example.com', environment: 'production' }),
      (err: unknown) => err instanceof Food99FinancialAuthError && err.code === 'FINANCIAL_UNTRUSTED_HOST',
    );
    assert.equal(fetchCalled, 0, 'Untrusted URL must fail before calling fetch');

    const tok = await tokenSvc.getAccessToken({
      appId: 'a',
      appSecret: 'b',
      baseUrl: 'http://127.0.0.1:4100',
      environment: 'sandbox',
    });
    assert.equal(tok, 'tok-safe');
    assert.equal(observedRedirect, 'error');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevProd === undefined) delete process.env.NINE9FOOD_FINANCIAL_API_BASE_URL;
    else process.env.NINE9FOOD_FINANCIAL_API_BASE_URL = prevProd;
    if (prevSandbox === undefined) delete process.env.NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL;
    else process.env.NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL = prevSandbox;
    if (prevLegacySandbox === undefined) delete process.env.NINE9FOOD_SANDBOX_BASE_URL;
    else process.env.NINE9FOOD_SANDBOX_BASE_URL = prevLegacySandbox;
    if (prevAllowed === undefined) delete process.env.NINE9FOOD_FINANCIAL_ALLOWED_HOSTS;
    else process.env.NINE9FOOD_FINANCIAL_ALLOWED_HOSTS = prevAllowed;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }
});

test('Contracts: preference schema rejects non-governed financialContractVersion field', () => {
  const ok = nine9foodFinancialPreferenceRequestSchema.safeParse({ financialApiEnabled: true });
  assert.equal(ok.success, true);

  const rejected = nine9foodFinancialPreferenceRequestSchema.safeParse({
    financialApiEnabled: true,
    financialContractVersion: 'v99',
  });
  assert.equal(rejected.success, false);
});

test('ReconciliationService: manual sync executes inline when worker is disabled and halts before fetch on pre-HTTP revocation', async () => {
  const prevApi = process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
  const prevWorker = process.env.NINE9FOOD_FINANCIAL_WORKER_ENABLED;
  const prevApp = process.env.NINE9FOOD_APP_ID;
  const prevSec = process.env.NINE9FOOD_CLIENT_SECRET;
  const prevBase = process.env.NINE9FOOD_FINANCIAL_API_BASE_URL;
  const originalFetch = globalThis.fetch;

  let revokePreHttp = false;
  let providerFetchCalls = 0;

  const fakeDb: any = {
    from: () => {
      const connRow = {
        id: 'conn-1',
        tenant_id: 't-1',
        store_id: 's-1',
        provider: '99food',
        environment: 'production',
        status: 'connected',
        enabled: true,
        external_store_id: '5001001',
        financial_authorized_environment: 'production',
        financial_authorized_external_store_id: '5001001',
        financial_authorized_app_id: 'app-1',
        financial_contract_version: 'v3',
        financial_api_enabled: true,
        financial_api_authorized: true,
      };
      const queryChain: any = {
        eq: () => queryChain,
        order: () => queryChain,
        limit: () => queryChain,
        maybeSingle: async () => ({ data: connRow, error: null }),
      };
      return {
        select: () => queryChain,
      };
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'enqueue_99food_financial_sync') {
        return {
          data: {
            runId: 'run-inline-1',
            status: 'pending',
            coalesced: false,
            connectionId: 'conn-1',
            startDate: args.p_start_date,
            endDate: args.p_end_date,
          },
          error: null,
        };
      }
      if (fn === 'claim_99food_financial_sync_run') {
        return {
          data: {
            claimed: true,
            run: {
              id: 'run-inline-1',
              tenantId: 't-1',
              storeId: 's-1',
              connectionId: 'conn-1',
              externalStoreId: '5001001',
              triggerSource: 'manual',
              startDate: '2026-11-01',
              endDate: '2026-11-01',
              attemptCount: 1,
              maxAttempts: 3,
              leaseToken: 'lease-inline-1',
              currentWindowIndex: 0,
              currentEndpoint: 'bill_detail',
              currentPageNo: 1,
            },
          },
          error: null,
        };
      }
      if (fn === 'assert_99food_financial_run_active') {
        if (revokePreHttp) {
          return { data: null, error: { message: 'financial_authorization_revoked' } };
        }
        return { data: { active: true, leaseToken: 'lease-inline-1' }, error: null };
      }
      if (fn === 'complete_99food_financial_sync_run') {
        return { data: { ok: true, runId: 'run-inline-1', status: 'completed' }, error: null };
      }
      if (fn === 'fail_99food_financial_sync_run') {
        return { data: { ok: true, status: args.p_retry_target_status ?? 'failed' }, error: null };
      }
      return { data: { ok: true }, error: null };
    },
  };

  const fakeAdapter: any = {
    getPlatformCredentials: () => ({ appId: 'app-1', appSecret: 'sec-1' }),
    hasPlatformCredentials: () => true,
    getBaseUrl: () => 'https://openapi.99food.com',
  };

  try {
    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'true';
    process.env.NINE9FOOD_FINANCIAL_WORKER_ENABLED = 'false';
    process.env.NINE9FOOD_APP_ID = 'app-1';
    process.env.NINE9FOOD_CLIENT_SECRET = 'sec-1';
    process.env.NINE9FOOD_FINANCIAL_API_BASE_URL = 'https://openapi.99food.com';

    globalThis.fetch = (async (input: string | URL | Request) => {
      providerFetchCalls += 1;
      const url = String(input);
      if (url.includes('/signIn')) {
        return new Response(JSON.stringify({ accessToken: 'tok-inline', expiresIn: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ errno: 0, data: { total_num: 0, total_page: 0, page_no: 1, page_size: 200, data: [] } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const svc = new Food99FinancialReconciliationService(
      { getAdminClient: () => fakeDb } as any,
      fakeAdapter,
      new Food99FinancialClientService(new Food99FinancialTokenService()),
    );

    const inlineRes = await svc.enqueueManualSync(
      't-1',
      's-1',
      {
        startDate: '2026-11-01',
        endDate: '2026-11-01',
      },
      'u-1',
    );
    assert.equal(inlineRes.executedInline, true);
    assert.equal(inlineRes.status, 'completed');
    assert.ok(providerFetchCalls > 0);

    providerFetchCalls = 0;
    revokePreHttp = true;
    const abortedRes = await svc.processNextSyncRun('worker-prehttp', 'run-inline-1');
    assert.equal(abortedRes.claimed, true);
    assert.equal(providerFetchCalls, 0, 'Pre-HTTP revocation check must stop all external provider HTTP calls');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevApi === undefined) delete process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
    else process.env.NINE9FOOD_FINANCIAL_API_ENABLED = prevApi;
    if (prevWorker === undefined) delete process.env.NINE9FOOD_FINANCIAL_WORKER_ENABLED;
    else process.env.NINE9FOOD_FINANCIAL_WORKER_ENABLED = prevWorker;
    if (prevApp === undefined) delete process.env.NINE9FOOD_APP_ID;
    else process.env.NINE9FOOD_APP_ID = prevApp;
    if (prevSec === undefined) delete process.env.NINE9FOOD_CLIENT_SECRET;
    else process.env.NINE9FOOD_CLIENT_SECRET = prevSec;
    if (prevBase === undefined) delete process.env.NINE9FOOD_FINANCIAL_API_BASE_URL;
    else process.env.NINE9FOOD_FINANCIAL_API_BASE_URL = prevBase;
  }
});

test('Food99FinancialClientService: extracts structured sanitized diagnostics for HTTP 400/401/429/500 and never leaks secrets', async () => {
  const originalFetch = globalThis.fetch;
  const creds = {
    appId: 'app-diag',
    appSecret: 'super-secret-value',
    baseUrl: 'https://openapi.99food.com',
    environment: 'production' as const,
  };

  const makeClient = () => {
    const tokenSvc = new Food99FinancialTokenService();
    const client = new Food99FinancialClientService(tokenSvc);
    const logged: unknown[] = [];
    (client as any).logger = {
      warn: (obj: unknown) => logged.push(obj),
      error: (obj: unknown) => logged.push(obj),
      debug: () => {},
      log: () => {},
    };
    return { client, logged };
  };

  let mockHandler: (url: string, attempt: number) => Response = () => new Response('', { status: 500 });
  let billAttempts = 0;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/signIn')) {
      return new Response(JSON.stringify({ accessToken: 'tok_diag_secret', expiresIn: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    billAttempts += 1;
    return mockHandler(url, billAttempts);
  }) as typeof fetch;

  try {
    // 1. HTTP 400 with errno + errmsg + trace header
    {
      const { client, logged } = makeClient();
      mockHandler = () =>
        new Response(JSON.stringify({ errno: 40012, errmsg: 'invalid acceptor_code format' }), {
          status: 400,
          headers: { 'content-type': 'application/json', 'x-trace-id': 'tr-99-001' },
        });
      await assert.rejects(
        () =>
          client.fetchBillDetailPage({
            credentials: creds,
            acceptorCode: '5764608533723874210',
            startDate: '2026-11-20',
            endDate: '2026-11-22',
            pageNo: 1,
            pageSize: 200,
            timeoutMs: 5000,
          }),
        (err: unknown) =>
          err instanceof Food99FinancialApiError &&
          err.code === 'FINANCIAL_API_ERRNO_40012' &&
          err.retryable === false &&
          err.statusCode === 400 &&
          err.message.includes('HTTP 400') &&
          err.message.includes('errno=40012') &&
          err.message.includes('invalid acceptor_code format') &&
          err.message.includes('trace=tr-99-001'),
      );
      assert.equal(logged.length, 1);
      const entry = logged[0] as Record<string, unknown>;
      assert.equal(entry.storeId, '5764…4210');
      assert.equal(entry.httpStatus, 400);
      assert.equal(entry.errno, 40012);
      assert.equal(entry.providerTraceId, 'tr-99-001');
    }

    // 2. HTTP 400 with error_code and message
    {
      const { client } = makeClient();
      mockHandler = () =>
        new Response(JSON.stringify({ error_code: 'INVALID_PARAM', message: 'start_date out of window' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      await assert.rejects(
        () =>
          client.fetchBillDetailPage({
            credentials: creds,
            acceptorCode: '5764608533723874210',
            startDate: '2026-11-20',
            endDate: '2026-11-22',
            pageNo: 1,
            pageSize: 200,
            timeoutMs: 5000,
          }),
        (err: unknown) =>
          err instanceof Food99FinancialApiError &&
          err.code === 'FINANCIAL_API_CODE_INVALID_PARAM' &&
          err.message.includes('code=INVALID_PARAM') &&
          err.message.includes('start_date out of window'),
      );
    }

    // 3. HTTP 400 with alternative nested envelope
    {
      const { client } = makeClient();
      mockHandler = () =>
        new Response(
          JSON.stringify({
            error: { code: 'SCOPE_MISSING', message: 'merchant financial permission required', traceId: 'nested-tr-2' },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      await assert.rejects(
        () =>
          client.fetchBillDetailPage({
            credentials: creds,
            acceptorCode: '5764608533723874210',
            startDate: '2026-11-20',
            endDate: '2026-11-22',
            pageNo: 1,
            pageSize: 200,
            timeoutMs: 5000,
          }),
        (err: unknown) =>
          err instanceof Food99FinancialApiError &&
          err.code === 'FINANCIAL_API_CODE_SCOPE_MISSING' &&
          err.message.includes('merchant financial permission required') &&
          err.message.includes('trace=nested-tr-2'),
      );
    }

    // 4. HTTP 400 without valid JSON: never leaks arbitrary non-JSON body text
    {
      const { client, logged } = makeClient();
      mockHandler = () =>
        new Response('Bad Request: Bearer secret_abc123 cookie=session_xyz admin@kigula.com', {
          status: 400,
          headers: { 'content-type': 'text/plain', 'x-trace-id': 'tr-nonjson-400' },
        });
      await assert.rejects(
        () =>
          client.fetchBillDetailPage({
            credentials: creds,
            acceptorCode: '5764608533723874210',
            startDate: '2026-11-20',
            endDate: '2026-11-22',
            pageNo: 1,
            pageSize: 200,
            timeoutMs: 5000,
          }),
        (err: unknown) =>
          err instanceof Food99FinancialApiError &&
          err.code === 'FINANCIAL_API_HTTP_400' &&
          err.retryable === false &&
          err.message.includes('HTTP 400') &&
          err.message.includes('non_json_response') &&
          err.message.includes('trace=tr-nonjson-400') &&
          err.message.includes('ct=text/plain') &&
          !err.message.includes('secret_abc123') &&
          !err.message.includes('session_xyz') &&
          !err.message.includes('admin@kigula.com'),
      );
      const logStr = JSON.stringify(logged);
      assert.equal(logStr.includes('secret_abc123'), false);
      assert.equal(logStr.includes('session_xyz'), false);
      assert.equal(logStr.includes('admin@kigula.com'), false);
      assert.equal(logStr.includes('super-secret-value'), false);
    }

    // 5. HTTP 401 (persisting after refresh), 429 (with Retry-After), and 500 (retryable)
    {
      const { client } = makeClient();
      mockHandler = () =>
        new Response(JSON.stringify({ message: 'token expired' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      await assert.rejects(
        () =>
          client.fetchBillDetailPage({
            credentials: creds,
            acceptorCode: '5764608533723874210',
            startDate: '2026-11-20',
            endDate: '2026-11-22',
            pageNo: 1,
            pageSize: 200,
            timeoutMs: 5000,
          }),
        (err: unknown) =>
          err instanceof Food99FinancialApiError &&
          err.code === 'FINANCIAL_API_UNAUTHORIZED' &&
          err.retryable === false &&
          err.message.includes('HTTP 401'),
      );

      mockHandler = () =>
        new Response(JSON.stringify({ errno: 429, errmsg: 'too many requests' }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '15' },
        });
      await assert.rejects(
        () =>
          client.fetchBillDetailPage({
            credentials: creds,
            acceptorCode: '5764608533723874210',
            startDate: '2026-11-20',
            endDate: '2026-11-22',
            pageNo: 1,
            pageSize: 200,
            timeoutMs: 5000,
          }),
        (err: unknown) =>
          err instanceof Food99FinancialApiError &&
          err.code === 'FINANCIAL_API_RATE_LIMITED' &&
          err.retryable === true &&
          err.retryAfterMs === 15000,
      );

      mockHandler = () =>
        new Response(JSON.stringify({ errno: 5001, errmsg: 'upstream error' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      await assert.rejects(
        () =>
          client.fetchBillDetailPage({
            credentials: creds,
            acceptorCode: '5764608533723874210',
            startDate: '2026-11-20',
            endDate: '2026-11-22',
            pageNo: 1,
            pageSize: 200,
            timeoutMs: 5000,
          }),
        (err: unknown) =>
          err instanceof Food99FinancialApiError &&
          err.code === 'FINANCIAL_API_ERRNO_5001' &&
          err.retryable === true,
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('ReconciliationService: persists sanitized HTTP 400 diagnostics in fail_99food_financial_sync_run, logs error, ignores operational NINE9FOOD_BASE_URL, and never touches orders', async () => {
  const prevApi = process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
  const prevApp = process.env.NINE9FOOD_APP_ID;
  const prevSec = process.env.NINE9FOOD_CLIENT_SECRET;
  const prevFinBase = process.env.NINE9FOOD_FINANCIAL_API_BASE_URL;
  const prevOpBase = process.env.NINE9FOOD_BASE_URL;
  const originalFetch = globalThis.fetch;

  const capturedFailArgs: Record<string, unknown>[] = [];
  const requestedUrls: string[] = [];

  const fakeDb: any = {
    from: () => {
      const connRow = {
        id: 'conn-kigula',
        tenant_id: 't-kigula',
        store_id: 's-kigula',
        provider: '99food',
        environment: 'production',
        status: 'connected',
        enabled: true,
        external_store_id: '5764608533723874210',
        financial_authorized_environment: 'production',
        financial_authorized_external_store_id: '5764608533723874210',
        financial_authorized_app_id: 'app-kigula',
        financial_contract_version: 'v3',
        financial_api_enabled: true,
        financial_api_authorized: true,
      };
      const chain: any = {
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({ data: connRow, error: null }),
      };
      return {
        select: () => chain,
        insert: () => {
          throw new Error('Must never mutate orders or other tables on financial HTTP 400');
        },
        update: () => {
          throw new Error('Must never mutate orders on financial HTTP 400');
        },
      };
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'claim_99food_financial_sync_run') {
        return {
          data: {
            claimed: true,
            run: {
              id: 'run-400-1',
              tenantId: 't-kigula',
              storeId: 's-kigula',
              connectionId: 'conn-kigula',
              externalStoreId: '5764608533723874210',
              triggerSource: 'manual',
              startDate: '2026-11-20',
              endDate: '2026-11-22',
              attemptCount: 1,
              maxAttempts: 3,
              leaseToken: 'lease-400-1',
              currentWindowIndex: 0,
              currentEndpoint: 'bill_detail',
              currentPageNo: 1,
            },
          },
          error: null,
        };
      }
      if (fn === 'assert_99food_financial_run_active') {
        return { data: { active: true, leaseToken: 'lease-400-1' }, error: null };
      }
      if (fn === 'fail_99food_financial_sync_run') {
        capturedFailArgs.push(args);
        return { data: { ok: true, status: 'failed' }, error: null };
      }
      return { data: { ok: true }, error: null };
    },
  };

  try {
    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'true';
    process.env.NINE9FOOD_APP_ID = 'app-kigula';
    process.env.NINE9FOOD_CLIENT_SECRET = 'sec-kigula';
    delete process.env.NINE9FOOD_FINANCIAL_API_BASE_URL;
    process.env.NINE9FOOD_BASE_URL = 'https://operational.override.invalid';

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('/signIn')) {
        return new Response(JSON.stringify({ accessToken: 'tok_kigula', expiresIn: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ errno: 40099, errmsg: 'shop permission invalid Bearer leaked_tok' }),
        { status: 400, headers: { 'content-type': 'application/json', 'x-trace-id': 'kig-tr-400' } },
      );
    }) as typeof fetch;

    const client = new Food99FinancialClientService(new Food99FinancialTokenService());
    const svc = new Food99FinancialReconciliationService(
      { getAdminClient: () => fakeDb } as any,
      {
        getPlatformCredentials: () => ({ appId: 'app-kigula', appSecret: 'sec-kigula' }),
        hasPlatformCredentials: () => true,
        getBaseUrl: () => 'https://operational.override.invalid',
      } as any,
      client,
    );
    const serviceLogs: unknown[] = [];
    (svc as any).logger = {
      error: (obj: unknown) => serviceLogs.push(obj),
      warn: () => {},
      log: () => {},
    };

    const res = await svc.processNextSyncRun('worker-diag', 'run-400-1');
    assert.equal(res.status, 'failed');
    assert.ok(
      requestedUrls.every((u) => u.startsWith('https://openapi.99food.com/')),
      `Financial requests must use https://openapi.99food.com regardless of operational URL: ${JSON.stringify(requestedUrls)}`,
    );
    assert.equal(capturedFailArgs.length, 1);
    assert.equal(capturedFailArgs[0].p_error_code, 'FINANCIAL_API_ERRNO_40099');
    const persistedMsg = String(capturedFailArgs[0].p_error_message ?? '');
    assert.ok(persistedMsg.includes('HTTP 400'));
    assert.ok(persistedMsg.includes('errno=40099'));
    assert.ok(persistedMsg.includes('kig-tr-400'));
    assert.equal(persistedMsg.includes('leaked_tok'), false);
    assert.equal(serviceLogs.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevApi === undefined) delete process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
    else process.env.NINE9FOOD_FINANCIAL_API_ENABLED = prevApi;
    if (prevApp === undefined) delete process.env.NINE9FOOD_APP_ID;
    else process.env.NINE9FOOD_APP_ID = prevApp;
    if (prevSec === undefined) delete process.env.NINE9FOOD_CLIENT_SECRET;
    else process.env.NINE9FOOD_CLIENT_SECRET = prevSec;
    if (prevFinBase === undefined) delete process.env.NINE9FOOD_FINANCIAL_API_BASE_URL;
    else process.env.NINE9FOOD_FINANCIAL_API_BASE_URL = prevFinBase;
    if (prevOpBase === undefined) delete process.env.NINE9FOOD_BASE_URL;
    else process.env.NINE9FOOD_BASE_URL = prevOpBase;
  }
});

test('ReconciliationService: Kigula Delivery identity regression (19-digit shop_id vs UUID app_shop_id, legacy conn.id evidence, third-party rejection, and no cash/DRE/order side effects)', async () => {
  const prevApi = process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
  const prevApp = process.env.NINE9FOOD_APP_ID;
  const prevSec = process.env.NINE9FOOD_CLIENT_SECRET;
  const originalFetch = globalThis.fetch;

  const KIGULA_TENANT = 'bcef8278-6f97-4771-9aca-eca443e956c7';
  const KIGULA_STORE = '0fb3ab67-2203-46b8-96d6-4b066506bfcc';
  const KIGULA_CONN = 'bd21c6e1-42c5-4cfb-a2ad-67b76b691e0d';
  const KIGULA_SHOP_ID = '5764608533723874210';

  async function runScenario(opts: {
    auditAppShopId: string | null;
    authorizedAppShopId: string | null;
    runAuthorizedAppShopId?: string | null;
  }) {
    const sentRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const upsertedBills: Record<string, unknown>[] = [];
    const upsertedSettlements: Record<string, unknown>[] = [];
    const failedCalls: Record<string, unknown>[] = [];

    const fakeDb: any = {
      from: (table: string) => {
        if (table === 'orders' || table === 'cash_transactions' || table === 'cash_registers') {
          throw new Error(`Must never access operational/cash table ${table}`);
        }
        const chain: any = {
          eq: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => {
            if (table === 'integration_connections') {
              return {
                data: {
                  id: KIGULA_CONN,
                  tenant_id: KIGULA_TENANT,
                  store_id: KIGULA_STORE,
                  provider: '99food',
                  environment: 'production',
                  status: 'connected',
                  enabled: true,
                  external_store_id: KIGULA_SHOP_ID,
                  financial_authorized_environment: 'production',
                  financial_authorized_external_store_id: KIGULA_SHOP_ID,
                  financial_authorized_app_id: 'app-kigula',
                  financial_authorized_app_shop_id: opts.authorizedAppShopId,
                  financial_contract_version: 'v3',
                  financial_api_enabled: true,
                  financial_api_authorized: true,
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
          then: (resolve: (v: unknown) => void) => {
            if (table === 'integration_audit_logs') {
              resolve({
                data: opts.auditAppShopId
                  ? [
                      {
                        action: 'self_service_shop_bound',
                        details: {
                          externalStoreId: KIGULA_SHOP_ID,
                          appShopId: opts.auditAppShopId,
                        },
                        created_at: '2026-11-25T05:01:48Z',
                      },
                    ]
                  : [],
                error: null,
              });
              return;
            }
            resolve({ data: [], error: null });
          },
        };
        return {
          select: () => chain,
          insert: () => {
            throw new Error(`Unexpected insert on ${table}`);
          },
          update: () => {
            throw new Error(`Unexpected update on ${table}`);
          },
        };
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === 'claim_99food_financial_sync_run') {
          return {
            data: {
              claimed: true,
              run: {
                id: 'run-kigula-1',
                tenantId: KIGULA_TENANT,
                storeId: KIGULA_STORE,
                connectionId: KIGULA_CONN,
                externalStoreId: KIGULA_SHOP_ID,
                authorizedAppShopId: opts.runAuthorizedAppShopId ?? opts.authorizedAppShopId,
                triggerSource: 'manual',
                startDate: '2026-11-20',
                endDate: '2026-11-22',
                attemptCount: 1,
                maxAttempts: 3,
                leaseToken: 'lease-kigula-1',
                currentWindowIndex: 0,
                currentEndpoint: 'bill_detail',
                currentPageNo: 1,
              },
            },
            error: null,
          };
        }
        if (fn === 'assert_99food_financial_run_active') {
          return { data: { active: true }, error: null };
        }
        if (fn === 'upsert_99food_financial_bill_entry') {
          upsertedBills.push(args);
          return { data: { created: true, revised: false }, error: null };
        }
        if (fn === 'upsert_99food_financial_settlement') {
          upsertedSettlements.push(args);
          return { data: { created: true, updated: false, discrepancy: false }, error: null };
        }
        if (fn === 'refresh_99food_settlement_compositions') {
          return { data: { discrepanciesDetected: 0 }, error: null };
        }
        if (fn === 'associate_99food_financial_bill_orders') {
          return { data: 0, error: null };
        }
        if (fn === 'complete_99food_financial_sync_run') {
          return { data: { ok: true, status: 'completed' }, error: null };
        }
        if (fn === 'fail_99food_financial_sync_run') {
          failedCalls.push(args);
          return { data: { ok: true, status: 'failed' }, error: null };
        }
        return { data: { ok: true }, error: null };
      },
    };

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      sentRequests.push({ url, body: parsedBody });
      if (url.includes('/signIn')) {
        return new Response(JSON.stringify({ accessToken: 'tok_kigula_ok', expiresIn: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/getShopBillDetail')) {
        return new Response(
          JSON.stringify({
            errno: 0,
            data: {
              page_no: 1,
              total_page: 1,
              data: [
                {
                  orderId: '99-ord-1',
                  shopId: KIGULA_SHOP_ID,
                  orderType: 1,
                  dayPaymentID: 'dp-1',
                  businessTime: '1732100000',
                  orderAmount: 5000,
                  settlementAmount: 4200,
                  commissionAmount: 800,
                  currency: 'BRL',
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/getShopBillWeek')) {
        return new Response(
          JSON.stringify({
            errno: 0,
            data: {
              page_no: 1,
              total_page: 1,
              data: [
                {
                  weekPaymentId: 'wp-1',
                  shopId: KIGULA_SHOP_ID,
                  withdrawDate: '2026-11-21',
                  settleStartDate: '2026-11-20',
                  settleEndDate: '2026-11-20',
                  withdrawAmount: 4200,
                  currency: 'BRL',
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    const client = new Food99FinancialClientService(new Food99FinancialTokenService());
    const svc = new Food99FinancialReconciliationService(
      { getAdminClient: () => fakeDb } as any,
      {
        getPlatformCredentials: () => ({ appId: 'app-kigula', appSecret: 'sec-kigula' }),
        hasPlatformCredentials: () => true,
      } as any,
      client,
    );
    (svc as any).logger = { error: () => {}, warn: () => {}, log: () => {} };

    const result = await svc.processNextSyncRun('worker-kigula', 'run-kigula-1');
    return { result, sentRequests, upsertedBills, upsertedSettlements, failedCalls };
  }

  try {
    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'true';
    process.env.NINE9FOOD_APP_ID = 'app-kigula';
    process.env.NINE9FOOD_CLIENT_SECRET = 'sec-kigula';

    // 1. Canonical Kigula Delivery case: app_shop_id=storeId (UUID), shop_id=5764608533723874210 (19 digits)
    {
      const out = await runScenario({
        auditAppShopId: KIGULA_STORE,
        authorizedAppShopId: KIGULA_STORE,
      });
      assert.equal(out.result.status, 'completed', JSON.stringify(out.failedCalls));
      const billReq = out.sentRequests.find((r) => r.url.includes('/getShopBillDetail'));
      const weekReq = out.sentRequests.find((r) => r.url.includes('/getShopBillWeek'));
      assert.equal(billReq?.body.acceptor_code, KIGULA_STORE);
      assert.equal(weekReq?.body.acceptor_code, KIGULA_STORE);
      assert.equal(out.upsertedBills.length, 1);
      assert.equal(out.upsertedBills[0].p_external_store_id, KIGULA_SHOP_ID);
      assert.equal(out.upsertedSettlements.length, 1);
      assert.equal(out.upsertedSettlements[0].p_external_store_id, KIGULA_SHOP_ID);
    }

    // 2. Evidenced legacy connection.id binding in self_service_shop_bound
    {
      const out = await runScenario({
        auditAppShopId: KIGULA_CONN,
        authorizedAppShopId: KIGULA_CONN,
      });
      assert.equal(out.result.status, 'completed');
      const billReq = out.sentRequests.find((r) => r.url.includes('/getShopBillDetail'));
      const weekReq = out.sentRequests.find((r) => r.url.includes('/getShopBillWeek'));
      assert.equal(billReq?.body.acceptor_code, KIGULA_CONN);
      assert.equal(weekReq?.body.acceptor_code, KIGULA_CONN);
    }

    // 3. Third-party app_shop_id in audit log is rejected before any provider call
    {
      const out = await runScenario({
        auditAppShopId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        authorizedAppShopId: KIGULA_STORE,
      });
      assert.equal(out.result.status, 'failed');
      assert.equal(out.sentRequests.length, 0);
      assert.equal(out.failedCalls[0].p_error_code, 'FINANCIAL_APP_SHOP_ID_MISMATCH');
    }

    // 4. Changed authorizedAppShopId invalidates execution before calling provider
    {
      const out = await runScenario({
        auditAppShopId: KIGULA_STORE,
        authorizedAppShopId: KIGULA_CONN,
      });
      assert.equal(out.result.status, 'failed');
      assert.equal(out.sentRequests.length, 0);
      assert.equal(out.failedCalls[0].p_error_code, 'FINANCIAL_AUTHORIZATION_REVOKED');
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (prevApi === undefined) delete process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
    else process.env.NINE9FOOD_FINANCIAL_API_ENABLED = prevApi;
    if (prevApp === undefined) delete process.env.NINE9FOOD_APP_ID;
    else process.env.NINE9FOOD_APP_ID = prevApp;
    if (prevSec === undefined) delete process.env.NINE9FOOD_CLIENT_SECRET;
    else process.env.NINE9FOOD_CLIENT_SECRET = prevSec;
  }
});

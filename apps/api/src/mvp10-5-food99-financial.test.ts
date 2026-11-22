import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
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
    const creds = { appId: 'app-1', appSecret: 'sec-1', baseUrl: 'https://sandbox.99food.test' };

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
          baseUrl: 'https://sandbox.99food.test',
        }),
      (err: unknown) =>
        err instanceof Food99FinancialAuthError && err.code === 'FINANCIAL_TOKEN_INVALID_EXPIRY',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Lossless JSON parser preserves long 64-bit IDs and negative decimal amounts', () => {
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
        "orderAmount": 123.45,
        "settlementAmount": -4.50,
        "commissionAmount": -18.25,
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
    const creds = { appId: 'app-1', appSecret: 'sec-1', baseUrl: 'https://sandbox.99food.test' };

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
                        financial_contract_version: payload.financial_contract_version,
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
    getBaseUrl: () => 'https://sandbox.99food.test',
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
      { financialApiEnabled: true, financialContractVersion: 'v3' },
      'u-1',
    );
    assert.equal(pref.financialApiEnabled, true);
    assert.equal(pref.financialApiAuthorized, false);
    assert.equal('financial_api_authorized' in (updatedFields ?? {}), false);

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
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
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
    getBaseUrl: () => 'https://sandbox.99food.test',
  };

  try {
    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'true';
    process.env.NINE9FOOD_APP_ID = 'app-1';
    process.env.NINE9FOOD_CLIENT_SECRET = 'sec-1';
    process.env.NINE9FOOD_FINANCIAL_API_BASE_URL = 'https://sandbox.99food.test';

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
            '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":1,"page_size":200,"data":[{"orderId":99001122334455667788,"orderType":1,"businessTime":"1763700000000","dayPaymentID":770011223344556677,"orderAmount":50.0}]}}',
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":1,"page_size":200,"data":[{"orderId":99001122334455667788,"orderType":1,"businessTime":"1763700000000","dayPaymentID":770011223344556677,"orderAmount":50.0,"settlementAmount":42.0,"commissionAmount":-8.0}]}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (mode === 'missing_date') {
        return new Response(
          '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":1,"page_size":200,"data":[{"weekPaymentId":880011223344556677,"shopId":5001001,"withdrawAmount":42.0,"dayPaymentIDList":[770011223344556677]}]}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (mode === 'shop_mismatch') {
        return new Response(
          '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":1,"page_size":200,"data":[{"weekPaymentId":880011223344556677,"shopId":9999999,"withdrawAmount":42.0,"withdrawDate":"2026-11-06","settleStartDate":"2026-11-01","settleEndDate":"2026-11-05"}]}}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        '{"errno":0,"data":{"total_num":1,"total_page":1,"page_no":1,"page_size":200,"data":[{"weekPaymentId":880011223344556677,"shopId":5001001,"withdrawAmount":42.0,"withdrawDate":"2026-11-06","settleStartDate":"2026-11-01","settleEndDate":"2026-11-05","dayPaymentIDList":[770011223344556677]}]}}',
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

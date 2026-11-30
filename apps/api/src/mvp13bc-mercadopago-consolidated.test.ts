import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  computePixSplit,
  createChargeCommissionSnapshot,
  MERCADO_PAGO_DEFAULT_CAPABILITIES,
  resolveEffectiveCommissionRule,
} from '@saas/contracts';
import { MercadoPagoPixProvider } from './modules/payments/mercado-pago.pix.provider.js';
import { MercadoPagoFinanceBridgeService } from './modules/payments/mercado-pago-finance-bridge.service.js';
import { PixPaymentsService } from './modules/payments/pix-payments.service.js';
import { PaymentProviderRegistry } from './modules/payments/payment-provider.registry.js';

test('MVP-13B/C: nativeSplit permanece unknown por padrão', () => {
  assert.equal(MERCADO_PAGO_DEFAULT_CAPABILITIES.nativeSplit, 'unknown');
});

test('MVP-13B/C: comissão percentual e híbrida calculam centavos inteiros com snapshot imutável', () => {
  const pctRule = resolveEffectiveCommissionRule({
    rules: [
      {
        ruleId: 'pix_pct',
        version: 1,
        scope: 'global',
        tenantId: null,
        enabled: true,
        feeType: 'percentage',
        feeCents: 0,
        feeBps: 150, // 1.50%
        currency: 'BRL',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        createdByPlatformUserId: 'admin-1',
        reason: 'Teste percentual',
      },
    ],
    tenantId: 'tenant-1',
    at: '2026-11-25T12:00:00.000Z',
  });
  const pctSnap = createChargeCommissionSnapshot({
    rule: pctRule,
    tenantId: 'tenant-1',
    capturedAt: '2026-11-25T12:00:00.000Z',
  });
  const pctSplit = computePixSplit({
    grossCents: 5000,
    gatewayFeeCents: 50,
    eligible: true,
    tenantId: 'tenant-1',
    commissionSnapshot: pctSnap,
  });
  assert.equal(pctSplit.platformCommissionCents, 75);
  assert.equal(pctSplit.restaurantNetCents, 4875);

  const hybridSnap = createChargeCommissionSnapshot({
    rule: {
      ...pctRule,
      ruleId: 'pix_hybrid',
      feeType: 'hybrid',
      feeCents: 20,
      feeBps: 100, // 1.00%
    },
    tenantId: 'tenant-1',
    capturedAt: '2026-11-25T12:00:00.000Z',
  });
  const hybridSplit = computePixSplit({
    grossCents: 5000,
    gatewayFeeCents: 50,
    eligible: true,
    tenantId: 'tenant-1',
    commissionSnapshot: hybridSnap,
  });
  assert.equal(hybridSplit.platformCommissionCents, 70);
  assert.equal(hybridSplit.restaurantNetCents, 4880);
});

test('MVP-13B/C: OAuth production não envia test_token=true e Release Report assíncrono funciona com mock', async () => {
  const requests: Array<{ url: string; body?: string }> = [];
  const provider = new MercadoPagoPixProvider({
    clientId: 'mp-app-1',
    clientSecret: 'mp-secret-1',
    redirectUri: 'https://app.pedehub.com/integrations/mercadopago/callback',
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.endsWith('/oauth/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'APP_USR-prod-token',
            refresh_token: 'TG-prod-refresh',
            expires_in: 21600,
            scope: 'offline_access read write',
            user_id: 998877,
            live_mode: true,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/account/release_report')) {
        return new Response(JSON.stringify({ id: 'task-123', status: 'pending' }), { status: 200 });
      }
      if (url.endsWith('/v1/account/release_report/task/task-123')) {
        return new Response(
          JSON.stringify({ id: 'task-123', status: 'ready', file_name: 'rel-123.csv' }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/account/release_report/rel-123.csv')) {
        return new Response('DATE;SOURCE_ID;RECORD_TYPE;GROSS_AMOUNT\n', { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch,
  });

  const prodOAuth = await provider.exchangeAuthorizationCode({
    code: 'auth-code-1',
    environment: 'production',
  });
  assert.equal(prodOAuth.ok, true);
  if (prodOAuth.ok) {
    assert.equal(prodOAuth.value.liveMode, true);
    assert.equal(prodOAuth.value.userId, '998877');
  }
  assert.equal(requests[0]?.body?.includes('test_token'), false);

  const taskRes = await provider.createSettlementReport(
    {
      reportType: 'release_report',
      beginDate: '2026-11-01T00:00:00Z',
      endDate: '2026-11-25T23:59:59Z',
    },
    { sellerAccessToken: 'tok-1' },
  );
  assert.equal(taskRes.ok, true);
  if (taskRes.ok) {
    assert.equal(taskRes.value.taskId, 'task-123');
  }

  const pollRes = await provider.getSettlementReportTask('task-123', { sellerAccessToken: 'tok-1' });
  assert.equal(pollRes.ok, true);
  if (pollRes.ok) {
    assert.equal(pollRes.value.status, 'ready');
    assert.equal(pollRes.value.fileName, 'rel-123.csv');
  }

  const dlRes = await provider.downloadSettlementReport('rel-123.csv', {
    sellerAccessToken: 'tok-1',
  });
  assert.equal(dlRes.ok, true);
  if (dlRes.ok) {
    assert.equal(dlRes.value.format, 'csv');
  }
});

test('MVP-13B/C: createPublicOnlinePixCharge falha fechado quando ONLINE_PIX_CHECKOUT_ENABLED != true', async () => {
  const prev = process.env.ONLINE_PIX_CHECKOUT_ENABLED;
  process.env.ONLINE_PIX_CHECKOUT_ENABLED = 'false';
  try {
    const svc = new PixPaymentsService({ getAdminClient: () => ({}) } as any, new PaymentProviderRegistry());
    await assert.rejects(
      () => svc.createPublicOnlinePixCharge('00000000-0000-4000-8000-000000000001'),
      (err: unknown) => err instanceof ForbiddenException,
    );
  } finally {
    if (prev === undefined) delete process.env.ONLINE_PIX_CHECKOUT_ENABLED;
    else process.env.ONLINE_PIX_CHECKOUT_ENABLED = prev;
  }
});

test('MVP-13B/C: MercadoPagoFinanceBridgeService respeita shadow mode e enfileira partidas dobradas canônicas quando habilitado', async () => {
  const insertedOutbox: any[] = [];
  const chargeUpdates: any[] = [];
  let chargeRow: Record<string, any> = {
    receivable_account_id: null,
    wallet_account_id: null,
    gross_cents: 5000,
    commission_cents: 20,
    settled_at: null,
  };
  const fakeDb: any = {
    from: (table: string) => {
      if (table === 'payment_charges') {
        let nullGuardCol: string | null = null;
        let pendingUpdate: any = null;
        const applyUpdate = () => {
          if (pendingUpdate) {
            if (!nullGuardCol || chargeRow[nullGuardCol] === null) {
              chargeUpdates.push(pendingUpdate);
              chargeRow = { ...chargeRow, ...pendingUpdate };
            }
            pendingUpdate = null;
          }
          return { data: chargeRow, error: null };
        };
        const q: any = {
          select: () => {
            applyUpdate();
            return q;
          },
          eq: () => q,
          is: (col: string, val: any) => {
            if (val === null) nullGuardCol = col;
            return q;
          },
          maybeSingle: async () => applyUpdate(),
          update: (vals: any) => {
            pendingUpdate = vals;
            return q;
          },
          then: (resolve: any, reject: any) => Promise.resolve(applyUpdate()).then(resolve, reject),
        };
        return q;
      }
      if (table === 'finance_ledger_transactions') {
        const q: any = {
          select: () => q,
          eq: () => q,
          like: () => q,
          limit: async () => ({ data: [], error: null }),
        };
        return q;
      }
      if (table === 'payment_financial_sync_tasks') {
        const q: any = {
          update: () => q,
          eq: () => q,
          select: async () => ({ data: [{ id: 'task-1' }], error: null }),
          upsert: async () => ({ error: null }),
        };
        return q;
      }
      if (table === 'finance_ledger_outbox') {
        let filterDomain: string | null = null;
        let filterPrefix: string | null = null;
        const q: any = {
          select: () => q,
          eq: (col: string, val: any) => {
            if (col === 'origin_domain') filterDomain = val;
            return q;
          },
          like: (col: string, pattern: string) => {
            if (col === 'semantic_key') filterPrefix = pattern.replace(/%$/, '');
            return Promise.resolve({
              data: insertedOutbox.filter(
                (r) =>
                  (!filterDomain || r.origin_domain === filterDomain)
                  && (!filterPrefix || String(r.semantic_key).startsWith(filterPrefix)),
              ),
              error: null,
            });
          },
          upsert: async (row: any) => {
            const idx = insertedOutbox.findIndex((r) => r.semantic_key === row.semantic_key);
            if (idx >= 0) insertedOutbox[idx] = row;
            else insertedOutbox.push(row);
            return { error: null };
          },
        };
        return q;
      }
      return {
        upsert: async (row: any) => {
          if (table === 'finance_ledger_outbox') insertedOutbox.push(row);
          return { error: null };
        },
      };
    },
  };

  const disabledBridge = new MercadoPagoFinanceBridgeService(
    { getAdminClient: () => fakeDb } as any,
    { isStorePostingEnabled: async () => false } as any,
    {} as any,
  );
  const resDisabled = await disabledBridge.onPixChargeConfirmed({
    tenantId: 't1',
    storeId: 's1',
    chargeId: 'c1',
    orderId: 'o1',
    grossCents: 5000,
    commissionCents: 20,
    providerCode: 'mercado_pago',
    confirmedAt: '2026-11-25T12:00:00.000Z',
  });
  assert.equal(resDisabled.enqueued, false);
  assert.equal(resDisabled.reason, 'ledger_posting_disabled');
  assert.equal(insertedOutbox.length, 0);

  const enabledBridge = new MercadoPagoFinanceBridgeService(
    { getAdminClient: () => fakeDb } as any,
    { isStorePostingEnabled: async () => true } as any,
    {
      resolveDestinationForContext: async (params: any) => ({
        matched: true,
        rule: {
          destinationAccountId:
            params.receiptModality === 'settlement' ? 'acc-wallet-mp' : 'acc-gateway-rec',
          destinationAccountType:
            params.receiptModality === 'settlement' ? 'digital_wallet' : 'gateway_receivable',
        },
        issueId: null,
      }),
    } as any,
  );

  const resConfirm = await enabledBridge.onPixChargeConfirmed({
    tenantId: 't1',
    storeId: 's1',
    chargeId: 'c1',
    orderId: 'o1',
    grossCents: 5000,
    commissionCents: 20,
    providerCode: 'mercado_pago',
    confirmedAt: '2026-11-25T12:00:00.000Z',
  });
  assert.equal(resConfirm.enqueued, true);
  assert.equal(insertedOutbox[0]?.semantic_key, 'mp_pix_confirm:c1');
  assert.equal(insertedOutbox[0]?.payload_json?.p_entries[0]?.accountId, 'acc-gateway-rec');
  assert.equal(insertedOutbox[0]?.payload_json?.p_entries[0]?.amountCents, 4980);
  assert.equal(insertedOutbox[0]?.payload_json?.p_entries[1]?.nominalCode, 'EXPENSE_OPERATIONAL');
  assert.equal(insertedOutbox[0]?.payload_json?.p_entries[1]?.amountCents, 20);
  assert.equal(insertedOutbox[0]?.payload_json?.p_entries[2]?.nominalCode, 'REVENUE_SALES');
  assert.equal(insertedOutbox[0]?.payload_json?.p_entries[2]?.amountCents, 5000);

  const resRelease = await enabledBridge.onPixChargeReleased({
    tenantId: 't1',
    storeId: 's1',
    chargeId: 'c1',
    settledMerchantNetCents: 4930,
    gatewayFeeCents: 50,
    settledPlatformCommissionCents: 20,
    settlementReference: 'stl-1',
    settledAt: '2026-11-26T12:00:00.000Z',
    providerCode: 'mercado_pago',
  });
  assert.equal(resRelease.enqueued, true);
  assert.equal(insertedOutbox[1]?.semantic_key, 'mp_pix_fee:c1:total:50');
  assert.equal(insertedOutbox[1]?.payload_json?.p_entries[0]?.nominalCode, 'EXPENSE_OPERATIONAL');
  assert.equal(insertedOutbox[1]?.payload_json?.p_entries[0]?.amountCents, 50);
  assert.equal(insertedOutbox[2]?.semantic_key, 'mp_pix_release:c1:net:4930');
  assert.equal(insertedOutbox[2]?.payload_json?.p_entries[0]?.accountId, 'acc-gateway-rec');
  assert.equal(insertedOutbox[2]?.payload_json?.p_entries[0]?.isRevenueImpact, false);
  assert.equal(insertedOutbox[2]?.payload_json?.p_entries[1]?.accountId, 'acc-wallet-mp');
  assert.equal(insertedOutbox[2]?.payload_json?.p_entries[1]?.balanceBucket, 'available');
});

test('MVP-13B/C: MercadoPagoFinanceBridgeService preserva destino histórico, aplica delta de taxa em revisões e não conclui tarefa em erro', async () => {
  const insertedOutbox: any[] = [];
  let failOutboxOnce = true;
  let chargeRow: Record<string, any> = {
    id: 'c1',
    tenant_id: 't1',
    store_id: 's1',
    order_id: 'o1',
    provider_code: 'mercado_pago',
    receivable_account_id: null,
    wallet_account_id: null,
    gross_cents: 5000,
    commission_cents: 20,
    settled_at: null,
    confirmed_at: '2026-11-25T12:00:00.000Z',
    gateway_fee_cents: 50,
    merchant_net_cents: 4930,
    status: 'confirmed',
  };
  const syncTask: Record<string, any> = {
    id: 'task-1',
    tenant_id: 't1',
    store_id: 's1',
    charge_id: 'c1',
    semantic_key: 'pix_confirm:c1',
    event_kind: 'confirmed',
    status: 'pending',
    attempt_count: 0,
    last_error: null,
    payload_json: {
      orderId: 'o1',
      grossCents: 5000,
      commissionCents: 20,
      providerCode: 'mercado_pago',
      confirmedAt: '2026-11-25T12:00:00.000Z',
    },
  };

  const fakeDb: any = {
    from: (table: string) => {
      if (table === 'payment_charges') {
        let nullGuardCol: string | null = null;
        let pendingUpdate: any = null;
        const applyUpdate = () => {
          if (pendingUpdate) {
            if (!nullGuardCol || chargeRow[nullGuardCol] === null) {
              chargeRow = { ...chargeRow, ...pendingUpdate };
            }
            pendingUpdate = null;
          }
          return { data: chargeRow, error: null };
        };
        const q: any = {
          select: () => {
            applyUpdate();
            return q;
          },
          eq: () => q,
          is: (col: string, val: any) => {
            if (val === null) nullGuardCol = col;
            return q;
          },
          maybeSingle: async () => applyUpdate(),
          update: (vals: any) => {
            pendingUpdate = vals;
            return q;
          },
          then: (resolve: any, reject: any) => Promise.resolve(applyUpdate()).then(resolve, reject),
        };
        return q;
      }
      if (table === 'finance_ledger_transactions') {
        const q: any = {
          select: () => q,
          eq: () => q,
          like: () => q,
          limit: async () => ({ data: [], error: null }),
        };
        return q;
      }
      if (table === 'payment_financial_sync_tasks') {
        let pendingUpdate: any = null;
        const q: any = {
          select: () => {
            if (pendingUpdate) {
              Object.assign(syncTask, pendingUpdate);
              pendingUpdate = null;
              return Promise.resolve({ data: [syncTask], error: null });
            }
            return q;
          },
          eq: () => q,
          in: () => q,
          order: () => q,
          limit: () => q,
          update: (vals: any) => {
            pendingUpdate = vals;
            return q;
          },
          upsert: async (row: any) => {
            Object.assign(syncTask, row);
            return { error: null };
          },
          then: (resolve: any, reject: any) =>
            Promise.resolve({
              data: syncTask.status === 'pending' ? [syncTask] : [],
              error: null,
            }).then(resolve, reject),
        };
        return q;
      }
      if (table === 'finance_ledger_outbox') {
        let filterDomain: string | null = null;
        let filterPrefix: string | null = null;
        const q: any = {
          select: () => q,
          eq: (col: string, val: any) => {
            if (col === 'origin_domain') filterDomain = val;
            return q;
          },
          like: (col: string, pattern: string) => {
            if (col === 'semantic_key') filterPrefix = pattern.replace(/%$/, '');
            return Promise.resolve({
              data: insertedOutbox.filter(
                (r) =>
                  (!filterDomain || r.origin_domain === filterDomain)
                  && (!filterPrefix || String(r.semantic_key).startsWith(filterPrefix)),
              ),
              error: null,
            });
          },
          upsert: async (row: any) => {
            if (failOutboxOnce) {
              failOutboxOnce = false;
              return { error: { message: 'simulated outbox write failure' } };
            }
            const idx = insertedOutbox.findIndex((r) => r.semantic_key === row.semantic_key);
            if (idx >= 0) insertedOutbox[idx] = row;
            else insertedOutbox.push(row);
            return { error: null };
          },
        };
        return q;
      }
      return {};
    },
  };

  let routingReceivableId = 'acc-rec-v1';
  const bridge = new MercadoPagoFinanceBridgeService(
    { getAdminClient: () => fakeDb } as any,
    { isStorePostingEnabled: async () => true } as any,
    {
      resolveDestinationForContext: async (params: any) => ({
        matched: true,
        rule: {
          destinationAccountId:
            params.receiptModality === 'settlement' ? 'acc-wallet-mp' : routingReceivableId,
          destinationAccountType:
            params.receiptModality === 'settlement' ? 'digital_wallet' : 'gateway_receivable',
        },
        issueId: null,
      }),
    } as any,
  );

  // 1) Falha obrigatória na outbox mantém a tarefa em 'pending' com last_error
  const firstRun = await bridge.processPendingSyncTasks('t1', 's1', 'c1');
  assert.equal(firstRun.failed, 1);
  assert.equal(syncTask.status, 'pending');
  assert.match(String(syncTask.last_error), /simulated outbox write failure/);

  // 2) Reprocessamento conclui tarefa e fixa receivable_account_id = 'acc-rec-v1'
  const secondRun = await bridge.processPendingSyncTasks('t1', 's1', 'c1');
  assert.equal(secondRun.processed, 1);
  assert.equal(syncTask.status, 'completed');
  assert.equal(chargeRow.receivable_account_id, 'acc-rec-v1');

  // 3) Mesmo mudando a regra de roteamento para 'acc-rec-v2', liquidação usa 'acc-rec-v1'
  routingReceivableId = 'acc-rec-v2';
  await bridge.onPixChargeReleased({
    tenantId: 't1',
    storeId: 's1',
    chargeId: 'c1',
    settledMerchantNetCents: 4930,
    gatewayFeeCents: 50,
    settledPlatformCommissionCents: 20,
    settlementReference: 'stl-1',
    settledAt: '2026-11-26T12:00:00.000Z',
    providerCode: 'mercado_pago',
  });
  const releaseEntry = insertedOutbox.find((r) => r.semantic_key === 'mp_pix_release:c1:net:4930');
  assert.equal(releaseEntry?.payload_json?.p_entries[0]?.accountId, 'acc-rec-v1');

  // 4) Replay com mesma taxa (50c) não duplica taxa; revisão para 65c lança apenas delta (+15c)
  await bridge.onPixChargeReleased({
    tenantId: 't1',
    storeId: 's1',
    chargeId: 'c1',
    settledMerchantNetCents: 4930,
    gatewayFeeCents: 50,
    settledPlatformCommissionCents: 20,
    settlementReference: 'stl-2',
    settledAt: '2026-11-26T12:05:00.000Z',
    providerCode: 'mercado_pago',
  });
  assert.equal(insertedOutbox.some((r) => r.semantic_key === 'mp_pix_fee:c1:stl-2'), false);

  await bridge.onPixChargeReleased({
    tenantId: 't1',
    storeId: 's1',
    chargeId: 'c1',
    settledMerchantNetCents: 4915,
    gatewayFeeCents: 65,
    settledPlatformCommissionCents: 20,
    settlementReference: 'stl-3',
    settledAt: '2026-11-26T12:10:00.000Z',
    providerCode: 'mercado_pago',
  });
  const feeDeltaEntry = insertedOutbox.find((r) => r.semantic_key === 'mp_pix_fee:c1:total:65');
  assert.equal(feeDeltaEntry?.payload_json?.p_entries[0]?.amountCents, 15);
});

test('MVP-13B/C: syncChargeWithProvider valida autoritativamente e confirma via confirm_online_pix_charge_with_outbox', async () => {
  const rpcCalls: Array<{ fn: string; params: any }> = [];
  const bridgeCalls: Array<{ tenantId: string; storeId: string; chargeId?: string }> = [];

  const chargeRecord = {
    id: 'charge-1',
    tenant_id: 'tenant-1',
    store_id: 'store-1',
    order_id: 'order-1',
    provider_code: 'mercado_pago',
    provider_account_id: 'acc-1',
    provider_charge_id: 'mp-999',
    receiving_account_id: 'seller-123',
    gross_cents: 5000,
    commission_cents: 20,
    status: 'pending',
  };
  const accountRecord = {
    id: 'acc-1',
    tenant_id: 'tenant-1',
    provider_code: 'mercado_pago',
    external_account_id: 'seller-123',
    environment: 'sandbox',
    verified_live_mode: false,
    access_token_encrypted: 'enc',
    token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
  };

  const fakeDb: any = {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              single: async () => ({ data: table === 'payment_charges' ? chargeRecord : null, error: null }),
            }),
            single: async () => ({ data: table === 'payment_provider_accounts' ? accountRecord : null, error: null }),
          }),
        }),
      }),
    }),
    rpc: async (fn: string, params: any) => {
      rpcCalls.push({ fn, params });
      return { data: {}, error: null };
    },
  };

  let lookupAmount = 4999; // divergente primeiro
  const fakeProvider: any = {
    getPixChargeDetailed: async () => ({
      ok: true,
      value: {
        rawStatus: 'approved',
        rawStatusDetail: 'accredited',
        currency: 'BRL',
        paymentMethod: 'pix',
        externalReference: 'order-1',
        receivingAccountId: 'seller-123',
        liveMode: false,
        refunds: [],
        charge: {
          providerChargeId: 'mp-999',
          amountCents: lookupAmount,
        },
      },
    }),
  };

  const registry = new PaymentProviderRegistry();
  (registry as any).getMercadoPagoProvider = () => fakeProvider;

  const svc = new PixPaymentsService(
    { getAdminClient: () => fakeDb } as any,
    registry,
    {
      processPendingSyncTasks: async (tenantId: string, storeId: string, chargeId?: string) => {
        bridgeCalls.push({ tenantId, storeId, chargeId });
        return { processed: 1, skipped: 0, failed: 0 };
      },
    } as any,
  );
  (svc as any).getValidAccessToken = async () => 'tok-123';
  (svc as any).assertSandboxIdentity = async () => undefined;

  await assert.rejects(
    () => svc.syncChargeWithProvider('tenant-1', 'store-1', 'charge-1'),
    (err: unknown) => err instanceof ConflictException,
  );
  assert.equal(rpcCalls.length, 0);

  lookupAmount = 5000;
  const okRes = await svc.syncChargeWithProvider('tenant-1', 'store-1', 'charge-1');
  assert.equal(okRes.ok, true);
  assert.equal(rpcCalls[0]?.fn, 'confirm_online_pix_charge_with_outbox');
  assert.equal(rpcCalls[0]?.params?.p_paid_cents, 5000);
  assert.deepEqual(bridgeCalls[0], { tenantId: 'tenant-1', storeId: 'store-1', chargeId: 'charge-1' });
});

test('MVP-13B/C + D0: confirmação Pix anterior ao corte D0 não duplica na outbox, mas liquidação posterior ao corte liquida contra saldo inicial', async () => {
  const insertedOutbox: any[] = [];
  const taskStatuses: Array<{ semanticKey: string; status: string; lastError: string | null }> = [];
  let chargeRow: Record<string, any> = {
    id: 'c-pre-d0',
    receivable_account_id: null,
    wallet_account_id: null,
    gross_cents: 5000,
    commission_cents: 20,
    settled_at: null,
  };

  const fakeDb: any = {
    from: (table: string) => {
      if (table === 'payment_charges') {
        let nullGuardCol: string | null = null;
        let pendingUpdate: any = null;
        const applyUpdate = () => {
          if (pendingUpdate) {
            if (!nullGuardCol || chargeRow[nullGuardCol] === null) {
              chargeRow = { ...chargeRow, ...pendingUpdate };
            }
            pendingUpdate = null;
          }
          return { data: chargeRow, error: null };
        };
        const q: any = {
          select: () => {
            applyUpdate();
            return q;
          },
          eq: () => q,
          is: (col: string, val: any) => {
            if (val === null) nullGuardCol = col;
            return q;
          },
          maybeSingle: async () => applyUpdate(),
          update: (vals: any) => {
            pendingUpdate = vals;
            return q;
          },
          then: (resolve: any, reject: any) => Promise.resolve(applyUpdate()).then(resolve, reject),
        };
        return q;
      }
      if (table === 'payment_financial_sync_tasks') {
        let pendingUpdate: any = null;
        let eqKey = '';
        const q: any = {
          update: (vals: any) => {
            pendingUpdate = vals;
            return q;
          },
          eq: (col: string, val: any) => {
            if (col === 'semantic_key') eqKey = String(val);
            return q;
          },
          select: async () => {
            if (pendingUpdate) {
              taskStatuses.push({
                semanticKey: eqKey,
                status: pendingUpdate.status,
                lastError: pendingUpdate.last_error ?? null,
              });
              pendingUpdate = null;
            }
            return { data: [{ id: 'task-d0' }], error: null };
          },
          upsert: async () => ({ error: null }),
        };
        return q;
      }
      if (table === 'finance_ledger_outbox') {
        const q: any = {
          select: () => q,
          eq: () => q,
          like: async () => ({ data: [], error: null }),
          upsert: async (row: any) => {
            insertedOutbox.push(row);
            return { error: null };
          },
        };
        return q;
      }
      return {};
    },
  };

  const bridge = new MercadoPagoFinanceBridgeService(
    { getAdminClient: () => fakeDb } as any,
    {
      isStorePostingEnabled: async () => true,
      getRolloutPolicy: async () => ({
        cutoffAt: '2026-11-26T00:00:00-03:00',
        cutoffTimezone: 'America/Sao_Paulo',
      }),
    } as any,
    {
      resolveDestinationForContext: async (params: any) => ({
        matched: true,
        rule: {
          destinationAccountId:
            params.receiptModality === 'settlement' ? 'acc-wallet-mp' : 'acc-gateway-rec',
          destinationAccountType:
            params.receiptModality === 'settlement' ? 'digital_wallet' : 'gateway_receivable',
        },
        issueId: null,
      }),
    } as any,
  );

  // Confirmação em 25/11 (antes de D0 = 26/11): não entra na outbox
  const confirmPreD0 = await bridge.onPixChargeConfirmed({
    tenantId: 't1',
    storeId: 's1',
    chargeId: 'c-pre-d0',
    orderId: 'o-pre-d0',
    grossCents: 5000,
    commissionCents: 20,
    providerCode: 'mercado_pago',
    confirmedAt: '2026-11-25T23:30:00-03:00',
  });
  assert.equal(confirmPreD0.enqueued, false);
  assert.equal(confirmPreD0.reason, 'before_cutoff_opening_balance');
  assert.equal(insertedOutbox.length, 0);
  assert.equal(taskStatuses[0]?.status, 'completed');
  assert.equal(taskStatuses[0]?.lastError, 'skipped_before_cutoff_included_in_opening_balance');

  // Liquidação em 26/11 (após D0): liquida contra o saldo inicial em acc-gateway-rec
  const releasePostD0 = await bridge.onPixChargeReleased({
    tenantId: 't1',
    storeId: 's1',
    chargeId: 'c-pre-d0',
    settledMerchantNetCents: 4930,
    gatewayFeeCents: 50,
    settledPlatformCommissionCents: 20,
    settlementReference: 'stl-post-d0',
    settledAt: '2026-11-26T10:00:00-03:00',
    providerCode: 'mercado_pago',
  });
  assert.equal(releasePostD0.enqueued, true);
  assert.equal(insertedOutbox.some((r) => r.semantic_key === 'mp_pix_release:c-pre-d0:net:4930'), true);
});

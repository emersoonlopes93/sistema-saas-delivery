import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException } from '@nestjs/common';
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

test('MVP-13B/C: MercadoPagoFinanceBridgeService respeita shadow mode e enfileira outbox quando habilitado', async () => {
  const insertedOutbox: any[] = [];
  const fakeDb = {
    from: (table: string) => ({
      upsert: async (row: any) => {
        if (table === 'finance_ledger_outbox') insertedOutbox.push(row);
        return { error: null };
      },
    }),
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
    providerCode: 'mercado_pago',
    confirmedAt: '2026-11-25T12:00:00.000Z',
  });
  assert.equal(resConfirm.enqueued, true);
  assert.equal(insertedOutbox[0]?.semantic_key, 'mp_pix_confirm:c1');
  assert.equal(insertedOutbox[0]?.payload_json?.p_entries[0]?.balanceBucket, 'projected');

  const resRelease = await enabledBridge.onPixChargeReleased({
    tenantId: 't1',
    storeId: 's1',
    chargeId: 'c1',
    settledMerchantNetCents: 4930,
    settledAt: '2026-11-26T12:00:00.000Z',
    providerCode: 'mercado_pago',
  });
  assert.equal(resRelease.enqueued, true);
  assert.equal(insertedOutbox[1]?.semantic_key, 'mp_pix_release:c1');
  assert.equal(insertedOutbox[1]?.payload_json?.p_entries[0]?.isRevenueImpact, false);
  assert.equal(insertedOutbox[1]?.payload_json?.p_entries[1]?.balanceBucket, 'available');
});

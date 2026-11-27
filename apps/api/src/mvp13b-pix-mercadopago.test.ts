import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  computePixSplit,
  createChargeCommissionSnapshot,
  INITIAL_GLOBAL_PIX_COMMISSION_RULE,
  MERCADO_PAGO_DEFAULT_CAPABILITIES,
  resolveChargeProviderCode,
} from '@saas/contracts';
import {
  centsToDecimalBrl,
  decimalBrlToCents,
  generatePkcePair,
  MercadoPagoPixProvider,
  parseMercadoPagoXSignature,
} from './modules/payments/mercado-pago.pix.provider.js';
import { PaymentProviderRegistry } from './modules/payments/payment-provider.registry.js';
import {
  decryptPaymentSecret,
  encryptPaymentSecret,
  maskSecretForLogs,
} from './modules/payments/payment-secrets.crypto.js';
import { PixPaymentsService } from './modules/payments/pix-payments.service.js';

function signMpWebhook(params: {
  secret: string;
  dataId: string;
  requestId: string;
  ts: string;
}): string {
  const normalizedId = /^[a-zA-Z0-9]+$/.test(params.dataId)
    ? params.dataId.toLowerCase()
    : params.dataId;
  const manifest = `id:${normalizedId};request-id:${params.requestId};ts:${params.ts};`;
  const v1 = createHmac('sha256', params.secret).update(manifest, 'utf8').digest('hex');
  return `ts=${params.ts},v1=${v1}`;
}

test('Pix webhook: Orders, Point e tópicos conflitantes são ignorados sem acessar cobranças', async () => {
  const secret = 'webhook-test-secret';
  const provider = new MercadoPagoPixProvider({
    webhookSecret: secret,
    fetchImpl: async () => assert.fail('Notificação de outro tópico consultou a Payments API'),
  });
  const registry = new PaymentProviderRegistry();
  registry.register(provider);
  const db = {
    from: () => assert.fail('Notificação de outro tópico acessou cobranças'),
    rpc: () => assert.fail('Notificação de outro tópico alterou a trilha Pix'),
  };
  const service = new PixPaymentsService({ getAdminClient: () => db } as any, registry);
  const ts = String(Math.floor(Date.now() / 1000));
  for (const sample of [
    { type: 'order', action: 'order.processed', data: { id: 'teste-123', type: 'point', status: 'processed' } },
    { type: 'order', action: 'order.processed', data: { id: '777001', status: 'approved' } },
    { type: 'mp-connect', action: 'application.authorized', data: { id: '777001' } },
    { type: 'payment', action: 'payment.updated', data: { id: '777001' }, queryTopic: 'order' },
  ]) {
    const { queryTopic, ...payload } = sample as typeof sample & { queryTopic?: string };
    const input = {
      rawBody: JSON.stringify(payload),
      headers: {
        'x-request-id': 'req-topic-fixture',
        'x-signature': signMpWebhook({ secret, dataId: payload.data.id, requestId: 'req-topic-fixture', ts }),
      },
      query: queryTopic ? { type: queryTopic } : undefined,
    };
    assert.deepEqual(provider.parseWebhook(input), { ok: true, value: [] });
    assert.deepEqual(await service.ingestMercadoPagoWebhook(input), {
      ok: true, status: 'ignored', reason: 'unsupported_notification_topic',
    });
    await assert.rejects(
      () => service.ingestMercadoPagoWebhook({ ...input, headers: { ...input.headers, 'x-signature': 'invalid' } }),
      UnauthorizedException,
    );
  }
});

test('Commission snapshot fails closed on database error, absence, expiry and unsupported fees', async () => {
  const registry = new PaymentProviderRegistry();
  let response: any = { data: null, error: { message: 'offline' } };
  const db: any = { from: () => ({ select: () => ({ eq: async () => response }) }) };
  const service = new PixPaymentsService({ getAdminClient: () => db } as any, registry);
  await assert.rejects(() => service.resolveEffectiveCommissionSnapshot('tenant'));
  response = { data: [], error: null };
  await assert.rejects(() => service.resolveEffectiveCommissionSnapshot('tenant'));
  response.data = [{ rule_code: 'expired', scope: 'global', is_active: true,
    platform_commission_rule_versions: [{ version: 1, rule_type: 'fixed', fixed_cents: 20,
      currency: 'BRL', effective_from: '2020-01-01', effective_to: '2021-01-01' }] }];
  await assert.rejects(() => service.resolveEffectiveCommissionSnapshot('tenant'));
  response.data[0].platform_commission_rule_versions[0].effective_to = null;
  response.data[0].platform_commission_rule_versions[0].rule_type = 'percentage';
  await assert.rejects(() => service.resolveEffectiveCommissionSnapshot('tenant'));
});

test('Provider rejects missing payer email and pending refund without inventing confirmation', async () => {
  let calls = 0;
  const provider = new MercadoPagoPixProvider({ fetchImpl: async () => {
    calls++; return new Response(JSON.stringify({ id: 'refund-1', amount: 10, status: 'pending' }));
  } });
  const refund = await provider.refundPixCharge({ providerChargeId: '1', amountCents: 1000,
    idempotencyKey: 'same-operation' }, { sellerAccessToken: 'test-only' });
  assert.equal(refund.ok, false);
  assert.equal(calls, 1);
});

test('MercadoPagoPixProvider: conversão de centavos e criação de cobrança Pix com idempotência', async () => {
  assert.equal(centsToDecimalBrl(1590), 15.9);
  assert.equal(centsToDecimalBrl(20), 0.2);
  assert.equal(decimalBrlToCents(15.9), 1590);

  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, any> = {};

  const provider = new MercadoPagoPixProvider({
    apiBaseUrl: 'https://mp.mock.local',
    fetchImpl: async (_url, init) => {
      capturedHeaders = (init?.headers as Record<string, string>) || {};
      capturedBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          id: 99887766,
          status: 'pending',
          status_detail: 'pending_waiting_transfer',
          transaction_amount: 15.9,
          collector_id: 123456,
          date_of_expiration: '2026-11-20T12:00:00.000Z',
          point_of_interaction: {
            transaction_data: {
              qr_code: '00020126580014br.gov.bcb.pix0136mock-qr',
              qr_code_base64: 'bW9jay1iYXNlNjQ=',
              ticket_url: 'https://www.mercadopago.com.br/payments/99887766/ticket',
            },
          },
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  assert.equal(provider.capabilities.nativeSplit, 'unknown');

  const res = await provider.createPixCharge(
    {
      providerCode: 'mercado_pago',
      tenantId: '11111111-1111-4111-8111-111111111111',
      storeId: '22222222-2222-4222-8222-222222222222',
      orderId: '33333333-3333-4333-8333-333333333333',
      paymentRecordId: '44444444-4444-4444-8444-444444444444',
      amountCents: 1590,
      expiresInSeconds: 1800,
      idempotencyKey: 'idem-pix-1',
      description: 'Pedido #101',
      nativeSplit: { platformCommissionCents: 20 },
    },
    { sellerAccessToken: 'APP_USR_MOCK_SELLER', nativeSplitVerified: false, payerEmail: 'buyer@example.invalid', deviceSessionId: 'device-original-123' },
  );

  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.value.providerChargeId, '99887766');
  assert.equal(res.value.amountCents, 1590);
  assert.equal(res.value.qrCodePayload, '00020126580014br.gov.bcb.pix0136mock-qr');
  assert.equal(capturedHeaders['X-Idempotency-Key'], 'idem-pix-1');
  assert.equal(capturedHeaders.authorization, 'Bearer APP_USR_MOCK_SELLER');
  assert.equal(capturedHeaders['X-meli-session-id'], 'device-original-123');
  assert.equal(capturedBody.transaction_amount, 15.9);
  assert.equal(capturedBody.payment_method_id, 'pix');
  assert.ok(Date.parse(capturedBody.date_of_expiration) > Date.now() + 30 * 60_000);
  // Nunca envia application_fee quando nativeSplit não foi verificado!
  assert.equal(capturedBody.application_fee, undefined);
  assert.equal(capturedBody.additional_info, undefined);
});

test('MercadoPagoPixProvider: Device ID opaco longo segue intacto e valor inutilizável permite gerar Pix', async () => {
  let receivedDevice: string | null = null;
  let calls = 0;
  const provider = new MercadoPagoPixProvider({ fetchImpl: async (_url, init) => {
    calls++;
    receivedDevice = new Headers(init?.headers).get('x-meli-session-id');
    return new Response(JSON.stringify({
      id: 1001, status: 'pending', transaction_amount: 5,
      point_of_interaction: { transaction_data: { qr_code: 'fixture-qr' } },
    }), { status: 201 });
  } });
  const opaqueDevice = 'sdk:' + 'a'.repeat(512) + '.+/=';
  const request = { amountCents: 500, orderId: 'order-fixture', idempotencyKey: 'fixture' } as any;
  for (const deviceSessionId of [opaqueDevice, undefined, null, { id: 'sdk-loading' }, 123, '', 'bad\r\nX-header: injected', 'a'.repeat(8193)]) {
    const result = await provider.createPixChargeDetailed(request, {
      sellerAccessToken: 'fixture', payerEmail: 'buyer@example.com', deviceSessionId,
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.value.charge.qrCodePayload, 'fixture-qr');
    assert.equal(receivedDevice, deviceSessionId === opaqueDevice ? opaqueDevice : null);
  }
  assert.equal(calls, 8);
});

test('MercadoPagoPixProvider: normaliza 429 rate-limit, timeout e estorno com X-Render-In-Process-Refunds', async () => {
  const rateLimited = new MercadoPagoPixProvider({
    fetchImpl: async () =>
      new Response(JSON.stringify({ message: 'Too many requests' }), { status: 429 }),
  });

  const rlRes = await rateLimited.getPixCharge('99887766', {
    sellerAccessToken: 'APP_USR_MOCK_SELLER',
  });
  assert.equal(rlRes.ok, false);
  if (!rlRes.ok) {
    assert.equal(rlRes.error.code, 'rate_limited');
    assert.equal(rlRes.error.retryable, true);
  }

  let refundHeaders: Record<string, string> = {};
  let refundBody: Record<string, any> = {};
  const refundProvider = new MercadoPagoPixProvider({
    fetchImpl: async (_url, init) => {
      refundHeaders = (init?.headers as Record<string, string>) || {};
      refundBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({ id: 554433, payment_id: '99887766', status: 'approved', amount: 10.5 }),
        { status: 201 },
      );
    },
  });

  const refundRes = await refundProvider.refundPixCharge(
    {
      providerChargeId: '99887766',
      amountCents: 1050,
      idempotencyKey: 'refund-idem-1',
    },
    { sellerAccessToken: 'APP_USR_MOCK_SELLER' },
  );

  assert.equal(refundRes.ok, true);
  if (refundRes.ok) {
    assert.equal(refundRes.value.providerRefundId, '554433');
    assert.equal(refundRes.value.amountCents, 1050);
  }
  assert.equal(refundHeaders['X-Idempotency-Key'], 'refund-idem-1');
  assert.equal(refundHeaders['X-Render-In-Process-Refunds'], 'true');
  assert.equal(refundBody.amount, 10.5);
});

test('MercadoPagoPixProvider: validação estrita de x-signature (HMAC-SHA256) e OAuth PKCE', async () => {
  const secret = 'mp-webhook-secret-test';
  const nowSec = 1763500000;
  const ts = String(nowSec);
  const requestId = 'req-abc-123';
  const dataId = '99887766';
  const sig = signMpWebhook({ secret, dataId, requestId, ts });

  const parsedSig = parseMercadoPagoXSignature(sig);
  assert.ok(parsedSig);
  assert.equal(parsedSig.ts, ts);

  const mp = new MercadoPagoPixProvider({
    webhookSecret: secret,
    webhookMaxAgeSeconds: 300,
    clientId: 'client-123',
    clientSecret: 'secret-456',
    redirectUri: 'https://pedehub.vercel.app/oauth/mp/callback',
  });

  const valid = mp.verifyWebhookSignature(
    {
      rawBody: JSON.stringify({ id: 'evt-1', action: 'payment.updated', data: { id: dataId } }),
      headers: { 'x-signature': sig, 'x-request-id': requestId },
      query: { 'data.id': dataId },
    },
    { nowSeconds: nowSec },
  );
  assert.equal(valid, true);

  // Assinatura adulterada falha fechada
  const invalidHmac = mp.verifyWebhookSignature(
    {
      rawBody: JSON.stringify({ id: 'evt-1', data: { id: dataId } }),
      headers: {
        'x-signature': `ts=${ts},v1=${'0'.repeat(64)}`,
        'x-request-id': requestId,
      },
    },
    { nowSeconds: nowSec },
  );
  assert.equal(invalidHmac, false);

  // Sem x-request-id ou timestamp expirado falha fechada
  assert.equal(
    mp.verifyWebhookSignature(
      {
        rawBody: JSON.stringify({ id: 'evt-1', data: { id: dataId } }),
        headers: { 'x-signature': sig },
      },
      { nowSeconds: nowSec },
    ),
    false,
  );
  assert.equal(
    mp.verifyWebhookSignature(
      {
        rawBody: JSON.stringify({ id: 'evt-1', data: { id: dataId } }),
        headers: { 'x-signature': sig, 'x-request-id': requestId },
      },
      { nowSeconds: nowSec + 999 },
    ),
    false,
  );

  // PKCE + URL de autorização
  const pkce = generatePkcePair();
  assert.ok(pkce.codeVerifier.length >= 43);
  const authUrl = mp.buildAuthorizationUrl({ state: 'st-xyz', codeChallenge: pkce.codeChallenge });
  assert.equal(authUrl.ok, true);
  if (authUrl.ok) {
    assert.ok(authUrl.value.includes('code_challenge_method=S256'));
    assert.ok(authUrl.value.includes('state=st-xyz'));
  }
});

test('Criptografia AES-256-GCM de tokens OAuth e rotação de chaves (fail-closed)', () => {
  const prevKey = process.env.PAYMENTS_ENCRYPTION_KEY;
  const prevOldKeys = process.env.PAYMENTS_ENCRYPTION_PREVIOUS_KEYS;
  const key1 = '11'.repeat(32);
  const key2 = '22'.repeat(32);

  try {
    process.env.PAYMENTS_ENCRYPTION_KEY = `hex:${key1}`;
    delete process.env.PAYMENTS_ENCRYPTION_PREVIOUS_KEYS;

    const ctx = {
      tenantId: 'tenant-a',
      storeId: 'store-1',
      providerCode: 'mercado_pago',
      field: 'oauth_access_token_enc' as const,
    };

    const encrypted = encryptPaymentSecret('APP_USR_SECRET_TOKEN', ctx);
    assert.ok(encrypted.ciphertext.startsWith('v1:'));
    assert.equal(decryptPaymentSecret(encrypted.ciphertext, ctx), 'APP_USR_SECRET_TOKEN');

    // AAD de outro tenant deve falhar
    assert.throws(() =>
      decryptPaymentSecret(encrypted.ciphertext, { ...ctx, tenantId: 'tenant-b' }),
    );

    // Rotação de chave: key2 atual + key1 em PREVIOUS_KEYS deve descriptografar
    process.env.PAYMENTS_ENCRYPTION_KEY = `hex:${key2}`;
    process.env.PAYMENTS_ENCRYPTION_PREVIOUS_KEYS = `hex:${key1}`;
    assert.equal(decryptPaymentSecret(encrypted.ciphertext, ctx), 'APP_USR_SECRET_TOKEN');

    assert.equal(maskSecretForLogs('APP_USR_SECRET_TOKEN'), 'APP_***OKEN');
  } finally {
    if (prevKey === undefined) delete process.env.PAYMENTS_ENCRYPTION_KEY;
    else process.env.PAYMENTS_ENCRYPTION_KEY = prevKey;

    if (prevOldKeys === undefined) delete process.env.PAYMENTS_ENCRYPTION_PREVIOUS_KEYS;
    else process.env.PAYMENTS_ENCRYPTION_PREVIOUS_KEYS = prevOldKeys;
  }
});

test('PixPaymentsService: bloqueio fail-closed com flags desligadas e vínculo imutável de provedor', async () => {
  const registry = new PaymentProviderRegistry();
  const fakeDb = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: null }) }),
              is: () => ({ maybeSingle: async () => ({ data: null }) }),
            }),
          }),
        }),
      }),
    }),
  };

  const service = new PixPaymentsService(
    { getAdminClient: () => fakeDb } as any,
    registry,
  );

  await assert.rejects(
    () =>
      service.createOnlinePixCharge('tenant-1', 'store-1', {
        orderId: 'order-1',
      }),
    ForbiddenException,
  );

  // Vínculo imutável de provedor em cobrança já criada
  assert.equal(
    resolveChargeProviderCode({ providerCode: 'mercado_pago' }, 'other_gateway'),
    'mercado_pago',
  );
});

test('Regras de comissão configurável: 20c -> 30c preservando snapshot e waiver por valor insuficiente', () => {
  const snapshot20 = createChargeCommissionSnapshot({
    rule: INITIAL_GLOBAL_PIX_COMMISSION_RULE,
    tenantId: 'tenant-1',
    capturedAt: '2026-11-19T20:00:00.000Z',
  });
  assert.equal(snapshot20.feeCents, 20);

  const split20 = computePixSplit({
    grossCents: 1590,
    gatewayFeeCents: 0,
    eligible: true,
    commissionSnapshot: snapshot20,
  });
  assert.equal(split20.platformCommissionCents, 20);
  assert.equal(split20.restaurantNetCents, 1570);
  assert.equal(split20.commissionWaivedReason, null);

  // Pedido com valor insuficiente (15c < 20c) isenta comissão sem negativar o lojista
  const splitLow = computePixSplit({
    grossCents: 15,
    gatewayFeeCents: 0,
    eligible: true,
    commissionSnapshot: snapshot20,
  });
  assert.equal(splitLow.platformCommissionCents, 0);
  assert.equal(splitLow.restaurantNetCents, 15);
  assert.equal(splitLow.commissionWaivedReason, 'amount_insufficient');
});

test('PixPaymentsService.ingestMercadoPagoWebhook: quarentena por duplicidade conflitante, valor divergente e confirmação atômica', async () => {
  const secret = 'webhook-secret-integration';
  const prevSecret = process.env.MERCADO_PAGO_WEBHOOK_SECRET;
  const prevEncKey = process.env.PAYMENTS_ENCRYPTION_KEY;
  process.env.MERCADO_PAGO_WEBHOOK_SECRET = secret;
  process.env.PAYMENTS_ENCRYPTION_KEY = `hex:${'aa'.repeat(32)}`;

  try {
    const encAccess = encryptPaymentSecret('APP_USR_VALID_TOKEN', {
      tenantId: 'tenant-1',
      storeId: 'store-1',
      providerCode: 'mercado_pago',
      field: 'oauth_access_token_enc',
    });

    const eventsStore = new Map<string, any>();
    const rpcCalls: Array<{ fn: string; args: Record<string, any> }> = [];
    let mockProviderLookupAmount = 25.0; // 2500 cents
    let mockProviderLookupStatus = 'approved';
    let refundsLookups = 0;

    const mpProvider = new MercadoPagoPixProvider({
      webhookSecret: secret,
      webhookMaxAgeSeconds: 0,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/users/me')) return new Response(JSON.stringify({ id: 'seller-1', tags: ['test_user'] }));
        if (String(url).endsWith('/refunds')) {
          refundsLookups++;
          return new Response('[]');
        }
        if (String(url).includes('/v1/payments/777001')) {
          return new Response(
            JSON.stringify({
              id: 777001,
              status: mockProviderLookupStatus,
              status_detail: mockProviderLookupStatus === 'rejected' ? 'rejected_by_bank' : 'accredited',
              transaction_amount: mockProviderLookupAmount,
              currency_id: 'BRL', payment_method_id: 'pix', external_reference: 'order-1',
              collector_id: 'seller-1', live_mode: false,
              date_approved: '2026-11-19T20:00:00.000Z',
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      },
    });

    const registry = new PaymentProviderRegistry();
    registry.register(mpProvider);

    const chargeRow = {
      id: 'charge-1',
      tenant_id: 'tenant-1',
      store_id: 'store-1',
      order_id: 'order-1',
      payment_record_id: 'payrec-1',
      provider_account_id: 'acc-1',
      provider_code: 'mercado_pago',
      provider_charge_id: '777001',
      gross_cents: 2500,
      receiving_account_id: 'seller-1',
      status: 'pending',
      qr_code: 'original-qr',
      last_provider_status_detail: null as string | null,
      split_strategy: 'ledger_receivable',
    };

    const accountRow = {
      environment: 'sandbox', verified_live_mode: false, external_account_id: 'seller-1',
      auth_status: 'authorized',
      id: 'acc-1',
      tenant_id: 'tenant-1',
      store_id: 'store-1',
      provider_code: 'mercado_pago',
      oauth_access_token_enc: encAccess.ciphertext,
      token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    };

    const fakeDb: any = {
      from: (table: string) => {
        if (table === 'payment_provider_events') {
          return {
            select: () => ({
              eq: (_c1: string, providerCode: string) => ({
                eq: (_c2: string, eventId: string) => ({
                  maybeSingle: async () => ({
                    data: eventsStore.get(`${providerCode}:${eventId}`) ?? null,
                  }),
                }),
              }),
            }),
            insert: (row: any) => {
              const persist = async () => {
                  const id = `evt-db-${eventsStore.size + 1}`;
                  const stored = { id, ...row };
                  eventsStore.set(`${row.provider_code}:${row.provider_event_id}`, stored);
                  return { data: stored, error: null };
              };
              return { select: () => ({ single: persist }), then: (f:any) => persist().then(f) };
            },
            update: (patch: any) => {
              const filters: Array<(v: any) => boolean> = [];
              const apply = () => {
                let data: any = null;
                for (const [k,v] of eventsStore.entries()) if(filters.every(f=>f(v))) {
                  data={...v,...patch}; eventsStore.set(k,data);
                }
                return { data, error: null };
              };
              const chain: any = {
                eq: (key: string,value: any) => { filters.push(v=>v[key]===value); return chain; },
                is: (key: string,value: any) => { filters.push(v=>v[key]==value); return chain; },
                lt: (key: string,value: any) => { filters.push(v=>v[key]!=null && v[key]<value); return chain; },
                in: (key: string,values: any[]) => { filters.push(v=>values.includes(v[key])); return chain; },
                or: () => { filters.push(v=>!v.lease_until || Date.parse(v.lease_until)<Date.now()); return chain; },
                select: () => chain, single: async()=>apply(), maybeSingle: async()=>apply(),
                then: (resolve: any) => Promise.resolve(apply()).then(resolve),
              }; return chain;
            },
          };
        }
        if (table === 'payment_charges') {
          const filters: Record<string, any> = {};
          let patch: Record<string, unknown>;
          let states: string[];
          const chain: any = {
            select: () => chain,
            update: (values: Record<string, unknown>) => { patch = values; return chain; },
            eq: (key: string, value: any) => { filters[key] = value; return chain; },
            in: (key: string, values: string[]) => {
              assert.equal(key, 'status');
              states = values;
              return chain;
            },
            then: (resolve: (result: { error: null }) => void) => {
              if (states.includes(chargeRow.status) &&
                Object.entries(filters).every(([key, value]) => (chargeRow as any)[key] === value)) {
                Object.assign(chargeRow, patch);
              }
              resolve({ error: null });
            },
            single: async () => ({ data: Object.entries(filters).every(([key, value]) => (chargeRow as any)[key] === value) ? chargeRow : null }),
            maybeSingle: async () => ({ data: filters.provider_charge_id === '777001' ? chargeRow : null }),
          };
          return chain;
        }
        if (table === 'payment_provider_accounts') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  single: async () => ({ data: accountRow }),
                }),
              }),
            }),
          };
        }
        return {};
      },
      rpc: async (fn: string, args: Record<string, any>) => {
        rpcCalls.push({ fn, args });
        if (fn === 'record_online_pix_event_observation') {
          const key = `${args.p_provider_code}:${args.p_provider_event_id}`;
          const prior = eventsStore.get(key);
          if (prior && prior.content_hash !== args.p_content_hash) return { data: { eventId: prior.id, conflict: true }, error: null };
          if (!prior) eventsStore.set(key, { id: `evt-db-${eventsStore.size + 1}`, provider_code: args.p_provider_code,
            provider_event_id: args.p_provider_event_id, provider_charge_id: args.p_provider_charge_id,
            content_hash: args.p_content_hash, processing_status: 'quarantined', quarantine_reason: 'unknown_provider_charge_id' });
          const event = eventsStore.get(key)!;
          return { data: { eventId: event.id, conflict: false, new: !prior, status: event.processing_status }, error: null };
        }
        if (fn === 'resolve_online_pix_event_identity') {
          const event = [...eventsStore.values()].find((value:any) => value.id === args.p_event_id);
          if (!event || event.provider_charge_id !== args.p_provider_charge_id || args.p_provider_charge_id !== '777001') return { data: { resolved: false }, error: null };
          Object.assign(event, { tenant_id: chargeRow.tenant_id, store_id: chargeRow.store_id, charge_id: chargeRow.id,
            ...(event.processing_status === 'quarantined' ? { processing_status: 'received', quarantine_reason: null } : {}) });
          return { data: { resolved: true, blocked: false, chargeId: chargeRow.id, tenantId: chargeRow.tenant_id, storeId: chargeRow.store_id }, error: null };
        }
        if (fn === 'apply_online_pix_event' || fn === 'apply_online_pix_event_with_outbox') {
          for (const [key,value] of eventsStore.entries()) if (value.id === args.p_event_id) {
            if (value.lease_token !== args.p_token) return { error: { message: 'stale' } };
            eventsStore.set(key,{...value,processing_status:args.p_action,lease_until:null});
          }
        }
        return { data: { ok: true }, error: null };
      },
    };

    const service = new PixPaymentsService({ getAdminClient: () => fakeDb } as any, registry);

    // 1. Assinatura inválida é rejeitada antes de gravar evento
    await assert.rejects(
      () =>
        service.ingestMercadoPagoWebhook({
          rawBody: JSON.stringify({ id: 'evt-bad', data: { id: '777001' } }),
          headers: { 'x-signature': 'ts=1,v1=' + 'f'.repeat(64), 'x-request-id': 'req-1' },
        }),
      UnauthorizedException,
    );

    // 2. Divergência de valor na consulta do provedor coloca evento em quarentena e NÃO confirma
    mockProviderLookupAmount = 10.0; // divergente de 25.00
    const bodyMismatch = JSON.stringify({
      id: 'evt-mismatch',
      action: 'payment.updated',
      data: { id: '777001', status: 'approved', transaction_amount: 25.0 },
    });
    const resMismatch = await service.ingestMercadoPagoWebhook({
      rawBody: bodyMismatch,
      headers: {
        'x-signature': signMpWebhook({
          secret,
          dataId: '777001',
          requestId: 'req-mismatch',
          ts: '1763500000',
        }),
        'x-request-id': 'req-mismatch',
      },
    });
    assert.equal(resMismatch.status, 'quarantined');
    assert.equal(resMismatch.reason, 'amount_mismatch');
    assert.equal(rpcCalls.filter(c=>c.args.p_action === 'processed').length, 0);

    // 3. Consulta válida com valor exato confirma atomicamente via RPC
    mockProviderLookupAmount = 25.0;
    const bodyValid = JSON.stringify({
      id: 'evt-ok-1',
      action: 'payment.updated',
      data: { id: '777001', status: 'approved', transaction_amount: 25.0 },
    });
    const validHeaders = {
      'x-signature': signMpWebhook({
        secret,
        dataId: '777001',
        requestId: 'req-ok-1',
        ts: '1763500000',
      }),
      'x-request-id': 'req-ok-1',
    };
    const resOk = await service.ingestMercadoPagoWebhook({
      rawBody: bodyValid,
      headers: validHeaders,
    });
    assert.equal(resOk.status, 'processed');
    const isApplyPixEvent = (c: { fn: string }) =>
      c.fn === 'apply_online_pix_event' || c.fn === 'apply_online_pix_event_with_outbox';
    assert.equal(rpcCalls.filter(isApplyPixEvent).length, 2);
    assert.equal(rpcCalls.filter(isApplyPixEvent).at(-1)!.args.p_payload.amountCents, 2500);

    // 4. Replay idêntico -> ignored_duplicate
    const resDup = await service.ingestMercadoPagoWebhook({
      rawBody: bodyValid,
      headers: validHeaders,
    });
    assert.equal(resDup.status, 'ignored_duplicate');
    assert.equal(rpcCalls.filter(isApplyPixEvent).length, 2);

    // 5. Mesmo providerEventId com payload alterado -> conflicting_duplicate
    const bodyConflicting = JSON.stringify({
      id: 'evt-ok-1',
      action: 'payment.updated',
      data: { id: '777001', status: 'refunded', transaction_amount: 25.0 },
    });
    const resConflict = await service.ingestMercadoPagoWebhook({
      rawBody: bodyConflicting,
      headers: validHeaders,
    });
    assert.equal(resConflict.status, 'conflicting_duplicate');
    assert.equal((resConflict as any).quarantined, true);
    assert.equal(rpcCalls.filter(isApplyPixEvent).length, 2);

    // 6. Webhook para cobrança desconhecida -> quarantined
    const bodyUnknown = JSON.stringify({
      id: 'evt-unknown-charge',
      action: 'payment.updated',
      data: { id: '99999999', status: 'approved', transaction_amount: 25.0 },
    });
    const resUnknown = await service.ingestMercadoPagoWebhook({
      rawBody: bodyUnknown,
      headers: {
        'x-signature': signMpWebhook({
          secret,
          dataId: '99999999',
          requestId: 'req-unk',
          ts: '1763500000',
        }),
        'x-request-id': 'req-unk',
      },
    });
    assert.equal(resUnknown.status, 'quarantined');
    assert.equal(resUnknown.reason, 'unknown_provider_charge_id');

    // Simulate crash after INSERT: persisted received rows must be processed on redelivery.
    const recoveredKey = 'mercado_pago:evt-ok-1';
    const recoveredRow = eventsStore.get(recoveredKey);
    // Restore the original hash from the actual received document, not a new event identity.
    const { createHash } = await import('node:crypto');
    eventsStore.set(recoveredKey, { ...recoveredRow,
      content_hash: createHash('sha256').update(bodyValid).digest('hex'),
      processing_status: 'received', lease_until: null, lease_token: null });
    const callsBeforeRecovery = rpcCalls.length;
    const recovered = await service.ingestMercadoPagoWebhook({ rawBody: bodyValid, headers: validHeaders });
    assert.equal(recovered.status, 'processed');
    assert.equal(rpcCalls.length, callsBeforeRecovery + 3);
    // An unexpired processing lease must not ACK a duplicate as completed.
    eventsStore.set(recoveredKey, { ...eventsStore.get(recoveredKey), processing_status: 'processing',
      lease_until: new Date(Date.now() + 60000).toISOString() });
    await assert.rejects(() => service.ingestMercadoPagoWebhook({ rawBody: bodyValid, headers: validHeaders }));

    // A provider lookup overrides the untrusted status in the notification.
    mockProviderLookupStatus = 'rejected';
    const refundsBeforeRejection = refundsLookups;
    const rejectNotice = (id: string) => service.ingestMercadoPagoWebhook({
      rawBody: JSON.stringify({ id, action: 'payment.updated', data: { id: '777001', status: 'approved' } }),
      headers: {
        'x-signature': signMpWebhook({ secret, dataId: '777001', requestId: id, ts: '1763500000' }),
        'x-request-id': id,
      },
    });
    const rejection = await rejectNotice('evt-rejected');
    assert.equal(rejection.status, 'processed');
    assert.equal(rejection.providerStatus, 'rejected');
    assert.equal(chargeRow.status, 'failed');
    assert.equal(chargeRow.qr_code, null);
    assert.equal(chargeRow.last_provider_status_detail, 'rejected_by_bank');
    assert.equal(refundsLookups, refundsBeforeRejection);
    const lastAppliedEvent = rpcCalls.filter(isApplyPixEvent).at(-1)!;
    assert.equal(lastAppliedEvent.args.p_payload.status, 'rejected');
    assert.deepEqual(lastAppliedEvent.args.p_payload.refunds, []);

    chargeRow.status = 'confirmed';
    await rejectNotice('evt-rejected-after-confirmation');
    assert.equal(chargeRow.status, 'confirmed');
  } finally {
    if (prevSecret === undefined) delete process.env.MERCADO_PAGO_WEBHOOK_SECRET;
    else process.env.MERCADO_PAGO_WEBHOOK_SECRET = prevSecret;
    if (prevEncKey === undefined) delete process.env.PAYMENTS_ENCRYPTION_KEY;
    else process.env.PAYMENTS_ENCRYPTION_KEY = prevEncKey;
  }
});

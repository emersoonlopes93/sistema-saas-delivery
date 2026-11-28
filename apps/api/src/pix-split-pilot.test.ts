import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolvePixSplitPilot } from './modules/payments/pix-split-pilot.policy.js';
import { MercadoPagoPixProvider } from './modules/payments/mercado-pago.pix.provider.js';

const now = Date.parse('2026-11-28T08:00:00Z');
const context = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  storeId: '22222222-2222-4222-8222-222222222222',
  accountId: '33333333-3333-4333-8333-333333333333',
  oauthGeneration: 1, clientId: 'app-1', environment: 'production',
  source: 'storefront', payerEmail: 'buyer@example.com', grossCents: 500,
  normalSplitDisabled: true, nativeSplitUnknown: true,
};
const config = {
  tenantId: context.tenantId, storeId: context.storeId, accountId: context.accountId,
  oauthGeneration: 1, applicationClientId: 'app-1',
  pilotId: '44444444-4444-4444-8444-444444444444',
  payerEmailSha256: createHash('sha256').update('buyer@example.com').digest('hex'),
  expiresAt: '2026-11-28T09:00:00Z',
};
test('H5 pilot: exact scope, buyer, amount, application, OAuth generation and short expiry', () => {
  const raw = JSON.stringify(config);
  assert.equal(resolvePixSplitPilot(raw, context, now)?.idempotencyKey, 'split-pilot:' + config.pilotId);
  assert.equal(resolvePixSplitPilot(raw, {...context, payerEmail: 'BUYER@example.com'}, now)?.pilotId, config.pilotId);
  for (const changed of [
    {tenantId: 'other'}, {storeId: 'other'}, {accountId: 'other'}, {oauthGeneration: 2},
    {clientId: 'other'}, {environment: 'sandbox'}, {source: 'pos'}, {payerEmail: 'other@example.com'},
    {grossCents: 501}, {normalSplitDisabled: false}, {nativeSplitUnknown: false},
  ]) assert.equal(resolvePixSplitPilot(raw, {...context, ...changed}, now), null);
  assert.equal(resolvePixSplitPilot(raw, context, now + 3600000), null);
  assert.equal(resolvePixSplitPilot(JSON.stringify({...config, expiresAt: '2026-11-29T08:00:00Z'}), context, now), null);
  for (const value of [undefined, '', '{', 'null', '[]', '{}']) assert.equal(resolvePixSplitPilot(value, context, now), null);
});
test('H5 pilot: adapter sends fee only for explicitly authorized fixed pilot or verified native split', async () => {
  let body: Record<string, unknown> = {};
  const provider = new MercadoPagoPixProvider({fetchImpl: async (_url, init) => {
    body = JSON.parse(String(init?.body || '{}'));
    return new Response(JSON.stringify({id: 1001, status: 'pending', transaction_amount: body.transaction_amount,
      point_of_interaction: {transaction_data: {qr_code: 'fixture'}}}), {status: 201});
  }});
  for (const [authorized, verified, gross, fee, expected] of [
    [false, false, 500, 20, undefined], [true, false, 500, 20, 0.2],
    [true, false, 501, 20, undefined], [true, false, 500, 21, undefined],
    [false, true, 900, 20, 0.2],
  ] as const) {
    const result = await provider.createPixChargeDetailed({
      providerCode: 'mercado_pago', tenantId: context.tenantId, storeId: context.storeId,
      orderId: 'order', paymentRecordId: 'record', amountCents: gross,
      idempotencyKey: 'fixture', expiresInSeconds: 1800,
      nativeSplit: {platformCommissionCents: fee},
    } as any, {sellerAccessToken: 'fixture', payerEmail: 'buyer@example.com', nativeSplitVerified: verified, splitPilotAuthorized: authorized});
    assert.equal(result.ok, true);
    assert.equal(body.application_fee, expected);
  }
  assert.equal(provider.capabilities.nativeSplit, 'unknown');
});

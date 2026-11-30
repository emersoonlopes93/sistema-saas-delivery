import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PAYMENT_ACTIVATION, MERCADO_PAGO_DEFAULT_CAPABILITIES } from '@saas/contracts';
import { resolvePixHomologationSplit } from './modules/payments/pix-split-homologation.policy.js';
import { MercadoPagoPixProvider } from './modules/payments/mercado-pago.pix.provider.js';

const active = { ...DEFAULT_PAYMENT_ACTIVATION, providerEnabled: true, tenantEnabled: true, pixEnabled: true };
const unknown = { ...MERCADO_PAGO_DEFAULT_CAPABILITIES, nativeSplit: 'unknown' as const, pixCharge: true, webhookSignature: true };

test('H5: explicit global DEV opt-in, store Pix controls and verified capability stay independent', () => {
  for (const flag of [undefined, '', 'false', 'TRUE', '1']) {
    assert.deepEqual(resolvePixHomologationSplit(active, unknown, flag), {strategy: 'pix_no_commission', experimental: false});
  }
  assert.deepEqual(resolvePixHomologationSplit(active, unknown, 'true'), {strategy: 'native_split', experimental: true});
  assert.equal(unknown.nativeSplit, 'unknown');
  for (const disabled of [{providerEnabled: false}, {tenantEnabled: false}, {pixEnabled: false}]) {
    assert.equal(resolvePixHomologationSplit({...active, ...disabled}, unknown, 'true').strategy, 'disabled');
  }
  assert.equal(resolvePixHomologationSplit(active, {...unknown, webhookSignature: false}, 'true').strategy, 'disabled');
  assert.equal(resolvePixHomologationSplit(active, {...unknown, nativeSplit: 'unsupported'}, 'true').strategy, 'disabled');
  assert.equal(resolvePixHomologationSplit({...active, splitEnabled: true, requireNativeSplit: true}, unknown, 'false').strategy, 'disabled');
  assert.deepEqual(resolvePixHomologationSplit({...active, splitEnabled: true}, {...unknown, nativeSplit: 'verified'}, undefined), {strategy: 'native_split', experimental: false});
  assert.deepEqual(resolvePixHomologationSplit({...active, splitEnabled: true, allowLedgerReceivable: true}, unknown, 'true'), {strategy: 'native_split', experimental: true});
});
test('H5: adapter applies configured positive commission for varying amounts without claiming verified', async () => {
  let body: Record<string, unknown> = {};
  const provider = new MercadoPagoPixProvider({fetchImpl: async (_url, init) => {
    body = JSON.parse(String(init?.body || '{}'));
    return new Response(JSON.stringify({id: 1001, status: 'pending', transaction_amount: body.transaction_amount,
      point_of_interaction: {transaction_data: {qr_code: 'fixture'}}}), {status: 201});
  }});
  for (const [authorized, verified, gross, fee, expected] of [
    [false, false, 500, 20, undefined], [true, false, 500, 20, 0.2],
    [true, false, 1100, 35, 0.35], [true, false, 900, 0, undefined],
    [false, true, 900, 20, 0.2],
  ] as const) {
    const result = await provider.createPixChargeDetailed({
      providerCode: 'mercado_pago', tenantId: 'tenant', storeId: 'store',
      orderId: 'order', paymentRecordId: 'record', amountCents: gross,
      idempotencyKey: 'fixture', expiresInSeconds: 1800,
      nativeSplit: {platformCommissionCents: fee},
    } as any, {sellerAccessToken: 'fixture', payerEmail: 'buyer@example.com', nativeSplitVerified: verified, splitHomologationAuthorized: authorized});
    assert.equal(result.ok, true);
    assert.equal(body.application_fee, expected);
  }
  assert.equal(provider.capabilities.nativeSplit, 'unknown');
});

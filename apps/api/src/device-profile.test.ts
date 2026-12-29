import test from 'node:test';
import assert from 'node:assert/strict';
import type { CheckoutInput } from '@saas/contracts';
import { issueDeviceCheckoutTicket, exchangeDeviceTicket, readDeviceProfile, DEVICE_PROFILE_TTL } from './modules/orders/device-profile.js';

const scope = { tenantId: 'tenant-a', storeId: 'store-a' };
const other = { tenantId: 'tenant-b', storeId: 'store-a' };
const now = 1700000000;
const input = { customer: { name: 'Ana Teste', phone: '11999991234' }, fulfillmentType: 'pickup' } as CheckoutInput;
const order = { publicToken: '55555555-5555-4555-8555-555555555551', orderNumber: 1 };
const order2 = { publicToken: '55555555-5555-4555-8555-555555555552', orderNumber: 2 };
process.env.CONSUMER_CLAIM_PROOF_SECRET = 'synthetic-device-profile-test-secret';

test('successful checkout issues encrypted purpose-specific ticket and device capability', () => {
  const ticket = issueDeviceCheckoutTicket(scope, input, order, now)!;
  assert.ok(ticket);
  assert.ok(!Buffer.from(ticket, 'base64url').includes(Buffer.from(input.customer.phone)));
  assert.equal(readDeviceProfile(scope, ticket, now), null);
  const exchanged = exchangeDeviceTicket(scope, ticket, null, now)!;
  assert.ok(exchanged);
  assert.equal(exchanged.expiresIn, DEVICE_PROFILE_TTL);
  assert.deepEqual(exchanged.profile, { name: input.customer.name, phone: input.customer.phone, address: null, orders: [order] });
  assert.deepEqual(readDeviceProfile(scope, exchanged.token, now + DEVICE_PROFILE_TTL - 1), exchanged.profile);
  assert.equal(readDeviceProfile(scope, exchanged.token, now + DEVICE_PROFILE_TTL), null);
  assert.equal(exchangeDeviceTicket(scope, exchanged.token, null, now), null);
  assert.equal(exchangeDeviceTicket(scope, ticket, null, now + 300), null);
});

test('tampering, foreign scopes, fabricated order, and key rotation fail closed', () => {
  assert.equal(issueDeviceCheckoutTicket(scope, input, { ...order, publicToken: 'invalid' }, now), null);
  assert.equal(issueDeviceCheckoutTicket(scope, input, { ...order, orderNumber: 0 }, now), null);
  const ticket = issueDeviceCheckoutTicket(scope, input, order, now)!;
  assert.equal(exchangeDeviceTicket(other, ticket, null, now), null);
  assert.equal(exchangeDeviceTicket({ ...scope, storeId: 'store-b' }, ticket, null, now), null);
  const token = exchangeDeviceTicket(scope, ticket, null, now)!.token;
  assert.equal(readDeviceProfile(other, token, now), null);
  const bytes = Buffer.from(token, 'base64url');
  bytes[15] ^= 1;
  assert.equal(readDeviceProfile(scope, bytes.toString('base64url'), now), null);
  assert.equal(readDeviceProfile(scope, 'x'.repeat(3601), now), null);
  const old = process.env.CONSUMER_CLAIM_PROOF_SECRET;
  try {
    process.env.CONSUMER_CLAIM_PROOF_SECRET = 'synthetic-new-key';
    assert.equal(readDeviceProfile(scope, token, now), null);
  } finally { process.env.CONSUMER_CLAIM_PROOF_SECRET = old; }
});

test('only same browser capability keeps recent history; duplicate replay is deduplicated', () => {
  const first = exchangeDeviceTicket(scope, issueDeviceCheckoutTicket(scope, input, order, now), null, now)!;
  const secondTicket = issueDeviceCheckoutTicket(scope, input, order2, now)!;
  const freshBrowser = exchangeDeviceTicket(scope, secondTicket, null, now)!;
  assert.deepEqual(freshBrowser.profile?.orders, [order2]);
  const second = exchangeDeviceTicket(scope, secondTicket, first.token, now)!;
  assert.deepEqual(second.profile?.orders, [order2, order]);
  assert.deepEqual(exchangeDeviceTicket(scope, secondTicket, second.token, now)?.profile?.orders, [order2, order]);
  const otherName = { ...input, customer: { ...input.customer, name: 'Outra pessoa' } };
  assert.deepEqual(exchangeDeviceTicket(scope, issueDeviceCheckoutTicket(scope, otherName, order2, now), first.token, now)?.profile?.orders, [order2]);
  const otherPhone = { ...input, customer: { ...input.customer, phone: '11999991111' } };
  assert.deepEqual(exchangeDeviceTicket(scope, issueDeviceCheckoutTicket(scope, otherPhone, order2, now), first.token, now)?.profile?.orders, [order2]);
});

test('delivery address is remembered, pickup keeps it only with same device and history is bounded', () => {
  const address = { zipCode: '11700000', street: 'Rua Teste', number: '10', neighborhood: 'Centro', city: 'Praia Grande', state: 'SP' };
  const delivery = { ...input, fulfillmentType: 'delivery', deliveryAddress: address } as CheckoutInput;
  const first = exchangeDeviceTicket(scope, issueDeviceCheckoutTicket(scope, delivery, order, now), null, now)!;
  let token = first.token;
  for (let n = 2; n <= 9; n++) {
    const next = { publicToken: `55555555-5555-4555-8555-55555555555${n}`, orderNumber: n };
    token = exchangeDeviceTicket(scope, issueDeviceCheckoutTicket(scope, input, next, now), token, now)!.token;
  }
  const profile = readDeviceProfile(scope, token, now)!;
  assert.deepEqual(profile.address, address);
  assert.equal(profile.orders.length, 5);
  assert.equal(profile.orders[0]?.orderNumber, 9);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  signUpSchema,
  createTenantSchema,
  createStoreSchema,
  onboardingInputSchema,
  ORDER_OPERATIONAL_STATUSES,
  ACTIVE_ORDER_STATUSES,
  getNextOrderStatus,
  isValidOrderTransition,
  orderStatusTransitionSchema,
  structuredDeliveryAddressSchema,
  deliveryQuoteInputSchema,
  checkoutInputSchema,
  normalizeDeliveryAddressForHash,
  deliveryAddressAutocompleteQuerySchema,
  deliveryAddressAutocompleteResponseSchema,
  GEOAPIFY_ATTRIBUTION_TEXT,
  replaceOperatingScheduleSchema,
  setOperatingStatusSchema,
} from './index.js';

test('MVP-12 operating schedule accepts multiple shifts, overnight hours and breaks', () => {
  const parsed = replaceOperatingScheduleSchema.safeParse({
    expectedVersion: 3,
    timezone: 'America/Sao_Paulo',
    scheduleEnforced: true,
    deliveryOutsideHoursPolicy: 'reject',
    pickupOutsideHoursPolicy: 'accept',
    weekly: [{
      dayOfWeek: 6,
      shifts: [
        { openTime: '11:00', closeTime: '15:00', spansNextDay: false, breaks: [] },
        { openTime: '18:00', closeTime: '02:00', spansNextDay: true, breaks: [{ startTime: '23:30', endTime: '00:10', spansNextDay: true }] },
      ],
    }],
    exceptions: [{ date: '2026-12-25', isClosed: true, description: 'Natal', shifts: [] }],
  });
  assert.equal(parsed.success, true);
});

test('MVP-12 operating contracts reject duplicate days and incoherent status payloads', () => {
  const repeatedDay = {
    expectedVersion: 1,
    timezone: 'America/Sao_Paulo',
    scheduleEnforced: true,
    deliveryOutsideHoursPolicy: 'reject',
    pickupOutsideHoursPolicy: 'reject',
    weekly: [0, 0].map((dayOfWeek) => ({ dayOfWeek, shifts: [] })),
    exceptions: [],
  };
  assert.equal(replaceOperatingScheduleSchema.safeParse(repeatedDay).success, false);
  assert.equal(setOperatingStatusSchema.safeParse({
    expectedVersion: 1,
    manualOverride: 'none',
    manualOverrideReason: 'não deveria existir',
    manualOverrideUntil: null,
    isPaused: false,
    pauseReason: null,
    pauseUntil: null,
  }).success, false);
});

test('MVP-12 overnight break validation rejects inverted, overlapping, and out-of-shift breaks', () => {
  const base = (breaks: Array<{ startTime: string; endTime: string; spansNextDay: boolean }>) => replaceOperatingScheduleSchema.safeParse({
    expectedVersion: 1,
    timezone: 'America/Sao_Paulo',
    scheduleEnforced: true,
    deliveryOutsideHoursPolicy: 'reject',
    pickupOutsideHoursPolicy: 'reject',
    weekly: [{
      dayOfWeek: 5,
      shifts: [{ openTime: '18:00', closeTime: '02:00', spansNextDay: true, breaks }],
    }],
    exceptions: [],
  });

  // Valid: 23:30-00:15 (spansNextDay=true) and 00:30-01:00 (spansNextDay=false)
  assert.equal(base([
    { startTime: '23:30', endTime: '00:15', spansNextDay: true },
    { startTime: '00:30', endTime: '01:00', spansNextDay: false },
  ]).success, true);

  // Invalid: 00:30-00:15 with spansNextDay=true
  assert.equal(base([
    { startTime: '00:30', endTime: '00:15', spansNextDay: true },
  ]).success, false);

  // Invalid: overlapping after midnight (23:45-00:45 spansNextDay=true + 00:30-01:00 spansNextDay=false)
  assert.equal(base([
    { startTime: '23:45', endTime: '00:45', spansNextDay: true },
    { startTime: '00:30', endTime: '01:00', spansNextDay: false },
  ]).success, false);

  // Invalid: exceeds shift close (01:30-02:30)
  assert.equal(base([
    { startTime: '01:30', endTime: '02:30', spansNextDay: false },
  ]).success, false);
});

test('Contracts Validation - signUpSchema', () => {
  const valid = signUpSchema.safeParse({
    fullName: 'Maria Oliveira',
    email: 'maria@restaurante.com',
    password: 'password123',
  });
  assert.equal(valid.success, true);

  const invalidEmail = signUpSchema.safeParse({
    fullName: 'Maria',
    email: 'not-an-email',
    password: '123',
  });
  assert.equal(invalidEmail.success, false);
});

test('Contracts Validation - createTenantSchema requires valid slug', () => {
  const valid = createTenantSchema.safeParse({
    name: 'Pizzaria Bella',
    slug: 'pizzaria-bella',
  });
  assert.equal(valid.success, true);

  const invalidSlug = createTenantSchema.safeParse({
    name: 'Pizzaria Bella',
    slug: 'Pizzaria Com Espaços!',
  });
  assert.equal(invalidSlug.success, false);
});

test('Contracts Validation - createStoreSchema default settings', () => {
  const result = createStoreSchema.safeParse({
    name: 'Loja Centro',
    slug: 'loja-centro',
    phone: '11987654321',
  });
  assert.equal(result.success, true);
});

test('Contracts Validation - onboardingInputSchema wraps tenant and store', () => {
  const payload = {
    tenant: {
      name: 'Sushi House',
      slug: 'sushi-house',
    },
    store: {
      name: 'Unidade Principal',
      slug: 'unidade-principal',
      phone: '11912345678',
    },
  };
  const parsed = onboardingInputSchema.safeParse(payload);
  assert.equal(parsed.success, true);
});

test('Contracts Validation - order transitions and statuses match backend workflow', () => {
  assert.deepEqual(ORDER_OPERATIONAL_STATUSES, [
    'pending',
    'accepted',
    'preparing',
    'ready',
    'dispatched',
    'delivered',
    'canceled',
  ]);
  assert.deepEqual(ACTIVE_ORDER_STATUSES, ['pending', 'accepted', 'preparing', 'ready', 'dispatched']);

  assert.equal(getNextOrderStatus('pending', 'delivery'), 'accepted');
  assert.equal(getNextOrderStatus('ready', 'delivery'), 'dispatched');
  assert.equal(getNextOrderStatus('ready', 'pickup'), 'delivered');
  assert.equal(getNextOrderStatus('dispatched', 'delivery'), 'delivered');
  assert.equal(getNextOrderStatus('delivered', 'delivery'), null);
  assert.equal(getNextOrderStatus('canceled', 'pickup'), null);

  assert.equal(isValidOrderTransition('ready', 'dispatched', 'pickup'), false);
  assert.equal(isValidOrderTransition('ready', 'delivered', 'pickup'), true);
  assert.equal(isValidOrderTransition('pending', 'canceled', 'delivery'), true);
  assert.equal(isValidOrderTransition('accepted', 'canceled', 'pickup'), true);
  assert.equal(isValidOrderTransition('preparing', 'canceled', 'delivery'), false);

  assert.equal(
    orderStatusTransitionSchema.safeParse({ expectedStatus: 'pending', nextStatus: 'accepted' }).success,
    true,
  );
  assert.equal(
    orderStatusTransitionSchema.safeParse({ expectedStatus: 'pending', nextStatus: 'canceled' }).success,
    false,
  );
  assert.equal(
    orderStatusTransitionSchema.safeParse({
      expectedStatus: 'pending',
      nextStatus: 'canceled',
      reason: 'Cliente desistiu',
    }).success,
    true,
  );
});

test('Contracts Validation - 03C.5A geographic quote and checkout schemas reject CEP-only and client tampering', () => {
  const validAddr = structuredDeliveryAddressSchema.safeParse({
    zipCode: '01310-100',
    street: 'Avenida Paulista',
    number: '1000',
    complement: 'Conjunto 101',
    neighborhood: 'Bela Vista',
    city: 'São Paulo',
    state: 'sp',
  });
  assert.equal(validAddr.success, true);
  if (validAddr.success) {
    assert.equal(validAddr.data.zipCode, '01310100');
    assert.equal(validAddr.data.state, 'SP');
  }

  // Reject CEP-only / digits-only street
  assert.equal(
    structuredDeliveryAddressSchema.safeParse({
      zipCode: '01310-100',
      street: '01310100',
      number: '1000',
      neighborhood: 'Bela Vista',
      city: 'São Paulo',
    }).success,
    false,
  );

  // Reject client-supplied coordinates, feeCents or areaId on deliveryQuoteInputSchema
  assert.equal(
    deliveryQuoteInputSchema.safeParse({
      address: {
        zipCode: '01310-100',
        street: 'Avenida Paulista',
        number: '1000',
        neighborhood: 'Bela Vista',
        city: 'São Paulo',
      },
      coordinates: { longitude: -46.655, latitude: -23.561 },
    }).success,
    false,
  );
  assert.equal(
    deliveryQuoteInputSchema.safeParse({
      address: {
        zipCode: '01310-100',
        street: 'Avenida Paulista',
        number: '1000',
        neighborhood: 'Bela Vista',
        city: 'São Paulo',
      },
      feeCents: 0,
    }).success,
    false,
  );

  // Normalize address hash deterministically across formatting variations
  const h1 = normalizeDeliveryAddressForHash({
    zipCode: '01310-100',
    street: '  Avenida   Paulista ',
    number: '1000',
    complement: 'Apto 10',
    neighborhood: 'Bela Vista',
    city: 'São Paulo',
    state: 'sp',
  });
  const h2 = normalizeDeliveryAddressForHash({
    zipCode: '01310100',
    street: 'avenida paulista',
    number: '1000',
    complement: 'apto 10',
    neighborhood: 'bela vista',
    city: 'são paulo',
    state: 'SP',
  });
  assert.deepEqual(h1, h2);

  // Checkout schema requires expectedDeliveryFeeCents when using deliveryQuoteId without deliveryZoneId
  const baseCheckout = {
    idempotencyKey: '11111111-1111-4111-8111-111111111111',
    expectedSubtotalCents: 2500,
    customer: { name: 'Cliente Teste', phone: '11999990000' },
    fulfillmentType: 'delivery' as const,
    deliveryQuoteId: '22222222-2222-4222-8222-222222222222',
    deliveryAddress: {
      zipCode: '01310-100',
      street: 'Avenida Paulista',
      number: '1000',
      neighborhood: 'Bela Vista',
      city: 'São Paulo',
    },
    paymentMethod: 'pix' as const,
    items: [
      {
        productId: '33333333-3333-4333-8333-333333333333',
        variantId: '44444444-4444-4444-8444-444444444444',
        quantity: 1,
        selections: [],
      },
    ],
  };
  assert.equal(checkoutInputSchema.safeParse(baseCheckout).success, false);
  assert.equal(
    checkoutInputSchema.safeParse({ ...baseCheckout, expectedDeliveryFeeCents: 600 }).success,
    true,
  );

  // 03C.5B autocomplete query & response contracts
  assert.equal(
    deliveryAddressAutocompleteQuerySchema.safeParse({
      text: 'Av. Paulista 1000',
      zipCode: '01310-100',
      city: 'São Paulo',
      state: 'sp',
    }).success,
    true,
  );
  assert.equal(
    deliveryAddressAutocompleteQuerySchema.safeParse({ text: 'ab' }).success,
    false,
  );
  assert.equal(
    deliveryAddressAutocompleteQuerySchema.safeParse({
      text: 'Av. Paulista 1000',
      apiKey: 'secret',
    }).success,
    false,
  );
  assert.equal(
    deliveryAddressAutocompleteResponseSchema.safeParse({
      suggestions: [
        {
          suggestionId: 'place-1',
          label: 'Avenida Paulista, 1000 - Bela Vista, São Paulo - SP, 01310-100',
          zipCode: '01310100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
          state: 'SP',
          resultType: 'building',
          confidence: 0.96,
          precision: 'rooftop',
          isConfirmableBuildingLevel: true,
        },
      ],
      attribution: GEOAPIFY_ATTRIBUTION_TEXT,
    }).success,
    true,
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkoutComboItemSchema,
  comboDefinitionInputSchema,
  comboDraftCreateSchema,
  comboMetadataUpdateSchema,
  comboQuoteRequestSchema,
  comboStoreConfigSchema,
  commercialScheduleSchema,
  labelInputSchema,
  parseComboCompositionSnapshot,
  showcaseInputSchema,
} from './combos.js';
import { renderEscPosDocument } from './escpos.js';
import { checkoutInputSchema } from './orders.js';
import { authenticatedCheckoutInputSchema } from './whitelabel-portal.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';

test('comboDraftCreateSchema validates pricing modes and discount bounds', () => {
  assert.equal(
    comboDraftCreateSchema.safeParse({
      name: 'Combo Casal',
      categoryId: UUID_1,
      basePriceCents: 4990,
      pricingMode: 'sum_discount_percent',
      discountValue: 15,
    }).success,
    true,
  );
  assert.equal(
    comboDraftCreateSchema.safeParse({
      name: 'Combo Inválido',
      categoryId: UUID_1,
      basePriceCents: 4990,
      pricingMode: 'sum_discount_percent',
      discountValue: 101,
    }).success,
    false,
  );
});

test('comboDefinitionInputSchema rejects surcharge in fixed mode, qty!=1 in choice, and duplicate variant', () => {
  const baseItem = {
    componentProductId: UUID_1,
    componentVariantId: UUID_2,
    quantity: 1,
    surchargeCents: 0,
    isDefault: true,
    modifiersIncluded: false,
  };

  assert.equal(
    comboDefinitionInputSchema.safeParse({
      expectedRevision: 1,
      pricingMode: 'fixed_plus_surcharges',
      discountValue: 0,
      groups: [{ name: 'Bebida', kind: 'choice', minQuantity: 1, maxQuantity: 1, items: [{ ...baseItem, surchargeCents: 300 }] }],
    }).success,
    true,
  );

  // Fixed mode rejects surcharge
  assert.equal(
    comboDefinitionInputSchema.safeParse({
      expectedRevision: 1,
      pricingMode: 'fixed',
      discountValue: 0,
      groups: [{ name: 'Bebida', kind: 'choice', minQuantity: 1, maxQuantity: 1, items: [{ ...baseItem, surchargeCents: 300 }] }],
    }).success,
    false,
  );

  // Choice group rejects quantity != 1
  assert.equal(
    comboDefinitionInputSchema.safeParse({
      expectedRevision: 1,
      pricingMode: 'fixed_plus_surcharges',
      discountValue: 0,
      groups: [{ name: 'Bebida', kind: 'choice', minQuantity: 1, maxQuantity: 1, items: [{ ...baseItem, quantity: 2 }] }],
    }).success,
    false,
  );

  // Duplicate variant inside same group
  assert.equal(
    comboDefinitionInputSchema.safeParse({
      expectedRevision: 1,
      pricingMode: 'fixed_plus_surcharges',
      discountValue: 0,
      groups: [{ name: 'Bebida', kind: 'choice', minQuantity: 1, maxQuantity: 2, items: [baseItem, baseItem] }],
    }).success,
    false,
  );
});

test('commercialScheduleSchema validates date order, time pairs, and distinct times', () => {
  assert.equal(
    commercialScheduleSchema.safeParse({
      validFrom: '2026-12-01T10:00:00-03:00',
      validUntil: '2026-12-31T23:59:59-03:00',
      daysOfWeek: [1, 5, 7],
      timeStart: '18:00',
      timeEnd: '23:00',
    }).success,
    true,
  );

  assert.equal(
    commercialScheduleSchema.safeParse({
      validFrom: '2026-12-10T10:00:00Z',
      validUntil: '2026-12-01T10:00:00Z',
    }).success,
    false,
  );

  assert.equal(
    commercialScheduleSchema.safeParse({
      timeStart: '18:00',
      timeEnd: '18:00',
    }).success,
    false,
  );

  assert.equal(
    commercialScheduleSchema.safeParse({
      timeStart: '18:00',
    }).success,
    false,
  );
});

test('showcaseInputSchema, labelInputSchema, metadata, storeConfig, quote and checkoutComboItem schemas', () => {
  assert.equal(
    showcaseInputSchema.safeParse({
      name: 'Destaques',
      kind: 'featured',
      maxItems: 2,
      productIds: [UUID_1, UUID_2],
    }).success,
    true,
  );

  // Duplicate productIds rejected
  assert.equal(
    showcaseInputSchema.safeParse({
      name: 'Destaques',
      kind: 'manual',
      maxItems: 5,
      productIds: [UUID_1, UUID_1],
    }).success,
    false,
  );

  // Exceeding maxItems on manual showcase rejected
  assert.equal(
    showcaseInputSchema.safeParse({
      name: 'Destaques',
      kind: 'manual',
      maxItems: 1,
      productIds: [UUID_1, UUID_2],
    }).success,
    false,
  );

  assert.equal(labelInputSchema.safeParse({ name: 'Novo', tone: 'highlight', active: true }).success, true);
  assert.equal(labelInputSchema.safeParse({ name: '', tone: 'highlight' }).success, false);

  assert.equal(comboMetadataUpdateSchema.safeParse({ name: 'Combo Editado', categoryId: UUID_1, position: 2 }).success, true);
  assert.equal(comboStoreConfigSchema.safeParse({ available: true, priceOverrideCents: 3990 }).success, true);
  assert.equal(comboQuoteRequestSchema.safeParse({ comboVersion: 1, picks: [{ groupId: UUID_1, itemId: UUID_2, selections: [] }] }).success, true);
  assert.equal(
    checkoutComboItemSchema.safeParse({
      itemKind: 'combo',
      productId: UUID_1,
      variantId: UUID_2,
      quantity: 1,
      combo: { comboVersion: 1, picks: [{ groupId: UUID_3, itemId: UUID_4, selections: [] }] },
    }).success,
    true,
  );
});

test('checkoutInputSchema & authenticatedCheckoutInputSchema preserve legacy simple shape and accept combos', () => {
  const legacyPayload = {
    idempotencyKey: UUID_1,
    expectedSubtotalCents: 2500,
    customer: { name: 'Cliente Teste', phone: '11999990000' },
    fulfillmentType: 'pickup',
    paymentMethod: 'pix',
    items: [{ productId: UUID_2, variantId: UUID_3, quantity: 1, selections: [] }],
  };
  const parsedLegacy = checkoutInputSchema.parse(legacyPayload);
  assert.equal('itemKind' in parsedLegacy.items[0]!, false, 'legacy payload must not gain itemKind so fingerprint stays bit-identical');

  const comboPayload = {
    ...legacyPayload,
    items: [
      {
        itemKind: 'combo',
        productId: UUID_1,
        variantId: UUID_2,
        quantity: 1,
        combo: { comboVersion: 2, picks: [{ groupId: UUID_3, itemId: UUID_4, selections: [] }] },
      },
    ],
  };
  assert.equal(checkoutInputSchema.safeParse(comboPayload).success, true);
  assert.equal(authenticatedCheckoutInputSchema.safeParse(comboPayload).success, true);
});

test('parseComboCompositionSnapshot and renderEscPosDocument handle combo composition without duplicating prices', () => {
  assert.equal(parseComboCompositionSnapshot(null), null);
  assert.equal(parseComboCompositionSnapshot({}), null);
  const parsed = parseComboCompositionSnapshot({
    comboVersion: 1,
    pricingMode: 'fixed_plus_surcharges',
    savingsCents: 1000,
    components: [
      {
        groupId: UUID_1,
        groupName: 'Burgers',
        itemId: UUID_2,
        productId: UUID_3,
        productName: 'Smash Burger',
        variantId: UUID_4,
        variantName: 'Duplo',
        unitPriceCents: 2500,
        surchargeCents: 0,
        modifiersIncluded: false,
        modifiers: [{ groupId: UUID_1, groupName: 'Molhos', optionId: UUID_2, optionName: 'Cheddar', quantity: 1, unitPriceCents: 400, chargedCents: 400 }],
        extrasCents: 400,
        waivedCents: 0,
      },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.components.length, 1);
  assert.equal(parsed.components[0]!.modifiers[0]!.optionName, 'Cheddar');

  const kitchen = renderEscPosDocument({
    documentType: 'kitchen_ticket',
    destination: 'kitchen',
    paperWidth: '58mm',
    order: {
      storeName: 'PedeHub',
      orderNumber: 42,
      source: 'storefront',
      fulfillmentType: 'pickup',
      customerName: 'Ana',
      paymentMethod: 'pix',
      paymentStatus: 'paid',
      subtotalCents: 4500,
      deliveryFeeCents: 0,
      discountCents: 0,
      totalCents: 4500,
      createdAtIso: '2026-12-03T12:00:00Z',
      items: [
        {
          productName: 'Combo Duplo',
          variantName: 'Combo',
          quantity: 1,
          unitPriceCents: 4500,
          totalPriceCents: 4500,
          itemKind: 'combo',
          comboComponents: [
            { groupName: 'Burgers', productName: 'Smash Burger', variantName: 'Duplo', modifiers: [{ optionName: 'Cheddar', quantity: 1 }] },
          ],
        },
      ],
    },
  });
  assert.ok(kitchen.renderedText.includes('1x Combo Duplo (Combo)'));
  assert.ok(kitchen.renderedText.includes('  - Smash Burger (Duplo)'));
  assert.ok(kitchen.renderedText.includes('    + Cheddar'));
  assert.equal(kitchen.renderedText.includes('R$ 45,00'), false);

  const counter = renderEscPosDocument({
    documentType: 'counter_receipt',
    destination: 'counter',
    paperWidth: '80mm',
    order: {
      storeName: 'PedeHub',
      orderNumber: 42,
      source: 'storefront',
      fulfillmentType: 'pickup',
      customerName: 'Ana',
      paymentMethod: 'pix',
      paymentStatus: 'paid',
      subtotalCents: 4500,
      deliveryFeeCents: 0,
      discountCents: 0,
      totalCents: 4500,
      createdAtIso: '2026-12-03T12:00:00Z',
      items: [
        {
          productName: 'Combo Duplo',
          variantName: 'Combo',
          quantity: 1,
          unitPriceCents: 4500,
          totalPriceCents: 4500,
          itemKind: 'combo',
          comboComponents: [
            { groupName: 'Burgers', productName: 'Smash Burger', variantName: 'Duplo', modifiers: [{ optionName: 'Cheddar', quantity: 1 }] },
          ],
        },
      ],
    },
  });
  assert.equal(counter.renderedText.split('R$ 45,00').length - 1, 3, 'price appears on item line, subtotal and total only');
  assert.ok(counter.renderedText.includes('  - Smash Burger (Duplo)'));
});

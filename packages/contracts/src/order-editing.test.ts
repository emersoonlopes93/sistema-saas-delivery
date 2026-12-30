import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDraftLine,
  buildCustomerDialTarget,
  computeDraftSignature,
  orderEditPreviewInputSchema,
  classifyOrderSearchTerm,
  draftFromOrderItems,
  draftToEditLines,
  estimateDraftSubtotalCents,
  evaluateOrderEditability,
  isDraftChanged,
  normalizeExternalDisplayId,
  orderEditInputSchema,
  removeDraftLine,
  replaceDraftLine,
  resolveOrderDisplayNumber,
  setDraftNotes,
  setDraftQuantity,
} from './order-editing.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
const U4 = '44444444-4444-4444-8444-444444444444';

test('resolveOrderDisplayNumber prioriza número comercial do marketplace e preserva zeros à esquerda', () => {
  const m = resolveOrderDisplayNumber({
    source: '99food',
    external_provider: '99food',
    external_display_id: '07284',
    external_order_id: '5764607523034234880123456',
    order_number: 153,
  });
  assert.equal(m.primary, '99Food · #07284');
  assert.equal(m.secondary, 'PedeHub #153');
  assert.equal(m.externalNumber, '07284');
  assert.equal(m.isMarketplace, true);

  // Nunca confunde identificador técnico longo com displayId
  assert.equal(normalizeExternalDisplayId('5764607523034234880123456', '5764607523034234880123456'), null);
  assert.equal(normalizeExternalDisplayId('EXT-123', 'EXT-123'), null);

  // Pedido próprio
  const own = resolveOrderDisplayNumber({ source: 'storefront', order_number: 42 });
  assert.equal(own.primary, '#42');
  assert.equal(own.secondary, null);
  assert.equal(own.isMarketplace, false);
});

test('classifyOrderSearchTerm reconhece números internos, externos com zeros à esquerda e nomes', () => {
  assert.deepEqual(classifyOrderSearchTerm('#07284'), { kind: 'number', digits: '07284', external: '07284' });
  assert.deepEqual(classifyOrderSearchTerm('153'), { kind: 'number', digits: '153', external: '153' });
  assert.deepEqual(classifyOrderSearchTerm('Maria Silva'), { kind: 'text', text: 'Maria Silva' });
  assert.equal(classifyOrderSearchTerm('   '), null);
});

test('buildCustomerDialTarget monta telefone;identificador preservando zeros à esquerda e privacidade', () => {
  const combined = buildCustomerDialTarget('(11) 99999-0000', '012345');
  assert.equal(combined.telUri, 'tel:11999990000;012345');
  assert.equal(combined.copyText, '11999990000;012345');
  assert.equal(combined.identifier, '012345');
  assert.equal(combined.combined, true);

  const parsed = buildCustomerDialTarget('11999990000;007890');
  assert.equal(parsed.telUri, 'tel:11999990000;007890');
  assert.equal(parsed.identifier, '007890');
  assert.equal(parsed.combined, true);

  const plain = buildCustomerDialTarget('+55 (11) 99999-0000');
  assert.equal(plain.telUri, 'tel:+5511999990000');
  assert.equal(plain.combined, false);

  // Nunca tenta discar telefone mascarado ou protegido
  assert.equal(buildCustomerDialTarget('Privacy Protection').telUri, null);
  assert.equal(buildCustomerDialTarget('119****0000').telUri, null);
});

test('draft helpers calculam substituição Guaraná R$10 -> Coca R$13 (+R$3) e validam schema', () => {
  const original = draftFromOrderItems([
    { id: U1, product_name: 'Guaraná 2 L', variant_name: '2 L', quantity: 1, unit_price_cents: 1000, extras_cents: 0, total_cents: 1000 },
  ]);
  assert.equal(estimateDraftSubtotalCents(original), 1000);
  assert.equal(isDraftChanged(original, original), false);

  let draft = replaceDraftLine(original, U1, {
    orderItemId: null,
    productName: 'Coca-Cola 2 L',
    variantName: '2 L',
    quantity: 1,
    notes: 'Bem gelada',
    unitTotalCents: 1300,
    modifiers: [],
    item: { itemKind: 'simple', productId: U2, variantId: U3, quantity: 1, selections: [] },
  });
  assert.equal(estimateDraftSubtotalCents(draft), 1300);
  assert.equal(isDraftChanged(original, draft), true);

  draft = setDraftQuantity(draft, draft[0]!.key, 2);
  draft = setDraftNotes(draft, draft[0]!.key, 'Sem gelo');
  assert.equal(estimateDraftSubtotalCents(draft), 2600);

  draft = addDraftLine(
    draft,
    {
      orderItemId: null,
      productName: 'Batata Frita',
      variantName: 'G',
      quantity: 1,
      notes: null,
      unitTotalCents: 1500,
      modifiers: [],
      item: { itemKind: 'simple', productId: U2, variantId: U3, quantity: 1, selections: [] },
    },
    'new-2',
  );
  assert.equal(draft.length, 2);
  draft = removeDraftLine(draft, 'new-2');
  assert.equal(draft.length, 1);

  const lines = draftToEditLines(draft);
  const parsed = orderEditInputSchema.safeParse({
    idempotencyKey: U4,
    expectedVersion: 1,
    expectedStatus: 'pending',
    expectedTotalCents: 2600,
    reason: 'Cliente trocou Guaraná por Coca',
    items: lines,
  });
  assert.equal(parsed.success, true);
});

test('evaluateOrderEditability bloqueia marketplace, despachados/concluídos/cancelados e descontos', () => {
  assert.equal(evaluateOrderEditability({ source: 'storefront', operational_status: 'pending', payment_status: 'pending' }).editable, true);
  assert.equal(evaluateOrderEditability({ source: '99food', external_provider: '99food', operational_status: 'pending' }).code, 'marketplace_order_not_editable');
  assert.equal(evaluateOrderEditability({ source: 'storefront', operational_status: 'dispatched' }).code, 'order_status_not_editable');
  assert.equal(evaluateOrderEditability({ source: 'storefront', operational_status: 'delivered' }).code, 'order_status_not_editable');
  assert.equal(evaluateOrderEditability({ source: 'storefront', operational_status: 'canceled' }).code, 'order_status_not_editable');
  assert.equal(evaluateOrderEditability({ source: 'storefront', operational_status: 'pending', discount_cents: 500 }).code, 'discount_recalculation_unsupported');
});
test('computeDraftSignature e orderEditPreviewInputSchema amarram preview à versão, status e itens exatos (mesmo com total igual)', () => {
  const lineCoca = addDraftLine(
    [],
    {
      orderItemId: null,
      productName: 'Coca 2 L',
      variantName: '2 L',
      quantity: 1,
      notes: null,
      unitTotalCents: 1300,
      modifiers: [],
      item: { itemKind: 'simple', productId: U2, variantId: U3, quantity: 1, selections: [] },
    },
    'k1',
  );
  const linePepsi = addDraftLine(
    [],
    {
      orderItemId: null,
      productName: 'Pepsi 2 L',
      variantName: '2 L',
      quantity: 1,
      notes: null,
      unitTotalCents: 1300,
      modifiers: [],
      item: { itemKind: 'simple', productId: U1, variantId: U4, quantity: 1, selections: [] },
    },
    'k1',
  );
  // Mesmo total (1300), mas produtos diferentes -> assinaturas distintas!
  assert.notEqual(computeDraftSignature(lineCoca, 1, 'pending'), computeDraftSignature(linePepsi, 1, 'pending'));
  assert.notEqual(computeDraftSignature(lineCoca, 1, 'pending'), computeDraftSignature(lineCoca, 2, 'pending'));
  assert.equal(
    orderEditPreviewInputSchema.safeParse({
      expectedVersion: 1,
      expectedStatus: 'pending',
      items: draftToEditLines(lineCoca),
    }).success,
    true,
  );
  assert.equal(orderEditPreviewInputSchema.safeParse({ items: draftToEditLines(lineCoca) }).success, false);
});
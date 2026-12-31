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
  isSameItemConfig,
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
test('draftFromOrderItems hidrata composição histórica de Combo Casal (complementos grátis), Pizza, Simples e bloqueia snapshot inválido', () => {
  const id = (n: number) => `99999999-9999-4999-8999-${String(n).padStart(12, '0')}`;
  const oiCombo = id(1), pCombo = id(2), vCombo = id(3), gId = id(4), iId = id(5), compP = id(6), compV = id(7), optLeite = id(8), optGranola = id(9), optMorango = id(10), mgId = id(11);
  const oiSimpleOk = id(20), oiSimpleBad = id(21), pSimple = id(22), vSimple = id(23), optBacon = id(24);
  const oiPizza = id(30), pPizza = id(31), vPizza = id(32), szPizza = id(33), flA = id(34), flB = id(35);

  const lines = draftFromOrderItems([
    {
      id: oiCombo,
      product_id: pCombo,
      variant_id: vCombo,
      item_kind: 'combo',
      product_name: 'Combo Casal',
      variant_name: '2 Açaís 400ml',
      quantity: 1,
      unit_price_cents: 3800,
      extras_cents: 0,
      total_cents: 3800,
      combo_version: 2,
      composition_snapshot: {
        comboVersion: 2,
        pricingMode: 'fixed_plus_surcharges',
        savingsCents: 400,
        components: [
          {
            groupId: gId,
            groupName: 'Açaís',
            itemId: iId,
            componentKind: 'simple',
            productId: compP,
            productName: 'Açaí 400ml',
            variantId: compV,
            variantName: '400ml',
            unitPriceCents: 2000,
            surchargeCents: 0,
            modifiersIncluded: false,
            extrasCents: 0,
            waivedCents: 0,
            modifiers: [
              { groupId: mgId, groupName: 'Complementos', optionId: optLeite, optionName: 'Leite Condensado', quantity: 1, unitPriceCents: 0, chargedCents: 0 },
              { groupId: mgId, groupName: 'Complementos', optionId: optGranola, optionName: 'Granola', quantity: 1, unitPriceCents: 0, chargedCents: 0 },
            ],
          },
        ],
      },
    },
    {
      id: oiSimpleOk,
      product_id: pSimple,
      variant_id: vSimple,
      item_kind: 'simple',
      product_name: 'X-Burger',
      variant_name: 'Padrão',
      quantity: 1,
      unit_price_cents: 2200,
      extras_cents: 400,
      total_cents: 2600,
      order_item_modifiers: [{ option_id: optBacon, option_name: 'Bacon', quantity: 2 }],
    },
    {
      id: oiSimpleBad,
      product_id: pSimple,
      variant_id: vSimple,
      item_kind: 'simple',
      product_name: 'X-Burger Legado',
      variant_name: 'Padrão',
      quantity: 1,
      unit_price_cents: 2200,
      extras_cents: 400,
      total_cents: 2600,
      order_item_modifiers: [{ option_name: 'Bacon sem ID', quantity: 1 }],
    },
    {
      id: oiPizza,
      product_id: pPizza,
      variant_id: vPizza,
      item_kind: 'pizza',
      product_name: 'Pizza Grande',
      variant_name: '8 fatias',
      quantity: 1,
      unit_price_cents: 5200,
      extras_cents: 0,
      total_cents: 5200,
      pizza_version: 1,
      composition_snapshot: {
        pizzaVersion: 1,
        sizeId: szPizza,
        parts: 2,
        flavors: [
          { flavorId: flA, name: 'Muçarela' },
          { flavorId: flB, name: 'Calabresa' },
        ],
      },
      order_item_modifiers: [],
    },
  ]);

  const comboLine = lines[0]!;
  assert.equal(comboLine.reconfigurable, true);
  assert.deepEqual(comboLine.summaryLines, [
    'Açaí 400ml (400ml)',
    '  + 1× Leite Condensado',
    '  + 1× Granola',
  ]);
  // Mesma seleção em ordem diferente = no-op (mantém keep!)
  assert.equal(
    isSameItemConfig(comboLine, {
      itemKind: 'combo',
      productId: pCombo,
      variantId: vCombo,
      quantity: 1,
      combo: {
        comboVersion: 2,
        picks: [{ groupId: gId, itemId: iId, selections: [{ optionId: optGranola, quantity: 1 }, { optionId: optLeite, quantity: 1 }] }],
      },
    }),
    true,
  );
  // Adição de mais um complemento = alteração real (substitui)
  assert.equal(
    isSameItemConfig(comboLine, {
      itemKind: 'combo',
      productId: pCombo,
      variantId: vCombo,
      quantity: 1,
      combo: {
        comboVersion: 2,
        picks: [{ groupId: gId, itemId: iId, selections: [{ optionId: optLeite, quantity: 1 }, { optionId: optGranola, quantity: 1 }, { optionId: optMorango, quantity: 1 }] }],
      },
    }),
    false,
  );

  // Simples com option_id hidrata; legado sem option_id bloqueia reconfiguração
  assert.equal(lines[1]!.reconfigurable, true);
  assert.equal(lines[2]!.reconfigurable, false);
  assert.ok(lines[2]!.reconfigureBlockedReason);

  // Pizza hidrata sabores + IDs
  assert.equal(lines[3]!.reconfigurable, true);
  assert.deepEqual(lines[3]!.summaryLines, ['Sabores: Muçarela / Calabresa']);

  // Snapshot de combo inválido -> bloqueado sem zerar/defaultar
  const badCombo = draftFromOrderItems([
    { id: id(99), product_id: pCombo, variant_id: vCombo, item_kind: 'combo', product_name: 'Combo Corrompido', quantity: 1, total_cents: 1000, composition_snapshot: null },
  ])[0]!;
  assert.equal(badCombo.reconfigurable, false);
  assert.equal(badCombo.originalConfig, null);
});

test('draftFromOrderItems expande frações reduzidas de pizza (2/3+1/3 e 1/1 em 2 partes) e bloqueia fração inválida', () => {
  const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
  const oi3 = id(1), oi2 = id(2), oiBad = id(3), pPz = id(4), vPz = id(5), sz = id(6), flA = id(7), flB = id(8);

  const lines = draftFromOrderItems([
    {
      id: oi3, product_id: pPz, variant_id: vPz, item_kind: 'pizza', product_name: 'Pizza 3 partes', quantity: 1, total_cents: 6000, pizza_version: 1,
      composition_snapshot: {
        pizzaVersion: 1, sizeId: sz, parts: 3,
        flavors: [
          { flavorId: flA, name: 'Frango', numerator: 2, denominator: 3 },
          { flavorId: flB, name: 'Calabresa', numerator: 1, denominator: 3 },
        ],
      },
    },
    {
      id: oi2, product_id: pPz, variant_id: vPz, item_kind: 'pizza', product_name: 'Pizza 2 metades iguais', quantity: 1, total_cents: 5000, pizza_version: 1,
      composition_snapshot: {
        pizzaVersion: 1, sizeId: sz, parts: 2,
        flavors: [{ flavorId: flA, name: 'Muçarela', numerator: 1, denominator: 1 }],
      },
    },
    {
      id: oiBad, product_id: pPz, variant_id: vPz, item_kind: 'pizza', product_name: 'Pizza inválida', quantity: 1, total_cents: 5000, pizza_version: 1,
      composition_snapshot: {
        pizzaVersion: 1, sizeId: sz, parts: 3,
        flavors: [{ flavorId: flA, name: 'Muçarela', numerator: 1, denominator: 4 }],
      },
    },
  ]);

  assert.equal(lines[0]!.reconfigurable, true);
  assert.deepEqual(
    lines[0]!.originalConfig && 'pizza' in lines[0]!.originalConfig ? lines[0]!.originalConfig.pizza.flavorIds : [],
    [flA, flA, flB],
  );
  assert.deepEqual(lines[0]!.summaryLines, ['Sabores: 2/3 Frango / 1/3 Calabresa']);
  assert.equal(lines[1]!.reconfigurable, true);
  assert.deepEqual(
    lines[1]!.originalConfig && 'pizza' in lines[1]!.originalConfig ? lines[1]!.originalConfig.pizza.flavorIds : [],
    [flA, flA],
  );
  assert.equal(lines[2]!.reconfigurable, false);
});

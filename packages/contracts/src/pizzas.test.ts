import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculatePizzaBaseCents, normalizePizzaFractions, pizzaSelectionSchema, pizzaDefinitionSchema, pizzaStoreSchema } from './pizzas.js';
import { pizzaHistoricalDescription } from './pizzas.js';
import { renderEscPosDocument, type PrintableOrderPayload } from './escpos.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const prices = new Map([[A, 4800], [B, 5600], [C, 6800]]);

test('pizza inteira usa preço do sabor nas duas políticas', () => {
  for (const policy of ['highest', 'proportional'] as const) assert.equal(calculatePizzaBaseCents(policy, 1, [A], prices), 4800);
});
test('duas, três e quatro partes: maior preço e média proporcional', () => {
  for (const ids of [[A, B], [A, B, C], [A, A, B, C]]) {
    assert.equal(calculatePizzaBaseCents('highest', ids.length, ids, prices), Math.max(...ids.map((id) => prices.get(id)!)));
  }
  assert.equal(calculatePizzaBaseCents('proportional', 2, [A, B], prices), 5200);
  assert.equal(calculatePizzaBaseCents('proportional', 3, [A, B, C], prices), 5733);
  assert.equal(calculatePizzaBaseCents('proportional', 4, [A, A, B, C], prices), 5500);
});
test('frações repetidas são reduzidas e independem da ordem', () => {
  assert.deepEqual(normalizePizzaFractions(4, [C, A, B, A]), [
    { flavorId: A, numerator: 1, denominator: 2 },
    { flavorId: B, numerator: 1, denominator: 4 },
    { flavorId: C, numerator: 1, denominator: 4 },
  ]);
  assert.deepEqual(normalizePizzaFractions(2, [A, A]), normalizePizzaFractions(1, [A]));
});
test('arredondamento half-up ocorre uma vez, após soma', () => {
  assert.equal(calculatePizzaBaseCents('proportional', 2, [A, B], new Map([[A, 0], [B, 1]])), 1);
  assert.equal(calculatePizzaBaseCents('proportional', 3, [A, B, C], new Map([[A, 1], [B, 1], [C, 0]])), 1);
  assert.equal(calculatePizzaBaseCents('proportional', 4, [A, A, A, A], new Map([[A, 100_000_000]])), 100_000_000);
});
test('rejeita frações incompletas, excedentes, arbitrárias e preços inválidos', () => {
  for (const [parts, ids] of [[2, [A]], [1, [A, B]], [5, [A, A, A, A, A]], [1.5, [A]]] as const) assert.throws(() => normalizePizzaFractions(parts, ids));
  for (const price of [-1, 1.2, NaN, Infinity, 100_000_001]) assert.throws(() => calculatePizzaBaseCents('highest', 1, [A], new Map([[A, price]])));
  assert.throws(() => calculatePizzaBaseCents('highest', 1, [A], new Map()));
});
test('contrato rejeita preço do navegador, opções repetidas e divisão incompleta', () => {
  const valid = { pizzaVersion: 1, sizeId: A, parts: 2, flavorIds: [A, B], selections: [] };
  assert.ok(pizzaSelectionSchema.safeParse(valid).success);
  assert.equal(pizzaSelectionSchema.safeParse({ ...valid, priceCents: 1 }).success, false);
  assert.equal(pizzaSelectionSchema.safeParse({ ...valid, flavorIds: [A] }).success, false);
  assert.equal(pizzaSelectionSchema.safeParse({ ...valid, selections: [{ optionId: A, quantity: 1 }, { optionId: A, quantity: 1 }] }).success, false);
});
test('configurações incompletas e overrides ambíguos são recusados', () => {
  assert.equal(pizzaDefinitionSchema.safeParse({ expectedRevision: 0, sizes: [] }).success, false);
  assert.equal(pizzaStoreSchema.safeParse({ expectedRevision: 0, available: true, pricingPolicy: 'lowest' }).success, false);
  assert.equal(pizzaStoreSchema.safeParse({ expectedRevision: 0, available: true, pricingPolicy: 'highest', prices: [{ sizeId: A, flavorId: B, priceCents: 1 }, { sizeId: A, flavorId: B, priceCents: 2 }] }).success, false);
  assert.equal(pizzaStoreSchema.safeParse({available:true,pricingPolicy:'highest'}).success,false);
  assert.equal(pizzaStoreSchema.safeParse({expectedRevision:0,available:true,pricingPolicy:'highest'}).success,true);
});

test('snapshot histórico e ESC/POS preservam frações em 58 e 80 mm sem catálogo atual', () => {
  const description=pizzaHistoricalDescription({sizeName:'Família',flavors:[{name:'Calabresa',numerator:1,denominator:2},{name:'Frango com Catupiry',numerator:1,denominator:4},{name:'Quatro Queijos',numerator:1,denominator:4}]});
  const order:PrintableOrderPayload={storeName:'Pizzaria',orderNumber:1,source:'pos',fulfillmentType:'pickup',customerName:'Balcão',paymentMethod:'card',paymentStatus:'pending',subtotalCents:6500,deliveryFeeCents:0,discountCents:0,totalCents:6500,createdAtIso:'2026-12-06T20:00:00Z',items:[{itemKind:'pizza',productName:'Pizza artesanal',variantName:description,quantity:1,unitPriceCents:6500,totalPriceCents:6500,notes:'Sem cebola, entregar bem assada e cortar as fatias.',modifiers:[{groupName:'Massa',optionName:'Fina',quantity:1},{groupName:'Borda',optionName:'Catupiry',quantity:1}]}]};
  for(const paperWidth of ['58mm','80mm'] as const){
    const result=renderEscPosDocument({paperWidth,documentType:'kitchen_ticket',destination:'kitchen',order});
    for(const line of result.renderedText.split('\n'))assert.ok(line.length<=result.columns);
    const text=result.renderedText.replace(/\s+/g,' ');
    assert.match(text,/1\/2 Calabresa/);assert.match(text,/1\/4 Frango com Catupiry/);assert.match(text,/1\/4 Quatro Queijos/);
    assert.match(text,/Fina/);assert.match(text,/Catupiry/);assert.match(text,/Sem cebola/);
  }
  assert.match(pizzaHistoricalDescription(null),/indisponível/);
});

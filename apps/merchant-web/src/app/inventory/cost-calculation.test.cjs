const {strict:assert}=require('node:assert');
const {test}=require('node:test');
const { calculateCost, decimal, convertQuantity } = require('./cost-calculation.ts');

test('proporção de tampas e farinha, custo unitário e precisão', () => {
  assert.equal(calculateCost('450', '120', '1000'), 5400);
  assert.equal(calculateCost('6,5', '120', '10'), 7800);
  assert.equal(calculateCost('450', '0,12'), 5400);
  assert.equal(calculateCost('3', '0,005'), 2);
  assert.equal(calculateCost('1000', '0,000001'), 0);
});
test('conversões de embalagens, unidades e rejeição de incompatibilidade', () => {
  assert.equal(convertQuantity('0,45', 'unit', 'unit', '1000'), '450');
  assert.equal(convertQuantity('0,65', 'kg', 'kg', '10'), '6.5');
  assert.equal(convertQuantity('6500', 'g', 'kg'), '6.5');
  assert.equal(convertQuantity('1500', 'ml', 'l'), '1.5');
  assert.equal(convertQuantity('1', 'l', 'kg'), '');
  assert.equal(convertQuantity('-1', 'kg', 'kg'), '');
  assert.equal(convertQuantity('', 'kg', 'kg'), '');
  assert.equal(convertQuantity('0,000001', 'unit', 'unit'), '');
  assert.equal(decimal('1.200,50'), 1200500000n);
});
test('entrada inválida nunca produz custo antigo ou zero implícito', () => {
  for (const value of ['', '-1', 'NaN', '1e3', '1,2,3', 'Infinity']) {
    assert.equal(calculateCost(value, '120', '1000'), null);
    assert.equal(calculateCost('450', value, '1000'), null);
  }
  assert.equal(calculateCost('1001', '120', '1000'), null);
  assert.equal(calculateCost('450', '120', '0'), null);
  assert.equal(calculateCost('450', '0', '1000'), 0);
  assert.equal(decimal('6,500'), 6500000n);
});

test('cinco embalagens de 395 g e duas restantes usam o valor total pago', () => {
  const remaining = convertQuantity('2', 'g', 'g', '395');
  const original = convertQuantity('5', 'g', 'g', '395');
  assert.equal(remaining, '790');
  assert.equal(original, '1975');
  assert.equal(calculateCost(remaining, '24,95', original), 998);
  assert.equal(calculateCost(remaining, '4,99', original), 200);
  assert.equal(convertQuantity('4', 'g', 'g', '395', true), '1580');
  assert.equal(convertQuantity('0', 'g', 'g', '395', true), '0');
  assert.equal(convertQuantity('0', 'g', 'g', '395'), '');
  assert.equal(convertQuantity('4', 'ml', 'g', '395', true), '');
});

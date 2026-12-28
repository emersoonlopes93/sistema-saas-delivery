import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore Node test runner loads TypeScript directly.
import { orderWhatsappUrl, getWhatsappComboComponents } from './order-whatsapp.ts';
import type { WhatsappOrderSummary } from './order-whatsapp';

const order: WhatsappOrderSummary = {
  orderNumber:2,totalCents:8550,subtotalCents:8500,deliveryFeeCents:550,
  fulfillmentType:'delivery',paymentMethod:'pix',paymentStatus:'pending',
  items:[
    {product_name:'Açaí',variant_name:'550 ml',quantity:2,total_cents:3000,modifiers:[{option_name:'Granola',quantity:2}]},
    {product_name:'Pizza',variant_name:'Grande • 1/2 Calabresa + 1/2 Queijo',quantity:1,total_cents:3500},
    {product_name:'Combo',quantity:1,total_cents:2000,combo_components:[{product_name:'Batata',variant_name:'Média',modifiers:[{option_name:'Cheddar',quantity:1}]}]},
  ],
};
test('link contém resumo confirmado, complementos, pizza, combo, frete, descontos e pagamento sem dados privados',()=>{
  const url=new URL(orderWhatsappUrl('(13) 99999-0000',{...order,...{publicToken:'PRIVATE-TOKEN',customerName:'PRIVATE-NAME',deliveryAddress:'PRIVATE-ADDRESS'}})!);
  assert.equal(url.origin,'https://wa.me');
  assert.equal(url.pathname,'/5513999990000');
  const message=url.searchParams.get('text')!;
  for(const value of ['#2','2× Açaí (550 ml)','30,00','2× Granola','1/2 Calabresa','Batata (Média)','1× Cheddar','Subtotal:','85,00','Taxa de entrega:','5,50','Descontos/benefícios:','5,00','85,50','Recebimento: Entrega','Pix · Pendente']) assert.ok(message.includes(value),value);
  assert.doesNotMatch(message,/PRIVATE|publicToken/);
});
test('não gera link parcial ou telefone inválido',()=>{
  assert.equal(orderWhatsappUrl(null,order),null);
  assert.equal(orderWhatsappUrl('https://example.test',order),null);
  assert.equal(orderWhatsappUrl('13999990000',{...order,items:[]}),null);
  assert.equal(orderWhatsappUrl('13999990000',{...order,totalCents:-1}),null);
  assert.equal(orderWhatsappUrl('13999990000',{...order,items:[{...order.items[0],quantity:0}]}),null);
});
test('retirada, pagamento confirmado e representação legada de combo',()=>{
  const item={product_name:'Combo',quantity:1,total_cents:2000,comboComponents:[{productName:'Suco',variantName:'300 ml',modifiers:[{optionName:'Gelo',quantity:1}]}]};
  assert.deepEqual(getWhatsappComboComponents(item),[{product_name:'Suco',variant_name:'300 ml',modifiers:[{option_name:'Gelo',quantity:1}]}]);
  const url=orderWhatsappUrl('13999990000',{...order,fulfillmentType:'pickup',subtotalCents:2000,totalCents:2000,deliveryFeeCents:0,paymentMethod:'card',paymentStatus:'paid',items:[item]})!;
  const message=new URL(url).searchParams.get('text')!;
  assert.match(message,/Retirada na loja/);
  assert.match(message,/Cartão · Pago/);
  assert.match(message,/Suco \(300 ml\)/);
  assert.doesNotMatch(message,/Taxa de entrega/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore Node test runner loads the TypeScript source directly.
import { orderWhatsappUrl } from './order-whatsapp.ts';
test('link usa apenas telefone público, número e valor do pedido',()=>{
  const url=new URL(orderWhatsappUrl('(13) 99999-0000',25,1500)!);
  assert.equal(url.origin,'https://wa.me');
  assert.equal(url.pathname,'/5513999990000');
  assert.match(url.searchParams.get('text')!,/#25/);
  assert.match(url.searchParams.get('text')!,/15,00/);
  assert.equal(orderWhatsappUrl(null,25,1500),null);
  assert.equal(orderWhatsappUrl('https://example.test',25,1500),null);
});

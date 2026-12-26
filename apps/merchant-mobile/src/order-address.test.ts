import test from 'node:test';
import assert from 'node:assert/strict';
import { formatOrderDeliveryAddress } from './order-address.ts';

test('99Food: exibe campos estruturados, sem endereço formatado duplicado ou metadados',()=>{
  assert.equal(formatOrderDeliveryAddress({
    source:'99food',formatted:'Rua A, 12 • Centro • Santos - SP',
    street:'Rua A',number:'12',complement:'Apto 3',neighborhood:'Centro',city:'Santos',state:'SP',zipCode:'11000000',reference:'Portão azul',latitude:'-23',longitude:'-46',id:'internal-id',privacyProtected:false,
  }),'Rua A, 12 · Apto 3 · Centro · Santos · SP · CEP 11000-000 · Referência: Portão azul');
});
test('99Food: rua já contém número e bairro, não os repete',()=>{
  assert.equal(formatOrderDeliveryAddress({street:'Rua A, 12 - Centro',number:'12',neighborhood:'Centro',city:'Santos',state:'SP',formatted:'Rua A, 12 - Centro • Santos - SP'}),'Rua A, 12 - Centro · Santos · SP');
});
test('endereço protegido, formatado legado, sem endereço e número numérico',()=>{
  assert.equal(formatOrderDeliveryAddress({formatted:'Endereço protegido pela 99Food',street:'****',privacyProtected:true}),'Endereço protegido pela plataforma (privacidade)');
  assert.equal(formatOrderDeliveryAddress({formatted:'Rua A, 12 • Centro • Centro',source:'99food',number:'12'}),'Rua A, 12 · Centro');
  assert.equal(formatOrderDeliveryAddress({source:'99food',lat:'123'}),'Endereço não informado');
  assert.equal(formatOrderDeliveryAddress({street:'Rua B',number:25}),'Rua B, 25');
});

'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const {startDisposable, docker, psql, applyRepositoryMigrations} = require('./lib/disposable-db.cjs');

async function main() {
  const container = `mvp21b-minimum-${process.pid}`;
  try {
    await startDisposable(container);
    assert.equal(applyRepositoryMigrations(container, 'upgrade', {limit: 63, bootstrapSql}), 63);
    const migration = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261211043700_mvp21b_storefront_minimum_order.sql'), 'utf8');
    psql(container, 'upgrade', migration);
    assert.equal(psql(container, 'upgrade', "SELECT count(*) FROM pg_trigger WHERE tgname='enforce_storefront_minimum_order' AND NOT tgisinternal; ").trim(), '1');
    psql(container, 'upgrade', `
      INSERT INTO tenants(id,name,slug) VALUES ('10000000-0000-4000-8000-000000000001','Teste','teste-minimo');
      INSERT INTO stores(id,tenant_id,name,slug,settings) VALUES ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Teste','teste','{"minOrderAmount":30}');
      INSERT INTO customers(id,tenant_id,name,phone) VALUES ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Cliente teste','11999999999');
      ALTER TABLE orders DISABLE TRIGGER USER;
      ALTER TABLE orders ENABLE TRIGGER enforce_storefront_minimum_order;
      DO $$ DECLARE rejected boolean := false; BEGIN
        BEGIN
          INSERT INTO orders(tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,discount_cents,total_cents,promotion_snapshot,payment_method)
          VALUES ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',1,gen_random_uuid(),repeat('a',64),'storefront','pickup','Cliente teste','11999999999',3100,200,2900,'{"type":"coupon"}','cash');
        EXCEPTION WHEN raise_exception THEN rejected := SQLERRM = 'store_minimum_order_not_met'; END;
        IF NOT rejected THEN RAISE EXCEPTION 'minimum was not enforced'; END IF;
        INSERT INTO orders(tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,discount_cents,total_cents,promotion_snapshot,payment_method)
        VALUES ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',2,gen_random_uuid(),repeat('b',64),'storefront','pickup','Cliente teste','11999999999',3000,1000,2000,'{"type":"cashback"}','cash');
        INSERT INTO orders(tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,discount_cents,total_cents,payment_method)
        VALUES ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',3,gen_random_uuid(),repeat('c',64),'pos','pickup','Cliente teste','11999999999',100,0,100,'cash');
      END $$;
    `);
    assert.equal(applyRepositoryMigrations(container, 'clean', {bootstrapSql}), 64);
    console.log('PASS PostgreSQL 17.11: instalação limpa e upgrade 63->64');
  } finally {
    try { docker(['stop', '--time', '5', container]); } catch {}
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });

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
    // Exercise the proposed promotion order without renaming the pending file:
    // the official remote history must be checked before any version change.
    const inventoryMigration = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261211090000_mvp18a_inventory_opening_foundation.sql'), 'utf8');
    psql(container, 'upgrade', inventoryMigration);
    const migration = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261211090100_mvp21b_storefront_minimum_order.sql'), 'utf8');
    psql(container, 'upgrade', migration);
    const atomicMigration = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261211090200_mvp21b_atomic_conversion_rule_stores.sql'), 'utf8');
    psql(container, 'upgrade', atomicMigration);
    assert.equal(psql(container, 'upgrade', "SELECT count(*) FROM pg_trigger WHERE tgname='enforce_storefront_minimum_order' AND NOT tgisinternal; ").trim(), '1');
    psql(container, 'upgrade', `
      INSERT INTO tenants(id,name,slug) VALUES ('10000000-0000-4000-8000-000000000001','Teste','teste-minimo');
      INSERT INTO stores(id,tenant_id,name,slug,settings) VALUES ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Teste','teste','{"minOrderAmount":30}');
      INSERT INTO stores(id,tenant_id,name,slug,settings) VALUES ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','Teste 2','teste-2','{"minOrderAmount":30}');
      INSERT INTO customers(id,tenant_id,name,phone) VALUES ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Cliente teste','11999999999');
      INSERT INTO catalog_categories(id,tenant_id,name,slug) VALUES ('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Categoria teste','categoria-teste');
      INSERT INTO catalog_products(id,tenant_id,category_id,name,status) VALUES ('50000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','Produto teste','active');
      INSERT INTO conversion_rules(id,tenant_id,name,kind,placement,status,target_product_id) VALUES ('60000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Regra teste','cross_sell','cart','active','50000000-0000-4000-8000-000000000001');
      INSERT INTO conversion_rule_stores(tenant_id,rule_id,store_id) VALUES ('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');
      SELECT set_conversion_rule_stores(
        '10000000-0000-4000-8000-000000000001',
        '60000000-0000-4000-8000-000000000001',
        ARRAY['20000000-0000-4000-8000-000000000002']::uuid[]
      );
      DO $$ BEGIN
        BEGIN
          PERFORM set_conversion_rule_stores(
            '10000000-0000-4000-8000-000000000001',
            '60000000-0000-4000-8000-000000000001',
            ARRAY['20000000-0000-4000-8000-000000000002','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']::uuid[]
          );
          RAISE EXCEPTION 'invalid_store_update_was_accepted';
        EXCEPTION WHEN others THEN
          IF SQLERRM <> 'invalid_store_for_conversion_rule' THEN RAISE; END IF;
        END;
      END $$;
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
    assert.equal(psql(container, 'upgrade', "SELECT count(*) FROM public.conversion_rule_stores WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND rule_id='60000000-0000-4000-8000-000000000001' AND store_id='20000000-0000-4000-8000-000000000002'; ").trim(), '1');
    assert.equal(applyRepositoryMigrations(container, 'clean', {bootstrapSql}), 66);
    console.log('PASS PostgreSQL 17.11: instalação limpa 66 e ensaio de upgrade 63->MVP-18A->MVP-21B->RPC atomica');
  } finally {
    try { docker(['stop', '--time', '5', container]); } catch {}
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });

'use strict';
const assert = require('node:assert/strict');
module.exports = function ({ psql, psqlExec, expectPgError, T, S_SP, S_MAO, P_BURGER, P_SODA, CAT }) {
  const copyId = 'de000000-0000-4000-8000-000000000001';
  const requestId = 'de000000-0000-4000-8000-000000000002';
  const copy = () => JSON.parse(psql(`SELECT public.catalog_duplicate_product('${T}','${S_SP}','${P_BURGER}','${requestId}','${copyId}',NULL,NULL);`));
  assert.equal(copy().id, copyId);
  assert.equal(copy().id, copyId, 'retry must return the same complete copy');
  assert.equal(psql(`SELECT count(*) FROM public.catalog_product_copies WHERE tenant_id='${T}' AND request_id='${requestId}'`), '1');
  assert.equal(psql(`SELECT status FROM public.catalog_products WHERE id='${copyId}'`), 'draft');
  assert.equal(psql(`SELECT bool_and(sku IS NULL) FROM public.catalog_variants WHERE product_id='${copyId}'`), 't');
  assert.equal(psql(`SELECT count(*) FROM public.catalog_product_groups WHERE product_id='${copyId}'`), '1');
  assert.equal(psql(`SELECT count(*) FROM public.catalog_variants c JOIN public.catalog_variants s ON s.id=c.id WHERE c.product_id='${copyId}' AND s.product_id='${P_BURGER}'`), '0');
  assert.equal(psql(`SELECT count(*) FROM public.catalog_store_variants WHERE product_id='${copyId}' AND store_id='${S_MAO}'`), '0', 'never copy other stores implicitly');
  expectPgError(() => psql(`SELECT public.catalog_duplicate_product('${T}','${S_SP}','${P_SODA}','${requestId}',gen_random_uuid(),NULL,NULL)`), 'duplicate_request_conflict');
  expectPgError(() => psql(`SELECT public.catalog_duplicate_product('${T}','${S_MAO}','${P_BURGER}','${requestId}',gen_random_uuid(),NULL,NULL)`), 'duplicate_request_conflict');
  expectPgError(() => psql(`SELECT public.catalog_duplicate_product('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','${S_SP}','${P_BURGER}',gen_random_uuid(),gen_random_uuid(),NULL,NULL)`), 'invalid_store');
  const before = JSON.parse(psql(`SELECT row_to_json(p) FROM public.catalog_products p WHERE id='${copyId}'`));
  const variant = JSON.parse(psql(`SELECT row_to_json(v) FROM public.catalog_variants v WHERE product_id='${copyId}' LIMIT 1`));
  expectPgError(() => psql(`SELECT public.catalog_set_sales_mode('${T}','${copyId}','single',0,'${before.updated_at}','2000-01-01T00:00:00Z')`), 'product_revision_conflict');
  const single = JSON.parse(psql(`SELECT public.catalog_set_sales_mode('${T}','${copyId}','single',0,'${before.updated_at}','${variant.updated_at}')`));
  assert.equal(single.sales_mode, 'single');
  assert.equal(psql(`SELECT id||':'||name FROM public.catalog_variants WHERE product_id='${copyId}'`), `${variant.id}:${variant.name}`, 'do not rename or replace an existing commercial option');
  assert.equal(psql(`SELECT price_cents FROM public.catalog_variants WHERE product_id='${copyId}'`), '0');
  expectPgError(() => psql(`SELECT public.catalog_set_sales_mode('${T}','${copyId}','options',NULL,'${before.updated_at}')`), 'product_revision_conflict');
  expectPgError(() => psql(`INSERT INTO public.catalog_variants(tenant_id,product_id,name,price_cents) VALUES('${T}','${copyId}','Extra',100)`), 'single_price_requires_one_option');
  psql(`SELECT public.catalog_set_sales_mode('${T}','${copyId}','options',NULL,'${single.updated_at}')`);
  psqlExec(`INSERT INTO public.catalog_variants(tenant_id,product_id,name,price_cents) VALUES('${T}','${copyId}','330 ml',1900)`);
  expectPgError(() => psql(`SELECT public.catalog_set_sales_mode('${T}','${copyId}','single',100,(SELECT updated_at FROM public.catalog_products WHERE id='${copyId}'))`), 'single_price_requires_one_option');
  const copy2 = 'de000000-0000-4000-8000-000000000003';
  psql(`SELECT public.catalog_duplicate_product('${T}','${S_SP}','${copyId}',gen_random_uuid(),'${copy2}',NULL,NULL)`);
  assert.equal(psql(`SELECT count(*) FROM public.catalog_variants WHERE product_id='${copy2}'`), '2', 'all options copied atomically');
  const failedCopy = 'de000000-0000-4000-8000-00000000000e';
  const failedRequest = 'de000000-0000-4000-8000-00000000000d';
  expectPgError(() => psql(`SELECT public.catalog_duplicate_product('${T}','${S_SP}','${P_BURGER}','${failedRequest}','${failedCopy}',NULL,'de000000-0000-4000-8000-00000000000f')`), 'violates foreign key constraint');
  assert.equal(psql(`SELECT count(*) FROM public.catalog_products WHERE id='${failedCopy}'`), '0', 'late audit failure rolls back the product');
  assert.equal(psql(`SELECT count(*) FROM public.catalog_variants WHERE product_id='${failedCopy}'`), '0', 'late failure rolls back every copied option');
  assert.equal(psql(`SELECT count(*) FROM public.catalog_product_copies WHERE request_id='${failedRequest}'`), '0', 'failed attempts do not consume the idempotency key');
  assert.equal(psql(`SELECT sales_mode FROM public.catalog_products WHERE id='${P_BURGER}'`), 'options', 'existing single named options are never inferred as single-price');
  for (const role of ['anon','authenticated']) {
    assert.equal(psql(`SELECT has_function_privilege('${role}','public.catalog_set_sales_mode(uuid,uuid,text,integer,timestamptz,timestamptz)','EXECUTE')`), 'f');
    expectPgError(() => psql(`SET ROLE ${role}; SELECT * FROM public.catalog_product_copies`), 'permission denied');
  }
  // One actual active store, not one accessible membership. Roll back all fixtures.
  psqlExec(`BEGIN;
    UPDATE public.stores SET status='inactive' WHERE tenant_id='${T}' AND id='${S_MAO}';
    INSERT INTO public.catalog_products(id,tenant_id,category_id,name) VALUES('de000000-0000-4000-8000-000000000007','${T}','${CAT}','Produto sem preço');
    INSERT INTO public.catalog_products(id,tenant_id,category_id,name) VALUES('de000000-0000-4000-8000-000000000004','${T}','${CAT}','Produto único');
    INSERT INTO public.catalog_variants(tenant_id,product_id,name,price_cents) VALUES('${T}','de000000-0000-4000-8000-000000000004','Único',0);
    INSERT INTO public.catalog_showcases(id,tenant_id,name,kind) VALUES('de000000-0000-4000-8000-000000000006','${T}','Vitrine única','manual');
    DO $$ DECLARE summary jsonb; c jsonb; snapshot jsonb; quoted jsonb; BEGIN
      summary:=public.catalog_search_products('${T}','${S_SP}',NULL,NULL,'Produto sem preço',NULL,20,0);
      IF summary->>'total' <> '1' OR summary->'items'->0->'min_price_cents' <> 'null'::jsonb OR summary->'items'->0->'available_in_store' <> 'false'::jsonb THEN RAISE EXCEPTION 'missing price contract changed'; END IF;
      IF NOT EXISTS(SELECT 1 FROM public.catalog_store_variants WHERE product_id='de000000-0000-4000-8000-000000000004' AND store_id='${S_SP}' AND available) THEN RAISE EXCEPTION 'automatic availability missing'; END IF;
      IF NOT EXISTS(SELECT 1 FROM public.catalog_showcase_stores WHERE showcase_id='de000000-0000-4000-8000-000000000006' AND store_id='${S_SP}') THEN RAISE EXCEPTION 'showcase automatic availability missing'; END IF;
      UPDATE public.catalog_store_variants SET available=false WHERE product_id='de000000-0000-4000-8000-000000000004';
      UPDATE public.catalog_variants SET price_cents=10 WHERE product_id='de000000-0000-4000-8000-000000000004';
      IF EXISTS(SELECT 1 FROM public.catalog_store_variants WHERE product_id='de000000-0000-4000-8000-000000000004' AND available) THEN RAISE EXCEPTION 'paused item reactivated'; END IF;
      INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('de000000-0000-4000-8000-000000000008','${T}','${CAT}','Açaí de tamanhos diferentes','active');
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents) VALUES
        ('de000000-0000-4000-8000-000000000009','${T}','de000000-0000-4000-8000-000000000008','330 ml',2000),
        ('de000000-0000-4000-8000-00000000000a','${T}','de000000-0000-4000-8000-000000000008','500 ml',2500);
      INSERT INTO public.catalog_modifier_groups(id,tenant_id,name,min_quantity,max_quantity,free_quantity,max_per_option) VALUES('de000000-0000-4000-8000-00000000000b','${T}','Sabor obrigatório',1,1,0,1);
      INSERT INTO public.catalog_modifier_options(id,tenant_id,group_id,name,price_cents) VALUES('de000000-0000-4000-8000-00000000000c','${T}','de000000-0000-4000-8000-00000000000b','Sabor especial',300);
      INSERT INTO public.catalog_product_groups(tenant_id,product_id,group_id) VALUES('${T}','de000000-0000-4000-8000-000000000008','de000000-0000-4000-8000-00000000000b');
      c:=public.create_combo_draft('${T}','${CAT}','Combo de tamanhos diferentes',NULL,4000,'fixed',0);
      PERFORM public.save_combo_draft('${T}',(c->>'productId')::uuid,1,jsonb_build_object('pricingMode','fixed','discountValue',0,'groups',jsonb_build_array(jsonb_build_object(
        'name','Escolha os tamanhos','kind','choice','minQuantity',2,'maxQuantity',2,'items',jsonb_build_array(
          jsonb_build_object('componentProductId','de000000-0000-4000-8000-000000000008','componentVariantId','de000000-0000-4000-8000-000000000009','quantity',1,'maxPicks',1,'surchargeCents',0),
          jsonb_build_object('componentProductId','de000000-0000-4000-8000-000000000008','componentVariantId','de000000-0000-4000-8000-00000000000a','quantity',1,'maxPicks',1,'surchargeCents',0))))));
      PERFORM public.publish_combo('${T}',(c->>'productId')::uuid,2,NULL);
      SELECT published_snapshot INTO snapshot FROM public.catalog_combo_definitions WHERE product_id=(c->>'productId')::uuid;
      quoted:=public.resolve_combo_sale('${T}','${S_SP}',jsonb_build_object('comboProductId',c->>'productId','comboVersion',1,'picks',
        (SELECT jsonb_agg(jsonb_build_object('groupId',g->>'id','itemId',i->>'id','selections',jsonb_build_array(jsonb_build_object('optionId','de000000-0000-4000-8000-00000000000c','quantity',1)))) FROM jsonb_array_elements(snapshot->'groups') g CROSS JOIN LATERAL jsonb_array_elements(g->'items') i)));
      IF jsonb_array_length(quoted->'components')<>2 OR quoted::text NOT LIKE '%330 ml%' OR quoted::text NOT LIKE '%500 ml%' THEN RAISE EXCEPTION 'independent variant picks lost'; END IF;
      SELECT value INTO summary FROM jsonb_array_elements(public.combo_storefront_summary('${T}','${S_SP}')) WHERE value->>'productId'=c->>'productId';
      IF quoted->>'unitTotalCents'<>'4600' OR summary->>'minPriceCents'<>'4600' OR summary->>'referenceCents'<>'5100' OR summary->>'savingsCents'<>'500' THEN RAISE EXCEPTION 'mandatory modifier comparison must use the same valid composition'; END IF;
    END $$;
    ROLLBACK;`);
  const createOnce = () => JSON.parse(psql(`SELECT public.catalog_create_combo_once('${T}','de000000-0000-4000-8000-000000000005','${CAT}','Combo idempotente',NULL,1000,'fixed',0)`));
  assert.equal(createOnce().productId, createOnce().productId, 'automatic draft creation is durable and idempotent');
  require('./mvp17d1-price-regressions.cjs')({ psqlExec, T, S_SP, S_MAO, CAT });
  console.log('MVP17D1_SQL_CASES_PASS copy/retry/isolation/single-price/CAS/default-store');
};

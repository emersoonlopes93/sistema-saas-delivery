"use strict";
const fs = require("fs");
const assert = require("assert/strict");
const { randomUUID } = require("crypto");
const { spawn } = require("child_process");
const {
  startDisposable,
  stopDisposable,
  psql,
  applyRepositoryMigrations,
} = require("./lib/disposable-db.cjs");
const bootstrapSql = require("./lib/supabase-reference-bootstrap.cjs");
const container = "pedehub-mvp18c-" + process.pid;
const q = (v) => "'" + String(v).replaceAll("'", "''") + "'";
const json = (v) => q(JSON.stringify(v)) + "::jsonb";
const sql = (s) => psql(container, "test", s).trim();
const T = randomUUID(),
  S = randomUUID(),
  S2 = randomUUID(),
  S3 = randomUUID(),
  I = [randomUUID(), randomUUID(), randomUUID()];
const components = I.map((id, i) => ({
  ingredientId: id,
  quantity: [600, 400, 100][i],
  unit: "g",
}));
const payload = {
  name: "Creme de Ninho",
  yieldQuantity: 1000,
  yieldUnit: "g",
  components,
};
const save = (p) =>
  sql(`SELECT public.save_inventory_preparation(${q(T)},${json(p)})`);
const quote = (store, items) =>
  JSON.parse(
    sql(
      `SELECT public.quote_inventory_components(${q(T)},${q(store)},${json(items)})`,
    ),
  );
const fails = (s, message) =>
  assert.throws(
    () => sql(s),
    (e) => String(e.stderr || e).includes(message),
  );
(async () => {
  try {
    await startDisposable(container);
    const migrationsDir = 'supabase/migrations';
    const migrationFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const mvp21bFiles = [
      '20261211090100_mvp21b_storefront_minimum_order.sql',
      '20261211090200_mvp21b_atomic_conversion_rule_stores.sql',
    ];
    const baselineBefore18B = migrationFiles.filter((f) => f < '20261212142239_mvp18b_advanced_recipes.sql' && !mvp21bFiles.includes(f));
    assert.equal(baselineBefore18B.length, 64, 'MVP-18C production harness baseline must explicitly exclude MVP-21B');
    applyRepositoryMigrations(container, "test", { files: baselineBefore18B, bootstrapSql });
    const reverse = sql(
      "SELECT md5(pg_get_functiondef('public.reverse_order_inventory_consumption(uuid,uuid,uuid,uuid,text)'::regprocedure))",
    );
    psql(
      container,
      "test",
      fs.readFileSync(
        "supabase/migrations/20261212142239_mvp18b_advanced_recipes.sql",
        "utf8",
      ),
    );
    assert.equal(
      sql(
        "SELECT md5(pg_get_functiondef('public.reverse_order_inventory_consumption(uuid,uuid,uuid,uuid,text)'::regprocedure))",
      ),
      reverse,
    );
    psql(container, 'test', fs.readFileSync('supabase/migrations/20261213055928_mvp18c_production_and_prepared_stock.sql','utf8'));
    sql(`INSERT INTO public.tenants(id,name,slug,status) VALUES(${q(T)},'Receitas','mvp18b','active');
 ${[S, S2, S3].map((id, i) => `INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES(${q(id)},${q(T)},'Loja ${i}','loja${i}','active');`).join("")}
 UPDATE public.store_operating_status SET manual_override='open';
 ${I.map(
   (
     id,
     i,
   ) => `INSERT INTO public.inventory_ingredients(id,tenant_id,name,unit,unit_family,unit_cost_cents) VALUES(${q(id)},${q(T)},'Ingrediente ${i}','g','mass',99999);
 INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,known_cost_qty_milli,known_value_cents) VALUES(${q(T)},${q(S)},${q(id)},${[600000, 400000, 100000][i]},${[600000, 400000, 100000][i]},${[900, 600, 400][i]}),(${q(T)},${q(S2)},${q(id)},${[600000, 400000, 100000][i]},${[600000, 400000, 100000][i]},${[1800, 1200, 800][i]});`,
 ).join("")}`);
    const id = save(payload);
    assert.equal(sql(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S2)},${q(id)},'virtual') IS NULL`),'t');
    assert.equal(sql(`SELECT count(*) FROM public.inventory_preparation_stock_items WHERE tenant_id=${q(T)} AND preparation_id=${q(id)}`),'0','virtual configuration does not create stock item');
    assert.equal(sql(`SELECT count(*) FROM public.inventory_expand_preparation(${q(T)},${q(S)},${q(id)},1000000)`),'3');

    const output = randomUUID();
    sql(`INSERT INTO public.inventory_ingredients(id,tenant_id,name,unit,unit_family) VALUES(${q(output)},${q(T)},'Preparo pronto','g','mass');
      INSERT INTO public.inventory_preparation_stock_items VALUES(${q(T)},${q(id)},${q(output)});
      INSERT INTO public.inventory_preparation_store_modes VALUES(${q(T)},${q(S)},${q(id)},'physical');`);
    sql(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S2)},${q(id)},'virtual')`);
    const leaves = (store, force=false) => JSON.parse(sql(`SELECT json_agg(e) FROM public.inventory_expand_preparation(${q(T)},${q(store)},${q(id)},90000,${force}) e`));
    assert.deepEqual(leaves(S), [{ingredient_id:output,quantity_milli:90000}]);
    assert.equal(leaves(S2).length,3,'other store remains virtual');
    assert.equal(leaves(S,true).length,3,'production expands the root');
    fails(`SELECT public.open_inventory_stock(${q(T)},${q(S2)},${q(output)},1000,true,10,NULL,NULL,'test',0,NULL,${q(randomUUID())},${q('0'.repeat(64))})`,'physical_mode_required');
    fails(`SELECT public.inventory_post_movement(${q(T)},${q(S2)},${q(output)},'adjustment',1000,'ajuste',NULL,NULL,NULL,NULL,NULL,'manual',NULL,NULL,NULL,NULL,false,NULL)`,'physical_mode_required');
    fails(`SELECT public.create_inventory_count_session(${q(T)},${q(S2)},ARRAY[${q(output)}]::uuid[],'test',NULL,NULL,${q(randomUUID())},${q('0'.repeat(64))})`,'physical_mode_required');
    fails(`UPDATE public.inventory_preparation_stock_items SET ingredient_id=${q(I[0])} WHERE tenant_id=${q(T)}`,'identity_immutable');
    assert.equal(sql(`SELECT has_function_privilege('authenticated','public.inventory_expand_preparation(uuid,uuid,uuid,numeric,boolean)','EXECUTE')`),'f');

    const productionPayload = {preparationId:id,expectedVersion:1,batches:5,actualYield:4500,justification:'Rendimento real medido'};
    const productionQuote = p => JSON.parse(sql(`SELECT public.quote_inventory_production(${q(T)},${q(S)},${json(p)})`));
    const confirm = (p,key) => JSON.parse(sql(`SELECT public.confirm_inventory_production(${q(T)},${q(S)},NULL,${q(key)},${json(p)})`));
    fails(`SELECT public.confirm_inventory_production(${q(T)},${q(S)},NULL,${q(randomUUID())},${json(productionPayload)})`,'insufficient_inventory');
    sql(`UPDATE public.inventory_store_balances SET current_qty_milli=current_qty_milli*10,known_cost_qty_milli=known_cost_qty_milli*10,known_value_cents=known_value_cents*10 WHERE tenant_id=${q(T)} AND store_id=${q(S)}`);
    assert.equal(productionQuote(productionPayload).totalCostCents,9500);
    const key=randomUUID(), first=confirm(productionPayload,key);
    assert.equal(first.snapshot.actualYieldMilli,4500000);
    assert.equal(first.snapshot.totalCostCents,9500);
    assert.equal(confirm(productionPayload,key).id,first.id);
    fails(`SELECT public.confirm_inventory_production(${q(T)},${q(S)},NULL,${q(key)},${json({...productionPayload,batches:4})})`,'idempotency_key_reused');
    const cost=quote(S,[{preparationId:id,quantity:90,unit:'g'}]);
    assert.equal(cost.totalCostCents,190,'90 g after 4.5 kg production costs R$1.90');
    sql(`SELECT public.correct_inventory_production(${q(T)},${q(S)},${q(first.id)},NULL,'Registro feito por engano')`);
    assert.equal(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(output)}`),'0');
    assert.equal(sql(`SELECT known_value_cents FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(I[0])}`),'9000.000000');
    const second=confirm(productionPayload,randomUUID());
    const third=confirm({...productionPayload,batches:1,actualYield:1000},randomUUID());
    assert.equal(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(output)}`),'5500000');
    assert.equal(sql(`SELECT known_value_cents FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(output)}`),'11400.000000');
    fails(`SELECT public.correct_inventory_production(${q(T)},${q(S)},${q(second.id)},NULL,'Registro feito por engano')`,'incompatible_history');
    fails(`SELECT public.correct_inventory_production(${q(T)},${q(S)},${q(third.id)},NULL,'Registro feito por engano')`,'incompatible_history');
    sql(`UPDATE public.inventory_store_balances SET known_cost_qty_milli=1 WHERE tenant_id=${q(T)} AND store_id=${q(S)} AND ingredient_id=${q(I[0])}`);
    fails(`SELECT public.confirm_inventory_production(${q(T)},${q(S)},NULL,${q(randomUUID())},${json({...productionPayload,batches:1,actualYield:1000})})`,'full_valuation_required');

    sql(`UPDATE public.inventory_store_balances SET known_cost_qty_milli=current_qty_milli WHERE tenant_id=${q(T)} AND store_id=${q(S)}`);
    const category=randomUUID(), product=randomUUID(), variant=randomUUID();
    sql(`INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES(${q(category)},${q(T)},'Produção','producao',true);
    INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES(${q(product)},${q(T)},${q(category)},'Taça','active');
    INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(variant)},${q(T)},${q(product)},'Única',2500,true);
    INSERT INTO public.store_order_settings(tenant_id,store_id,pickup_enabled,card_enabled) VALUES(${q(T)},${q(S)},true,true) ON CONFLICT DO NOTHING;
    SELECT public.save_inventory_advanced_sheet(${q(T)},${json({targetType:'variant',variantId:variant,items:[{preparationId:id,quantity:90,unit:'g'}]})});`);
    const orderPayload={customerName:'Cliente sintético',customerPhone:'11900001111',fulfillmentType:'pickup',paymentMethod:'card',items:[{productId:product,productName:'Taça',variantId:variant,variantName:'Única',quantity:1,unitPriceCents:2500,extrasCents:0,totalCents:2500,modifiers:[]}]};
    const order=JSON.parse(sql(`SELECT public.create_public_order(${q(T)},${q(S)},${q(randomUUID())},${q('0'.repeat(64))},${json(orderPayload)})`));
    const beforeRaw=sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(I[0])}`);
    sql(`SELECT public.apply_order_inventory_consumption(${q(T)},${q(S)},${q(order.id)},NULL)`);
    assert.equal(sql(`SELECT jsonb_array_length(snapshot_json) FROM public.order_inventory_consumptions WHERE order_id=${q(order.id)}`),'1','physical sale snapshots only the prepared item');
    assert.equal(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(I[0])}`),beforeRaw,'no second raw-material deduction');
    assert.equal(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(output)}`),'5410000');
    save({...payload,id,expectedVersion:1,yieldQuantity:500});
    sql(`SELECT public.reverse_order_inventory_consumption(${q(T)},${q(S)},${q(order.id)},NULL,'Cancelamento'); SELECT public.reverse_order_inventory_consumption(${q(T)},${q(S)},${q(order.id)},NULL,'Cancelamento')`);
    assert.equal(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(output)}`),'5500000','reversal uses original snapshot after recipe change');
    sql(`SELECT public.save_inventory_advanced_sheet(${q(T)},${json({targetType:'variant',variantId:variant,items:[{preparationId:id,quantity:5500,unit:'g'}]})})`);
    const zeroOrder=JSON.parse(sql(`SELECT public.create_public_order(${q(T)},${q(S)},${q(randomUUID())},${q('0'.repeat(64))},${json(orderPayload)})`));
    sql(`SELECT public.apply_order_inventory_consumption(${q(T)},${q(S)},${q(zeroOrder.id)},NULL)`);
    assert.equal(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(output)}`),'0');
    fails(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S)},${q(id)},'virtual')`,'reversible_orders');
    sql(`UPDATE public.orders SET operational_status='ready',external_provider='99food' WHERE id=${q(zeroOrder.id)}`);
    fails(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S)},${q(id)},'virtual')`,'reversible_orders');
    sql(`SELECT public.reverse_order_inventory_consumption(${q(T)},${q(S)},${q(zeroOrder.id)},NULL,'Cancelamento')`);
    assert.equal(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(output)}`),'5500000');
    sql(`SELECT public.save_inventory_advanced_sheet(${q(T)},${json({targetType:'variant',variantId:variant,items:[{preparationId:id,quantity:90,unit:'g'}]})})`);
    const asyncSql = statement => new Promise(resolve => {
      const child=spawn('docker',['exec','-i',container,'psql','-X','-At','-q','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','test']); let output=''; let error='';
      child.stdout.on('data',x=>output+=x);child.stderr.on('data',x=>error+=x);child.on('close',code=>resolve({code,output,error}));child.stdin.end(statement);
    });
    const concurrentPayload={...productionPayload,expectedVersion:2,batches:1,actualYield:500};
    const concurrentKey=randomUUID();
    const duplicate=await Promise.all([1,2].map(()=>asyncSql(`SELECT public.confirm_inventory_production(${q(T)},${q(S)},NULL,${q(concurrentKey)},${json(concurrentPayload)})`)));
    assert.ok(duplicate.every(r=>r.code===0),JSON.stringify(duplicate));
    assert.equal(sql(`SELECT count(*) FROM public.inventory_productions WHERE idempotency_key=${q(concurrentKey)}`),'1');
    const child=save({...payload,name:'Sobremesa final',components:[{preparationId:id,quantity:100,unit:'g'}]});
    sql(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S)},${q(child)},'physical')`);
    const nested=productionQuote({preparationId:child,expectedVersion:1,batches:1,actualYield:1000});
    assert.equal(nested.components.length,1);assert.equal(nested.components[0].ingredientId,output,'physical intermediate is consumed directly');
    const rawBeforeNested=sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(I[0])}`);
    confirm({preparationId:child,expectedVersion:1,batches:1,actualYield:1000},randomUUID());
    assert.equal(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(I[0])}`),rawBeforeNested);
    fails(`SELECT public.save_inventory_preparation(${q(T)},${json({...payload,id,expectedVersion:2,components:[{ingredientId:output,quantity:1,unit:'g'}]})})`,'cycle_or_depth');
    sql(I.map((ingredient,i)=>`UPDATE public.inventory_store_balances SET current_qty_milli=${[600000,400000,100000][i]},known_cost_qty_milli=${[600000,400000,100000][i]} WHERE store_id=${q(S)} AND ingredient_id=${q(ingredient)};`).join(''));
    const competing=await Promise.all([1,2].map(()=>asyncSql(`SELECT public.confirm_inventory_production(${q(T)},${q(S)},NULL,${q(randomUUID())},${json(concurrentPayload)})`)));
    assert.equal(competing.filter(r=>r.code===0).length,1,JSON.stringify(competing));
    assert.ok(competing.some(r=>r.error.includes('insufficient_inventory')));
    assert.equal(sql(`SELECT count(*) FROM public.inventory_store_balances WHERE tenant_id=${q(T)} AND store_id=${q(S)} AND ingredient_id=ANY(ARRAY[${I.map(q).join(',')}]::uuid[]) AND current_qty_milli<0`),'0');
    sql(I.map((ingredient,i)=>`UPDATE public.inventory_store_balances SET current_qty_milli=${[600000,400000,100000][i]},known_cost_qty_milli=${[600000,400000,100000][i]},known_value_cents=0 WHERE store_id=${q(S)} AND ingredient_id=${q(ingredient)};`).join(''));
    assert.equal(confirm(concurrentPayload,randomUUID()).snapshot.totalCostCents,0,'known zero cost is valid');
    const T2=randomUUID(), foreignStore=randomUUID();
    sql(`INSERT INTO public.tenants(id,name,slug,status) VALUES(${q(T2)},'Outro tenant','other-tenant','active'); INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES(${q(foreignStore)},${q(T2)},'Outra loja','other-store','active')`);
    fails(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(foreignStore)},${q(id)},'physical')`,'store_not_found');
    const legacyStore=randomUUID();
    sql(`INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES(${q(legacyStore)},${q(T)},'Loja legada','loja-legada','active'); INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,min_qty_milli) VALUES(${q(T)},${q(legacyStore)},${q(output)},1000,0)`);
    fails(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(legacyStore)},${q(id)},'virtual')`,'requires_empty_balance');
    assert.equal(sql(`SELECT has_table_privilege('authenticated','public.inventory_productions','SELECT')`),'f');
    fails(`UPDATE public.inventory_productions SET snapshot='{}' WHERE id=${q(first.id)}`,'snapshot_immutable');
    sql(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S3)},${q(id)},'physical')`);
    const openingKey=randomUUID();
    const opening=`SELECT public.open_inventory_stock(${q(T)},${q(S3)},${q(output)},1000000,true,1900,NULL,NULL,'Preparo já existente',0,NULL,${q(openingKey)},${q('0'.repeat(64))})`;
    sql(opening);sql(opening);
    assert.equal(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S3)} AND ingredient_id=${q(output)}`),'1000000');
    assert.equal(sql(`SELECT count(*) FROM public.inventory_movements WHERE store_id=${q(S3)} AND ingredient_id=ANY(ARRAY[${I.map(q).join(',')}]::uuid[])`),'0','opening never deducts raw materials');
    assert.equal(sql(`SELECT count(*) FROM public.inventory_movements WHERE store_id=${q(S3)} AND ingredient_id=${q(output)}`),'1','opening replays safely');
    fails(`SELECT public.inventory_post_movement(${q(T)},${q(S3)},${q(output)},'entry',1000,'Entrada ambígua',10,NULL,NULL,NULL,NULL,'manual',NULL,NULL,NULL,NULL,false,NULL)`,'requires_production_or_opening');
    sql(`UPDATE public.inventory_store_balances SET current_qty_milli=-1000,known_cost_qty_milli=0,known_value_cents=0 WHERE store_id=${q(S3)} AND ingredient_id=${q(output)}`);
    fails(`SELECT public.quote_inventory_production(${q(T)},${q(S3)},${json(concurrentPayload)})`,'negative_output_balance');
    sql(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S2)},${q(id)},'physical')`);
    const partialPayload={...concurrentPayload,batches:0.5,actualYield:250};
    const partialQuote=JSON.parse(sql(`SELECT public.quote_inventory_production(${q(T)},${q(S2)},${json(partialPayload)})`));
    assert.equal(partialQuote.totalCostCents,1900,'half recipe uses store-specific costs');
    const adjustedPayload={...partialPayload,consumption:partialQuote.components.map(c=>({ingredientId:c.ingredientId,quantityMilli:c.quantityMilli+(c.ingredientId===I[0]?50000:0)})),justification:'Consumo real medido'};
    const partial=JSON.parse(sql(`SELECT public.confirm_inventory_production(${q(T)},${q(S2)},NULL,${q(randomUUID())},${json(adjustedPayload)})`));
    assert.equal(partial.snapshot.totalCostCents,2050,'actual consumption determines transferred cost');
    assert.equal(partial.snapshot.actualYieldMilli,250000);
    const concurrentRecipe=save({...payload,name:'Concorrência de modo'});
    const concurrentItem=sql(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S3)},${q(concurrentRecipe)},'physical')`);
    const waitForLockedSession=async (name) => {
      for(let i=0;i<100;i++) {
        if(sql(`SELECT count(*) FROM pg_stat_activity WHERE application_name=${q(name)} AND wait_event='PgSleep'`)==='1') return;
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      throw new Error(`Timed out waiting for locked session ${name}`);
    };
    const movement=asyncSql(`SET application_name='mvp18c-movement-first'; BEGIN; SELECT public.inventory_post_movement(${q(T)},${q(S3)},${q(concurrentItem)},'adjustment',1000,'ajuste',NULL,NULL,NULL,NULL,NULL,'manual',NULL,NULL,NULL,NULL,false,NULL); SELECT pg_sleep(3); COMMIT;`);
    await waitForLockedSession('mvp18c-movement-first');
    const change=asyncSql(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S3)},${q(concurrentRecipe)},'virtual')`);
    const [moved, changed]=await Promise.all([movement,change]);
    assert.equal(moved.code,0,moved.error);
    assert.notEqual(changed.code,0,'mode change must wait for concurrent movement');
    assert.ok(changed.error.includes('requires_empty_balance'),changed.error);
    sql(`SELECT public.inventory_post_movement(${q(T)},${q(S3)},${q(concurrentItem)},'adjustment',-1000,'ajuste',NULL,NULL,NULL,NULL,NULL,'manual',NULL,NULL,NULL,NULL,false,NULL)`);
    sql(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S3)},${q(concurrentRecipe)},'virtual')`);
    fails(`SELECT public.inventory_post_movement(${q(T)},${q(S3)},${q(concurrentItem)},'adjustment',1000,'ajuste',NULL,NULL,NULL,NULL,NULL,'manual',NULL,NULL,NULL,NULL,false,NULL)`,'physical_mode_required');
    sql(`SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S3)},${q(concurrentRecipe)},'physical')`);
    const modeFirst=asyncSql(`SET application_name='mvp18c-mode-first'; BEGIN; SELECT public.configure_inventory_preparation_stock(${q(T)},${q(S3)},${q(concurrentRecipe)},'virtual'); SELECT pg_sleep(3); COMMIT;`);
    await waitForLockedSession('mvp18c-mode-first');
    const laterMovement=asyncSql(`SELECT public.inventory_post_movement(${q(T)},${q(S3)},${q(concurrentItem)},'adjustment',1000,'ajuste',NULL,NULL,NULL,NULL,NULL,'manual',NULL,NULL,NULL,NULL,false,NULL)`);
    const [modeResult, movementResult]=await Promise.all([modeFirst,laterMovement]);
    assert.equal(modeResult.code,0,modeResult.error);
    assert.notEqual(movementResult.code,0,'movement must recheck mode after waiting for transition');
    assert.ok(movementResult.error.includes('physical_mode_required'),movementResult.error);
    assert.equal(sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S3)} AND ingredient_id=${q(concurrentItem)}`),'0');
    assert.equal(sql('SELECT count(*) FROM public.finance_ledger_transactions'),'0');
    console.log('MVP18C_PRODUCTION_PG_PASS: physical resolver, store isolation, valuation, 95/4.5kg/90g, weighted average, idempotency, insufficient and partial-cost blocks, safe correction and history protection');
  } finally {
    stopDisposable(container);
  }
})().catch((e) => {
  console.error(String(e.stderr || e.stack || e));
  process.exitCode = 1;
});

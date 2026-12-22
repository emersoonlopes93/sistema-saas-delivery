'use strict';
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const container = `pedehub-pizza-test-${process.pid}`;
const run = (args, input) => execFileSync('docker', args, { input, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = (input) => run(['exec','-i',container,'psql','-U','supabase_admin','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1'], input);
const lit = (value) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
let checks = 0;
function equal(actual, expected) { assert.deepEqual(actual, expected); checks++; }
function fails(statement, message) {
  assert.throws(() => sql(statement), (err) => String(err.stderr || err).includes(message)); checks++;
}
async function main() {
  try {
    run(['run','-d','--name',container,'-e','POSTGRES_PASSWORD=postgres','supabase/postgres:17.11.0.011']);
    let ready = false; let stable = 0;
    for (let attempt=0;attempt<60;attempt++) {
      try {
        run(['exec',container,'pg_isready','-h','127.0.0.1','-U','supabase_admin','-d','postgres']);
        sql('SELECT 1'); if (++stable >= 3) { ready=true; break; }
      } catch { stable=0; }
      await new Promise((resolve) => setTimeout(resolve,1500));
    }
    assert.ok(ready, 'Disposable PostgreSQL did not start');
    sql('CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,metadata jsonb);');
    const migrations = fs.readdirSync(path.join(root,'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
    const parallelPath=process.env.PIZZA_PARALLEL_PRINT_MIGRATION;
    const printBefore=!!parallelPath&&process.env.PIZZA_PRINT_BEFORE==='true';
    const [legacyTenant,legacyStore,legacyCategory,legacyProduct,legacyVariant,legacyIdem]=Array.from({length:6},randomUUID);
    const legacyHash='0'.repeat(64);
    const legacyPayload={customerName:'Legado antes da pizza',customerPhone:'11900001111',fulfillmentType:'pickup',paymentMethod:'card',items:[{productId:legacyProduct,productName:'Produto legado',variantId:legacyVariant,variantName:'Única',quantity:1,unitPriceCents:2500,extrasCents:0,totalCents:2500,modifiers:[]}]};
    const legacyOrderSql=`SELECT public.create_public_order('${legacyTenant}','${legacyStore}','${legacyIdem}','${legacyHash}',${lit(legacyPayload)})`;
    let legacyOrder;
    for (const file of migrations) {
      if(file.includes('mvp17_2_fractional_pizzas')){
        if(printBefore)sql(fs.readFileSync(parallelPath,'utf8'));
        sql(`INSERT INTO public.tenants(id,name,slug,status) VALUES('${legacyTenant}','Legado','pizza-upgrade-legacy','active');
          INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES('${legacyStore}','${legacyTenant}','Legado','legado','active');
          UPDATE public.store_operating_status SET manual_override='open';
          INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES('${legacyCategory}','${legacyTenant}','Legados','legados',true);
          INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('${legacyProduct}','${legacyTenant}','${legacyCategory}','Produto legado','active');
          INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES('${legacyVariant}','${legacyTenant}','${legacyProduct}','Única',2500,true);
          INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES('${legacyTenant}','${legacyStore}','${legacyProduct}','${legacyVariant}',true) ON CONFLICT(tenant_id,store_id,variant_id) DO UPDATE SET available=true;
          INSERT INTO public.store_order_settings(tenant_id,store_id,pickup_enabled,card_enabled) VALUES('${legacyTenant}','${legacyStore}',true,true) ON CONFLICT DO NOTHING;`);
        legacyOrder=JSON.parse(sql(legacyOrderSql));
      }
      sql(fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8'));
    }
    equal(JSON.parse(sql(legacyOrderSql)).id,legacyOrder.id);
    equal(JSON.parse(sql(legacyOrderSql)).replayed,true);
    equal(sql(`SELECT request_hash FROM public.orders WHERE id='${legacyOrder.id}'`),legacyHash);
    equal(sql(`SELECT item_kind||':'||(pizza_version IS NULL)::text||':'||(composition_snapshot IS NULL)::text FROM public.order_items WHERE order_id='${legacyOrder.id}'`),'simple:true:true');
    const [tenant,store,actor,category,variant,size,a,b,c,foreignTenant,foreignFlavor] = Array.from({length:11}, randomUUID);
    sql(`INSERT INTO auth.users(id,email) VALUES('${actor}','pizza@test.local');
      INSERT INTO public.tenants(id,name,slug,status) VALUES('${tenant}','Pizza test','pizza-test','active'),('${foreignTenant}','Other','pizza-other','active');
      INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES('${store}','${tenant}','Test','test','active');
      UPDATE public.store_operating_status SET manual_override='open';
      INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES('${category}','${tenant}','Pizzas','pizzas',true);
      INSERT INTO public.catalog_pizza_flavors(id,tenant_id,name) VALUES('${a}','${tenant}','Muçarela'),('${b}','${tenant}','Calabresa'),('${c}','${tenant}','Quatro queijos'),('${foreignFlavor}','${foreignTenant}','Other');`);
    const created = JSON.parse(sql(`SELECT public.pizza_create_draft('${tenant}','${category}','Pizza artesanal',NULL,'${actor}')`));
    const product = created.productId;
    sql(`INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES('${variant}','${tenant}','${product}','Grande',0,true)`);
    const definition={sizes:[{id:size,variantId:variant,name:'Grande',divisions:[1,2,3,4],modifierProductId:null,flavors:[{flavorId:a,priceCents:4800},{flavorId:b,priceCents:5600},{flavorId:c,priceCents:6800}]}]};
    const save=(def,revision,publish=true)=>`SELECT public.pizza_save_definition('${tenant}','${product}',${revision},${lit(def)},'${actor}',${publish})`;
    sql(save(definition,0));
    sql(`INSERT INTO public.catalog_pizza_stores(tenant_id,store_id,product_id,available,pricing_policy) VALUES('${tenant}','${store}','${product}',true,'proportional')`);
    let pizzaVersion=1;
    const selection=(ids,parts=ids.length)=>({pizzaVersion,sizeId:size,parts,flavorIds:ids,selections:[]});
    const quoteSql=(sel,tid=tenant)=>`SELECT public.resolve_pizza_sale('${tid}','${store}','${product}',${lit(sel)})`;
    const quote=(sel)=>JSON.parse(sql(quoteSql(sel)));
    equal(quote(selection([a])).baseCents,4800);
    equal(quote(selection([a,b])).baseCents,5200);
    equal(quote(selection([a,b,c])).baseCents,5733);
    const mixed=quote(selection([a,a,b,c]));
    equal(mixed.baseCents,5500);
    equal(mixed.flavors.find((f)=>f.flavorId===a).numerator,1);
    equal(mixed.flavors.find((f)=>f.flavorId===a).denominator,2);
    equal(mixed.compositionHash,quote(selection([c,a,b,a])).compositionHash);
    equal(mixed.flavors.length,3);
    equal(JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}','${store}')`))[0].priceFrom,true);
    sql(`UPDATE public.catalog_pizza_stores SET config=${lit({prices:[a,b,c].map((flavorId)=>({sizeId:size,flavorId,priceCents:5000}))})} WHERE product_id='${product}'`);
    equal(JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}','${store}')`))[0].priceFrom,false);
    sql(`UPDATE public.catalog_pizza_stores SET config='{}' WHERE product_id='${product}'`);
    fails(quoteSql(selection([a],2)),'pizza_invalid_fractions');
    fails(quoteSql(selection([a,a,a,a,a],5)),'pizza_invalid_fractions');
    fails(quoteSql(selection([foreignFlavor])),'pizza_flavor_unavailable');
    fails(quoteSql(selection([a]),foreignTenant),'pizza_unavailable');
    fails(quoteSql({...selection([a]),pizzaVersion:2}),'pizza_version_changed');
    fails(quoteSql({...selection([a]),sizeId:randomUUID()}),'pizza_size_unavailable');
    sql(`UPDATE public.catalog_pizza_flavors SET active=false WHERE id='${a}'`);
    fails(quoteSql(selection([a])),'pizza_flavor_unavailable');
    sql(`UPDATE public.catalog_pizza_flavors SET active=true WHERE id='${a}'; UPDATE public.catalog_pizza_stores SET config=jsonb_build_object('unavailableFlavorIds',jsonb_build_array('${a}')) WHERE product_id='${product}'`);
    fails(quoteSql(selection([a])),'pizza_flavor_unavailable');
    sql(`UPDATE public.catalog_pizza_stores SET config=${lit({prices:[{sizeId:size,flavorId:a,priceCents:4801},{sizeId:size,flavorId:b,priceCents:4800}]})} WHERE product_id='${product}'`);
    equal(quote(selection([a,b])).baseCents,4801);
    sql(`UPDATE public.catalog_pizza_stores SET pricing_policy='highest' WHERE product_id='${product}'`);
    equal(quote(selection([b,c])).baseCents,6800);
    equal(quote(selection([b])).baseCents,4800);
    fails(save(definition,0),'pizza_revision_changed');
    const bad=structuredClone(definition); bad.sizes[0].flavors[0].flavorId=foreignFlavor;
    fails(save(bad,1),'pizza_invalid_flavor');
    equal(sql(`SELECT revision FROM public.catalog_pizza_definitions WHERE product_id='${product}'`),'1');
    equal(sql(`SELECT count(*) FROM pg_class WHERE relname IN ('catalog_pizza_flavors','catalog_pizza_definitions','catalog_pizza_stores','catalog_pizza_audit') AND relrowsecurity`),'4');
    fails(`SET ROLE anon; SELECT * FROM public.catalog_pizza_definitions`,'permission denied');
    fails(`SET ROLE authenticated; SELECT public.resolve_pizza_sale('${tenant}','${store}','${product}',${lit(selection([a]))})`,'permission denied');
    sql(`INSERT INTO public.store_order_settings(tenant_id,store_id,delivery_enabled,pickup_enabled,cash_enabled,card_enabled,pix_enabled) VALUES('${tenant}','${store}',true,true,true,true,true) ON CONFLICT DO NOTHING`);
    const requestId=randomUUID(); const hash='1'.repeat(64);
    const payload={customerName:'Cliente Pizza',customerPhone:'11999998888',fulfillmentType:'pickup',paymentMethod:'card',items:[{
      itemKind:'pizza',productId:product,variantId:variant,quantity:2,unitPriceCents:6800,extrasCents:0,totalCents:13600,notes:'Sem cebola',pizza:selection([b,c]),modifiers:[],
    }]};
    const orderSql=`SELECT public.create_public_order('${tenant}','${store}','${requestId}','${hash}',${lit(payload)})`;
    const order=JSON.parse(sql(orderSql)); equal(order.totalCents,13600);
    equal(sql(`SELECT pizza_version FROM public.order_items WHERE order_id='${order.id}'`),'1');
    equal(sql(`SELECT notes FROM public.order_items WHERE order_id='${order.id}'`),'Sem cebola');
    equal(sql(`SELECT composition_snapshot->>'sizeId' FROM public.order_items WHERE order_id='${order.id}'`),size);
    fails(`UPDATE public.order_items SET pizza_version=2 WHERE order_id='${order.id}'`,'composition_snapshot_immutable');
    const stale=structuredClone(payload);stale.items[0].unitPriceCents=1;stale.items[0].totalCents=2;
    fails(`SELECT public.create_public_order('${tenant}','${store}','${randomUUID()}','${hash}',${lit(stale)})`,'pizza_price_changed');
    const simple=structuredClone(payload);simple.items[0].itemKind='simple';delete simple.items[0].pizza;
    fails(`SELECT public.create_public_order('${tenant}','${store}','${randomUUID()}','${hash}',${lit(simple)})`,'pizza_requires_composition');
    equal(sql(`SELECT count(*) FROM public.orders WHERE tenant_id='${tenant}'`),'1');
    const posPayload={...payload,customerName:'Balcão Pizza',confirmPayment:false};
    const pos=JSON.parse(sql(`SELECT public.create_pos_order('${tenant}','${store}','${actor}','${randomUUID()}','${hash}',${lit(posPayload)})`));
    equal(pos.totalCents,13600);
    equal(sql(`SELECT item_kind FROM public.order_items WHERE order_id='${pos.id}'`),'pizza');
    // Mixed commercial lines: the pizza's flavors are not separately discounted or sold.
    const [drink,drinkVariant,pizzaCoupon]=Array.from({length:3},randomUUID);
    sql(`INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('${drink}','${tenant}','${category}','Refrigerante','active');
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES('${drinkVariant}','${tenant}','${drink}','Lata',500,true);
      INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES('${tenant}','${store}','${drink}','${drinkVariant}',true) ON CONFLICT(tenant_id,store_id,variant_id) DO UPDATE SET available=true;`);
    const drinkItem={itemKind:'simple',productId:drink,variantId:drinkVariant,productName:'Refrigerante',variantName:'Lata',quantity:1,unitPriceCents:500,extrasCents:0,totalCents:500,modifiers:[]};
    const combo=JSON.parse(sql(`SELECT public.create_combo_draft('${tenant}','${category}','Combo bebida',NULL,1000,'fixed_plus_surcharges',0)`));
    sql(`INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES('${tenant}','${store}','${combo.productId}','${combo.variantId}',true) ON CONFLICT(tenant_id,store_id,variant_id) DO UPDATE SET available=true;
      SELECT public.save_combo_draft('${tenant}','${combo.productId}',1,${lit({pricingMode:'fixed_plus_surcharges',discountValue:0,groups:[{name:'Bebida',kind:'fixed',minQuantity:1,maxQuantity:1,items:[{componentProductId:drink,componentVariantId:drinkVariant,quantity:1,surchargeCents:0}]}]})});
      SELECT public.publish_combo('${tenant}','${combo.productId}',2,'${actor}');
      INSERT INTO public.coupons(id,tenant_id,store_id,code,name,discount_type,discount_value,min_order_cents,applies_to_fulfillment,eligible_product_ids,active) VALUES('${pizzaCoupon}','${tenant}','${store}','PIZZA10','10% na pizza','percentage',10,0,'both',ARRAY['${product}'::uuid],true);`);
    const comboDefinition=JSON.parse(sql(`SELECT published_snapshot FROM public.catalog_combo_definitions WHERE product_id='${combo.productId}'`));
    const comboGroup=comboDefinition.groups[0];
    const comboItem={itemKind:'combo',productId:combo.productId,variantId:combo.variantId,quantity:1,unitPriceCents:1000,extrasCents:0,totalCents:1000,combo:{comboVersion:1,picks:[{groupId:comboGroup.id,itemId:comboGroup.items[0].id,selections:[]}]}};
    const mixedPayload={...payload,couponId:pizzaCoupon,discountCents:1360,items:[payload.items[0],drinkItem,comboItem]};
    const mixedOrder=JSON.parse(sql(`SELECT public.create_public_order('${tenant}','${store}','${randomUUID()}','${hash}',${lit(mixedPayload)})`));
    equal(mixedOrder.subtotalCents,15100);equal(mixedOrder.discountCents,1360);equal(mixedOrder.totalCents,13740);
    equal(sql(`SELECT string_agg(item_kind,',' ORDER BY item_kind) FROM public.order_items WHERE order_id='${mixedOrder.id}'`),'combo,pizza,simple');
    const mixedPos=JSON.parse(sql(`SELECT public.create_pos_order('${tenant}','${store}','${actor}','${randomUUID()}','${hash}',${lit({...posPayload,items:[payload.items[0],drinkItem]})})`));
    equal(mixedPos.totalCents,14100);
    fails(`SELECT public.create_pos_order('${tenant}','${store}','${actor}','${randomUUID()}','${hash}',${lit({...posPayload,items:[comboItem]})})`,'combo_not_supported_pos');
    sql(`UPDATE public.catalog_pizza_stores SET available=false WHERE product_id='${product}'`);
    equal(JSON.parse(sql(orderSql)).replayed,true);
    equal(sql(`SELECT count(*) FROM public.order_items WHERE order_id='${order.id}'`),'1');
    sql(`UPDATE public.catalog_pizza_stores SET available=true WHERE product_id='${product}'`);
    // Fractional inventory: full size recipe + weighted flavor recipes; immutable reversal.
    const [ingredient,recipeProduct,recipeVariant,baseRecipe,flavorRecipe]=Array.from({length:5},randomUUID);
    sql(`INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('${recipeProduct}','${tenant}','${category}','Ficha de sabor','draft');
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES('${recipeVariant}','${tenant}','${recipeProduct}','Sabor integral',0,true);
      INSERT INTO public.inventory_ingredients(id,tenant_id,name,unit,unit_family,unit_cost_cents,active) VALUES('${ingredient}','${tenant}','Queijo','g','mass',100,true);
      INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,min_qty_milli) VALUES('${tenant}','${store}','${ingredient}',1000000,0);
      INSERT INTO public.inventory_recipes(id,tenant_id,target_type,variant_id) VALUES('${baseRecipe}','${tenant}','variant','${variant}'),('${flavorRecipe}','${tenant}','variant','${recipeVariant}');
      INSERT INTO public.inventory_recipe_items(tenant_id,recipe_id,ingredient_id,quantity_milli,unit) VALUES('${tenant}','${baseRecipe}','${ingredient}',60000,'g'),('${tenant}','${flavorRecipe}','${ingredient}',120000,'g');`);
    const stockDefinition=structuredClone(definition);stockDefinition.sizes[0].flavors.find((f)=>f.flavorId===b).recipeVariantId=recipeVariant;
    sql(save(stockDefinition,1));pizzaVersion=2;
    const stockQuote=quote(selection([b,b,c]));
    const stockPayload={...posPayload,items:[{...payload.items[0],quantity:3,unitPriceCents:stockQuote.baseCents,totalCents:stockQuote.unitTotalCents*3,pizza:selection([b,b,c])}]};
    const stockOrder=JSON.parse(sql(`SELECT public.create_pos_order('${tenant}','${store}','${actor}','${randomUUID()}','${hash}',${lit(stockPayload)})`));
    const balance=()=>sql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id='${store}' AND ingredient_id='${ingredient}'`);
    equal(balance(),'580000'); // 3*60g + 3*(2/3)*120g = 420g
    sql(`SELECT public.apply_order_inventory_consumption('${tenant}','${store}','${stockOrder.id}','${actor}')`);equal(balance(),'580000');
    sql(`UPDATE public.inventory_recipe_items SET quantity_milli=999000 WHERE recipe_id='${flavorRecipe}'; SELECT public.reverse_order_inventory_consumption('${tenant}','${store}','${stockOrder.id}','${actor}','Cancelamento teste')`);equal(balance(),'1000000');
    sql(`SELECT public.reverse_order_inventory_consumption('${tenant}','${store}','${stockOrder.id}','${actor}','Repetição')`);equal(balance(),'1000000');
    sql(`UPDATE public.inventory_recipe_items SET quantity_milli=1 WHERE recipe_id='${flavorRecipe}'`);
    const fractionalItems=[[b,c,c],[b,c,c],[b,c,c],[b,c]].map((ids)=>({...stockPayload.items[0],quantity:1,totalCents:6800,pizza:selection(ids)}));
    const fractionalOrder=JSON.parse(sql(`SELECT public.create_pos_order('${tenant}','${store}','${actor}','${randomUUID()}','${hash}',${lit({...posPayload,items:fractionalItems})})`));
    equal(balance(),'759998'); // 4*60000 + round(1/3+1/3+1/3+1/2) = 240002 milli-units.
    sql(`SELECT public.reverse_order_inventory_consumption('${tenant}','${store}','${fractionalOrder.id}','${actor}','Teste de precisão')`);equal(balance(),'1000000');
    // MVP-18B: a reusable preparation follows the same rational flavor resolver.
    const reusable = sql(`SELECT public.save_inventory_preparation('${tenant}',${lit({name:'Queijo preparado',yieldQuantity:1000,yieldUnit:'g',components:[{ingredientId:ingredient,quantity:120,unit:'g'}]})})`);
    sql(`SELECT public.save_inventory_advanced_sheet('${tenant}',${lit({targetType:'variant',variantId:recipeVariant,items:[{preparationId:reusable,quantity:1000,unit:'g'}]})})`);
    const reusableOrder=JSON.parse(sql(`SELECT public.create_pos_order('${tenant}','${store}','${actor}','${randomUUID()}','${hash}',${lit(stockPayload)})`));
    equal(balance(),'580000');
    sql(`SELECT public.reverse_order_inventory_consumption('${tenant}','${store}','${reusableOrder.id}','${actor}','Preparo na pizza')`);equal(balance(),'1000000');
    // MVP-18C: physical flavor consumes prepared stock; size still consumes its raw recipe.
    sql(`BEGIN;
      UPDATE public.inventory_store_balances SET known_cost_qty_milli=current_qty_milli,known_value_cents=10000 WHERE store_id='${store}' AND ingredient_id='${ingredient}';
      DO $physical$ DECLARE output uuid; sale jsonb; BEGIN
        output:=public.configure_inventory_preparation_stock('${tenant}','${store}','${reusable}','physical');
        PERFORM public.confirm_inventory_production('${tenant}','${store}','${actor}','${randomUUID()}',${lit({preparationId:reusable,expectedVersion:1,batches:3,actualYield:3000})});
        sale:=public.create_pos_order('${tenant}','${store}','${actor}','${randomUUID()}','${hash}',${lit(stockPayload)});
        IF (SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id='${store}' AND ingredient_id='${ingredient}')<>460000 THEN RAISE EXCEPTION 'physical_pizza_double_raw_deduction'; END IF;
        IF (SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id='${store}' AND ingredient_id=output)<>1000000 THEN RAISE EXCEPTION 'physical_pizza_fractional_quantity'; END IF;
        PERFORM public.reverse_order_inventory_consumption('${tenant}','${store}',(sale->>'id')::uuid,'${actor}','Cancelamento pizza física');
        IF (SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id='${store}' AND ingredient_id=output)<>3000000 THEN RAISE EXCEPTION 'physical_pizza_snapshot_reversal'; END IF;
      END $physical$;
      ROLLBACK;`);
    sql(`SELECT public.save_inventory_advanced_sheet('${tenant}',${lit({targetType:'variant',variantId:recipeVariant,items:[{ingredientId:ingredient,quantity:0.001,unit:'g'}]})})`);
    fails(`DELETE FROM public.catalog_pizza_flavors WHERE id='${b}'`,'foreign key constraint');
    fails(`DELETE FROM public.catalog_variants WHERE id='${recipeVariant}'`,'foreign key constraint');
    // A real second session cannot change availability while a sale resolves under lock.
    const locker=spawn('docker',['exec','-i',container,'psql','-U','supabase_admin','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1'],{stdio:['pipe','pipe','pipe']});
    const finished=new Promise((resolve,reject)=>{locker.on('error',reject);locker.on('close',(code)=>code===0?resolve():reject(new Error(`Lock session exited ${code}`)));});
    const locked=new Promise((resolve,reject)=>{let output='';locker.stdout.on('data',(chunk)=>{output+=chunk;if(output.includes('PIZZA_LOCKED'))resolve();});locker.on('error',reject);});
    locker.stdin.end(`BEGIN; ${quoteSql(selection([b,c]))}; SELECT 'PIZZA_LOCKED'; SELECT pg_sleep(1.5); COMMIT;`);
    await locked;
    fails(`SET lock_timeout='200ms'; UPDATE public.catalog_pizza_stores SET available=false WHERE product_id='${product}'`,'lock timeout');
    await finished;
    // Optional read-only compatibility input: execute the owner's print migration only in this disposable database.
    const parallel=parallelPath;
    if (parallel) { if(!printBefore)sql(fs.readFileSync(parallel,'utf8')); equal(quote(selection([b])).baseCents,4800); }
    // The existing modifier engine handles dough, crust and extras once for the whole pizza.
    const [dough,crust,extras,traditional,thin,noCrust,cheddar,onion,bacon]=Array.from({length:9},randomUUID);
    sql(`INSERT INTO public.catalog_modifier_groups(id,tenant_id,name,min_quantity,max_quantity,free_quantity,max_per_option,active) VALUES
      ('${dough}','${tenant}','Massa',1,1,0,1,true),('${crust}','${tenant}','Borda',0,1,0,1,true),('${extras}','${tenant}','Adicionais',0,2,1,1,true);
      INSERT INTO public.catalog_product_groups(tenant_id,product_id,group_id) VALUES('${tenant}','${recipeProduct}','${dough}'),('${tenant}','${recipeProduct}','${crust}'),('${tenant}','${recipeProduct}','${extras}');
      INSERT INTO public.catalog_modifier_options(id,tenant_id,group_id,name,price_cents,active) VALUES
      ('${traditional}','${tenant}','${dough}','Tradicional',0,true),('${thin}','${tenant}','${dough}','Fina',200,true),
      ('${noCrust}','${tenant}','${crust}','Sem borda',0,true),('${cheddar}','${tenant}','${crust}','Cheddar',500,true),
      ('${onion}','${tenant}','${extras}','Cebola',100,true),('${bacon}','${tenant}','${extras}','Bacon',300,true);`);
    const modDefinition=structuredClone(stockDefinition);modDefinition.sizes[0].modifierProductId=recipeProduct;
    sql(save(modDefinition,2));pizzaVersion=3;
    fails(quoteSql(selection([b,c])),'modifier_group_limits');
    const free={...selection([b,c]),selections:[{optionId:traditional,quantity:1},{optionId:noCrust,quantity:1}]};
    equal(quote(free).extrasCents,0);
    const paid={...selection([b,c]),selections:[thin,cheddar,onion,bacon].map((optionId)=>({optionId,quantity:1}))};
    const paidQuote=quote(paid);equal(paidQuote.extrasCents,1000);equal(paidQuote.unitTotalCents,7800);
    fails(quoteSql({...paid,selections:[{optionId:thin,quantity:2}]}),'modifier_option_unavailable');
    fails(quoteSql({...paid,selections:[{optionId:thin,quantity:1},{optionId:thin,quantity:1}]}),'invalid_modifier_selection');
    equal(JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}','${store}')`))[0].minPriceCents,4800);
    sql(`UPDATE public.catalog_modifier_options SET active=false WHERE id='${traditional}'`);
    equal(JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}','${store}')`))[0].minPriceCents,5000);
    sql(`UPDATE public.catalog_modifier_options SET active=false WHERE id='${thin}'`);
    equal(JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}','${store}')`)),[]);
    sql(`UPDATE public.catalog_modifier_options SET active=true WHERE id IN ('${traditional}','${thin}')`);
    const smallSize=randomUUID();const smallVariant=randomUUID();
    modDefinition.sizes.push({id:smallSize,variantId:smallVariant,name:'Broto',divisions:[1],flavors:[{flavorId:b,priceCents:3000}],modifierProductId:null});
    sql(save(modDefinition,3));pizzaVersion=4;
    equal(JSON.parse(sql(`SELECT config FROM public.catalog_pizza_stores WHERE product_id='${product}' AND store_id='${store}'`)).unavailableSizeIds.includes(smallSize),true);
    sql(`SELECT public.pizza_set_store('${tenant}','${store}','${product}',jsonb_build_object('expectedRevision',revision,'available',available,'pricingPolicy',pricing_policy,'unavailableSizeIds','[]'::jsonb,'unavailableFlavorIds','[]'::jsonb,'prices',config->'prices'),'${actor}') FROM public.catalog_pizza_stores WHERE product_id='${product}' AND store_id='${store}'`);
    const small={...selection([b]),sizeId:smallSize};
    equal(quote(small).baseCents,3000);
    fails(quoteSql({...small,selections:[{optionId:thin,quantity:1}]}),'modifier_not_in_product');
    fails(quoteSql({...small,flavorIds:[c]}),'pizza_flavor_unavailable');
    fails(quoteSql({...small,parts:2,flavorIds:[b,b]}),'pizza_invalid_fractions');
    // Direct size/group relationships need no artificial catalog product.
    const ownGroups=structuredClone(modDefinition);
    ownGroups.sizes[0].modifierProductId=null;ownGroups.sizes[0].modifierGroupIds=[dough,crust,extras];
    ownGroups.sizes[1].modifierGroupIds=[dough];
    sql(save(ownGroups,4));pizzaVersion=5;
    equal(quote({...paid,pizzaVersion}).extrasCents,1000);
    const ownSmall={...small,pizzaVersion,selections:[{optionId:thin,quantity:1}]};
    equal(quote(ownSmall).unitTotalCents,3200);
    fails(quoteSql({...ownSmall,selections:[{optionId:thin,quantity:1},{optionId:cheddar,quantity:1}]}),'modifier_not_in_product');
    fails(`DELETE FROM public.catalog_product_groups WHERE tenant_id='${tenant}' AND product_id='${product}' AND group_id='${dough}'`,'foreign key constraint');
    sql(`UPDATE public.catalog_modifier_groups SET active=false WHERE id='${dough}'`);
    fails(quoteSql(ownSmall),'pizza_modifier_group_unavailable');
    equal(JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}','${store}')`)),[]);
    sql(`UPDATE public.catalog_modifier_groups SET active=true WHERE id='${dough}'`);
    const storeConfig={expectedRevision:Number(sql(`SELECT revision FROM public.catalog_pizza_stores WHERE product_id='${product}' AND store_id='${store}'`)),available:true,pricingPolicy:'proportional',unavailableSizeIds:[],unavailableFlavorIds:[],prices:[{sizeId:size,flavorId:b,priceCents:4801},{sizeId:size,flavorId:c,priceCents:4800}]};
    sql(`SELECT public.pizza_set_store('${tenant}','${store}','${product}',${lit(storeConfig)},'${actor}')`);
    equal(quote({...paid,pizzaVersion}).baseCents,4801);
    fails(`SELECT public.pizza_set_store('${tenant}','${store}','${product}',${lit({...storeConfig,expectedRevision:storeConfig.expectedRevision+1,prices:[{sizeId:size,flavorId:foreignFlavor,priceCents:1}]})},'${actor}')`,'pizza_invalid_store_price');
    fails(`UPDATE public.catalog_products SET status='active' WHERE id='${product}'`,'pizza_requires_specialized_publication');
    equal(sql(`SELECT count(*) FROM public.catalog_pizza_publications WHERE product_id='${product}'`),'5');
    const creationRequest=randomUUID();
    const createOnce=(name)=>`SELECT public.pizza_create_draft('${tenant}','${category}','${name}',NULL,'${actor}','${creationRequest}')`;
    const once=JSON.parse(sql(createOnce('Pizza idempotente')));equal(JSON.parse(sql(createOnce('Pizza idempotente'))).productId,once.productId);
    fails(createOnce('Outro conteúdo'),'pizza_creation_conflict');
    equal(sql(`SELECT count(*) FROM public.catalog_pizza_definitions WHERE creation_request_id='${creationRequest}'`),'1');
    const flavorId=randomUUID();const flavorBody={name:'Sabor auditado',description:null,active:true};
    const auditedFlavor=JSON.parse(sql(`SET ROLE service_role; SELECT public.pizza_save_flavor('${tenant}','${flavorId}',${lit(flavorBody)},'${actor}')`));
    equal(auditedFlavor.name,'Sabor auditado');
    const editBody={...flavorBody,name:'Sabor atualizado',expectedUpdatedAt:auditedFlavor.updated_at};
    const editedFlavor=JSON.parse(sql(`SET ROLE service_role; SELECT public.pizza_save_flavor('${tenant}','${flavorId}',${lit(editBody)},'${actor}')`));
    equal(editedFlavor.name,'Sabor atualizado');
    equal(JSON.parse(sql(`SELECT public.pizza_save_flavor('${tenant}','${flavorId}',${lit(editBody)},'${actor}')`)).replayed,true);
    fails(`SELECT public.pizza_save_flavor('${tenant}','${flavorId}',${lit({...editBody,name:'Edição obsoleta'})},'${actor}')`,'pizza_flavor_changed');
    fails(`SET ROLE service_role; UPDATE public.catalog_pizza_flavors SET active=false WHERE id='${flavorId}'`,'permission denied');
    fails(`SET ROLE service_role; UPDATE public.catalog_pizza_definitions SET status='published' WHERE product_id='${product}'`,'permission denied');
    equal(sql(`SELECT count(*) FROM public.catalog_pizza_audit WHERE tenant_id='${tenant}' AND action='flavor.save'`),'2');
    sql(`SELECT public.pizza_set_status('${tenant}','${product}',5,'paused','${actor}')`);
    fails(quoteSql(ownSmall),'pizza_unavailable');
    sql(`SELECT public.pizza_set_status('${tenant}','${product}',6,'published','${actor}')`);
    equal(quote(ownSmall).unitTotalCents,3200);
    sql(`SELECT public.pizza_set_status('${tenant}','${product}',7,'archived','${actor}')`);
    equal(JSON.parse(sql(orderSql)).replayed,true);
    equal(sql(`SELECT pizza_version FROM public.order_items WHERE order_id='${order.id}'`),'1');
    equal(sql(`SELECT composition_snapshot->>'sizeId' FROM public.order_items WHERE order_id='${order.id}'`),size);
    equal(sql(`SELECT count(*) FROM public.catalog_pizza_publications WHERE product_id='${product}'`),'5');
    require('./mvp17-2-review-pg-cases.cjs')({sql,lit,equal,fails,tenant,store,actor,category,b,c});
    require('./mvp17-3-pg-cases.cjs')({sql,lit,equal,fails,tenant,store,actor,category,b,c});
    console.log(JSON.stringify({postgres:sql('SHOW server_version'),migrations:migrations.length,totalApplied:migrations.length+(parallel?1:0),checks,result:'passed',parallelPrintMigration:!!parallel,parallelOrder:parallel?(printBefore?'print,pizza':'pizza,print'):null,legacyUpgrade:true,independentReview:true,mvp17_3:true}));
  } finally { try { run(['rm','-f',container]); } catch {} }
}
main().catch((err)=>{console.error(String(err.stderr||err.stack||err));process.exitCode=1;});

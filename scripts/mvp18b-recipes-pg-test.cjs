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
const container = "pedehub-mvp18b-" + process.pid;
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
    const migrationFiles = fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort();
    const mvp21bFiles = ['20261211090100_mvp21b_storefront_minimum_order.sql', '20261211090200_mvp21b_atomic_conversion_rule_stores.sql'];
    const baselineBefore18B = migrationFiles.filter((f) => f < '20261212142239_mvp18b_advanced_recipes.sql' && !mvp21bFiles.includes(f));
    assert.equal(baselineBefore18B.length, 64, 'MVP-18B recipe baseline must explicitly exclude MVP-21B');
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
    const use = [{ preparationId: id, quantity: 90, unit: "g" }];
    assert.equal(quote(S, use).totalCostCents, 171);
    assert.equal(quote(S2, use).totalCostCents, 342);
    assert.equal(quote(S3, use).coverage, "unavailable");
    assert.equal(quote(S3, use).totalCostCents, null);
    const child = save({
      name: "Sobremesa composta",
      yieldQuantity: 500,
      yieldUnit: "g",
      components: [
        { preparationId: id, quantity: 100, unit: "g" },
        { ingredientId: I[2], quantity: 20, unit: "g" },
      ],
    });
    assert.equal(
      quote(S, [{ preparationId: child, quantity: 50, unit: "g" }])
        .totalCostCents,
      27,
    );
    fails(
      `SELECT public.save_inventory_preparation(${q(T)},${json({ ...payload, id, expectedVersion: 1, components: [{ preparationId: id, quantity: 1, unit: "g" }] })})`,
      "cycle_or_depth",
    );
    fails(
      `SELECT public.save_inventory_preparation(${q(T)},${json({ ...payload, id, expectedVersion: 1, components: [{ preparationId: child, quantity: 1, unit: "g" }] })})`,
      "cycle_or_depth",
    );
    assert.equal(quote(S, use).totalCostCents, 171);
    fails(
      `SELECT public.save_inventory_preparation(${q(T)},${json({ ...payload, id, expectedVersion: 9 })})`,
      "version_conflict",
    );
    fails(
      `SELECT public.save_inventory_preparation(${q(T)},${json({ ...payload, components: [{ ingredientId: I[0], quantity: 1, unit: "ml" }] })})`,
      "incompatible",
    );
    fails(
      `SELECT public.save_inventory_preparation(${q(randomUUID())},${json(payload)})`,
      "foreign key",
    );

    const category = randomUUID(),
      product = randomUUID(),
      variant = randomUUID();
    sql(`INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES(${q(category)},${q(T)},'Sobremesas','sobremesas',true);
 INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES(${q(product)},${q(T)},${q(category)},'Taça','active');
 INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(variant)},${q(T)},${q(product)},'Única',2500,true);
 INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES(${q(T)},${q(S)},${q(product)},${q(variant)},true);
 INSERT INTO public.store_order_settings(tenant_id,store_id,pickup_enabled,card_enabled) VALUES(${q(T)},${q(S)},true,true) ON CONFLICT DO NOTHING;`);
    const sheetPayload = {
      targetType: "variant",
      variantId: variant,
      items: [...use, { ingredientId: I[0], quantity: 10, unit: "g" }],
    };
    const sheet = sql(
      `SELECT public.save_inventory_advanced_sheet(${q(T)},${json(sheetPayload)})`,
    );
    const legacyPayload = { targetType: 'variant', variantId: variant, items: [{ ingredientId: I[0], quantity: 10, unit: 'g' }] };
    const beforeLegacy = sql(`SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id)::text FROM public.inventory_sheet_preparations s WHERE recipe_id=${q(sheet)}`);
    fails(`SELECT public.save_inventory_legacy_sheet(${q(T)},${json(legacyPayload)})`, 'legacy_sheet_requires_advanced_editor');
    assert.equal(sql(`SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id)::text FROM public.inventory_sheet_preparations s WHERE recipe_id=${q(sheet)}`), beforeLegacy);
    assert.equal(sql(`SELECT count(*) FROM public.inventory_recipe_items WHERE recipe_id=${q(sheet)}`), '1');
    const traditionalVariant = randomUUID();
    sql(`INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(traditionalVariant)},${q(T)},${q(product)},'Tradicional',1000,true)`);
    const traditional = { ...legacyPayload, variantId: traditionalVariant };
    const traditionalId = sql(`SELECT public.save_inventory_legacy_sheet(${q(T)},${json(traditional)})`);
    assert.equal(sql(`SELECT public.save_inventory_legacy_sheet(${q(T)},${json(traditional)})`), traditionalId);
    assert.equal(
      quote(S, [{ preparationId: id, quantity: 0.09, unit: "kg" }])
        .totalCostCents,
      171,
    );
    fails(
      `DELETE FROM public.inventory_preparations WHERE id=${q(id)}`,
      "archive_required",
    );
    // A ninth nesting level must fail without replacing the last valid version.
    let deep = id;
    for (let level = 0; level < 8; level++)
      deep = save({
        ...payload,
        name: "Nível " + level,
        components: [{ preparationId: deep, quantity: 1, unit: "g" }],
      });
    fails(
      `SELECT public.save_inventory_preparation(${q(T)},${json({ ...payload, name: "Profundidade inválida", components: [{ preparationId: deep, quantity: 1, unit: "g" }] })})`,
      "cycle_or_depth",
    );
    const comboProduct = randomUUID(),
      comboVariant = randomUUID();
    sql(`INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status,product_kind) VALUES(${q(comboProduct)},${q(T)},${q(category)},'Combo','draft','combo');
    INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(comboVariant)},${q(T)},${q(comboProduct)},'Única',1000,true);`);
    fails(
      `SELECT public.save_inventory_advanced_sheet(${q(T)},${json({ ...sheetPayload, variantId: comboVariant })})`,
      "combo_sheet",
    );
    const before = sql(
      `SELECT md5(string_agg(current_qty_milli::text||'|'||known_value_cents::text,',' ORDER BY ingredient_id)) FROM public.inventory_store_balances WHERE store_id=${q(S)}`,
    );
    const orderPayload = {
      customerName: "Cliente sintético",
      customerPhone: "11900001111",
      fulfillmentType: "pickup",
      paymentMethod: "card",
      items: [
        {
          productId: product,
          productName: "Taça",
          variantId: variant,
          variantName: "Única",
          quantity: 1,
          unitPriceCents: 2500,
          extrasCents: 0,
          totalCents: 2500,
          modifiers: [],
        },
      ],
    };
    const order = JSON.parse(
      sql(
        `SELECT public.create_public_order(${q(T)},${q(S)},${q(randomUUID())},${q("0".repeat(64))},${json(orderPayload)})`,
      ),
    );
    sql(
      `SELECT public.apply_order_inventory_consumption(${q(T)},${q(S)},${q(order.id)},NULL);`,
    );
    assert.equal(
      sql(
        `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(I[0])}`,
      ),
      "536000",
    );
    const snapshot = sql(
      `SELECT snapshot_json::text FROM public.order_inventory_consumptions WHERE order_id=${q(order.id)}`,
    );
    assert.equal(JSON.parse(snapshot).length, 3);
    assert.equal(
      sql(
        `SELECT total_cost_cents FROM public.order_inventory_consumptions WHERE order_id=${q(order.id)}`,
      ),
      "186",
    );
    save({ ...payload, id, expectedVersion: 1, yieldQuantity: 500 });
    sql(
      `SELECT public.apply_order_inventory_consumption(${q(T)},${q(S)},${q(order.id)},NULL);`,
    );
    assert.equal(
      sql(
        `SELECT snapshot_json::text FROM public.order_inventory_consumptions WHERE order_id=${q(order.id)}`,
      ),
      snapshot,
    );
    sql(
      `SELECT public.reverse_order_inventory_consumption(${q(T)},${q(S)},${q(order.id)},NULL,'cancelamento'); SELECT public.reverse_order_inventory_consumption(${q(T)},${q(S)},${q(order.id)},NULL,'cancelamento');`,
    );
    assert.equal(
      sql(
        `SELECT md5(string_agg(current_qty_milli::text||'|'||known_value_cents::text,',' ORDER BY ingredient_id)) FROM public.inventory_store_balances WHERE store_id=${q(S)}`,
      ),
      before,
    );
    save({ ...payload, id, expectedVersion: 2 });
    assert.equal(
      sql(
        `SELECT count(*) FROM public.inventory_sheet_preparations WHERE recipe_id=${q(sheet)}`,
      ),
      "1",
    );
    fails(
      `UPDATE public.inventory_ingredients SET unit='ml',unit_family='volume' WHERE id=${q(I[0])}`,
      "ingredient_unit_locked",
    );

    // Product and modifier each demand 0.4 milli: aggregate to 0.8, then round once to 1.
    const tiny = save({
      ...payload,
      name: "Precisão entre ramos",
      yieldQuantity: 2500,
      components: [{ ingredientId: I[0], quantity: 1000, unit: "g" }],
    });
    const tinyItems = [{ preparationId: tiny, quantity: 0.001, unit: "g" }];
    const modifierGroup = randomUUID(),
      modifierOption = randomUUID();
    sql(`INSERT INTO public.catalog_modifier_groups(id,tenant_id,name,max_quantity) VALUES(${q(modifierGroup)},${q(T)},'Precisão',1);
      INSERT INTO public.catalog_modifier_options(id,tenant_id,group_id,name) VALUES(${q(modifierOption)},${q(T)},${q(modifierGroup)},'Adicional');
      SELECT public.save_inventory_advanced_sheet(${q(T)},${json({ ...sheetPayload, items: tinyItems })});
      SELECT public.save_inventory_advanced_sheet(${q(T)},${json({ targetType: "modifier_option", modifierOptionId: modifierOption, items: tinyItems })});`);
    const preciseOrder = JSON.parse(
      sql(
        `SELECT public.create_public_order(${q(T)},${q(S)},${q(randomUUID())},${q("0".repeat(64))},${json(orderPayload)})`,
      ),
    );
    sql(`INSERT INTO public.order_item_modifiers(tenant_id,order_item_id,group_id,group_name,option_id,option_name,quantity,unit_price_cents,total_cents)
      SELECT ${q(T)},id,${q(modifierGroup)},'Precisão',${q(modifierOption)},'Adicional',1,0,0 FROM public.order_items WHERE order_id=${q(preciseOrder.id)};
      SELECT public.apply_order_inventory_consumption(${q(T)},${q(S)},${q(preciseOrder.id)},NULL);`);
    assert.equal(
      sql(
        `SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id=${q(S)} AND ingredient_id=${q(I[0])}`,
      ),
      "599999",
    );
    sql(
      `SELECT public.reverse_order_inventory_consumption(${q(T)},${q(S)},${q(preciseOrder.id)},NULL,'Precisão');`,
    );
    sql(
      `UPDATE public.inventory_store_balances SET known_cost_qty_milli=current_qty_milli/2,known_value_cents=known_value_cents/2 WHERE tenant_id=${q(T)} AND store_id=${q(S)};`,
    );
    assert.equal(quote(S, use).coverage, "partial");
    assert.equal(quote(S, use).totalCostCents, null);
    assert.equal(Number(quote(S, use).knownCostCents), 85.5);
    assert.equal(
      sql(
        "SELECT count(*) FROM pg_class WHERE relname IN ('inventory_preparations','inventory_preparation_components','inventory_sheet_preparations') AND relrowsecurity",
      ),
      "3",
    );
    fails(
      `SET ROLE anon; SELECT public.save_inventory_preparation(${q(T)},${json(payload)})`,
      "permission denied",
    );

    const left = save({ ...payload, name: "Concorrente A" }),
      right = save({ ...payload, name: "Concorrente B" });
    const asyncSql = (text) =>
      new Promise((resolve) => {
        const child = spawn("docker", [
          "exec",
          "-i",
          container,
          "psql",
          "-X",
          "-qAt",
          "-v",
          "ON_ERROR_STOP=1",
          "-U",
          "supabase_admin",
          "-d",
          "test",
        ]);
        let out = "",
          err = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (err += d));
        child.on("close", (code) => resolve({ code, out, err }));
        child.stdin.end(text);
      });
    const first = asyncSql(
      `BEGIN; SELECT public.save_inventory_preparation(${q(T)},${json({ ...payload, id: left, expectedVersion: 1, components: [{ preparationId: right, quantity: 1, unit: "g" }] })}); SELECT pg_sleep(0.3); COMMIT;`,
    );
    await new Promise((r) => setTimeout(r, 100));
    const second = asyncSql(
      `SELECT public.save_inventory_preparation(${q(T)},${json({ ...payload, id: right, expectedVersion: 1, components: [{ preparationId: left, quantity: 1, unit: "g" }] })});`,
    );
    const outcomes = await Promise.all([first, second]);
    assert.deepEqual(outcomes.map((o) => o.code).sort(), [0, 3]);
    assert.ok(outcomes.some((o) => o.err.includes("cycle_or_depth")));
    // An advanced write holding the tenant lock commits before the legacy check.
    const concurrentVariant = randomUUID();
    sql(`INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES(${q(concurrentVariant)},${q(T)},${q(product)},'Concorrente',1000,true)`);
    const concurrentAdvanced = { ...sheetPayload, variantId: concurrentVariant };
    const concurrentLegacy = { ...legacyPayload, variantId: concurrentVariant };
    const advancing = asyncSql(`BEGIN; SELECT public.save_inventory_advanced_sheet(${q(T)},${json(concurrentAdvanced)}); SELECT pg_sleep(0.4); COMMIT;`);
    await new Promise(r => setTimeout(r, 100));
    const legacyAttempt = asyncSql(`SELECT public.save_inventory_legacy_sheet(${q(T)},${json(concurrentLegacy)})`);
    const [advancedResult, legacyResult] = await Promise.all([advancing, legacyAttempt]);
    assert.equal(advancedResult.code, 0); assert.notEqual(legacyResult.code, 0);
    assert.ok(legacyResult.err.includes('legacy_sheet_requires_advanced_editor'));
    assert.equal(sql(`SELECT count(*) FROM public.inventory_sheet_preparations l JOIN public.inventory_recipes r ON r.id=l.recipe_id WHERE r.variant_id=${q(concurrentVariant)}`), '1');
    assert.equal(
      sql("SELECT count(*) FROM public.finance_ledger_transactions"),
      "0",
    );
    // Explicit pre-18B baseline excludes the 21B files; use canonical branch files once per order.
    const migrationsDir = 'supabase/migrations';
    const mvp18bFile = '20261212142239_mvp18b_advanced_recipes.sql';
    assert.equal(baselineBefore18B.length, 64, 'MVP-18B baseline must explicitly contain 64 migrations without MVP-21B');
    const source = (f) => fs.readFileSync(migrationsDir + '/' + f, 'utf8');
    assert.equal(applyRepositoryMigrations(container, 'clean', { bootstrapSql }), migrationFiles.length);
    assert.equal(applyRepositoryMigrations(container, 'parallel', { files: baselineBefore18B, bootstrapSql }), 64);
    for (const f of mvp21bFiles) psql(container, 'parallel', source(f));
    psql(container, 'parallel', source(mvp18bFile));

    applyRepositoryMigrations(container, 'reverse_order', { files: baselineBefore18B, bootstrapSql });
    psql(container, 'reverse_order', source(mvp18bFile));
    for (const f of mvp21bFiles) psql(container, 'reverse_order', source(f));
    const shape = `SELECT string_agg(x, E'\n' ORDER BY x) FROM (
      SELECT 'F:'||p.oid::regprocedure::text||':'||md5(pg_get_functiondef(p.oid))||':'||coalesce(p.proacl::text,'') x FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind='f'
      UNION ALL SELECT 'C:'||table_name||':'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'') FROM information_schema.columns WHERE table_schema='public'
      UNION ALL SELECT 'R:'||c.relname||':'||c.relrowsecurity||':'||coalesce(c.relacl::text,'') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')
      UNION ALL SELECT 'T:'||c.relname||':'||t.tgname||':'||pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal
    ) objects`;
    assert.equal(psql(container, 'parallel', shape).trim(), psql(container, 'reverse_order', shape).trim(), 'both migration orders converge: functions, ACL, columns, tables and triggers');
    console.log(
      "MVP18B_RECIPES_PG_PASS: upgrade64, reversal unchanged, yield/proportion, two stores, partial/unknown costs, nested recipes, cycles, version, unit family and ACL",
    );
  } finally {
    stopDisposable(container);
  }
})().catch((e) => {
  console.error(String(e.stderr || e.stack || e));
  process.exitCode = 1;
});

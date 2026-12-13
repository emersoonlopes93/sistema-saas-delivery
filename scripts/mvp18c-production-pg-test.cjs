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
    applyRepositoryMigrations(container, "test", { limit: 64, bootstrapSql });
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
 ${I.map(
   (
     id,
     i,
   ) => `INSERT INTO public.inventory_ingredients(id,tenant_id,name,unit,unit_family,unit_cost_cents) VALUES(${q(id)},${q(T)},'Ingrediente ${i}','g','mass',99999);
 INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,known_cost_qty_milli,known_value_cents) VALUES(${q(T)},${q(S)},${q(id)},${[600000, 400000, 100000][i]},${[600000, 400000, 100000][i]},${[900, 600, 400][i]}),(${q(T)},${q(S2)},${q(id)},${[600000, 400000, 100000][i]},${[600000, 400000, 100000][i]},${[1800, 1200, 800][i]});`,
 ).join("")}`);
    const id = save(payload);
    assert.equal(sql(`SELECT count(*) FROM public.inventory_expand_preparation(${q(T)},${q(S)},${q(id)},1000000)`),'3');

    const output = randomUUID();
    sql(`INSERT INTO public.inventory_ingredients(id,tenant_id,name,unit,unit_family) VALUES(${q(output)},${q(T)},'Preparo pronto','g','mass');
      INSERT INTO public.inventory_preparation_stock_items VALUES(${q(T)},${q(id)},${q(output)});
      INSERT INTO public.inventory_preparation_store_modes VALUES(${q(T)},${q(S)},${q(id)},'physical');`);
    const leaves = (store, force=false) => JSON.parse(sql(`SELECT json_agg(e) FROM public.inventory_expand_preparation(${q(T)},${q(store)},${q(id)},90000,${force}) e`));
    assert.deepEqual(leaves(S), [{ingredient_id:output,quantity_milli:90000}]);
    assert.equal(leaves(S2).length,3,'other store remains virtual');
    assert.equal(leaves(S,true).length,3,'production expands the root');
    fails(`UPDATE public.inventory_preparation_stock_items SET ingredient_id=${q(I[0])} WHERE tenant_id=${q(T)}`,'identity_immutable');
    assert.equal(sql(`SELECT has_function_privilege('authenticated','public.inventory_expand_preparation(uuid,uuid,uuid,numeric,boolean)','EXECUTE')`),'f');
    console.log('MVP18C_RESOLVER_PG_PASS: additive migration, virtual default, physical leaves, store isolation, forced root expansion, immutable identity, ACL');
  } finally {
    stopDisposable(container);
  }
})().catch((e) => {
  console.error(String(e.stderr || e.stack || e));
  process.exitCode = 1;
});

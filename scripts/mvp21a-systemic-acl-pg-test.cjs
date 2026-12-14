'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const {startDisposable, stopDisposable, psql, applyRepositoryMigrations} = require('./lib/disposable-db.cjs');
async function main() {
  const container = `pedehub-systemic-${process.pid}`;
  const dir = path.join(__dirname, '..', 'supabase', 'migrations');
  const files = fs.readdirSync(dir).filter(x => x.endsWith('.sql')).sort();
  const sysIdx = files.indexOf('20261209002151_mvp21a_systemic_acl.sql');
  assert.ok(sysIdx >= 3, '20261209002151_mvp21a_systemic_acl.sql not found');
  const migration = fs.readFileSync(path.join(dir, files[sysIdx]), 'utf8');
  const signatures = [...migration.matchAll(/^REVOKE ALL ON FUNCTION (.+) FROM PUBLIC, anon, authenticated;$/gm)].map(x => x[1]);
  const relations = [...migration.matchAll(/^REVOKE ALL ON TABLE (.+) FROM PUBLIC, anon, authenticated;$/gm)].map(x => x[1]);
  const internal = [...migration.matchAll(/^REVOKE EXECUTE ON FUNCTION (.+) FROM PUBLIC, anon, authenticated;$/gm)].map(x => x[1]).filter(x => x !== 'public.complete_onboarding_unchecked(jsonb)');
  assert.equal(signatures.length, 198);
  assert.equal(relations.length, 159);
  assert.equal(internal.length, 28);
  const sql = (db, text) => psql(container, db, text).trim();
  try {
    await startDisposable(container);
    assert.equal(applyRepositoryMigrations(container, 'clean', {bootstrapSql}), files.length);
    const upgradeBase = sysIdx - 2;
    assert.equal(applyRepositoryMigrations(container, 'upgrade', {limit: upgradeBase, bootstrapSql}), upgradeBase);
    const relationValues = relations.map(x => `('${x.replaceAll("'", "''")}')`).join(',');
    assert.equal(sql('upgrade', `SELECT count(*) FROM (VALUES ${relationValues}) s(t) CROSS JOIN (VALUES ('anon'),('authenticated')) r(role) WHERE has_table_privilege(role,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') OR has_any_column_privilege(role,t,'SELECT,INSERT,UPDATE,REFERENCES')`), '0', 'The clean baseline must have no client relation or column privileges');
    const baselineFunctions = [...signatures,...internal].map(x => `('${x.replaceAll("'", "''")}')`).join(',');
    assert.equal(sql('upgrade', `SELECT count(*) FROM (VALUES ${baselineFunctions}) s(signature) WHERE has_function_privilege('anon',signature,'EXECUTE') OR has_function_privilege('authenticated',signature,'EXECUTE')`), '0', 'The clean baseline must have no client function privileges');
    sql('upgrade', signatures.map(signature => `GRANT EXECUTE ON FUNCTION ${signature} TO anon, authenticated;`).join('\n'));
    sql('upgrade', internal.map(signature => `GRANT EXECUTE ON FUNCTION ${signature} TO anon, authenticated, service_role;`).join('\n'));
    sql('upgrade', relations.map(relation => `GRANT ALL ON TABLE ${relation} TO anon, authenticated;`).join('\n'));
    sql('upgrade', 'GRANT EXECUTE ON FUNCTION public.complete_onboarding(jsonb) TO anon; GRANT EXECUTE ON FUNCTION public.complete_onboarding_unchecked(jsonb) TO anon, authenticated');
    const serviceAcl = `SELECT string_agg(signature||':'||p||':'||has_table_privilege('service_role',signature,p)::text,',' ORDER BY signature,p) FROM (VALUES ${relationValues}) s(signature) CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER'),('MAINTAIN')) v(p)`;
    const beforeService = sql('upgrade', serviceAcl);
    for (const file of files.slice(upgradeBase, sysIdx + 1)) sql('upgrade', fs.readFileSync(path.join(dir, file), 'utf8'));
    assert.equal(sql('upgrade', serviceAcl), beforeService);
    const internalValues = internal.map(x => `('${x.replaceAll("'", "''")}')`).join(',');
    assert.equal(sql('upgrade', `SELECT count(*) FROM (VALUES ${internalValues}) s(signature) WHERE NOT has_function_privilege('service_role',signature,'EXECUTE')`),'0');
    assert.equal(sql('upgrade', "SELECT has_function_privilege('authenticated','public.complete_onboarding(jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.complete_onboarding(jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.complete_onboarding_unchecked(jsonb)','EXECUTE')"), 't');
    const values = signatures.map(x => `('${x.replaceAll("'", "''")}')`).join(',');
    assert.equal(sql('upgrade', `SELECT count(*) FROM (VALUES ${values}) s(signature) WHERE has_function_privilege('anon',signature,'EXECUTE') OR has_function_privilege('authenticated',signature,'EXECUTE') OR NOT has_function_privilege('service_role',signature,'EXECUTE')`), '0');
    const first = signatures[0];
    sql('upgrade', `REVOKE EXECUTE ON FUNCTION ${first} FROM service_role`);
    assert.throws(() => sql('upgrade', migration), /systemic ACL assertion failed/);
    sql('upgrade', `GRANT EXECUTE ON FUNCTION ${first} TO service_role`);
    for (const file of files.slice(sysIdx + 1)) sql('upgrade', fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const dbName of ['clean', 'upgrade']) {
      assert.equal(sql(dbName, `SELECT count(*) FROM (VALUES ${relationValues}) s(t) CROSS JOIN (VALUES ('anon'),('authenticated')) r(role) WHERE has_table_privilege(role,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')`), '0', `${dbName}: client table privileges must remain revoked after later migrations`);
      assert.equal(sql(dbName, `SELECT count(*) FROM (VALUES ${values}) s(signature) WHERE has_function_privilege('anon',signature,'EXECUTE') OR has_function_privilege('authenticated',signature,'EXECUTE') OR NOT has_function_privilege('service_role',signature,'EXECUTE')`), '0', `${dbName}: function ACL must remain intact after later migrations`);
      assert.equal(sql(dbName, `SELECT coalesce(string_agg(c.relname, ','), '') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'inventory\\_%' ESCAPE '\\' AND NOT c.relrowsecurity`), '', `${dbName}: inventory tables must keep RLS enabled`);
      assert.equal(sql(dbName, `SELECT count(*) FROM (VALUES ('public.inventory_ingredient_presentations'),('public.inventory_operation_requests'),('public.inventory_openings'),('public.inventory_count_sessions'),('public.inventory_count_items')) s(t) WHERE has_table_privilege('anon', t, 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', t, 'SELECT,INSERT,UPDATE,DELETE') OR NOT has_table_privilege('service_role', t, 'SELECT,INSERT,UPDATE,DELETE')`), '0', `${dbName}: new MVP-18A tables must stay service_role-only`);
      assert.equal(sql(dbName, `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND (p.proname LIKE 'inventory\\_%' ESCAPE '\\' OR p.proname IN ('create_inventory_ingredient','open_inventory_stock','correct_inventory_valuation','create_inventory_count_session','record_inventory_count_item','refresh_inventory_count_items','close_inventory_count_session','cancel_inventory_count_session','set_inventory_min_qty','upsert_inventory_presentation','record_inventory_movement','apply_order_inventory_consumption','reverse_order_inventory_consumption')) AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))`), '0', `${dbName}: inventory functions must stay off anon/authenticated`);
      assert.equal(sql(dbName, `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('create_inventory_ingredient','open_inventory_stock','correct_inventory_valuation','create_inventory_count_session','record_inventory_count_item','refresh_inventory_count_items','close_inventory_count_session','cancel_inventory_count_session','set_inventory_min_qty','upsert_inventory_presentation','record_inventory_movement','apply_order_inventory_consumption','reverse_order_inventory_consumption','inventory_unit_factor_milli','inventory_unit_family','inventory_valuation_step','inventory_presentation_base_qty') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')`), '0', `${dbName}: public inventory RPCs must be executable by service_role`);
      assert.equal(sql(dbName, "SELECT count(*) FROM (VALUES ('public.set_conversion_rule_stores(uuid,uuid,uuid[])'),('public.set_conversion_rule_store_applicability(uuid,uuid,uuid,boolean)')) s(signature) WHERE has_function_privilege('anon',signature,'EXECUTE') OR has_function_privilege('authenticated',signature,'EXECUTE') OR NOT has_function_privilege('service_role',signature,'EXECUTE')"), '0', `${dbName}: MVP-21B conversion RPCs must stay service_role-only`);
      assert.equal(sql(dbName, "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) a WHERE n.nspname='public' AND p.proname IN ('set_conversion_rule_stores','set_conversion_rule_store_applicability') AND a.grantee=0 AND a.privilege_type='EXECUTE'"), '0', `${dbName}: MVP-21B conversion RPCs must have no PUBLIC ACL`);
    }
    console.log(JSON.stringify({result:'PASS',postgres:'17.11',clean:files.length,upgrade:`${upgradeBase}->${upgradeBase + 1}->${upgradeBase + 2}->${sysIdx + 1}->${files.length}`,signatures:signatures.length,relations:relations.length,failClosed:true}));
  } finally { stopDisposable(container); }
}
main().catch(e => {console.error(e.message); process.exitCode=1;});

'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { startDisposable, stopDisposable, psql, docker, applyRepositoryMigrations } = require('./lib/disposable-db.cjs');
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const migFiles = fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort();
const mvp18bIdx = migFiles.indexOf('20261212142239_mvp18b_advanced_recipes.sql');
const mvp18cIdx = migFiles.indexOf('20261213055928_mvp18c_production_and_prepared_stock.sql');
assert.ok(mvp18bIdx > 0 && mvp18cIdx > mvp18bIdx, 'MVP-18B/18C migrations must exist');
const name = 'pedehub-mvp18c-compat-' + process.pid;
const migration = fs.readFileSync('supabase/migrations/20261213055928_mvp18c_production_and_prepared_stock.sql', 'utf8');
const preparation = fs.readFileSync('supabase/migrations/20261212142239_mvp18b_advanced_recipes.sql', 'utf8');
const fixtures = ['20261211090100_mvp21b_storefront_minimum_order.sql','20261211090200_mvp21b_atomic_conversion_rule_stores.sql'].map(f => fs.readFileSync('scripts/fixtures/mvp18b/' + f, 'utf8'));
const state = `SELECT string_agg(x,E'\n' ORDER BY x) FROM (
 SELECT 'F:'||p.oid::regprocedure::text||':'||md5(pg_get_functiondef(p.oid))||':'||coalesce(p.proacl::text,'') x FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind='f'
 UNION ALL SELECT 'C:'||table_name||':'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'') FROM information_schema.columns WHERE table_schema='public'
 UNION ALL SELECT 'R:'||c.relname||':'||c.relrowsecurity||':'||coalesce(c.relacl::text,'') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')
 UNION ALL SELECT 'T:'||c.relname||':'||t.tgname||':'||pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal
) objects`;
(async () => { try {
  await startDisposable(name);
  applyRepositoryMigrations(name, 'upgrade', { limit: mvp18bIdx, bootstrapSql });
  psql(name, 'upgrade', preparation);
  psql(name, 'upgrade', 'ALTER FUNCTION public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid) OWNER TO postgres;');
  const owners = psql(name,'upgrade',"SELECT proname||':'||pg_get_userbyid(proowner) FROM pg_proc WHERE oid IN ('public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid)'::regprocedure,'public.quote_inventory_components(uuid,uuid,jsonb)'::regprocedure) ORDER BY proname");
  // Logical backup and restoration preserve owners/ACL; roles come from the same image.
  const dump = docker(['exec', name, 'pg_dump', '-U', 'supabase_admin', '-d', 'upgrade']);
  docker(['exec',name,'createdb','-U','supabase_admin','restored']);
  psql(name,'restored',dump);
  assert.equal(psql(name,'restored',state),psql(name,'upgrade',state));
  for (const sql of fixtures) psql(name,'restored',sql);
  psql(name,'restored',migration);
  psql(name,'upgrade',migration);
  for (const sql of fixtures) psql(name,'upgrade',sql);
  assert.equal(psql(name,'restored',state),psql(name,'upgrade',state),'both orders of parallel migrations converge');
  assert.equal(psql(name,'upgrade',"SELECT proname||':'||pg_get_userbyid(proowner) FROM pg_proc WHERE oid IN ('public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid)'::regprocedure,'public.quote_inventory_components(uuid,uuid,jsonb)'::regprocedure) ORDER BY proname"), owners);
  applyRepositoryMigrations(name,'clean',{limit: mvp18cIdx + 1, bootstrapSql});
  psql(name,'clean','ALTER FUNCTION public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid) OWNER TO postgres;');
  for (const sql of fixtures) psql(name,'clean',sql);
  assert.equal(psql(name,'clean',state),psql(name,'upgrade',state),'clean install matches upgrade');
  console.log('MVP18C_COMPAT_PG_PASS: clean install, upgrade65, mixed owners preserved, logical dump restored with ACL, parallel fixture orders converge');
} finally { stopDisposable(name); } })().catch(e => { console.error(String(e.stderr || e.stack || e)); process.exitCode=1; });

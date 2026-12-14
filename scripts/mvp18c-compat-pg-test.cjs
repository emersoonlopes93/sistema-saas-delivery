'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { startDisposable, stopDisposable, psql, docker, applyRepositoryMigrations } = require('./lib/disposable-db.cjs');
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const migFiles = fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort();
const mvp18bFile = '20261212142239_mvp18b_advanced_recipes.sql';
const mvp18cFile = '20261213055928_mvp18c_production_and_prepared_stock.sql';
assert.ok(migFiles.includes(mvp18bFile) && migFiles.includes(mvp18cFile), 'MVP-18B/18C migrations must exist');
const before18B = migFiles.filter((file) => file < mvp18bFile);
const through18C = migFiles.filter((file) => file <= mvp18cFile);
assert.equal(before18B.length, 66, 'MVP-18C compatibility baseline must contain MVP-21B once');
assert.equal(through18C.length, 68, 'MVP-18C chronological install must contain exactly 68 migrations');
const name = 'pedehub-mvp18c-compat-' + process.pid;
const migration = fs.readFileSync('supabase/migrations/20261213055928_mvp18c_production_and_prepared_stock.sql', 'utf8');
const preparation = fs.readFileSync('supabase/migrations/20261212142239_mvp18b_advanced_recipes.sql', 'utf8');
const state = `SELECT string_agg(x,E'\n' ORDER BY x) FROM (
 SELECT 'F:'||p.oid::regprocedure::text||':'||md5(pg_get_functiondef(p.oid))||':'||coalesce(p.proacl::text,'') x FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind='f'
 UNION ALL SELECT 'C:'||table_name||':'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'') FROM information_schema.columns WHERE table_schema='public'
 UNION ALL SELECT 'R:'||c.relname||':'||c.relrowsecurity||':'||coalesce(c.relacl::text,'') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')
 UNION ALL SELECT 'T:'||c.relname||':'||t.tgname||':'||pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal
) objects`;
(async () => { try {
  await startDisposable(name);
  applyRepositoryMigrations(name, 'upgrade', { files: before18B, bootstrapSql });
  psql(name, 'upgrade', preparation);
  psql(name, 'upgrade', 'ALTER FUNCTION public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid) OWNER TO postgres;');
  const owners = psql(name,'upgrade',"SELECT proname||':'||pg_get_userbyid(proowner) FROM pg_proc WHERE oid IN ('public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid)'::regprocedure,'public.quote_inventory_components(uuid,uuid,jsonb)'::regprocedure) ORDER BY proname");
  // Logical backup and restoration preserve owners/ACL; roles come from the same image.
  const dump = docker(['exec', name, 'pg_dump', '-U', 'supabase_admin', '-d', 'upgrade']);
  docker(['exec',name,'createdb','-U','supabase_admin','restored']);
  psql(name,'restored',dump);
  assert.equal(psql(name,'restored',state),psql(name,'upgrade',state));
  psql(name,'restored',migration);
  psql(name,'upgrade',migration);
  assert.equal(psql(name,'restored',state),psql(name,'upgrade',state),'dump restore preserves ACL and owners');
  assert.equal(psql(name,'upgrade',"SELECT proname||':'||pg_get_userbyid(proowner) FROM pg_proc WHERE oid IN ('public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid)'::regprocedure,'public.quote_inventory_components(uuid,uuid,jsonb)'::regprocedure) ORDER BY proname"), owners);
  applyRepositoryMigrations(name,'clean',{files: through18C, bootstrapSql});
  psql(name,'clean','ALTER FUNCTION public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid) OWNER TO postgres;');
  assert.equal(psql(name,'clean',state),psql(name,'upgrade',state),'clean install matches upgrade');
  console.log('MVP18C_COMPAT_PG_PASS: clean install, upgrade66, mixed owners preserved, logical dump restored with ACL, canonical 21B files are applied once');
} finally { stopDisposable(name); } })().catch(e => { console.error(String(e.stderr || e.stack || e)); process.exitCode=1; });

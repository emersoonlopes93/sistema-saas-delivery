const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const container = 'saas-mvp12-operating-hours-test';
const image = 'supabase/postgres:17.11.0.011';
const databases = [
  { name: 'mvp12_main', label: 'MAIN_28', include99Food: false },
  { name: 'mvp12_99food', label: 'NINE9FOOD_33', include99Food: true },
];
const migrationName = '20261117213853_store_operating_hours_and_status.sql';
const nine9FoodRef = 'origin/feat/mvp10-99food-selfservice-ux';
const nine9FoodMigrations = [
  '20261115180000_mvp10_2_external_order_reconciliation.sql',
  '20261116000000_mvp10_3_operational_notifications_engine.sql',
  '20261116030040_mvp10_4_official_financial_reconciliation.sql',
  '20261116075914_mvp10_4_distributed_statement_sessions_and_incremental_dedup.sql',
  '20261117055214_mvp10_4_canonical_statement_financials.sql',
];

function run(args, options = {}) {
  return execFileSync('docker', args, { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options });
}
function sql(database, statement) {
  return run(['exec', '-i', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database], { input: statement });
}
function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function applyBaseline(database, include99Food) {
  const authSchema = run(['exec', container, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']);
  sql(database, authSchema);
  sql(database, 'CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA IF NOT EXISTS extensions;');
  const migrationDirectory = path.join(root, 'supabase/migrations');
  const mainMigrations = fs.readdirSync(migrationDirectory)
    .filter((item) => item.endsWith('.sql') && item !== migrationName)
    .sort();
  if (mainMigrations.length !== 28) throw new Error(`Expected 28 main migrations, found ${mainMigrations.length}`);
  for (const name of mainMigrations) sql(database, fs.readFileSync(path.join(migrationDirectory, name), 'utf8'));
  if (include99Food) {
    for (const name of nine9FoodMigrations) {
      const remotePath = `supabase/migrations/${name}`;
      const contents = execFileSync('git', ['show', `${nine9FoodRef}:${remotePath}`], { cwd: root, encoding: 'utf8' });
      sql(database, contents);
    }
  }
}

function seedAndAssertCompatibility(database, include99Food) {
  sql(database, `
    INSERT INTO public.tenants(id, name, slug) VALUES ('12000000-0000-4000-8000-000000000101', 'Legacy Tenant', 'legacy-tenant');
    INSERT INTO public.stores(id, tenant_id, name, slug, settings) VALUES ('12000000-0000-4000-8000-000000000111', '12000000-0000-4000-8000-000000000101', 'Legacy Store', 'legacy-store', '{"timezone":"America/Sao_Paulo"}');
    INSERT INTO public.customers(id, tenant_id, name, phone) VALUES ('12000000-0000-4000-8000-000000000121', '12000000-0000-4000-8000-000000000101', 'Legacy Customer', '11988888888');
    INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
    VALUES ('12000000-0000-4000-8000-000000000101', '12000000-0000-4000-8000-000000000111', '12000000-0000-4000-8000-000000000121', 9001, gen_random_uuid(), repeat('c', 64), 'storefront', 'pickup', 'Legacy Customer', '11988888888', 1500, 1500, 'cash');
  `);
  sql(database, fs.readFileSync(path.join(root, 'supabase/migrations', migrationName), 'utf8'));
  sql(database, `
    DO $$ BEGIN
      IF (SELECT count(*) FROM public.orders WHERE store_id='12000000-0000-4000-8000-000000000111') <> 1 THEN RAISE EXCEPTION 'preexisting order changed'; END IF;
      IF (SELECT schedule_enforced FROM public.store_operating_status WHERE store_id='12000000-0000-4000-8000-000000000111') IS DISTINCT FROM false THEN RAISE EXCEPTION 'legacy default not preserved'; END IF;
    END $$;
    INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
    VALUES ('12000000-0000-4000-8000-000000000101', '12000000-0000-4000-8000-000000000111', '12000000-0000-4000-8000-000000000121', 9002, gen_random_uuid(), repeat('d', 64), 'storefront', 'pickup', 'Legacy Customer', '11988888888', 1600, 1600, 'cash');
  `);
  if (include99Food) {
    sql(database, `
      INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
      VALUES ('12000000-0000-4000-8000-000000000101', '12000000-0000-4000-8000-000000000111', '12000000-0000-4000-8000-000000000121', 9003, gen_random_uuid(), repeat('e', 64), '99food', 'delivery', 'Legacy Customer', '11988888888', 1700, 1700, 'cash');
    `);
  }
}

async function assertConcurrency(database) {
  const store = '12000000-0000-4000-8000-000000000011';
  const tenant = '12000000-0000-4000-8000-000000000001';
  const versionOutput = sql(database, `SELECT version FROM public.store_operating_status WHERE store_id='${store}'`);
  const version = Number(versionOutput.match(/\b\d+\b/)?.[0]);
  if (!Number.isInteger(version)) throw new Error(`Could not parse operating version: ${versionOutput}`);
  const first = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
  const locked = new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Concurrent writer did not acquire the lock')), 5000);
    first.stdout.on('data', (chunk) => {
      output += chunk.toString();
      if (output.includes('MVP12_LOCK_ACQUIRED')) { clearTimeout(timer); resolve(); }
    });
  });
  first.stdin.end(`BEGIN; SELECT pg_advisory_xact_lock(1297303636, hashtext('${store}')); SELECT 'MVP12_LOCK_ACQUIRED'; SELECT pg_sleep(2); UPDATE public.store_operating_status SET version=version+1 WHERE store_id='${store}'; COMMIT;`);
  await locked;
  let staleRejected = false;
  let staleError = '';
  try {
    sql(database, `SELECT public.replace_store_operating_schedule('${tenant}','${store}',NULL,${version},'{"timezone":"America/Sao_Paulo","scheduleEnforced":false,"deliveryOutsideHoursPolicy":"reject","pickupOutsideHoursPolicy":"reject","weekly":[],"exceptions":[]}'::jsonb);`);
  } catch (error) {
    staleError = String(error.stderr || error.message);
    staleRejected = staleError.includes('operating_schedule_stale');
  }
  await new Promise((resolve, reject) => first.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`Concurrent writer failed (${code})`))));
  if (!staleRejected) throw new Error(`Stale concurrent schedule update was not rejected: ${staleError || 'RPC succeeded'}`);
}

(async () => {
  let created = false;
  try {
    if (run(['ps', '-aq', '--filter', `name=^/${container}$`]).trim()) throw new Error(`Container ${container} already exists`);
    run(['run', '-d', '--name', container, '--memory', '1g', '--tmpfs', '/var/lib/postgresql/data:rw,size=768m', '-e', 'POSTGRES_PASSWORD=mvp12-disposable-only', image]);
    created = true;
    let consecutiveReady = 0;
    for (let attempt = 0; attempt < 90; attempt += 1) {
      try {
        consecutiveReady = run(['exec', container, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']).includes('accepting connections')
          ? consecutiveReady + 1 : 0;
        if (consecutiveReady >= 3) break;
      } catch { consecutiveReady = 0; }
      if (attempt === 89) throw new Error('Disposable PostgreSQL did not become ready');
      await wait(500);
    }
    for (const database of databases) {
      run(['exec', container, 'createdb', '-U', 'supabase_admin', database.name]);
      applyBaseline(database.name, database.include99Food);
      seedAndAssertCompatibility(database.name, database.include99Food);
      const result = sql(database.name, fs.readFileSync(path.join(__dirname, 'operating-hours.sql'), 'utf8'));
      if (!result.includes('MVP12_OPERATING_HOURS_SQL_PASS')) throw new Error(`${database.label} SQL scenario marker missing`);
      await assertConcurrency(database.name);
      console.log(`MVP12_${database.label}_MIGRATION_COMPATIBILITY_PASS`);
    }
    console.log('MVP12_OPERATING_HOURS_ISOLATED_EXIT_CODE=0');
  } finally {
    if (created) {
      const resolved = run(['inspect', '--format', '{{.Name}}', container]).trim();
      if (resolved !== `/${container}`) throw new Error('Disposable container target verification failed');
      run(['rm', '-f', container]);
    }
  }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });

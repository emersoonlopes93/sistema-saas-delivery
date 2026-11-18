const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const container = 'saas-mvp12-operating-hours-test';
const image = 'supabase/postgres:17.11.0.011';
const databases = [
  { name: 'mvp12_main', label: 'MAIN_33', include99Food: true },
];
const migrationName = '20261117213853_store_operating_hours_and_status.sql';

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
  if (mainMigrations.length !== 33) throw new Error(`Expected 33 main migrations, found ${mainMigrations.length}`);
  for (const name of mainMigrations) sql(database, fs.readFileSync(path.join(migrationDirectory, name), 'utf8'));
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

async function assertOrderCloseConcurrency(database) {
  const store = '12000000-0000-4000-8000-000000000011';
  const tenant = '12000000-0000-4000-8000-000000000001';
  const customer = '12000000-0000-4000-8000-000000000021';

  // Ensure store is open (manual_override='none', schedule_enforced=false, is_paused=false)
  const versionOutput = sql(database, `SELECT version FROM public.store_operating_status WHERE store_id='${store}'`);
  const version1 = Number(versionOutput.match(/\b\d+\b/)?.[0]);
  sql(database, `SELECT public.set_store_operating_status('${tenant}','${store}',NULL,${version1},'none',NULL,NULL,false,NULL,NULL);`);
  const version2 = version1 + 1;

  // Direction A: Order starts BEFORE manual close and holds transaction while close waits on advisory lock.
  const orderTx = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
  const orderStarted = new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('Order tx did not start in time')), 5000);
    orderTx.stdout.on('data', (chunk) => {
      out += chunk.toString();
      if (out.includes('ORDER_FIRST_INSERTED')) { clearTimeout(timer); resolve(); }
    });
  });
  const idemA = '12000000-0000-4000-8000-000000000901';
  orderTx.stdin.end(`
    BEGIN;
    INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
      source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
    VALUES ('${tenant}', '${store}', '${customer}', 91, '${idemA}', repeat('x', 64),
      'storefront', 'pickup', 'Cliente Concorrência A', '11999999999', 1000, 1000, 'card');
    SELECT 'ORDER_FIRST_INSERTED';
    SELECT pg_sleep(1.5);
    COMMIT;
  `);
  await orderStarted;

  // Close starts concurrently while orderTx holds the store advisory lock; it must wait and then close cleanly.
  sql(database, `SELECT public.set_store_operating_status('${tenant}','${store}',NULL,${version2},'closed','fechamento concorrente',NULL,false,NULL,NULL);`);
  await new Promise((resolve, reject) => orderTx.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`Order-first tx failed (${code})`))));

  // Re-open for Direction B
  const version3 = version2 + 1;
  sql(database, `SELECT public.set_store_operating_status('${tenant}','${store}',NULL,${version3},'none',NULL,NULL,false,NULL,NULL);`);
  const version4 = version3 + 1;

  // Direction B: Manual close starts BEFORE order and holds advisory lock; concurrent order must wait and be rejected.
  const closeTx = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
  const closeStarted = new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('Close tx did not start in time')), 5000);
    closeTx.stdout.on('data', (chunk) => {
      out += chunk.toString();
      if (out.includes('CLOSE_FIRST_LOCKED')) { clearTimeout(timer); resolve(); }
    });
  });
  closeTx.stdin.end(`
    BEGIN;
    SELECT public.set_store_operating_status('${tenant}','${store}',NULL,${version4},'closed','fechamento prioritário',NULL,false,NULL,NULL);
    SELECT 'CLOSE_FIRST_LOCKED';
    SELECT pg_sleep(1.5);
    COMMIT;
  `);
  await closeStarted;

  let orderRejected = false;
  let orderErr = '';
  try {
    sql(database, `
      INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
        source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
      VALUES ('${tenant}', '${store}', '${customer}', 92, '12000000-0000-4000-8000-000000000902', repeat('y', 64),
        'storefront', 'pickup', 'Cliente Concorrência B', '11999999999', 1000, 1000, 'card');
    `);
  } catch (err) {
    orderErr = String(err.stderr || err.message);
    orderRejected = orderErr.includes('store_not_accepting_orders:manual_closed');
  }
  await new Promise((resolve, reject) => closeTx.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`Close-first tx failed (${code})`))));
  if (!orderRejected) throw new Error(`Concurrent order after close was not rejected deterministically: ${orderErr}`);

  // Idempotency / retry check: duplicate idempotency_key on orders never creates a second row
  const countBefore = Number(sql(database, `SELECT count(*) FROM public.orders WHERE store_id='${store}' AND idempotency_key='${idemA}'`).match(/\b\d+\b/)?.[0]);
  if (countBefore !== 1) throw new Error(`Expected 1 order for idemA, got ${countBefore}`);
  let dupRejected = false;
  try {
    sql(database, `
      INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
        source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
      VALUES ('${tenant}', '${store}', '${customer}', 93, '${idemA}', repeat('x', 64),
        'storefront', 'pickup', 'Cliente Concorrência A', '11999999999', 1000, 1000, 'card');
    `);
  } catch {
    dupRejected = true;
  }
  const countAfter = Number(sql(database, `SELECT count(*) FROM public.orders WHERE store_id='${store}' AND idempotency_key='${idemA}'`).match(/\b\d+\b/)?.[0]);
  if (!dupRejected || countAfter !== 1) throw new Error(`Idempotency duplicate check failed: dupRejected=${dupRejected}, countAfter=${countAfter}`);
}

async function assertCreatePublicOrderSnapshotConcurrency(database) {
  const store = '12000000-0000-4000-8000-000000000011';
  const tenant = '12000000-0000-4000-8000-000000000001';
  const catId = '12000000-0000-4000-8000-000000000201';
  const prodId = '12000000-0000-4000-8000-000000000202';
  const varId = '12000000-0000-4000-8000-000000000203';

  // Seed minimal store_order_settings for create_public_order
  sql(database, `
    INSERT INTO public.store_order_settings(tenant_id, store_id, delivery_enabled, pickup_enabled, cash_enabled, card_enabled, pix_enabled)
    VALUES ('${tenant}', '${store}', true, true, true, true, true)
    ON CONFLICT DO NOTHING;
  `);

  const payload = JSON.stringify({
    fulfillmentType: 'pickup',
    paymentMethod: 'card',
    customerName: 'Cliente RPC Concorrência',
    customerPhone: '11999990000',
    items: [{
      productId: prodId,
      variantId: varId,
      productName: 'Produto Concorrência',
      variantName: 'Padrão',
      quantity: 1,
      unitPriceCents: 1500,
      extrasCents: 0,
      totalCents: 1500,
      modifiers: [],
    }],
  });

  // 1) READ COMMITTED: create_public_order waits on pg_advisory_xact_lock while manual close commits;
  // evaluate_store_operating_state (STABLE) MUST observe the newly committed manual_closed under READ COMMITTED.
  const versionOutput = sql(database, `SELECT version FROM public.store_operating_status WHERE store_id='${store}'`);
  const versionOpen = Number(versionOutput.match(/\b\d+\b/)?.[0]);
  sql(database, `SELECT public.set_store_operating_status('${tenant}','${store}',NULL,${versionOpen},'none',NULL,NULL,false,NULL,NULL);`);
  const versionClose = versionOpen + 1;

  const closeTx = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
  const closeLocked = new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('RPC Close tx did not acquire lock')), 5000);
    closeTx.stdout.on('data', (chunk) => {
      out += chunk.toString();
      if (out.includes('RPC_CLOSE_LOCKED')) { clearTimeout(timer); resolve(); }
    });
  });
  closeTx.stdin.end(`
    BEGIN;
    SELECT public.set_store_operating_status('${tenant}','${store}',NULL,${versionClose},'closed','fechamento rpc',NULL,false,NULL,NULL);
    SELECT 'RPC_CLOSE_LOCKED';
    SELECT pg_sleep(1.5);
    COMMIT;
  `);
  await closeLocked;

  let rcRejected = false;
  let rcErr = '';
  try {
    sql(database, `
      BEGIN;
      SELECT count(*) FROM public.store_operating_status WHERE store_id='${store}';
      SELECT public.create_public_order('${tenant}', '${store}', '12000000-0000-4000-8000-000000000911', repeat('a', 64), '${payload}'::jsonb);
      COMMIT;
    `);
  } catch (err) {
    rcErr = String(err.stderr || err.message);
    rcRejected = rcErr.includes('store_not_accepting_orders:manual_closed');
  }
  await new Promise((resolve, reject) => closeTx.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`RPC Close tx failed (${code})`))));
  if (!rcRejected) throw new Error(`create_public_order under READ COMMITTED did not observe post-lock close: ${rcErr}`);

  // 2) REPEATABLE READ probe: verify behavior when transaction snapshot is pinned BEFORE close commits
  const versionReopen = versionClose + 1;
  sql(database, `SELECT public.set_store_operating_status('${tenant}','${store}',NULL,${versionReopen},'none',NULL,NULL,false,NULL,NULL);`);
  const versionClose2 = versionReopen + 1;

  const closeTx2 = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
  const closeLocked2 = new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('RPC Close2 tx did not acquire lock')), 5000);
    closeTx2.stdout.on('data', (chunk) => {
      out += chunk.toString();
      if (out.includes('RPC_CLOSE2_LOCKED')) { clearTimeout(timer); resolve(); }
    });
  });
  closeTx2.stdin.end(`
    BEGIN;
    SELECT public.set_store_operating_status('${tenant}','${store}',NULL,${versionClose2},'closed','fechamento repeatable',NULL,false,NULL,NULL);
    SELECT 'RPC_CLOSE2_LOCKED';
    SELECT pg_sleep(1.5);
    COMMIT;
  `);
  await closeLocked2;

  let rrOutcome = 'allowed';
  let rrDetail = '';
  try {
    sql(database, `
      BEGIN ISOLATION LEVEL REPEATABLE READ;
      SELECT count(*) FROM public.store_operating_status WHERE store_id='${store}';
      SELECT public.create_public_order('${tenant}', '${store}', '12000000-0000-4000-8000-000000000912', repeat('b', 64), '${payload}'::jsonb);
      COMMIT;
    `);
  } catch (err) {
    rrDetail = String(err.stderr || err.message).replace(/\s+/g, ' ').slice(0, 180);
    rrOutcome = rrDetail.includes('operating_state_requires_read_committed')
      ? 'rejected_fail_closed_isolation'
      : 'rejected_other';
  }
  await new Promise((resolve, reject) => closeTx2.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`RPC Close2 tx failed (${code})`))));
  if (rrOutcome !== 'rejected_fail_closed_isolation') {
    throw new Error(`Expected REPEATABLE READ fail-closed rejection, got ${rrOutcome}: ${rrDetail}`);
  }
  const persistedOrders = Number(sql(database, `SELECT count(*) FROM public.orders WHERE store_id='${store}' AND idempotency_key='12000000-0000-4000-8000-000000000912'`).match(/\b\d+\b/)?.[0]);
  const persistedCustomers = Number(sql(database, `SELECT count(*) FROM public.customers WHERE tenant_id='${tenant}' AND phone='11999990000'`).match(/\b\d+\b/)?.[0]);
  if (persistedOrders !== 0 || persistedCustomers !== 0) {
    throw new Error(`REPEATABLE READ rollback incomplete: orders=${persistedOrders}, customers=${persistedCustomers}`);
  }
  console.log(`MVP12_${database}_CREATE_PUBLIC_ORDER_RC_REJECTED=true REPEATABLE_READ_OUTCOME=${rrOutcome} PERSISTED_AFTER_ROLLBACK=0`);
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
      await assertOrderCloseConcurrency(database.name);
      await assertCreatePublicOrderSnapshotConcurrency(database.name);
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

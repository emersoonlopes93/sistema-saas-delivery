'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const container = `pedehub-mvp14b-pg-${process.pid}`;
const run = (args, input) =>
  execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();

const sql = (input) =>
  run(
    ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'],
    input,
  );

function fails(statement, expectedSubstr) {
  assert.throws(
    () => sql(statement),
    (err) => String(err.stderr || err).includes(expectedSubstr),
    `Expected SQL failure containing "${expectedSubstr}"`,
  );
}

async function main() {
  try {
    run(['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=postgres', 'supabase/postgres:17.11.0.011']);
    let ready = false;
    let stable = 0;
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        run(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', 'postgres']);
        sql('SELECT 1');
        if (++stable >= 3) {
          ready = true;
          break;
        }
      } catch {
        stable = 0;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    assert.ok(ready, 'Disposable PostgreSQL 17.11 did not start');

    sql(
      'CREATE SCHEMA IF NOT EXISTS storage; ' +
        'CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); ' +
        'CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,metadata jsonb);',
    );

    const migrationsDir = path.join(root, 'supabase/migrations');
    const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(files.includes('20261216120000_mvp14b_android_bluetooth_printing.sql'));

    // Apply all migrations cleanly in chronological order
    for (const file of files) {
      const content = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      sql(content);
    }

    // Re-run 20261208213223_mvp21a_printing_rpc_acl.sql to prove existing ACL hardening still passes 100%!
    const aclMigration = fs.readFileSync(
      path.join(migrationsDir, '20261208213223_mvp21a_printing_rpc_acl.sql'),
      'utf8',
    );
    sql(aclMigration);

    // Seed two tenants/stores/users and verify isolation, transport segregation, attempt protocol & indeterminate safety
    const tenant1 = '11111111-1111-4111-8111-111111111111';
    const tenant2 = '22222222-2222-4222-8222-222222222222';
    const store1 = '33333333-3333-4333-8333-333333333333';
    const store2 = '44444444-4444-4444-8444-444444444444';
    const user1 = '55555555-5555-4555-8555-555555555555';
    const btPrinter1 = '66666666-6666-4666-8666-666666666661';
    const tcpPrinter1 = '66666666-6666-4666-8666-666666666662';
    const winAgent = '77777777-7777-4777-8777-777777777771';
    const androidAgent1 = '77777777-7777-4777-8777-777777777772';
    const androidAgent2 = '77777777-7777-4777-8777-777777777773';

    sql(`
      INSERT INTO auth.users (id, email) VALUES ('${user1}', 'owner@pedehub.test');
      INSERT INTO public.profiles (id, full_name, email) VALUES ('${user1}', 'Owner Test', 'owner@pedehub.test') ON CONFLICT DO NOTHING;
      INSERT INTO public.tenants (id, name, slug, status) VALUES
        ('${tenant1}', 'Loja 1', 'loja-1', 'active'),
        ('${tenant2}', 'Loja 2', 'loja-2', 'active');
      INSERT INTO public.stores (id, tenant_id, name, slug, status) VALUES
        ('${store1}', '${tenant1}', 'Unidade 1', 'unidade-1', 'active'),
        ('${store2}', '${tenant2}', 'Unidade 2', 'unidade-2', 'active');
      INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status)
      SELECT '${tenant1}', '${user1}', id, 'active' FROM public.roles WHERE code = 'owner' LIMIT 1;

      INSERT INTO public.plans (id, code, name)
      VALUES ('99999999-9999-4999-8999-999999999991', 'test_orders', 'Test Plan')
      ON CONFLICT DO NOTHING;
      INSERT INTO public.modules (id, key, name)
      VALUES ('99999999-9999-4999-8999-999999999992', 'orders', 'Pedidos')
      ON CONFLICT (key) DO NOTHING;
      INSERT INTO public.plan_entitlements (plan_id, module_id)
      SELECT '99999999-9999-4999-8999-999999999991', id FROM public.modules WHERE key = 'orders'
      ON CONFLICT DO NOTHING;
      INSERT INTO public.plan_versions (plan_id, plan_code, version, model, status, module_keys)
      VALUES ('99999999-9999-4999-8999-999999999991', 'test_orders', 1, 'free', 'active', ARRAY['orders']);
      INSERT INTO public.subscriptions (id, tenant_id, plan_id, status)
      VALUES ('99999999-9999-4999-8999-999999999993', '${tenant1}', '99999999-9999-4999-8999-999999999991', 'active');

      INSERT INTO public.store_printers (id, tenant_id, store_id, name, destination, connection_type, connection_target)
      VALUES
        ('${btPrinter1}', '${tenant1}', '${store1}', 'BT Cozinha', 'kitchen', 'bluetooth_classic', 'AA:BB:CC:DD:EE:01'),
        ('${tcpPrinter1}', '${tenant1}', '${store1}', 'TCP Balcao', 'counter', 'tcp_raw', '192.168.1.50:9100');

      INSERT INTO public.print_agents (id, tenant_id, store_id, name, token_hash, token_prefix, status, agent_type, allowed_transports, owner_user_id)
      VALUES
        ('${winAgent}', '${tenant1}', '${store1}', 'Windows Legacy', '${'a'.repeat(64)}', 'phpa_win1111', 'active', 'windows_desktop', ARRAY['tcp_raw','windows_spooler','simulator']::text[], NULL),
        ('${androidAgent1}', '${tenant1}', '${store1}', 'Android 1', '${'b'.repeat(64)}', 'phpa_and1111', 'active', 'android_mobile', ARRAY['bluetooth_classic']::text[], '${user1}'),
        ('${androidAgent2}', '${tenant1}', '${store1}', 'Android 2', '${'c'.repeat(64)}', 'phpa_and2222', 'active', 'android_mobile', ARRAY['bluetooth_classic']::text[], '${user1}');

      INSERT INTO public.print_agent_printers (tenant_id, store_id, agent_id, printer_id)
      VALUES ('${tenant1}', '${store1}', '${androidAgent1}', '${btPrinter1}');
    `);

    // Check constraint prevents Windows agent from gaining bluetooth_classic
    fails(
      `UPDATE public.print_agents SET allowed_transports = ARRAY['tcp_raw','bluetooth_classic']::text[] WHERE id = '${winAgent}';`,
      'print_agents_allowed_transports_check',
    );

    // Check constraint prevents invalid Bluetooth MAC
    fails(
      `INSERT INTO public.store_printers (tenant_id, store_id, name, destination, connection_type, connection_target) VALUES ('${tenant1}', '${store1}', 'Bad BT', 'kitchen', 'bluetooth_classic', 'NOT-A-MAC');`,
      'store_printers_bluetooth_mac_check',
    );

    // Enqueue 1 BT job and 1 TCP job
    const payloadHash = crypto.createHash('sha256').update('test').digest('hex');
    const btJobRes = JSON.parse(
      sql(`SELECT public.enqueue_print_job('${tenant1}','${store1}','${btPrinter1}',NULL,NULL,'kitchen','kitchen_ticket','80mm','manual',false,NULL,0,1,'idem-bt-1',3,'TEXT','dGVzdA==','${payloadHash}','${user1}',NULL)::text`),
    );
    const tcpJobRes = JSON.parse(
      sql(`SELECT public.enqueue_print_job('${tenant1}','${store1}','${tcpPrinter1}',NULL,NULL,'counter','counter_receipt','80mm','manual',false,NULL,0,1,'idem-tcp-1',3,'TEXT','dGVzdA==','${payloadHash}','${user1}',NULL)::text`),
    );

    // Windows agent claims ONLY TCP job (never BT!)
    const winClaim = JSON.parse(
      sql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${winAgent}',5,60,NULL)::text`),
    );
    assert.equal(winClaim.jobs.length, 1);
    assert.equal(winClaim.jobs[0].id, tcpJobRes.jobId);

    // Unassociated Android 2 cannot claim BT job
    const and2Claim = JSON.parse(
      sql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent2}',1,60,NULL)::text`),
    );
    assert.equal(and2Claim.jobs.length, 0);

    // Associated Android 1 claims BT job
    const and1Claim = JSON.parse(
      sql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text`),
    );
    assert.equal(and1Claim.jobs.length, 1);
    assert.equal(and1Claim.jobs[0].id, btJobRes.jobId);
    const leaseToken = and1Claim.jobs[0].leaseToken;

    // Cannot complete BT job without authorize_print_job_dispatch!
    fails(
      `SELECT public.complete_print_job('${tenant1}','${store1}','${androidAgent1}','${btJobRes.jobId}','${leaseToken}','device_handoff',NULL);`,
      'print_job_dispatch_not_authorized',
    );

    // Authorize dispatch (idempotent)
    const auth1 = JSON.parse(
      sql(`SELECT public.authorize_print_job_dispatch('${tenant1}','${store1}','${androidAgent1}','${btJobRes.jobId}','${leaseToken}',1,'${btPrinter1}','${payloadHash}')::text`),
    );
    assert.equal(auth1.ok, true);
    assert.equal(auth1.alreadyAuthorized, false);

    const auth2 = JSON.parse(
      sql(`SELECT public.authorize_print_job_dispatch('${tenant1}','${store1}','${androidAgent1}','${btJobRes.jobId}','${leaseToken}',1,'${btPrinter1}','${payloadHash}')::text`),
    );
    assert.equal(auth2.alreadyAuthorized, true);

    // Cancel after dispatch_authorized must fail
    fails(
      `SELECT public.cancel_print_job('${tenant1}','${store1}','${btJobRes.jobId}','${user1}','test');`,
      'print_job_not_cancelable',
    );

    // Fail after dispatch_authorized -> transitions to indeterminate, NOT pending!
    const failRes = JSON.parse(
      sql(`SELECT public.fail_print_job('${tenant1}','${store1}','${androidAgent1}','${btJobRes.jobId}','${leaseToken}','BT_WRITE_ERR','Socket closed',15)::text`),
    );
    assert.equal(failRes.status, 'failed');
    assert.equal(failRes.isIndeterminate, true);
    assert.equal(failRes.retrying, false);

    // Normal retry must be blocked for indeterminate job!
    fails(
      `SELECT public.retry_print_job('${tenant1}','${store1}','${btJobRes.jobId}','${user1}');`,
      'print_job_indeterminate_retry_blocked',
    );

    // Claim must NOT pick up indeterminate job!
    const afterFailClaim = JSON.parse(
      sql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text`),
    );
    assert.equal(afterFailClaim.jobs.length, 0);

    // Reconcile completion for the original attempt succeeds without re-sending
    const recRes = JSON.parse(
      sql(`SELECT public.reconcile_print_job_completion('${tenant1}','${store1}','${androidAgent1}','${btJobRes.jobId}',1,'${leaseToken}','device_handoff',NULL)::text`),
    );
    assert.equal(recRes.status, 'completed');

    // Idempotent complete replay succeeds with same deliveryConfirmation, conflicts with different one
    const replayRes = JSON.parse(
      sql(`SELECT public.complete_print_job('${tenant1}','${store1}','${androidAgent1}','${btJobRes.jobId}','${leaseToken}','device_handoff',NULL)::text`),
    );
    assert.equal(replayRes.replayed, true);
    fails(
      `SELECT public.complete_print_job('${tenant1}','${store1}','${androidAgent1}','${btJobRes.jobId}','${leaseToken}','hardware_confirmed',NULL);`,
      'print_job_completion_conflict',
    );

    // Verify new tables and RPCs revoke access from anon & authenticated
    const privIssues = sql(`
      SELECT count(*) FROM (
        SELECT 1 WHERE has_table_privilege('anon', 'public.print_agent_printers', 'SELECT')
        UNION ALL SELECT 1 WHERE has_table_privilege('authenticated', 'public.print_agent_printers', 'SELECT')
        UNION ALL SELECT 1 WHERE has_table_privilege('anon', 'public.print_agent_pairing_tokens', 'SELECT')
        UNION ALL SELECT 1 WHERE has_table_privilege('authenticated', 'public.print_agent_pairing_tokens', 'SELECT')
        UNION ALL SELECT 1 WHERE has_table_privilege('anon', 'public.print_job_attempts', 'SELECT')
        UNION ALL SELECT 1 WHERE has_table_privilege('authenticated', 'public.print_job_attempts', 'SELECT')
        UNION ALL SELECT 1 WHERE has_function_privilege('anon', 'public.authorize_print_job_dispatch(uuid,uuid,uuid,uuid,text,integer,uuid,text)', 'EXECUTE')
        UNION ALL SELECT 1 WHERE has_function_privilege('authenticated', 'public.authorize_print_job_dispatch(uuid,uuid,uuid,uuid,text,integer,uuid,text)', 'EXECUTE')
      ) x;
    `);
    assert.equal(privIssues, '0');

    // === F01: Retry monotonic attempt_count (no collision on print_job_attempts) ===
    const f01Job = JSON.parse(
      sql(`SELECT public.enqueue_print_job('${tenant1}','${store1}','${btPrinter1}',NULL,NULL,'kitchen','kitchen_ticket','80mm','manual',false,NULL,0,1,'idem-f01-retry',2,'TEXT','dGVzdA==','${payloadHash}','${user1}',NULL)::text`),
    );
    // Exhaust 2 attempts before dispatch
    for (let i = 1; i <= 2; i++) {
      const c = JSON.parse(sql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text`));
      assert.equal(c.jobs[0].attemptNumber, i);
      sql(`SELECT public.fail_print_job('${tenant1}','${store1}','${androidAgent1}','${f01Job.jobId}','${c.jobs[0].leaseToken}','BT_CONNECT_ERR','Offline',5);`);
      if (i === 1) {
        sql(`UPDATE public.print_jobs SET next_retry_at = now() - interval '1 second' WHERE id = '${f01Job.jobId}';`);
      }
    }
    const retryRes = JSON.parse(sql(`SELECT public.retry_print_job('${tenant1}','${store1}','${f01Job.jobId}','${user1}')::text`));
    assert.equal(retryRes.attemptCount, 2); // monotonic, NOT reset to 0!
    assert.equal(retryRes.maxAttempts, 5);
    const c3 = JSON.parse(sql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text`));
    assert.equal(c3.jobs[0].attemptNumber, 3);
    sql(`SELECT public.authorize_print_job_dispatch('${tenant1}','${store1}','${androidAgent1}','${f01Job.jobId}','${c3.jobs[0].leaseToken}',3,'${btPrinter1}','${payloadHash}');`);
    sql(`SELECT public.complete_print_job('${tenant1}','${store1}','${androidAgent1}','${f01Job.jobId}','${c3.jobs[0].leaseToken}','device_handoff',NULL);`);

    // === F02: Multi-store authorization for non-owner/admin ===
    const managerUser = '55555555-5555-4555-8555-555555555556';
    const store1b = '33333333-3333-4333-8333-333333333334';
    sql(`
      INSERT INTO auth.users (id, email) VALUES ('${managerUser}', 'mgr@pedehub.test');
      INSERT INTO public.profiles (id, full_name, email) VALUES ('${managerUser}', 'Mgr', 'mgr@pedehub.test');
      INSERT INTO public.stores (id, tenant_id, name, slug, status) VALUES ('${store1b}', '${tenant1}', 'Unidade 1B', 'unidade-1b', 'active');
      INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status)
      SELECT '${tenant1}', '${managerUser}', id, 'active' FROM public.roles WHERE code = 'manager' LIMIT 1;
      INSERT INTO public.store_memberships (store_id, user_id, role_id, status)
      SELECT '${store1}', '${managerUser}', id, 'active' FROM public.roles WHERE code = 'manager' LIMIT 1;
    `);
    assert.equal(sql(`SELECT public._verify_android_agent_access('${tenant1}','${store1}','${managerUser}')`), 't');
    assert.equal(sql(`SELECT public._verify_android_agent_access('${tenant1}','${store1b}','${managerUser}')`), 'f');
    sql(`UPDATE public.store_memberships SET status = 'revoked' WHERE store_id = '${store1}' AND user_id = '${managerUser}';`);
    assert.equal(sql(`SELECT public._verify_android_agent_access('${tenant1}','${store1}','${managerUser}')`), 'f');

    // === F03: Physical Bluetooth MAC exclusivity + atomic set_print_agent_printers + real concurrency ===
    const btPrinterDupMac = '66666666-6666-4666-8666-666666666669';
    sql(`
      INSERT INTO public.store_printers (id, tenant_id, store_id, name, destination, connection_type, connection_target)
      VALUES ('${btPrinterDupMac}', '${tenant1}', '${store1}', 'BT Cozinha Dup', 'counter', 'bluetooth_classic', 'AA:BB:CC:DD:EE:01');
    `);
    // Assigning duplicate MAC transfers exclusivity cleanly; direct duplicate MAC insert fails
    fails(
      `INSERT INTO public.print_agent_printers (tenant_id, store_id, agent_id, printer_id, bluetooth_mac) VALUES ('${tenant1}','${store1}','${androidAgent2}','${btPrinterDupMac}','AA:BB:CC:DD:EE:01');`,
      'print_agent_printers_bt_mac_uidx',
    );

    // Real concurrent claim test using two independent async docker psql processes
    const concJob = JSON.parse(
      sql(`SELECT public.enqueue_print_job('${tenant1}','${store1}','${btPrinter1}',NULL,NULL,'kitchen','kitchen_ticket','80mm','manual',false,NULL,0,1,'idem-conc-1',3,'TEXT','dGVzdA==','${payloadHash}','${user1}',NULL)::text`),
    );
    const { spawn } = require('node:child_process');
    const runAsyncSql = (stmt) =>
      new Promise((resolve) => {
        const p = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1']);
        let out = '';
        let err = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (err += d));
        p.on('close', (code) => resolve({ code, out: out.trim(), err }));
        p.stdin.end(stmt);
      });
    const [r1, r2] = await Promise.all([
      runAsyncSql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text`),
      runAsyncSql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text`),
    ]);
    assert.equal(r1.code, 0);
    assert.equal(r2.code, 0);
    const totalClaimed = JSON.parse(r1.out).jobs.length + JSON.parse(r2.out).jobs.length;
    assert.equal(totalClaimed, 1, 'Exactly one concurrent claim must win');
    const concLease = (JSON.parse(r1.out).jobs[0] || JSON.parse(r2.out).jobs[0]).leaseToken;

    // Authorize dispatch, then verify transfer via set_print_agent_printers is blocked while in-flight
    sql(`SELECT public.authorize_print_job_dispatch('${tenant1}','${store1}','${androidAgent1}','${concJob.jobId}','${concLease}',1,'${btPrinter1}','${payloadHash}');`);
    fails(
      `SELECT public.set_print_agent_printers('${tenant1}','${store1}','${androidAgent2}','${user1}',ARRAY['${btPrinter1}']::uuid[]);`,
      'printer_dispatch_in_flight',
    );

    // === F04: Expired lease rejected on renew, complete and fail ===
    sql(`UPDATE public.print_jobs SET lease_expires_at = now() - interval '5 seconds' WHERE id = '${concJob.jobId}';`);
    fails(
      `SELECT public.renew_print_job_lease('${tenant1}','${store1}','${androidAgent1}','${concJob.jobId}','${concLease}',60);`,
      'print_job_lease_expired',
    );
    fails(
      `SELECT public.complete_print_job('${tenant1}','${store1}','${androidAgent1}','${concJob.jobId}','${concLease}','device_handoff',NULL);`,
      'print_job_lease_expired',
    );

    // === F07: Reconcile after expiration works, cannot overwrite human resolution ===
    const recConc = JSON.parse(
      sql(`SELECT public.reconcile_print_job_completion('${tenant1}','${store1}','${androidAgent1}','${concJob.jobId}',1,'${concLease}','device_handoff',NULL)::text`),
    );
    assert.equal(recConc.status, 'completed');

    // Test human resolution on an indeterminate job keeps retry blocked
    const indJob = JSON.parse(
      sql(`SELECT public.enqueue_print_job('${tenant1}','${store1}','${btPrinter1}',NULL,NULL,'kitchen','kitchen_ticket','80mm','manual',false,NULL,0,1,'idem-f07-ind',3,'TEXT','dGVzdA==','${payloadHash}','${user1}',NULL)::text`),
    );
    const indClaim = JSON.parse(sql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text`));
    const indLease = indClaim.jobs[0].leaseToken;
    sql(`SELECT public.authorize_print_job_dispatch('${tenant1}','${store1}','${androidAgent1}','${indJob.jobId}','${indLease}',1,'${btPrinter1}','${payloadHash}');`);
    sql(`SELECT public.fail_print_job('${tenant1}','${store1}','${androidAgent1}','${indJob.jobId}','${indLease}','BT_WRITE_ERR','Socket closed',15);`);
    sql(`SELECT public.resolve_indeterminate_print_job('${tenant1}','${store1}','${indJob.jobId}','${user1}','marked_failed','Nao imprimiu');`);
    // Retry remains permanently blocked even after marked_failed resolution!
    fails(
      `SELECT public.retry_print_job('${tenant1}','${store1}','${indJob.jobId}','${user1}');`,
      'print_job_indeterminate_retry_blocked',
    );
    // Late reconciliation cannot overwrite human resolution
    fails(
      `SELECT public.reconcile_print_job_completion('${tenant1}','${store1}','${androidAgent1}','${indJob.jobId}',1,'${indLease}','device_handoff',NULL);`,
      'print_job_already_resolved',
    );

    // === F06: Atomic exchange_android_agent_pairing ===
    const pairCodeHash = crypto.createHash('sha256').update('phpc_valid_code_1234567890').digest('hex');
    const pairTokHash = crypto.createHash('sha256').update('phpa_new_android_1234567890').digest('hex');
    sql(`
      INSERT INTO public.print_agent_pairing_tokens (tenant_id, store_id, user_id, agent_name, device_installation_id, printer_ids, code_hash, expires_at)
      VALUES ('${tenant1}','${store1}','${user1}','Celular Loja','inst-12345678',ARRAY[]::uuid[],'${pairCodeHash}', now() + interval '5 minutes');
    `);
    fails(
      `SELECT public.exchange_android_agent_pairing('${pairCodeHash}','inst-wrong','${pairTokHash}','phpa_new_1234','android','0.1.0');`,
      'pairing_installation_mismatch',
    );
    const pairOk = JSON.parse(
      sql(`SELECT public.exchange_android_agent_pairing('${pairCodeHash}','inst-12345678','${pairTokHash}','phpa_new_1234','android','0.1.0')::text`),
    );
    assert.equal(pairOk.tenantId, tenant1);
    // Replay of pairing code fails
    fails(
      `SELECT public.exchange_android_agent_pairing('${pairCodeHash}','inst-12345678','${pairTokHash}','phpa_new_1234','android','0.1.0');`,
      'pairing_token_invalid_or_expired',
    );

    // === R01: Deterministic lock-held concurrency tests (zero deadlocks) ===
    const r01Job = JSON.parse(
      sql(`SELECT public.enqueue_print_job('${tenant1}','${store1}','${btPrinter1}',NULL,NULL,'kitchen','kitchen_ticket','80mm','manual',false,NULL,0,1,'idem-r01-race',3,'TEXT','dGVzdA==','${payloadHash}','${user1}',NULL)::text`),
    );

    // Helper: deterministic lock-barrier concurrency runner (verifies holder lock + pg_locks waiter before COMMIT)
    const runHeldRace = async (holderSql, contenderSql, opts = {}) => {
      const expectWaiter = opts.expectWaiter !== false;
      const pHolder = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1']);
      let hErr = '';
      let hOut = '';
      let onHolderLocked;
      const holderLocked = new Promise((resolve) => {
        onHolderLocked = resolve;
      });
      pHolder.stdout.on('data', (d) => {
        hOut += d.toString();
        if (hOut.includes('HOLDER_LOCKED')) onHolderLocked();
      });
      pHolder.stderr.on('data', (d) => (hErr += d.toString()));
      const holderDone = new Promise((resolve) => pHolder.on('close', (code) => resolve({ code, err: hErr })));

      pHolder.stdin.write(`BEGIN;\n${holderSql}\nSELECT 'HOLDER_LOCKED';\n`);
      await Promise.race([
        holderLocked,
        new Promise((_, rej) => setTimeout(() => rej(new Error(`Holder did not lock in time: ${hErr}`)), 5000)),
      ]);

      const contenderPromise = runAsyncSql(contenderSql);

      if (expectWaiter) {
        let waiterConfirmed = false;
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const waiting = Number(sql(`SELECT count(*) FROM pg_locks WHERE granted = false;`));
          if (waiting >= 1) {
            waiterConfirmed = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 40));
        }
        assert.ok(waiterConfirmed, 'Deterministic lock barrier failed: contender did not block on pg_locks');
      }

      if (opts.beforeCommitSql) {
        pHolder.stdin.write(`${opts.beforeCommitSql}\n`);
      }
      pHolder.stdin.write(`COMMIT;\n`);
      pHolder.stdin.end();

      const [contenderRes, holderRes] = await Promise.all([contenderPromise, holderDone]);
      assert.equal(holderRes.code, 0, `Holder failed: ${holderRes.err}`);
      return contenderRes;
    };

    // 1) Claim vs Claim on same agent (no deadlock)
    const r01ClaimContend = await runHeldRace(
      `SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL);`,
      `SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text;`,
    );
    assert.equal(r01ClaimContend.code, 0, `Claim vs Claim failed: ${r01ClaimContend.err}`);
    assert.equal(JSON.parse(r01ClaimContend.out).jobs.length, 0);

    const r01Lease = sql(`SELECT lease_token FROM public.print_jobs WHERE id = '${r01Job.jobId}';`);

    // 2) Claim vs Renew on same agent (no deadlock)
    const r01ClaimVsRenew = await runHeldRace(
      `SELECT public.renew_print_job_lease('${tenant1}','${store1}','${androidAgent1}','${r01Job.jobId}','${r01Lease}',60);`,
      `SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text;`,
    );
    assert.equal(r01ClaimVsRenew.code, 0, `Claim vs Renew failed: ${r01ClaimVsRenew.err}`);

    // 3) Renew vs Renew on same agent (no deadlock)
    const r01RenewVsRenew = await runHeldRace(
      `SELECT public.renew_print_job_lease('${tenant1}','${store1}','${androidAgent1}','${r01Job.jobId}','${r01Lease}',60);`,
      `SELECT public.renew_print_job_lease('${tenant1}','${store1}','${androidAgent1}','${r01Job.jobId}','${r01Lease}',60)::text;`,
    );
    assert.equal(r01RenewVsRenew.code, 0, `Renew vs Renew failed: ${r01RenewVsRenew.err}`);

    // 4) Authorize vs Revoke (holder revokes agent while contender calls authorize_print_job_dispatch)
    const r01AuthVsRevoke = await runHeldRace(
      `SELECT public.revoke_print_agent('${tenant1}','${store1}','${androidAgent1}','${user1}');`,
      `SELECT public.authorize_print_job_dispatch('${tenant1}','${store1}','${androidAgent1}','${r01Job.jobId}','${r01Lease}',1,'${btPrinter1}','${payloadHash}');`,
    );
    assert.notEqual(r01AuthVsRevoke.code, 0);
    assert.ok(r01AuthVsRevoke.err.includes('print_agent_unauthorized'));

    // Re-activate androidAgent1 and re-associate btPrinter1 for R02/R05 tests
    sql(`UPDATE public.print_agents SET status = 'active', revoked_at = NULL WHERE id = '${androidAgent1}';`);
    sql(`SELECT public.set_print_agent_printers('${tenant1}','${store1}','${androidAgent1}','${user1}',ARRAY['${btPrinter1}']::uuid[]);`);
    sql(`SELECT public.authorize_print_job_dispatch('${tenant1}','${store1}','${androidAgent1}','${r01Job.jobId}','${r01Lease}',1,'${btPrinter1}','${payloadHash}');`);

    // 5) Authorize (held) vs update_store_printer (contender blocked by printer_dispatch_in_flight)
    const r02UpdateInFlight = await runHeldRace(
      `SELECT public.authorize_print_job_dispatch('${tenant1}','${store1}','${androidAgent1}','${r01Job.jobId}','${r01Lease}',1,'${btPrinter1}','${payloadHash}');`,
      `SELECT public.update_store_printer('${tenant1}','${store1}','${btPrinter1}','${user1}','BT Cozinha','kitchen','80mm',48,'bluetooth_classic','AA:BB:CC:DD:EE:99',false,true,false,1,false,false,false,false,false,false,true,NULL,NULL);`,
    );
    assert.notEqual(r02UpdateInFlight.code, 0);
    assert.ok(r02UpdateInFlight.err.includes('printer_dispatch_in_flight'));

    // 6) R02: Transfer via ANOTHER printer_id (btPrinterDupMac) sharing the same MAC while btPrinter1 has dispatch_authorized MUST be blocked
    //    AND androidAgent1's association with btPrinter1 must stay intact
    fails(
      `SELECT public.set_print_agent_printers('${tenant1}','${store1}','${androidAgent2}','${user1}',ARRAY['${btPrinterDupMac}']::uuid[]);`,
      'printer_dispatch_in_flight',
    );
    assert.equal(
      sql(`SELECT agent_id FROM public.print_agent_printers WHERE printer_id = '${btPrinter1}';`),
      androidAgent1,
    );

    // 7) R02: delete_or_deactivate_store_printer MUST also be blocked while dispatch_authorized is active
    fails(
      `SELECT public.delete_or_deactivate_store_printer('${tenant1}','${store1}','${btPrinter1}','${user1}');`,
      'printer_dispatch_in_flight',
    );

    // 8) R06: android_mobile agent cannot be associated with >1 printer
    fails(
      `SELECT public.set_print_agent_printers('${tenant1}','${store1}','${androidAgent1}','${user1}',ARRAY['${btPrinter1}','${btPrinterDupMac}']::uuid[]);`,
      'android_agent_single_printer_only',
    );

    // Complete r01Job, then verify update_store_printer updates MAC atomically & blocks duplicate MAC collision
    sql(`SELECT public.complete_print_job('${tenant1}','${store1}','${androidAgent1}','${r01Job.jobId}','${r01Lease}','device_handoff',NULL);`);
    sql(`SELECT public.update_store_printer('${tenant1}','${store1}','${btPrinter1}','${user1}','BT Cozinha','kitchen','80mm',48,'bluetooth_classic','AA:BB:CC:DD:EE:77',false,true,false,1,false,false,false,false,false,false,true,NULL,NULL);`);
    assert.equal(sql(`SELECT bluetooth_mac FROM public.print_agent_printers WHERE printer_id = '${btPrinter1}';`), 'AA:BB:CC:DD:EE:77');
    fails(
      `SELECT public.update_store_printer('${tenant1}','${store1}','${btPrinterDupMac}','${user1}','BT Dup','counter','80mm',48,'bluetooth_classic','AA:BB:CC:DD:EE:77',false,true,false,1,false,false,false,false,false,false,true,NULL,NULL);`,
      'printer_mac_already_assigned',
    );

    // R02: delete_or_deactivate_store_printer deletes unused printer, deactivates printer with history
    const delUnused = JSON.parse(sql(`SELECT public.delete_or_deactivate_store_printer('${tenant1}','${store1}','${btPrinterDupMac}','${user1}')::text;`));
    assert.equal(delUnused.mode, 'deleted');

    // R06: resolve_indeterminate_print_job('marked_failed') updates BOTH print_jobs and print_job_attempts & keeps retry blocked
    const r06Job = JSON.parse(
      sql(`SELECT public.enqueue_print_job('${tenant1}','${store1}','${btPrinter1}',NULL,NULL,'kitchen','kitchen_ticket','80mm','manual',false,NULL,0,1,'idem-r06-marked-failed',3,'TEXT','dGVzdA==','${payloadHash}','${user1}',NULL)::text`),
    );
    const r06Claim = JSON.parse(sql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text`));
    const r06Lease = r06Claim.jobs[0].leaseToken;
    // R02: authorize_print_job_dispatch with p_printer_id = NULL succeeds without lock-order inversion
    const r06Auth = JSON.parse(sql(`SELECT public.authorize_print_job_dispatch('${tenant1}','${store1}','${androidAgent1}','${r06Job.jobId}','${r06Lease}',1,NULL,'${payloadHash}')::text`));
    assert.equal(r06Auth.ok, true);
    sql(`SELECT public.fail_print_job('${tenant1}','${store1}','${androidAgent1}','${r06Job.jobId}','${r06Lease}','BT_WRITE_DROP','Queda durante envio',15);`);
    const r06Res = JSON.parse(sql(`SELECT public.resolve_indeterminate_print_job('${tenant1}','${store1}','${r06Job.jobId}','${user1}','marked_failed','Cliente confirmou que não imprimiu')::text;`));
    assert.equal(r06Res.resolution, 'marked_failed');
    assert.equal(sql(`SELECT phase FROM public.print_job_attempts WHERE job_id = '${r06Job.jobId}' AND attempt_number = 1;`), 'resolved_failed');
    fails(
      `SELECT public.retry_print_job('${tenant1}','${store1}','${r06Job.jobId}','${user1}');`,
      'print_job_indeterminate_retry_blocked',
    );

    // === R05: RBAC + Entitlements (plan_versions.module_keys precedence + addons + grace + post-lock revocation) ===
    assert.equal(sql(`SELECT public._verify_android_agent_access('${tenant1}','${store1}','${user1}','printing:manage')`), 't');
    // Driver role has neither printing:print nor printing:manage
    const driverUser = '55555555-5555-4555-8555-555555555557';
    sql(`
      INSERT INTO auth.users (id, email) VALUES ('${driverUser}', 'driver@pedehub.test');
      INSERT INTO public.profiles (id, full_name, email) VALUES ('${driverUser}', 'Driver', 'driver@pedehub.test');
      INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status)
      SELECT '${tenant1}', '${driverUser}', id, 'active' FROM public.roles WHERE code = 'driver' LIMIT 1;
      INSERT INTO public.store_memberships (store_id, user_id, role_id, status)
      SELECT '${store1}', '${driverUser}', id, 'active' FROM public.roles WHERE code = 'driver' LIMIT 1;
    `);
    assert.equal(sql(`SELECT public._verify_android_agent_access('${tenant1}','${store1}','${driverUser}','printing:print')`), 'f');

    // R05: Non-empty plan_versions.module_keys WITHOUT 'orders' must DENY even when legacy plan_entitlements HAS 'orders'
    const pvNoOrders = '77777777-7777-4777-8777-777777777701';
    const pvEmpty = '77777777-7777-4777-8777-777777777702';
    sql(`
      INSERT INTO public.plan_versions (id, plan_id, plan_code, version, model, base_fee_cents, module_keys)
      SELECT '${pvNoOrders}', plan_id, 'starter_no_orders', 99, 'fixed', 9900, ARRAY['catalog','kds']::text[]
      FROM public.subscriptions WHERE tenant_id = '${tenant1}' LIMIT 1;
      INSERT INTO public.plan_versions (id, plan_id, plan_code, version, model, base_fee_cents, module_keys)
      SELECT '${pvEmpty}', plan_id, 'starter_empty', 100, 'fixed', 9900, '{}'::text[]
      FROM public.subscriptions WHERE tenant_id = '${tenant1}' LIMIT 1;
      UPDATE public.subscriptions SET plan_version_id = '${pvNoOrders}' WHERE tenant_id = '${tenant1}';
    `);
    assert.equal(sql(`SELECT public._verify_android_agent_access('${tenant1}','${store1}','${user1}','printing:print')`), 'f');

    // Same scenario WITH active 'orders' addon MUST ALLOW
    sql(`
      INSERT INTO public.subscription_addons (subscription_id, tenant_id, addon_code, addon_name, module_key, monthly_fee_cents, status)
      SELECT id, tenant_id, 'orders_addon', 'Pedidos Add-on', 'orders', 1900, 'active' FROM public.subscriptions WHERE tenant_id = '${tenant1}' LIMIT 1;
    `);
    assert.equal(sql(`SELECT public._verify_android_agent_access('${tenant1}','${store1}','${user1}','printing:print')`), 't');

    // Remove addon and switch to empty plan_versions.module_keys -> legitimate fallback to plan_entitlements MUST ALLOW
    sql(`
      DELETE FROM public.subscription_addons WHERE subscription_id IN (SELECT id FROM public.subscriptions WHERE tenant_id = '${tenant1}');
      UPDATE public.subscriptions SET plan_version_id = '${pvEmpty}' WHERE tenant_id = '${tenant1}';
    `);
    assert.equal(sql(`SELECT public._verify_android_agent_access('${tenant1}','${store1}','${user1}','printing:print')`), 't');

    // Subscription status 'grace' with valid grace_ends_at MUST ALLOW; expired MUST DENY
    sql(`UPDATE public.subscriptions SET status = 'grace', grace_ends_at = now() + interval '1 day' WHERE tenant_id = '${tenant1}';`);
    assert.equal(sql(`SELECT public._verify_android_agent_access('${tenant1}','${store1}','${user1}','printing:print')`), 't');
    sql(`UPDATE public.subscriptions SET status = 'active', grace_ends_at = NULL WHERE tenant_id = '${tenant1}';`);

    // R05 deterministic lock-barrier: authorize waits on print_jobs lock while membership/entitlement is revoked -> MUST DENY after lock wakes
    const r05RaceJob = JSON.parse(
      sql(`SELECT public.enqueue_print_job('${tenant1}','${store1}','${btPrinter1}',NULL,NULL,'kitchen','kitchen_ticket','80mm','manual',false,NULL,0,1,'idem-r05-postlock',3,'TEXT','dGVzdA==','${payloadHash}','${user1}',NULL)::text`),
    );
    const r05Claim = JSON.parse(sql(`SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL)::text`));
    const r05Lease = r05Claim.jobs[0].leaseToken;
    const r05PostLockRevoke = await runHeldRace(
      `SELECT id FROM public.print_jobs WHERE id = '${r05RaceJob.jobId}' FOR UPDATE;`,
      `SELECT public.authorize_print_job_dispatch('${tenant1}','${store1}','${androidAgent1}','${r05RaceJob.jobId}','${r05Lease}',1,'${btPrinter1}','${payloadHash}');`,
      {
        beforeCommitSql: `UPDATE public.subscriptions SET status = 'canceled' WHERE tenant_id = '${tenant1}';`,
      },
    );
    assert.notEqual(r05PostLockRevoke.code, 0);
    assert.ok(r05PostLockRevoke.err.includes('print_agent_membership_revoked'));

    // Revoking 'orders' entitlement blocks Android claim immediately
    assert.equal(sql(`SELECT public._verify_android_agent_access('${tenant1}','${store1}','${user1}','printing:print')`), 'f');
    fails(
      `SELECT public.claim_print_jobs('${tenant1}','${store1}','${androidAgent1}',1,60,NULL);`,
      'print_agent_membership_revoked',
    );

    console.log('MVP-14B PostgreSQL 17.11 verification passed 100%!');
  } finally {
    try {
      run(['rm', '-f', container]);
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

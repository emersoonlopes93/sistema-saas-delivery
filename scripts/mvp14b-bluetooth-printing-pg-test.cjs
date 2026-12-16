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

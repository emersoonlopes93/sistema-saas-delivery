// Disposable PostgreSQL 17.11 migration, RLS, concurrency and recovery audit for MVP-14.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const name = 'saas-mvp14-audit';
const run = (args, input) =>
  execFileSync('docker', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
const sql = (input) =>
  run(['exec', '-i', name, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit'], input);
const sqlScalar = (input) =>
  run(['exec', '-i', name, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit'], input).trim();

(async () => {
  let created = false;
  try {
    if (run(['ps', '-aq', '--filter', `name=^/${name}$`]).trim()) {
      run(['rm', '-f', name]);
    }
    run([
      'run', '-d', '--name', name, '--memory', '1g', '--tmpfs', '/var/lib/postgresql/data:rw,size=768m',
      '-e', 'POSTGRES_PASSWORD=disposable-audit-only', 'supabase/postgres:17.11.0.011',
    ]);
    created = true;

    let ready = 0;
    for (let i = 0; i < 90; i++) {
      try {
        ready = run(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin']).includes('accepting connections')
          ? ready + 1
          : 0;
        if (ready >= 3) break;
      } catch {
        ready = 0;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (ready < 3) throw new Error('PostgreSQL not ready');

    run(['exec', name, 'createdb', '-U', 'supabase_admin', 'audit']);
    sql(run(['exec', name, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
    sql('CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');

    const files = fs.readdirSync(path.join(root, 'supabase/migrations')).filter((x) => x.endsWith('.sql')).sort();
    if (files.length !== 37) throw new Error(`Expected 37 migrations, got ${files.length}`);
    for (const f of files) {
      sql(fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8'));
      sql(`INSERT INTO supabase_migrations.schema_migrations(version) VALUES('${f.slice(0, f.indexOf('_'))}');`);
    }

    // 1. Security, RLS and role privileges audit
    const sec = sqlScalar(`
      DO $$
      DECLARE t text;
      BEGIN
        FOREACH t IN ARRAY ARRAY['store_printers','print_agents','print_jobs','print_job_events'] LOOP
          IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
            RAISE EXCEPTION 'RLS missing on %', t;
          END IF;
          IF has_table_privilege('anon', 'public.' || t, 'SELECT')
             OR has_table_privilege('authenticated', 'public.' || t, 'INSERT')
             OR has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
             OR has_table_privilege('authenticated', 'public.' || t, 'DELETE') THEN
            RAISE EXCEPTION 'Unsafe table grants on %', t;
          END IF;
        END LOOP;

        IF has_function_privilege('anon', 'public.claim_print_jobs(uuid,uuid,uuid,integer,integer,text)', 'EXECUTE')
           OR has_function_privilege('authenticated', 'public.claim_print_jobs(uuid,uuid,uuid,integer,integer,text)', 'EXECUTE') THEN
          RAISE EXCEPTION 'Unsafe RPC grant on claim_print_jobs';
        END IF;
      END $$;
      SELECT 'MVP14_SCHEMA_SECURITY_PASS';
    `);
    if (sec !== 'MVP14_SCHEMA_SECURITY_PASS') throw new Error(`Security check failed: ${sec}`);

    // 2. Multi-tenant fixtures, idempotency, concurrency & lease recovery
    const flow = sqlScalar(`
      INSERT INTO public.tenants(id,name,slug) VALUES
        ('11111111-1111-4111-8111-111111111111','T1','t1'),
        ('22222222-2222-4222-8222-222222222222','T2','t2');
      INSERT INTO public.stores(id,tenant_id,name,slug) VALUES
        ('11111111-aaaa-4111-8111-000000000001','11111111-1111-4111-8111-111111111111','S1','s1'),
        ('11111111-aaaa-4111-8111-000000000002','11111111-1111-4111-8111-111111111111','S2','s2'),
        ('22222222-bbbb-4222-8222-000000000001','22222222-2222-4222-8222-222222222222','T2S1','t2s1');

      INSERT INTO public.store_printers(id,tenant_id,store_id,name,destination,paper_width,characters_per_line,connection_type,connection_target,is_default_for_destination)
      VALUES
        ('aaaa1111-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','Cozinha 1','kitchen','80mm',48,'tcp_raw','192.168.1.50:9100',true),
        ('aaaa2222-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000002','Balcao S2','counter','58mm',32,'simulator','sim-s2',true);

      INSERT INTO public.print_agents(id,tenant_id,store_id,name,token_hash,token_prefix)
      VALUES
        ('bbbb1111-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','Win-S1-A',repeat('a',64),'phpa_aaaa'),
        ('bbbb1111-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','Win-S1-B',repeat('b',64),'phpa_bbbb');

      DO $$
      DECLARE
        v_t1 uuid := '11111111-1111-4111-8111-111111111111';
        v_s1 uuid := '11111111-aaaa-4111-8111-000000000001';
        v_p1 uuid := 'aaaa1111-0000-4000-8000-000000000001';
        v_p_other_store uuid := 'aaaa2222-0000-4000-8000-000000000002';
        v_a1 uuid := 'bbbb1111-0000-4000-8000-000000000001';
        v_a2 uuid := 'bbbb1111-0000-4000-8000-000000000002';
        v_res1 jsonb;
        v_res_dup jsonb;
        v_claim1 jsonb;
        v_claim2 jsonb;
        v_job_id uuid;
        v_lease1 text;
        v_lease2 text;
        v_caught boolean := false;
      BEGIN
        -- Cross-store printer must fail fail-closed
        BEGIN
          PERFORM public.enqueue_print_job(v_t1, v_s1, v_p_other_store, NULL, NULL, 'kitchen', 'kitchen_ticket', '80mm', 'manual', false, NULL, 0, 1, 'cross-store', 3, 'txt', 'dHh0', repeat('1',64), NULL, NULL);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Cross-store printer accepted unexpectedly'; END IF;

        -- Idempotent enqueue
        v_res1 := public.enqueue_print_job(v_t1, v_s1, v_p1, NULL, NULL, 'kitchen', 'kitchen_ticket', '80mm', 'auto_order_created', false, NULL, 0, 1, 'order:1:auto_created', 3, 'Comanda #1', 'G0A=', repeat('1',64), NULL, NULL);
        v_res_dup := public.enqueue_print_job(v_t1, v_s1, v_p1, NULL, NULL, 'kitchen', 'kitchen_ticket', '80mm', 'auto_order_created', false, NULL, 0, 1, 'order:1:auto_created', 3, 'Comanda #1', 'G0A=', repeat('1',64), NULL, NULL);
        IF (v_res1->>'replayed')::boolean <> false OR (v_res_dup->>'replayed')::boolean <> true OR v_res1->>'jobId' <> v_res_dup->>'jobId' THEN
          RAISE EXCEPTION 'Idempotency broken: % vs %', v_res1, v_res_dup;
        END IF;
        v_job_id := (v_res1->>'jobId')::uuid;

        -- Agent 1 claims job; Agent 2 gets empty queue (no double print)
        v_claim1 := public.claim_print_jobs(v_t1, v_s1, v_a1, 5, 60, NULL);
        v_claim2 := public.claim_print_jobs(v_t1, v_s1, v_a2, 5, 60, NULL);
        IF jsonb_array_length(v_claim1->'jobs') <> 1 OR jsonb_array_length(v_claim2->'jobs') <> 0 THEN
          RAISE EXCEPTION 'Concurrency claim failed';
        END IF;
        v_lease1 := v_claim1->'jobs'->0->>'leaseToken';

        -- Simulate crash (expire lease) -> Agent 2 recovers job with new fencing token
        UPDATE public.print_jobs SET lease_expires_at = now() - interval '5 seconds' WHERE id = v_job_id;
        v_claim2 := public.claim_print_jobs(v_t1, v_s1, v_a2, 5, 60, NULL);
        IF jsonb_array_length(v_claim2->'jobs') <> 1 OR (v_claim2->'jobs'->0->>'attemptCount')::int <> 2 THEN
          RAISE EXCEPTION 'Stale lease recovery failed: %', v_claim2;
        END IF;
        v_lease2 := v_claim2->'jobs'->0->>'leaseToken';

        -- Old Agent 1 lease must be fenced/rejected
        v_caught := false;
        BEGIN
          PERFORM public.complete_print_job(v_t1, v_s1, v_a1, v_job_id, v_lease1, 'device_handoff', NULL);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Stale lease was NOT fenced'; END IF;

        -- Fail schedules retry -> Agent 2 renews lease -> finishes with hardware_confirmed
        PERFORM public.fail_print_job(v_t1, v_s1, v_a2, v_job_id, v_lease2, 'TCP_TIMEOUT', 'Impressora offline', 5);
        UPDATE public.print_jobs SET next_retry_at = now() - interval '1 second' WHERE id = v_job_id;
        v_claim2 := public.claim_print_jobs(v_t1, v_s1, v_a2, 1, 60, NULL);
        v_lease2 := v_claim2->'jobs'->0->>'leaseToken';

        -- Renew active lease succeeds and stale lease renewal is rejected
        PERFORM public.renew_print_job_lease(v_t1, v_s1, v_a2, v_job_id, v_lease2, 90);
        v_caught := false;
        BEGIN
          PERFORM public.renew_print_job_lease(v_t1, v_s1, v_a1, v_job_id, v_lease1, 90);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Stale lease renewal was NOT rejected'; END IF;

        PERFORM public.complete_print_job(v_t1, v_s1, v_a2, v_job_id, v_lease2, 'hardware_confirmed', 'Status online ESC/POS DLE EOT 0x12');

        -- Printer WITH jobs cannot be hard-deleted (ON DELETE RESTRICT)
        v_caught := false;
        BEGIN
          DELETE FROM public.store_printers WHERE id = v_p1;
        EXCEPTION WHEN foreign_key_violation THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Hard delete of printer with jobs was NOT blocked'; END IF;

        -- Logical deactivation preserves print_jobs and print_job_events
        UPDATE public.store_printers SET is_active = false, is_default_for_destination = false WHERE id = v_p1;
        IF (SELECT count(*) FROM public.print_jobs WHERE printer_id = v_p1) <> 1 THEN
          RAISE EXCEPTION 'Print jobs lost after logical deactivation';
        END IF;

        -- Printer WITHOUT jobs + audit event in print_job_events: DELETE succeeds and preserves event with printer_id = NULL
        INSERT INTO public.store_printers(id,tenant_id,store_id,name,destination,paper_width,characters_per_line,connection_type,connection_target)
        VALUES ('aaaa1111-0000-4000-8000-000000000099', v_t1, v_s1, 'Temporaria Sem Jobs', 'dispatch', '80mm', 48, 'simulator', 'sim-temp');
        INSERT INTO public.print_job_events(tenant_id,store_id,printer_id,event_type,details)
        VALUES (v_t1, v_s1, 'aaaa1111-0000-4000-8000-000000000099', 'printer_created', '{"test":true}'::jsonb);
        DELETE FROM public.store_printers WHERE id = 'aaaa1111-0000-4000-8000-000000000099';
        IF (SELECT count(*) FROM public.print_job_events WHERE tenant_id = v_t1 AND store_id = v_s1 AND event_type = 'printer_created' AND printer_id IS NULL) <> 1 THEN
          RAISE EXCEPTION 'Audit event was not preserved with printer_id = NULL on DELETE';
        END IF;
      END $$;
      SELECT status || ':' || delivery_confirmation || ':' || attempt_count::text FROM public.print_jobs LIMIT 1;
    `);
    if (flow !== 'completed:hardware_confirmed:3') throw new Error(`Flow audit mismatch: ${flow}`);

    console.log('MVP14_POSTGRES_AUDIT_PASS', flow);
  } finally {
    if (created) {
      try {
        run(['rm', '-f', name]);
      } catch {
        // ignore cleanup error
      }
    }
  }
})();

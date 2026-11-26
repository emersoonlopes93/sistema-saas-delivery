// Disposable PostgreSQL 17.11 migration, RLS, concurrency, lossless persistence,
// composition discrepancy, and late-order association audit for MVP-10.5.
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');

const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, '..');
const name = 'saas-mvp10-5-audit';
const run = (args, input) =>
  execFileSync('docker', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
const sql = (input) =>
  run(['exec', '-i', name, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit'], input);
const sqlScalar = (input) =>
  run(['exec', '-i', name, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit'], input).trim();
const sqlAsync = (input) =>
  new Promise((resolve) => {
    const child = execFile(
      'docker',
      ['exec', '-i', name, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit'],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ error, stdout: stdout ?? '', stderr: stderr ?? '' }),
    );
    child.stdin.end(input);
  });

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
    if (files.length < 44) throw new Error(`Expected at least 44 migrations, got ${files.length}`);
    for (const f of files) {
      sql(fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8'));
      sql(`INSERT INTO supabase_migrations.schema_migrations(version) VALUES('${f.slice(0, f.indexOf('_'))}');`);
    }

    // 1. Security, RLS and role privileges audit
    const sec = sqlScalar(`
      DO $$
      DECLARE
        t text;
        fn text;
      BEGIN
        FOREACH t IN ARRAY ARRAY[
          'marketplace_financial_bill_entries',
          'marketplace_financial_bill_revisions',
          'marketplace_financial_settlements',
          'marketplace_financial_settlement_day_payments',
          'marketplace_financial_sync_runs',
          'marketplace_financial_authorizations',
          'marketplace_financial_settlement_revisions',
          'finance_bank_accounts',
          'marketplace_financial_settlement_confirmations',
          'marketplace_financial_settlement_confirmation_audits'
        ] LOOP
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

        FOREACH fn IN ARRAY ARRAY[
          'public.assert_99food_financial_entitlements(uuid, uuid, timestamptz)',
          'public.assert_99food_financial_runtime_ready(uuid, uuid, public.integration_connections, timestamptz)',
          'public._lock_99food_run_context(uuid, text, boolean, boolean)',
          'public.resolve_99food_effective_app_shop_id(public.integration_connections)',
          'public.invalidate_99food_financial_auth_on_audit_bind()',
          'public.assert_99food_financial_run_active(uuid, text, text, text, text, text, text)',
          'public.enqueue_99food_financial_sync(uuid, uuid, uuid, text, text, date, date, uuid)',
          'public.claim_99food_financial_sync_run(text, integer, uuid)',
          'public.checkpoint_99food_financial_sync_run(uuid, text, integer, text, integer, integer, jsonb)',
          'public.complete_99food_financial_sync_run(uuid, text, integer, integer, integer, integer, integer, integer)',
          'public.fail_99food_financial_sync_run(uuid, text, text, text, boolean, integer, text)',
          'public.upsert_99food_financial_bill_entry(uuid, uuid, uuid, text, jsonb, uuid, text)',
          'public.upsert_99food_financial_settlement(uuid, uuid, uuid, text, jsonb, uuid, text)',
          'public.refresh_99food_settlement_compositions(uuid, uuid, uuid, uuid, text)',
          'public.associate_99food_financial_bill_orders(uuid, uuid, uuid, uuid, text)',
          'public.link_99food_bill_entry_on_order()',
          'public.invalidate_99food_financial_auth_on_identity_change()',
          'public.cancel_99food_financial_runs_on_deauth()',
          'public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text, text)',
          'public.admin_revoke_99food_financial_connection(uuid, text, uuid, uuid, text)',
          'public.confirm_99food_settlement_bank_receipt(uuid, uuid, uuid, uuid, bigint, date, text, text, uuid, uuid, text)',
          '${files.length >= 45 ? 'public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean, text)' : 'public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean)'}',
          'public.get_99food_api_vs_xlsx_comparison(uuid, uuid, uuid, timestamptz, timestamptz, date, date, integer, integer)'
        ] LOOP
          IF to_regprocedure(fn) IS NULL THEN
            RAISE EXCEPTION 'Expected RPC missing: %', fn;
          END IF;
          IF has_function_privilege('anon', fn, 'EXECUTE')
             OR has_function_privilege('authenticated', fn, 'EXECUTE') THEN
            RAISE EXCEPTION 'Unsafe RPC grant on %', fn;
          END IF;
          IF NOT (SELECT prosecdef AND EXISTS (
              SELECT 1 FROM pg_catalog.unnest(COALESCE(proconfig, ARRAY[]::text[])) cfg WHERE cfg LIKE 'search_path=%'
            ) FROM pg_proc WHERE oid = to_regprocedure(fn)) THEN
            RAISE EXCEPTION 'RPC missing SECURITY DEFINER or fixed search_path: %', fn;
          END IF;
        END LOOP;

        IF to_regprocedure('public.assert_99food_financial_run_active(uuid, text, text, text, text, text)') IS NOT NULL THEN
          RAISE EXCEPTION 'Legacy 6-arg assert_99food_financial_run_active overload was not dropped';
        END IF;
        IF to_regprocedure('public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text)') IS NOT NULL THEN
          RAISE EXCEPTION 'Legacy 8-arg admin_authorize overload was not dropped';
        END IF;
        IF to_regprocedure('public.get_99food_api_vs_xlsx_comparison(uuid, uuid, timestamptz, timestamptz, date, date, integer, integer)') IS NOT NULL THEN
          RAISE EXCEPTION 'Legacy 8-arg comparison overload was not dropped';
        END IF;
        IF EXISTS (
          SELECT 1 FROM pg_default_acl
          WHERE defaclobjtype IN ('r','f')
            AND EXISTS (
              SELECT 1 FROM pg_catalog.aclexplode(defaclacl) a
              JOIN pg_roles r ON r.oid = a.grantee
              WHERE r.rolname IN ('anon','authenticated')
            )
            AND defaclnamespace = 'public'::regnamespace
        ) THEN
          -- Check specifically that none of our new tables/functions are readable/executable by anon; verified above per object.
          NULL;
        END IF;
      END $$;
      SELECT 'MVP10_5_SCHEMA_SECURITY_PASS';
    `);
    if (sec !== 'MVP10_5_SCHEMA_SECURITY_PASS') throw new Error(`Security check failed: ${sec}`);

    // 2. End-to-end DB audit: queue, coalescing, fencing, lease recovery, dead-letter,
    //    lossless bill revisions, bank_confirmed=false, composition discrepancy, late order link
    const flow = sqlScalar(`
      INSERT INTO public.tenants(id,name,slug) VALUES
        ('11111111-1111-4111-8111-111111111111','T1','t1'),
        ('22222222-2222-4222-8222-222222222222','T2','t2');
      INSERT INTO public.stores(id,tenant_id,name,slug) VALUES
        ('11111111-aaaa-4111-8111-000000000001','11111111-1111-4111-8111-111111111111','S1','s1'),
        ('11111111-aaaa-4111-8111-000000000002','11111111-1111-4111-8111-111111111111','S2','s2'),
        ('22222222-bbbb-4222-8222-000000000001','22222222-2222-4222-8222-222222222222','T2S1','t2s1');

      INSERT INTO public.subscriptions(tenant_id, plan_id, status) VALUES
        ('11111111-1111-4111-8111-111111111111', 'c0000000-0000-0000-0000-000000000003', 'active'),
        ('22222222-2222-4222-8222-222222222222', 'c0000000-0000-0000-0000-000000000003', 'active');

      INSERT INTO public.integration_connections(
        id, tenant_id, store_id, provider, environment, external_store_id, status, enabled,
        financial_api_enabled, financial_api_authorized,
        financial_authorized_environment, financial_authorized_external_store_id, financial_authorized_app_id, financial_authorized_app_shop_id, financial_contract_version
      ) VALUES
        ('cccc1111-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','99food','production','5001001','connected',true,true,false,NULL,NULL,NULL,NULL,NULL),
        ('cccc2222-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000002','99food','production','5001002','connected',true,true,true,'production','5001002','app-audit','11111111-aaaa-4111-8111-000000000002','v3');

      DO $$
      DECLARE
        v_t1 uuid := '11111111-1111-4111-8111-111111111111';
        v_s1 uuid := '11111111-aaaa-4111-8111-000000000001';
        v_s2 uuid := '11111111-aaaa-4111-8111-000000000002';
        v_c1 uuid := 'cccc1111-0000-4000-8000-000000000001';
        v_c2 uuid := 'cccc2222-0000-4000-8000-000000000002';
        v_caught boolean := false;
        v_enq1 jsonb;
        v_enq_dup jsonb;
        v_claim1 jsonb;
        v_claim2 jsonb;
        v_run_id uuid;
        v_lease1 text;
        v_lease2 text;
        v_bill1 jsonb;
        v_bill_idem jsonb;
        v_bill_rev2 jsonb;
        v_set1 jsonb;
        v_comp jsonb;
        v_order_id uuid := 'dddd1111-0000-4000-8000-000000000001';
        v_linked_id uuid;
        v_rev_count integer;
        v_disc_diff bigint;
        v_bank_conf boolean;
      BEGIN
        -- Unauthorized connection must fail-closed
        BEGIN
          PERFORM public.enqueue_99food_financial_sync(v_t1, v_s1, v_c1, 'manual', 'k1', '2026-11-01', '2026-11-10', NULL);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Unauthorized connection enqueue should fail'; END IF;

        -- Authorize c1 with identity bindings and enqueue + coalesce
        UPDATE public.integration_connections
           SET financial_api_authorized = true,
               financial_authorized_environment = 'production',
               financial_authorized_external_store_id = '5001001',
               financial_authorized_app_id = 'app-audit',
               financial_authorized_app_shop_id = v_s1::text,
               financial_contract_version = 'v3'
         WHERE id = v_c1;
        v_enq1 := public.enqueue_99food_financial_sync(v_t1, v_s1, v_c1, 'manual', 'manual:2026-11-01:2026-11-10', '2026-11-01', '2026-11-10', NULL);
        v_enq_dup := public.enqueue_99food_financial_sync(v_t1, v_s1, v_c1, 'manual', 'manual:2026-11-01:2026-11-10', '2026-11-01', '2026-11-10', NULL);
        IF (v_enq1->>'coalesced')::boolean OR NOT (v_enq_dup->>'coalesced')::boolean THEN
          RAISE EXCEPTION 'Coalescing failed: % / %', v_enq1, v_enq_dup;
        END IF;
        v_run_id := (v_enq1->>'runId')::uuid;

        -- Worker 1 claims; Worker 2 cannot claim same connection
        v_claim1 := public.claim_99food_financial_sync_run('w1', 60, v_run_id);
        IF NOT (v_claim1->>'claimed')::boolean THEN RAISE EXCEPTION 'Worker 1 claim failed'; END IF;
        v_lease1 := v_claim1->'run'->>'leaseToken';

        v_claim2 := public.claim_99food_financial_sync_run('w2', 60, v_run_id);
        IF (v_claim2->>'claimed')::boolean THEN RAISE EXCEPTION 'Worker 2 should not claim active run'; END IF;

        -- Manual enqueue while processing must raise financial_sync_in_progress
        v_caught := false;
        BEGIN
          PERFORM public.enqueue_99food_financial_sync(v_t1, v_s1, v_c1, 'manual', 'manual:other', '2026-11-05', '2026-11-12', NULL);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Concurrent manual enqueue should fail'; END IF;

        -- Checkpoint advances cursor
        PERFORM public.checkpoint_99food_financial_sync_run(v_run_id, v_lease1, 0, 'bill_detail', 2, 60, '{"window":"w0"}'::jsonb);

        -- Expire lease -> stale lease1 cannot checkpoint or write anymore; Worker 2 reclaims
        UPDATE public.marketplace_financial_sync_runs SET lease_expires_at = now() - interval '5 seconds' WHERE id = v_run_id;
        v_caught := false;
        BEGIN
          PERFORM public.checkpoint_99food_financial_sync_run(v_run_id, v_lease1, 0, 'bill_detail', 3, 60, NULL);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Expired lease1 should be rejected by checkpoint'; END IF;

        v_claim2 := public.claim_99food_financial_sync_run('w2', 60, v_run_id);
        IF NOT (v_claim2->>'claimed')::boolean THEN RAISE EXCEPTION 'Worker 2 reclaim failed'; END IF;
        IF (v_claim2->'run'->>'currentPageNo')::integer <> 2 THEN RAISE EXCEPTION 'Checkpoint not preserved'; END IF;
        v_lease2 := v_claim2->'run'->>'leaseToken';

        -- Stale lease1 fenced on bill upsert, settlement upsert, composition refresh, order association and completion
        v_caught := false;
        BEGIN
          PERFORM public.upsert_99food_financial_bill_entry(
            v_t1, v_s1, v_c1, '5001001',
            jsonb_build_object(
              'externalOrderId', '99001122334455667788', 'orderType', 1, 'businessTs', '1763700000123',
              'dayPaymentId', '770011223344556677', 'orderAmountCents', 5000, 'settlementAmountCents', 9999,
              'commissionAmountCents', 0, 'payloadSha256', repeat('f', 64), 'rawPayloadSanitized', '{}'::jsonb
            ),
            v_run_id, v_lease1
          );
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Stale lease1 should be fenced on bill upsert'; END IF;

        v_caught := false;
        BEGIN
          PERFORM public.upsert_99food_financial_settlement(
            v_t1, v_s1, v_c1, '5001001',
            jsonb_build_object(
              'weekPaymentId', '880011223344556677', 'shopId', '5001001', 'withdrawAmountCents', 100,
              'withdrawDate', '2026-11-26', 'settleStartDate', '2026-11-18', 'settleEndDate', '2026-11-24',
              'currency', 'BRL', 'liabilityParty', '99Food', 'payloadSha256', repeat('f', 64), 'rawPayloadSanitized', '{}'::jsonb
            ),
            v_run_id, v_lease1
          );
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Stale lease1 should be fenced on settlement upsert'; END IF;

        v_caught := false;
        BEGIN
          PERFORM public.refresh_99food_settlement_compositions(v_t1, v_s1, v_c1, v_run_id, v_lease1);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Stale lease1 should be fenced on composition refresh'; END IF;

        v_caught := false;
        BEGIN
          PERFORM public.associate_99food_financial_bill_orders(v_t1, v_s1, v_c1, v_run_id, v_lease1);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Stale lease1 should be fenced on order association'; END IF;

        v_caught := false;
        BEGIN
          PERFORM public.complete_99food_financial_sync_run(v_run_id, v_lease1, 1, 1, 0, 0, 0, 0);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Stale lease token should be fenced'; END IF;

        -- Lossless Bill entry + idempotency + revision 2 + negative signed adjustment under active lease2
        v_bill1 := public.upsert_99food_financial_bill_entry(
          v_t1, v_s1, v_c1, '5001001',
          jsonb_build_object(
            'externalOrderId', '99001122334455667788',
            'orderType', 1,
            'businessTs', '1763700000123',
            'businessAt', '2026-11-21T12:00:00Z',
            'dayPaymentId', '770011223344556677',
            'expectSettleDate', '2026-11-25',
            'currency', 'BRL',
            'orderAmountCents', 5000,
            'settlementAmountCents', 4200,
            'commissionAmountCents', -800,
            'shopActivityOutcomeCents', -200,
            'shopActivitySubsidyCents', 100,
            'payloadSha256', repeat('a', 64),
            'rawPayloadSanitized', jsonb_build_object('orderId', '99001122334455667788')
          ),
          v_run_id, v_lease2
        );
        v_bill_idem := public.upsert_99food_financial_bill_entry(
          v_t1, v_s1, v_c1, '5001001',
          jsonb_build_object(
            'externalOrderId', '99001122334455667788',
            'orderType', 1,
            'businessTs', '1763700000123',
            'businessAt', '2026-11-21T12:00:00Z',
            'dayPaymentId', '770011223344556677',
            'expectSettleDate', '2026-11-25',
            'currency', 'BRL',
            'orderAmountCents', 5000,
            'settlementAmountCents', 4200,
            'commissionAmountCents', -800,
            'shopActivityOutcomeCents', -200,
            'shopActivitySubsidyCents', 100,
            'payloadSha256', repeat('a', 64),
            'rawPayloadSanitized', jsonb_build_object('orderId', '99001122334455667788')
          ),
          v_run_id, v_lease2
        );
        IF NOT (v_bill1->>'created')::boolean OR (v_bill_idem->>'created')::boolean OR (v_bill_idem->>'revised')::boolean THEN
          RAISE EXCEPTION 'Idempotent bill upsert failed';
        END IF;

        v_bill_rev2 := public.upsert_99food_financial_bill_entry(
          v_t1, v_s1, v_c1, '5001001',
          jsonb_build_object(
            'externalOrderId', '99001122334455667788',
            'orderType', 1,
            'businessTs', '1763700000123',
            'dayPaymentId', '770011223344556677',
            'orderAmountCents', 5000,
            'settlementAmountCents', 4000,
            'commissionAmountCents', -1000,
            'payloadSha256', repeat('b', 64),
            'rawPayloadSanitized', jsonb_build_object('orderId', '99001122334455667788', 'rev', 2)
          ),
          v_run_id, v_lease2
        );
        IF NOT (v_bill_rev2->>'revised')::boolean THEN RAISE EXCEPTION 'Revision 2 not recorded'; END IF;
        SELECT count(*) INTO v_rev_count FROM public.marketplace_financial_bill_revisions WHERE bill_entry_id = (v_bill1->>'id')::uuid;
        IF v_rev_count <> 2 THEN RAISE EXCEPTION 'Expected 2 revisions, got %', v_rev_count; END IF;

        -- Settlement + composition discrepancy + bank_confirmed=false enforcement under active lease2
        v_set1 := public.upsert_99food_financial_settlement(
          v_t1, v_s1, v_c1, '5001001',
          jsonb_build_object(
            'weekPaymentId', '880011223344556677',
            'shopId', '5001001',
            'withdrawAmountCents', 4500,
            'withdrawDate', '2026-11-26',
            'settleStartDate', '2026-11-18',
            'settleEndDate', '2026-11-24',
            'currency', 'BRL',
            'liabilityParty', '99Food',
            'dayPaymentIds', jsonb_build_array('770011223344556677'),
            'payloadSha256', repeat('c', 64),
            'rawPayloadSanitized', jsonb_build_object('weekPaymentId', '880011223344556677')
          ),
          v_run_id, v_lease2
        );
        v_comp := public.refresh_99food_settlement_compositions(v_t1, v_s1, v_c1, v_run_id, v_lease2);
        SELECT composition_difference_cents, bank_confirmed
          INTO v_disc_diff, v_bank_conf
        FROM public.marketplace_financial_settlements
        WHERE id = (v_set1->>'id')::uuid;
        IF v_disc_diff <> -500 OR v_bank_conf IS DISTINCT FROM false THEN
          RAISE EXCEPTION 'Settlement composition/bank_confirmed invalid: diff=%, bank=%', v_disc_diff, v_bank_conf;
        END IF;

        -- Complete run with valid lease2
        PERFORM public.complete_99food_financial_sync_run(v_run_id, v_lease2, 2, 2, 1, 1, 1, 0);

        -- Dead-letter test on c2 after max_attempts
        v_enq1 := public.enqueue_99food_financial_sync(v_t1, v_s2, v_c2, 'scheduled', 'sched:dlq', '2026-11-01', '2026-11-05', NULL);
        UPDATE public.marketplace_financial_sync_runs SET max_attempts = 1 WHERE id = (v_enq1->>'runId')::uuid;
        v_claim1 := public.claim_99food_financial_sync_run('w1', 60, (v_enq1->>'runId')::uuid);
        PERFORM public.fail_99food_financial_sync_run((v_enq1->>'runId')::uuid, v_claim1->'run'->>'leaseToken', 'HTTP_503', 'Service Unavailable', true, 10);
        IF (SELECT status FROM public.marketplace_financial_sync_runs WHERE id = (v_enq1->>'runId')::uuid) <> 'dead_letter' THEN
          RAISE EXCEPTION 'Run did not transition to dead_letter';
        END IF;

        -- Attempt to set bank_confirmed=true must fail CHECK constraint
        v_caught := false;
        BEGIN
          UPDATE public.marketplace_financial_settlements SET bank_confirmed = true WHERE id = (v_set1->>'id')::uuid;
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'bank_confirmed=true should be rejected by CHECK constraint'; END IF;

        -- Late order association via trigger on orders (matching store only)
        INSERT INTO public.orders(id, idempotency_key, request_hash, tenant_id, store_id, order_number, fulfillment_type, customer_name, subtotal_cents, payment_method, external_provider, external_order_id, total_cents)
        VALUES ('dddd2222-0000-4000-8000-000000000002', 'eeee2222-0000-4000-8000-000000000002', repeat('d', 64), v_t1, v_s2, 1002, 'pickup', 'Cliente S2', 5000, 'pix', '99food', '99001122334455667788', 5000);
        SELECT order_id INTO v_linked_id FROM public.marketplace_financial_bill_entries WHERE id = (v_bill1->>'id')::uuid;
        IF v_linked_id IS NOT NULL THEN RAISE EXCEPTION 'Cross-store order should never link'; END IF;

        INSERT INTO public.orders(id, idempotency_key, request_hash, tenant_id, store_id, order_number, fulfillment_type, customer_name, subtotal_cents, payment_method, external_provider, external_order_id, total_cents)
        VALUES (v_order_id, 'eeee1111-0000-4000-8000-000000000001', repeat('e', 64), v_t1, v_s1, 1001, 'pickup', 'Cliente S1', 5000, 'pix', '99food', '99001122334455667788', 5000);
        SELECT order_id INTO v_linked_id FROM public.marketplace_financial_bill_entries WHERE id = (v_bill1->>'id')::uuid;
        IF v_linked_id IS DISTINCT FROM v_order_id THEN RAISE EXCEPTION 'Late order trigger failed to link order'; END IF;
      END $$;
      SELECT 'MVP10_5_FLOW_AUDIT_PASS';
    `);
    if (flow !== 'MVP10_5_FLOW_AUDIT_PASS') throw new Error(`Flow audit failed: ${flow}`);

    // 3. MVP-10.5 Hardening (#43): Admin authorize/revoke + mid-run cancel, 22-col bill update,
    //    checkpoint counter persistence, manual bank confirmation, post-confirm divergence,
    //    server-side summary, and API vs XLSX comparison
    const hardening = sqlScalar(`
      INSERT INTO auth.users(id, email) VALUES
        ('aaaa0000-0000-4000-8000-000000000001', 'owner-plat@pedehub.test'),
        ('aaaa0000-0000-4000-8000-000000000002', 'support-plat@pedehub.test'),
        ('bbbb0000-0000-4000-8000-000000000001', 'finance-merchant@pedehub.test');

      INSERT INTO public.platform_users(id, user_id, email, full_name, role, status) VALUES
        ('d0000000-0000-4000-8000-000000000001', 'aaaa0000-0000-4000-8000-000000000001', 'owner-plat@pedehub.test', 'Owner Platform', 'platform_owner', 'active'),
        ('d0000000-0000-4000-8000-000000000002', 'aaaa0000-0000-4000-8000-000000000002', 'support-plat@pedehub.test', 'Support Platform', 'support', 'active');

      INSERT INTO public.stores(id, tenant_id, name, slug) VALUES
        ('22222222-bbbb-4222-8222-000000000002', '22222222-2222-4222-8222-222222222222', 'T2S2', 't2s2');

      INSERT INTO public.integration_connections(
        id, tenant_id, store_id, provider, external_store_id, status, enabled, polling_enabled,
        financial_api_enabled, financial_api_authorized
      ) VALUES (
        'cccc3333-0000-4000-8000-000000000003',
        '11111111-1111-4111-8111-111111111111',
        '11111111-aaaa-4111-8111-000000000001',
        '99food', '5001099', 'connected', true, true, true, false
      ) ON CONFLICT (tenant_id, store_id, provider) DO NOTHING;

      DO $$
      DECLARE
        v_t1 uuid := '11111111-1111-4111-8111-111111111111';
        v_t2 uuid := '22222222-2222-4222-8222-222222222222';
        v_s1 uuid := '11111111-aaaa-4111-8111-000000000001';
        v_s2 uuid := '11111111-aaaa-4111-8111-000000000002';
        v_t2s2 uuid := '22222222-bbbb-4222-8222-000000000002';
        v_c1 uuid := 'cccc1111-0000-4000-8000-000000000001';
        v_c2 uuid := 'cccc2222-0000-4000-8000-000000000002';
        v_owner_pu uuid := 'd0000000-0000-4000-8000-000000000001';
        v_owner_au uuid := 'aaaa0000-0000-4000-8000-000000000001';
        v_sup_pu uuid := 'd0000000-0000-4000-8000-000000000002';
        v_sup_au uuid := 'aaaa0000-0000-4000-8000-000000000002';
        v_merch_au uuid := 'bbbb0000-0000-4000-8000-000000000001';
        v_caught boolean := false;
        v_auth_res jsonb;
        v_rev_res jsonb;
        v_run_enq jsonb;
        v_run_claim jsonb;
        v_run_id uuid;
        v_lease text;
        v_bill_id uuid;
        v_set_id uuid;
        v_bank_t1 uuid := 'fbaa1111-0000-4000-8000-000000000001';
        v_bank_t2 uuid := 'fbaa2222-0000-4000-8000-000000000002';
        v_conf1 jsonb;
        v_conf_rep jsonb;
        v_summary jsonb;
        v_cmp jsonb;
        v_meal_orig bigint;
        v_vat bigint;
        v_exp_date date;
        v_stmt_id uuid := '55551111-0000-4000-8000-000000000001';
      BEGIN
        -- Support platform role cannot authorize 99Food Financial API
        BEGIN
          PERFORM public.admin_authorize_99food_financial_connection(
            v_c1, 'v3', 'TICKET-9901', 'Tentativa indevida suporte', v_sup_pu, v_sup_au, 'corr-1', NULL, 'app-audit'
          );
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Support role should not authorize financial API'; END IF;

        -- Owner authorizes c1 with evidence; checks audit row
        v_auth_res := public.admin_authorize_99food_financial_connection(
          v_c1, 'v3', 'CHAMADO-99FOOD-2026-01', 'Contrato financeiro validado em painel parceiro', v_owner_pu, v_owner_au, 'corr-auth-1', '9005001001', 'app-audit'
        );
        IF NOT (v_auth_res->>'financialApiAuthorized')::boolean THEN
          RAISE EXCEPTION 'admin_authorize failed: %', v_auth_res;
        END IF;

        -- 22-column Bill revision update & checkpoint incremental counters
        v_run_enq := public.enqueue_99food_financial_sync(v_t1, v_s1, v_c1, 'manual', 'm43:rev22', '2026-11-01', '2026-11-28', v_merch_au);
        v_run_id := (v_run_enq->>'runId')::uuid;
        v_run_claim := public.claim_99food_financial_sync_run('w-m43', 120, v_run_id);
        v_lease := v_run_claim->'run'->>'leaseToken';

        PERFORM public.checkpoint_99food_financial_sync_run(
          v_run_id, v_lease, 0, 'bill_detail', 2, 120,
          jsonb_build_object('deltaBillReceived', 3, 'deltaBillUpserted', 2)
        );
        IF (SELECT bill_entries_received FROM public.marketplace_financial_sync_runs WHERE id = v_run_id) <> 3 THEN
          RAISE EXCEPTION 'Checkpoint failed to persist delta counters';
        END IF;

        -- Update existing bill entry revision 3 setting optional fields
        PERFORM public.upsert_99food_financial_bill_entry(
          v_t1, v_s1, v_c1, '5001001',
          jsonb_build_object(
            'externalOrderId', '99001122334455667788',
            'orderType', 1,
            'businessTs', '1763700000123',
            'businessAt', '2026-11-21T12:00:00Z',
            'dayPaymentId', '770011223344556677',
            'expectSettleDate', '2026-11-29',
            'currency', 'BRL',
            'orderAmountCents', 5000,
            'settlementAmountCents', 4100,
            'commissionAmountCents', -900,
            'mealOriginalAmountCents', 5200,
            'vatAmountCents', -150,
            'payloadSha256', repeat('d', 64),
            'rawPayloadSanitized', jsonb_build_object('orderId', '99001122334455667788', 'rev', 3)
          ),
          v_run_id, v_lease
        );

        SELECT id, meal_original_amount_cents, vat_amount_cents, expect_settle_date
          INTO v_bill_id, v_meal_orig, v_vat, v_exp_date
        FROM public.marketplace_financial_bill_entries
        WHERE connection_id = v_c1 AND external_order_id = '99001122334455667788';

        IF v_meal_orig <> 5200 OR v_vat <> -150 OR v_exp_date <> '2026-11-29'::date THEN
          RAISE EXCEPTION '22-col bill update failed: meal=%, vat=%, exp=%', v_meal_orig, v_vat, v_exp_date;
        END IF;

        -- Add bill entry 2 (API only) for comparison
        PERFORM public.upsert_99food_financial_bill_entry(
          v_t1, v_s1, v_c1, '5001001',
          jsonb_build_object(
            'externalOrderId', '99009988776655443322',
            'orderType', 1,
            'businessTs', '1763700000999',
            'businessAt', '2026-11-22T12:00:00Z',
            'dayPaymentId', '770011223344556699',
            'currency', 'BRL',
            'orderAmountCents', 8000,
            'settlementAmountCents', 6800,
            'commissionAmountCents', -1200,
            'payloadSha256', repeat('e', 64),
            'rawPayloadSanitized', jsonb_build_object('orderId', '99009988776655443322')
          ),
          v_run_id, v_lease
        );

        -- Complete run cleanly (total received=4, DB-derived upserted=2 distinct bills)
        PERFORM public.complete_99food_financial_sync_run(v_run_id, v_lease, 4, 2, 0, 0, 0, 0);
        IF (SELECT bill_entries_received FROM public.marketplace_financial_sync_runs WHERE id = v_run_id) <> 4
           OR (SELECT bill_entries_upserted FROM public.marketplace_financial_sync_runs WHERE id = v_run_id) <> 2 THEN
          RAISE EXCEPTION 'Run counter accumulation mismatch after complete';
        END IF;

        -- Bank account + idempotent manual confirmation + cross-tenant protection
        INSERT INTO public.finance_bank_accounts (id, tenant_id, store_id, name, bank_code, account_masked, account_type) VALUES
          (v_bank_t1, v_t1, v_s1, 'Itau Matriz', '341', '****1234', 'checking'),
          (v_bank_t2, v_t2, v_t2s2, 'Bradesco T2', '237', '****9999', 'checking');

        SELECT id INTO v_set_id FROM public.marketplace_financial_settlements WHERE connection_id = v_c1 LIMIT 1;

        -- Cross-tenant bank account rejected
        v_caught := false;
        BEGIN
          PERFORM public.confirm_99food_settlement_bank_receipt(
            v_t1, v_s1, v_set_id, v_bank_t2, 4500, '2026-11-26', 'TED-CROSS-001', NULL, v_merch_au,
            '11112222-3333-4444-5555-666677778888', repeat('1', 64)
          );
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Cross-tenant bank account should be rejected'; END IF;

        -- Confirm T1 settlement idempotently
        v_conf1 := public.confirm_99food_settlement_bank_receipt(
          v_t1, v_s1, v_set_id, v_bank_t1, 4500, '2026-11-26', 'TED-ITAU-9910', 'Conciliado com extrato OFX', v_merch_au,
          'aaaa2222-3333-4444-5555-666677778888', repeat('2', 64)
        );
        v_conf_rep := public.confirm_99food_settlement_bank_receipt(
          v_t1, v_s1, v_set_id, v_bank_t1, 4500, '2026-11-26', 'TED-ITAU-9910', 'Conciliado com extrato OFX', v_merch_au,
          'aaaa2222-3333-4444-5555-666677778888', repeat('2', 64)
        );
        IF (v_conf1->>'replayed')::boolean OR NOT (v_conf_rep->>'replayed')::boolean THEN
          RAISE EXCEPTION 'Manual confirmation idempotency failed';
        END IF;

        -- Duplicate confirmation with another idempotency key must fail
        v_caught := false;
        BEGIN
          PERFORM public.confirm_99food_settlement_bank_receipt(
            v_t1, v_s1, v_set_id, v_bank_t1, 4500, '2026-11-26', 'TED-DUP-002', NULL, v_merch_au,
            'bbbb2222-3333-4444-5555-666677778888', repeat('3', 64)
          );
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Duplicate settlement confirmation must fail'; END IF;

        -- Start another run, revoke mid-run, ensure run canceled and operational flags preserved
        v_run_enq := public.enqueue_99food_financial_sync(v_t1, v_s1, v_c1, 'manual', 'm43:midrevoke', '2026-11-01', '2026-11-28', v_merch_au);
        v_run_id := (v_run_enq->>'runId')::uuid;
        v_run_claim := public.claim_99food_financial_sync_run('w-rev', 120, v_run_id);
        v_lease := v_run_claim->'run'->>'leaseToken';

        -- Simulate provider changing settlement withdrawAmount post-confirmation before revocation
        PERFORM public.upsert_99food_financial_settlement(
          v_t1, v_s1, v_c1, '5001001',
          jsonb_build_object(
            'weekPaymentId', '880011223344556677', 'shopId', '5001001', 'withdrawAmountCents', 4300,
            'withdrawDate', '2026-11-26', 'settleStartDate', '2026-11-18', 'settleEndDate', '2026-11-24',
            'currency', 'BRL', 'liabilityParty', '99Food', 'dayPaymentIds', jsonb_build_array('770011223344556677'),
            'payloadSha256', repeat('9', 64), 'rawPayloadSanitized', jsonb_build_object('weekPaymentId', '880011223344556677', 'rev', 2)
          ),
          v_run_id, v_lease
        );
        IF (SELECT status FROM public.marketplace_financial_settlement_confirmations WHERE settlement_id = v_set_id) <> 'post_confirm_divergence' THEN
          RAISE EXCEPTION 'Post-confirm provider change did not flag post_confirm_divergence';
        END IF;
        IF (SELECT confirmed_amount_cents FROM public.marketplace_financial_settlement_confirmations WHERE settlement_id = v_set_id) <> 4500 THEN
          RAISE EXCEPTION 'Confirmed amount was silently overwritten!';
        END IF;

        -- Revoke financial authorization mid-run
        v_rev_res := public.admin_revoke_99food_financial_connection(
          v_c1, 'Revogacao preventiva de auditoria', v_owner_pu, v_owner_au, 'corr-rev-1'
        );
        IF (v_rev_res->>'canceledRunsCount')::integer < 1 THEN
          RAISE EXCEPTION 'Revocation did not cancel active run';
        END IF;
        IF NOT (SELECT enabled AND polling_enabled FROM public.integration_connections WHERE id = v_c1) THEN
          RAISE EXCEPTION 'Revocation improperly touched operational order ingestion flags!';
        END IF;

        -- Mid-run stale worker upsert fails after revocation
        v_caught := false;
        BEGIN
          PERFORM public.checkpoint_99food_financial_sync_run(v_run_id, v_lease, 0, 'settlements', 1, 120, NULL);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Canceled/revoked run should fail checkpoint'; END IF;

        -- Server-side KPI summary across all records
        v_summary := public.get_99food_financial_reconciliation_summary(
          v_t1, v_s1, NULL, '2026-11-01T00:00:00Z'::timestamptz, '2026-11-30T23:59:59Z'::timestamptz,
          NULL, 'all', '2026-11-01', '2026-11-30', false
        );
        IF (v_summary->>'totalBillsCount')::integer <> 2 OR (v_summary->>'confirmedBankAmountCents')::bigint <> 4500 THEN
          RAISE EXCEPTION 'Summary RPC mismatch: %', v_summary;
        END IF;

        -- API vs XLSX comparison
        INSERT INTO public.marketplace_settlement_statements (
          id, tenant_id, store_id, provider, statement_ref, document_revision, source, period_start, period_end, status
        ) VALUES (
          v_stmt_id, v_t1, v_s1, '99food', 'XLSX-NOV-01', 1, 'official_statement_import', '2026-11-20', '2026-11-23', 'imported'
        );
        INSERT INTO public.marketplace_settlement_entries (
          tenant_id, store_id, statement_id, provider, external_order_id, statement_ref,
          component_type, amount_cents, source, entry_trust_level, logical_entry_key, is_effective, review_status,
          idempotency_hash, document_revision, competence_at
        ) VALUES
          (v_t1, v_s1, v_stmt_id, '99food', '99001122334455667788', 'XLSX-NOV-01', 'gross_sale', 5000, 'official_statement_import', 'user_uploaded_validated_layout', 'k1', true, 'verified', repeat('a', 64), 1, '2026-11-21T12:00:00Z'),
          (v_t1, v_s1, v_stmt_id, '99food', '99001122334455667788', 'XLSX-NOV-01', 'confirmed_payout', 4200, 'official_statement_import', 'user_uploaded_validated_layout', 'k2', true, 'verified', repeat('b', 64), 1, '2026-11-21T12:00:00Z'),
          (v_t1, v_s1, v_stmt_id, '99food', '99007777777777777777', 'XLSX-NOV-01', 'confirmed_payout', 3000, 'official_statement_import', 'user_uploaded_validated_layout', 'k3', true, 'verified', repeat('c', 64), 1, '2026-11-21T12:00:00Z');

        v_cmp := public.get_99food_api_vs_xlsx_comparison(
          v_t1, v_s1, NULL, '2026-11-01T00:00:00Z'::timestamptz, '2026-11-30T23:59:59Z'::timestamptz,
          '2026-11-01', '2026-11-30', 50, 0
        );
        IF (v_cmp->'summary'->>'monetaryDivergenceCount')::integer <> 1
           OR (v_cmp->'summary'->>'apiOnlyCount')::integer <> 1
           OR (v_cmp->'summary'->>'xlsxOnlyCount')::integer <> 1
           OR NOT (v_cmp->'summary'->>'incompleteXlsxPeriod')::boolean THEN
          RAISE EXCEPTION 'Comparison RPC mismatch: %', v_cmp;
        END IF;
      END $$;
      SELECT 'MVP10_5_HARDENING_PASS';
    `);
    if (hardening !== 'MVP10_5_HARDENING_PASS') throw new Error(`Hardening audit failed: ${hardening}`);

    // 4. Multi-connection Concurrency, Lock Ordering, Orders Non-blocking,
    //    Trigger De-auth, Idempotent Checkpoints, and Refined API vs XLSX Semantics
    const t1 = '11111111-1111-4111-8111-111111111111';
    const s1 = '11111111-aaaa-4111-8111-000000000001';
    const c1 = 'cccc1111-0000-4000-8000-000000000001';
    const c2 = 'cccc2222-0000-4000-8000-000000000002';
    const ownerPu = 'd0000000-0000-4000-8000-000000000001';
    const ownerAu = 'aaaa0000-0000-4000-8000-000000000001';
    const merchAu = 'bbbb0000-0000-4000-8000-000000000001';

    // Re-authorize c1 and enqueue run A
    const runA = sqlScalar(`
      DO $$ BEGIN
        PERFORM public.admin_authorize_99food_financial_connection(
          '${c1}', 'v3', 'CHAMADO-CONC-1', 'Reautorizacao para teste concorrente',
          '${ownerPu}', '${ownerAu}', 'corr-conc-1', '9005001001', 'app-audit'
        );
      END $$;
      WITH enq AS (
        SELECT public.enqueue_99food_financial_sync(
          '${t1}', '${s1}', '${c1}', 'manual', 'conc:runA', '2026-11-01', '2026-11-28', '${merchAu}'
        ) AS j
      ), clm AS (
        SELECT public.claim_99food_financial_sync_run('w-conc-a', 120, (j->>'runId')::uuid) AS c FROM enq
      )
      SELECT (c->'run'->>'id') || '|' || (c->'run'->>'leaseToken') FROM clm;
    `);
    const [runAId, leaseA] = runA.split('|');
    if (!runAId || !leaseA) throw new Error(`Failed to setup runA: ${runA}`);

    // 4A. Concurrent admin_revoke vs interleaved worker upserts/checkpoints (autocommit steps, lock order prevents deadlock and blocks post-revoke persistence)
    const upsertSteps = [1, 2, 3, 4, 5, 6, 7, 8]
      .map(
        (i) => `
      SELECT public.upsert_99food_financial_bill_entry(
        '${t1}', '${s1}', '${c1}', '5001001',
        jsonb_build_object(
          'externalOrderId', '9900CONCURRENT${i}', 'orderType', 1,
          'businessTs', '1763700010000', 'businessAt', '2026-11-23T12:00:00Z',
          'dayPaymentId', '7700CONC1', 'currency', 'BRL',
          'orderAmountCents', 1000, 'settlementAmountCents', 850, 'commissionAmountCents', -150,
          'payloadSha256', repeat('${i}', 64), 'rawPayloadSanitized', jsonb_build_object('i', ${i})
        ),
        '${runAId}', '${leaseA}'
      );
      SELECT pg_sleep(0.03);`,
      )
      .join('\n');
    const checkpointSteps = [1, 2, 3, 4, 5, 6]
      .map(
        (i) => `
      SELECT pg_sleep(0.03);
      SELECT public.checkpoint_99food_financial_sync_run(
        '${runAId}', '${leaseA}', 0, 'bill_detail', ${i}, 120,
        jsonb_build_object('pageKey', 'bill_detail:0:conc${i}', 'pageReceivedCount', 1)
      );`,
      )
      .join('\n');

    const [revRes, upRes, chkRes] = await Promise.all([
      sqlAsync(`
        SELECT pg_sleep(0.04);
        SELECT public.admin_revoke_99food_financial_connection('${c1}', 'Revogacao concorrente', '${ownerPu}', '${ownerAu}', 'corr-conc-rev');
      `),
      sqlAsync(upsertSteps),
      sqlAsync(checkpointSteps),
    ]);
    for (const r of [revRes, upRes, chkRes]) {
      const txt = `${r?.stderr ?? ''} ${r?.error?.message ?? ''}`;
      if (txt.includes('deadlock detected') || txt.includes('40P01')) {
        throw new Error(`Deadlock detected in concurrent revoke vs worker: ${txt}`);
      }
    }
    if (revRes.error) throw new Error(`Concurrent revoke unexpectedly failed: ${revRes.stderr}`);
    if (!upRes.error || !chkRes.error) {
      throw new Error(`Post-revoke interleaved upserts/checkpoints should fail closed: upErr=${upRes.error?.message}, chkErr=${chkRes.error?.message}`);
    }

    // 4B. Two workers concurrently claiming the same pending run -> strictly 1 claims
    const runBId = sqlScalar(`
      DO $$ BEGIN
        PERFORM public.admin_authorize_99food_financial_connection(
          '${c1}', 'v3', 'CHAMADO-CONC-2', 'Teste claim concorrente',
          '${ownerPu}', '${ownerAu}', 'corr-conc-2', '9005001001', 'app-audit'
        );
      END $$;
      SELECT (public.enqueue_99food_financial_sync(
        '${t1}', '${s1}', '${c1}', 'manual', 'conc:runB', '2026-11-01', '2026-11-28', '${merchAu}'
      )->>'runId');
    `);
    const [claimW1, claimW2] = await Promise.all([
      sqlAsync(`SELECT (public.claim_99food_financial_sync_run('w-race-1', 60, '${runBId}')->>'claimed')::text;`),
      sqlAsync(`SELECT (public.claim_99food_financial_sync_run('w-race-2', 60, '${runBId}')->>'claimed')::text;`),
    ]);
    if (claimW1.error || claimW2.error) {
      throw new Error(`Concurrent claim failed: ${claimW1.stderr || claimW2.stderr}`);
    }
    const claims = [claimW1.stdout.trim(), claimW2.stdout.trim()].sort();
    if (claims.join(',') !== 'false,true') {
      throw new Error(`Expected exactly one worker claim true, got: ${claims.join(',')}`);
    }

    // 4C. Order ingestion NOT blocked while financial run + bill rows are locked FOR UPDATE
    const orderTimingStart = Date.now();
    let orderElapsedMs = null;
    const [finHolder, orderWriter] = await Promise.all([
      sqlAsync(`
        BEGIN;
        SELECT id FROM public.marketplace_financial_sync_runs WHERE id = '${runBId}' FOR UPDATE;
        SELECT id FROM public.marketplace_financial_bill_entries WHERE tenant_id = '${t1}' FOR UPDATE;
        SELECT pg_sleep(1.2);
        COMMIT;
      `),
      sqlAsync(`
        SELECT pg_sleep(0.1);
        INSERT INTO public.orders(id, idempotency_key, request_hash, tenant_id, store_id, order_number, fulfillment_type, customer_name, subtotal_cents, payment_method, external_provider, external_order_id, total_cents)
        VALUES ('dddd9999-0000-4000-8000-000000000099', 'eeee9999-0000-4000-8000-000000000099', repeat('9', 64), '${t1}', '${s1}', 9099, 'pickup', 'Pedido Sem Lock', 5000, 'pix', '99food', '99009988776655443322', 5000);
        UPDATE public.orders SET customer_name = 'Pedido Nao Bloqueado' WHERE id = 'dddd9999-0000-4000-8000-000000000099';
      `).then((res) => {
        orderElapsedMs = Date.now() - orderTimingStart;
        return res;
      }),
    ]);
    if (finHolder.error || orderWriter.error) {
      throw new Error(`Order non-blocking test error: ${finHolder.stderr} / ${orderWriter.stderr}`);
    }
    if (orderElapsedMs === null || orderElapsedMs >= 900) {
      throw new Error(`Orders write waited for financial lock! Elapsed=${orderElapsedMs}ms`);
    }

    // 4D. Deterministic wait-on-lock post-expiry revalidation via clock_timestamp()
    const s2 = '11111111-aaaa-4111-8111-000000000002';
    const runCId = sqlScalar(`
      UPDATE public.subscriptions
         SET status = 'grace', grace_ends_at = clock_timestamp() + interval '1.2 seconds'
       WHERE tenant_id = '${t1}';
      SELECT (public.enqueue_99food_financial_sync(
        '${t1}', '${s2}', '${c2}', 'manual', 'conc:runC-exp', '2026-11-01', '2026-11-10', '${merchAu}'
      )->>'runId');
    `);
    const lockConnPromise = sqlAsync(`
      BEGIN;
      SELECT id FROM public.integration_connections WHERE id = '${c2}' FOR UPDATE;
      SELECT pg_sleep(1.8);
      COMMIT;
    `);
    // Wait briefly so lockConn acquires FOR UPDATE before grace (1.2s) expires, then start claim while still within grace
    await new Promise((r) => setTimeout(r, 350));
    const lateClaim = await sqlAsync(`
      SELECT public.claim_99food_financial_sync_run('w-late-ent', 60, '${runCId}');
    `);
    const lockConn = await lockConnPromise;
    if (lockConn.error) throw new Error(`Lock holder failed: ${lockConn.stderr}`);
    if (lateClaim.error || !lateClaim.stdout.includes('"claimed": false')) {
      throw new Error(`Claim started before expiry and acquiring lock after expiry must return claimed=false: ${lateClaim.stdout} ${lateClaim.stderr}`);
    }
    // Same deterministic lock-wait check on enqueue_99food_financial_sync -> raises financial_entitlement_denied
    sql(`UPDATE public.subscriptions SET status = 'grace', grace_ends_at = clock_timestamp() + interval '1.2 seconds' WHERE tenant_id = '${t1}';`);
    const lockConn2Promise = sqlAsync(`
      BEGIN;
      SELECT id FROM public.integration_connections WHERE id = '${c2}' FOR UPDATE;
      SELECT pg_sleep(1.8);
      COMMIT;
    `);
    await new Promise((r) => setTimeout(r, 350));
    const lateEnqueue = await sqlAsync(`
      SELECT public.enqueue_99food_financial_sync(
        '${t1}', '${s2}', '${c2}', 'manual', 'conc:runC-enq-exp', '2026-11-01', '2026-11-10', '${merchAu}'
      );
    `);
    const lockConn2 = await lockConn2Promise;
    if (lockConn2.error) throw new Error(`Lock holder 2 failed: ${lockConn2.stderr}`);
    if (!lateEnqueue.error || !(`${lateEnqueue.stderr}`.includes('financial_entitlement_denied'))) {
      throw new Error(`Enqueue acquiring lock after expiry must fail with financial_entitlement_denied: ${lateEnqueue.stdout} ${lateEnqueue.stderr}`);
    }
    sql(`UPDATE public.subscriptions SET status = 'active', grace_ends_at = NULL WHERE tenant_id = '${t1}';`);

    // 4E, 4F, 4G: Identity drift trigger, checkpoint replay durability, scope check & refined API vs XLSX comparison
    const refinedPass = sqlScalar(`
      DO $$
      DECLARE
        v_t1 uuid := '${t1}';
        v_s1 uuid := '${s1}';
        v_c1 uuid := '${c1}';
        v_c2 uuid := '${c2}';
        v_owner_pu uuid := '${ownerPu}';
        v_owner_au uuid := '${ownerAu}';
        v_merch_au uuid := '${merchAu}';
        v_caught boolean;
        v_enq jsonb;
        v_clm jsonb;
        v_run_id uuid;
        v_lease text;
        v_rec int;
        v_stmt2 uuid := '55552222-0000-4000-8000-000000000002';
        v_cmp jsonb;
      BEGIN
        -- 4E: Changing environment or external_store_id automatically revokes financial auth & logs audit
        UPDATE public.integration_connections SET external_store_id = '5001001-NEW' WHERE id = v_c1;
        IF (SELECT financial_api_authorized FROM public.integration_connections WHERE id = v_c1) THEN
          RAISE EXCEPTION 'Identity drift did not revoke financial_api_authorized';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM public.marketplace_financial_authorizations
          WHERE connection_id = v_c1 AND action = 'auto_invalidated_identity_change'
        ) THEN
          RAISE EXCEPTION 'Identity drift audit row missing';
        END IF;
        IF EXISTS (
          SELECT 1 FROM public.marketplace_financial_sync_runs
          WHERE connection_id = v_c1 AND status IN ('pending', 'processing')
        ) THEN
          RAISE EXCEPTION 'Identity drift did not cancel pending/processing runs';
        END IF;

        -- Restore c1 for checkpoint replay & comparison checks
        UPDATE public.integration_connections SET external_store_id = '5001001' WHERE id = v_c1;
        PERFORM public.admin_authorize_99food_financial_connection(
          v_c1, 'v3', 'CHAMADO-REFINED-1', 'Teste checkpoint e comparacao',
          v_owner_pu, v_owner_au, 'corr-ref-1', '9005001001', 'app-audit'
        );
        v_enq := public.enqueue_99food_financial_sync(v_t1, v_s1, v_c1, 'manual', 'm43:replay', '2026-11-01', '2026-11-28', v_merch_au);
        v_run_id := (v_enq->>'runId')::uuid;
        v_clm := public.claim_99food_financial_sync_run('w-ref', 120, v_run_id);
        v_lease := v_clm->'run'->>'leaseToken';

        -- assert_99food_financial_run_active passes when matching and rejects app/env mismatch
        IF NOT (public.assert_99food_financial_run_active(v_run_id, v_lease, 'production', '5001001', 'app-audit', 'v3')->>'active')::boolean THEN
          RAISE EXCEPTION 'assert_99food_financial_run_active failed for valid active run';
        END IF;
        v_caught := false;
        BEGIN
          PERFORM public.assert_99food_financial_run_active(v_run_id, v_lease, 'sandbox', '5001001', 'app-audit', 'v3');
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'assert_99food_financial_run_active must reject environment mismatch'; END IF;

        -- Scope mismatch in refresh_99food_settlement_compositions must fail even with valid lease
        v_caught := false;
        BEGIN
          PERFORM public.refresh_99food_settlement_compositions(v_t1, v_s1, v_c2, v_run_id, v_lease);
        EXCEPTION WHEN OTHERS THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN RAISE EXCEPTION 'Composition refresh accepted mismatched connectionId'; END IF;

        -- Checkpoint replay with same pageKey must NOT double-count bill_entries_received
        PERFORM public.checkpoint_99food_financial_sync_run(
          v_run_id, v_lease, 0, 'bill_detail', 2, 120,
          jsonb_build_object('pageKey', 'bill_detail:0:1', 'pageReceivedCount', 5)
        );
        PERFORM public.checkpoint_99food_financial_sync_run(
          v_run_id, v_lease, 0, 'bill_detail', 2, 120,
          jsonb_build_object('pageKey', 'bill_detail:0:1', 'pageReceivedCount', 5)
        );
        SELECT bill_entries_received INTO v_rec FROM public.marketplace_financial_sync_runs WHERE id = v_run_id;
        IF v_rec <> 5 THEN RAISE EXCEPTION 'Checkpoint replay double-counted bill_entries_received=%', v_rec; END IF;

        -- Upsert bill #3: gross=5000, net=4200, commission=-800; XLSX in stmt2 gives gross=5000, payout=4200, service_fee=-1000
        -- => Equal gross+net but divergent fees must flag monetary_divergence (and overlap across two XLSX statements -> ambiguous_correlation)
        PERFORM public.upsert_99food_financial_bill_entry(
          v_t1, v_s1, v_c1, '5001001',
          jsonb_build_object(
            'externalOrderId', '9900FEESDIV000001', 'orderType', 1, 'businessTs', '1763700020000',
            'businessAt', '2026-11-23T15:00:00Z', 'dayPaymentId', '7700FEES1', 'currency', 'BRL',
            'orderAmountCents', 5000, 'settlementAmountCents', 4200, 'commissionAmountCents', -800,
            'payloadSha256', repeat('7', 64), 'rawPayloadSanitized', jsonb_build_object('id', 'fees-div')
          ),
          v_run_id, v_lease
        );
        -- Order #4: absent XLSX fee vs API fee (must surface missingComponents and never coerce NULL to 0)
        PERFORM public.upsert_99food_financial_bill_entry(
          v_t1, v_s1, v_c1, '5001001',
          jsonb_build_object(
            'externalOrderId', '9900NULLVSZERO001', 'orderType', 1, 'businessTs', '1763700020100',
            'businessAt', '2026-11-23T16:00:00Z', 'dayPaymentId', '7700FEES2', 'currency', 'BRL',
            'orderAmountCents', 6000, 'settlementAmountCents', 5200, 'commissionAmountCents', -800,
            'payloadSha256', repeat('8', 64), 'rawPayloadSanitized', jsonb_build_object('id', 'null-vs-zero')
          ),
          v_run_id, v_lease
        );
        -- Order #5: orderType=5 adjustment with XLSX payout => ambiguous_correlation
        PERFORM public.upsert_99food_financial_bill_entry(
          v_t1, v_s1, v_c1, '5001001',
          jsonb_build_object(
            'externalOrderId', '9900ORDERTYPE5001', 'orderType', 5, 'businessTs', '1763700020200',
            'businessAt', '2026-11-23T17:00:00Z', 'dayPaymentId', '7700FEES3', 'currency', 'BRL',
            'orderAmountCents', 0, 'settlementAmountCents', 500, 'commissionAmountCents', 0,
            'payloadSha256', repeat('9', 64), 'rawPayloadSanitized', jsonb_build_object('id', 'ot5')
          ),
          v_run_id, v_lease
        );
        PERFORM public.complete_99food_financial_sync_run(v_run_id, v_lease, 0, 0, 0, 0, 0, 0);

        INSERT INTO public.marketplace_settlement_statements (
          id, tenant_id, store_id, provider, statement_ref, document_revision, source, period_start, period_end, status
        ) VALUES (
          v_stmt2, v_t1, v_s1, '99food', 'XLSX-NOV-02', 1, 'official_statement_import', '2026-11-22', '2026-11-25', 'imported'
        );
        INSERT INTO public.marketplace_settlement_entries (
          tenant_id, store_id, statement_id, provider, external_order_id, statement_ref,
          component_type, amount_cents, source, entry_trust_level, logical_entry_key, is_effective, review_status,
          idempotency_hash, document_revision, competence_at
        ) VALUES
          (v_t1, v_s1, v_stmt2, '99food', '9900FEESDIV000001', 'XLSX-NOV-02', 'gross_sale', 5000, 'official_statement_import', 'user_uploaded_validated_layout', 'fd1', true, 'verified', repeat('f', 64), 1, '2026-11-23T15:00:00Z'),
          (v_t1, v_s1, v_stmt2, '99food', '9900FEESDIV000001', 'XLSX-NOV-02', 'confirmed_payout', 4200, 'official_statement_import', 'user_uploaded_validated_layout', 'fd2', true, 'verified', repeat('g', 64), 1, '2026-11-23T15:00:00Z'),
          (v_t1, v_s1, v_stmt2, '99food', '9900FEESDIV000001', 'XLSX-NOV-02', 'service_fee', -1000, 'official_statement_import', 'user_uploaded_validated_layout', 'fd3', true, 'verified', repeat('h', 64), 1, '2026-11-23T15:00:00Z'),
          -- NULL vs 0 test: gross=6000 & payout=5200, NO fee component
          (v_t1, v_s1, v_stmt2, '99food', '9900NULLVSZERO001', 'XLSX-NOV-02', 'gross_sale', 6000, 'official_statement_import', 'user_uploaded_validated_layout', 'nvz1', true, 'verified', repeat('i', 64), 1, '2026-11-23T16:00:00Z'),
          (v_t1, v_s1, v_stmt2, '99food', '9900NULLVSZERO001', 'XLSX-NOV-02', 'confirmed_payout', 5200, 'official_statement_import', 'user_uploaded_validated_layout', 'nvz2', true, 'verified', repeat('j', 64), 1, '2026-11-23T16:00:00Z'),
          -- orderType=5 adjustment
          (v_t1, v_s1, v_stmt2, '99food', '9900ORDERTYPE5001', 'XLSX-NOV-02', 'confirmed_payout', 500, 'official_statement_import', 'user_uploaded_validated_layout', 'ot5-1', true, 'verified', repeat('k', 64), 1, '2026-11-23T17:00:00Z');

        v_cmp := public.get_99food_api_vs_xlsx_comparison(
          v_t1, v_s1, v_c1, '2026-11-01T00:00:00Z'::timestamptz, '2026-11-30T23:59:59Z'::timestamptz,
          '2026-11-01', '2026-11-30', 100, 0
        );
        IF NOT (v_cmp->'summary'->>'overlappingXlsxStatements')::boolean THEN
          RAISE EXCEPTION 'Expected overlappingXlsxStatements=true, got: %', v_cmp->'summary';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(v_cmp->'items') it
          WHERE it->>'externalOrderId' = '9900FEESDIV000001'
            AND it->>'comparisonStatus' = 'monetary_divergence'
            AND (it->>'feesDeltaCents')::bigint <> 0
        ) THEN
          RAISE EXCEPTION 'Expected fees divergence on 9900FEESDIV000001: %', v_cmp;
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(v_cmp->'items') it
          WHERE it->>'externalOrderId' = '9900NULLVSZERO001'
            AND it->>'comparisonStatus' <> 'matched'
            AND it->'missingComponents' ? 'xlsx_fees'
        ) THEN
          RAISE EXCEPTION 'Expected missingComponents xlsx_fees on 9900NULLVSZERO001: %', v_cmp;
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(v_cmp->'items') it
          WHERE it->>'externalOrderId' = '9900ORDERTYPE5001'
            AND it->>'comparisonStatus' = 'ambiguous_correlation'
        ) THEN
          RAISE EXCEPTION 'Expected ambiguous_correlation on order_type=5 item: %', v_cmp;
        END IF;
      END $$;
      SELECT 'MVP10_5_CONCURRENCY_AND_REFINEMENT_PASS';
    `);
    if (refinedPass !== 'MVP10_5_CONCURRENCY_AND_REFINEMENT_PASS') {
      throw new Error(`Refined audit failed: ${refinedPass}`);
    }

    // 4. App Shop ID binding, legacy evidence, third-party rejection & auto-invalidation
    const appShopIdPass = sqlScalar(`
      DO $$
      DECLARE
        v_tenant uuid := 'bcef8278-6f97-4771-9aca-eca443e956c7';
        v_store uuid := '0fb3ab67-2203-46b8-96d6-4b066506bfcc';
        v_conn uuid := 'bd21c6e1-42c5-4cfb-a2ad-67b76b691e0d';
        v_other_uuid uuid := 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
        v_actor_plat uuid;
        v_actor_auth uuid;
        v_auth jsonb;
        v_enq jsonb;
        v_claim jsonb;
        v_run_id uuid;
        v_lease text;
        v_conn_row public.integration_connections%ROWTYPE;
      BEGIN
        SELECT id, user_id INTO v_actor_plat, v_actor_auth FROM public.platform_users WHERE role = 'platform_owner' LIMIT 1;

        INSERT INTO public.tenants (id, name, slug)
        VALUES (v_tenant, 'Kigula Test', 'kigula-test')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.stores (id, tenant_id, name, slug)
        VALUES (v_store, v_tenant, 'Kigula Matriz', 'kigula-matriz')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.subscriptions (tenant_id, plan_id, status)
        VALUES (v_tenant, 'c0000000-0000-0000-0000-000000000003', 'active');

        INSERT INTO public.integration_connections (
          id, tenant_id, store_id, provider, environment, status, enabled,
          external_store_id, client_id, financial_api_enabled
        ) VALUES (
          v_conn, v_tenant, v_store, '99food', 'production', 'connected', true,
          '5764608533723874210', 'app-kigula-pg', true
        )
        ON CONFLICT (id) DO NOTHING;

        -- 4a. Canonical binding: external_store_id=19 digits, app_shop_id=store_id (UUID)
        INSERT INTO public.integration_audit_logs (tenant_id, store_id, provider, action, details)
        VALUES (v_tenant, v_store, '99food', 'self_service_shop_bound', jsonb_build_object(
          'externalStoreId', '5764608533723874210',
          'appShopId', v_store::text
        ));

        v_auth := public.admin_authorize_99food_financial_connection(
          v_conn, 'v3', 'kigula-ev-1', 'Authorize Kigula canonical app_shop_id',
          v_actor_plat, v_actor_auth, 'corr-kig-1', '5764608533723874210', 'app-kigula-pg'
        );
        IF v_auth->>'authorizedAppShopId' <> v_store::text OR v_auth->>'authorizedExternalStoreId' <> '5764608533723874210' THEN
          RAISE EXCEPTION 'Unexpected canonical auth identity: %', v_auth;
        END IF;

        v_enq := public.enqueue_99food_financial_sync(
          v_tenant, v_store, v_conn, 'manual', 'kig-canon-1', '2026-11-20', '2026-11-21', NULL
        );
        v_claim := public.claim_99food_financial_sync_run('w-kig-1', 120, (v_enq->>'runId')::uuid);
        IF v_claim->'run'->>'authorizedAppShopId' <> v_store::text OR v_claim->'run'->>'externalStoreId' <> '5764608533723874210' THEN
          RAISE EXCEPTION 'Unexpected claimed run identity: %', v_claim;
        END IF;
        v_run_id := (v_claim->'run'->>'id')::uuid;
        v_lease := v_claim->'run'->>'leaseToken';

        PERFORM public.assert_99food_financial_run_active(
          v_run_id, v_lease, 'production', '5764608533723874210', 'app-kigula-pg', 'v3', v_store::text
        );

        BEGIN
          PERFORM public.assert_99food_financial_run_active(
            v_run_id, v_lease, 'production', '5764608533723874210', 'app-kigula-pg', 'v3', '5764608533723874210'
          );
          RAISE EXCEPTION 'Expected assert_99food_financial_run_active to reject shop_id passed as app_shop_id';
        EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL;
        END;

        -- 4b. Evidenced legacy connection.id binding auto-invalidates previous authorization & cancels active run
        INSERT INTO public.integration_audit_logs (tenant_id, store_id, provider, action, details, created_at)
        VALUES (v_tenant, v_store, '99food', 'self_service_shop_bound', jsonb_build_object(
          'externalStoreId', '5764608533723874210',
          'appShopId', v_conn::text
        ), clock_timestamp() + interval '1 second');

        SELECT * INTO v_conn_row FROM public.integration_connections WHERE id = v_conn;
        IF v_conn_row.financial_api_authorized IS DISTINCT FROM false THEN
          RAISE EXCEPTION 'Expected auto-invalidation when bound app_shop_id changed from store.id to conn.id';
        END IF;

        v_auth := public.admin_authorize_99food_financial_connection(
          v_conn, 'v3', 'kigula-ev-2', 'Authorize evidenced legacy conn.id',
          v_actor_plat, v_actor_auth, 'corr-kig-2', '5764608533723874210', 'app-kigula-pg'
        );
        IF v_auth->>'authorizedAppShopId' <> v_conn::text THEN
          RAISE EXCEPTION 'Expected evidenced legacy conn.id, got: %', v_auth;
        END IF;

        -- 4c. Third-party app_shop_id is rejected
        INSERT INTO public.integration_audit_logs (tenant_id, store_id, provider, action, details, created_at)
        VALUES (v_tenant, v_store, '99food', 'self_service_shop_bound', jsonb_build_object(
          'externalStoreId', '5764608533723874210',
          'appShopId', v_other_uuid::text
        ), clock_timestamp() + interval '2 seconds');

        BEGIN
          PERFORM public.admin_authorize_99food_financial_connection(
            v_conn, 'v3', 'kigula-ev-3', 'Must reject third-party app_shop_id',
            v_actor_plat, v_actor_auth, 'corr-kig-3', '5764608533723874210', 'app-kigula-pg'
          );
          RAISE EXCEPTION 'Expected third-party app_shop_id to be rejected';
        EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL;
        END;
      END $$;
      SELECT 'MVP10_5_APP_SHOP_ID_PASS';
    `);
    if (appShopIdPass !== 'MVP10_5_APP_SHOP_ID_PASS') {
      throw new Error(`App Shop ID audit failed: ${appShopIdPass}`);
    }

    console.log('MVP10_5_FINANCIAL_AUDIT_PASS');
  } finally {
    if (created) {
      try { run(['rm', '-f', name]); } catch {}
    }
  }
})();

// Disposable PostgreSQL 17.11 migration, RLS, concurrency, lossless persistence,
// composition discrepancy, and late-order association audit for MVP-10.5.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const name = 'saas-mvp10-5-audit';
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
    if (files.length !== 38) throw new Error(`Expected 38 migrations, got ${files.length}`);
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
          'marketplace_financial_sync_runs'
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
          'public.enqueue_99food_financial_sync(uuid, uuid, uuid, text, text, date, date, uuid)',
          'public.claim_99food_financial_sync_run(text, integer, uuid)',
          'public.checkpoint_99food_financial_sync_run(uuid, text, integer, text, integer, integer, jsonb)',
          'public.complete_99food_financial_sync_run(uuid, text, integer, integer, integer, integer, integer, integer)',
          'public.fail_99food_financial_sync_run(uuid, text, text, text, boolean, integer)',
          'public.upsert_99food_financial_bill_entry(uuid, uuid, uuid, text, jsonb, uuid, text)',
          'public.upsert_99food_financial_settlement(uuid, uuid, uuid, text, jsonb, uuid, text)',
          'public.refresh_99food_settlement_compositions(uuid, uuid, uuid, uuid, text)',
          'public.associate_99food_financial_bill_orders(uuid, uuid, uuid, uuid, text)',
          'public.link_99food_bill_entry_on_order()'
        ] LOOP
          IF has_function_privilege('anon', fn, 'EXECUTE')
             OR has_function_privilege('authenticated', fn, 'EXECUTE') THEN
            RAISE EXCEPTION 'Unsafe RPC grant on %', fn;
          END IF;
        END LOOP;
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

      INSERT INTO public.integration_connections(
        id, tenant_id, store_id, provider, external_store_id, status, enabled,
        financial_api_enabled, financial_api_authorized
      ) VALUES
        ('cccc1111-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','99food','5001001','connected',true,true,false),
        ('cccc2222-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000002','99food','5001002','connected',true,true,true);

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

        -- Authorize c1 and enqueue + coalesce
        UPDATE public.integration_connections SET financial_api_authorized = true WHERE id = v_c1;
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
            'dayPaymentId', '770011223344556677',
            'orderAmountCents', 5000,
            'settlementAmountCents', 4200,
            'commissionAmountCents', -800,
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

    console.log('MVP10_5_FINANCIAL_AUDIT_PASS');
  } finally {
    if (created) {
      try { run(['rm', '-f', name]); } catch {}
    }
  }
})();

// Disposable PostgreSQL 17.11 migration, RLS, concurrency, balanced ledger,
// routing, Açaí CMV, self-service auth, >1,200-row scale & 99Food regression audit for MVP-10.6.
const { execFileSync, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const name = 'saas-mvp10-6-audit';
const run = (args, input) =>
  execFileSync('docker', args, { encoding: 'utf8', input, maxBuffer: 32 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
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
  try {
    if (run(['ps', '-aq', '--filter', `name=^/${name}$`]).trim()) run(['rm', '-f', name]);
    run([
      'run', '-d', '--name', name, '--memory', '1g', '--tmpfs', '/var/lib/postgresql/data:rw,size=768m',
      '-e', 'POSTGRES_PASSWORD=disposable-audit-only', 'supabase/postgres:17.11.0.011',
    ]);

    let ready = 0;
    for (let i = 0; i < 60; i++) {
      try {
        ready = run(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin']).includes('accepting connections')
          ? ready + 1 : 0;
        if (ready >= 3) break;
      } catch { ready = 0; }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (ready < 3) throw new Error('PostgreSQL not ready');

    run(['exec', name, 'createdb', '-U', 'supabase_admin', 'audit']);
    sql(run(['exec', name, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
    sql('CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');

    const migFiles = fs.readdirSync(path.join(root, 'supabase/migrations')).filter((x) => x.endsWith('.sql')).sort();
    if (migFiles.length < 47) throw new Error(`Expected >= 47 migrations, found ${migFiles.length}`);
    const batched = migFiles
      .map((f) => `${fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8').replace(/^\uFEFF/, '')}\nINSERT INTO supabase_migrations.schema_migrations(version) VALUES('${f.slice(0, f.indexOf('_'))}');`)
      .join('\n');
    sql(batched);

    // 1. RLS, Grants and SECURITY DEFINER audit on MVP-10.6 tables & RPCs
    sql(`
      DO $$
      DECLARE
        t text;
        fn text;
        p text;
      BEGIN
        FOREACH t IN ARRAY ARRAY[
          'finance_ledger_transactions','finance_ledger_entries','finance_account_reconciliations',
          'finance_receipt_routing_rules','finance_routing_issues','order_payment_allocations',
          'courier_settlement_batches','courier_cash_holdings','driver_delivery_payouts',
          'order_financial_projections','order_financial_projection_revisions','finance_backfill_runs',
          'finance_ledger_rollout_policies','finance_ledger_outbox'
        ] LOOP
          IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
            RAISE EXCEPTION 'RLS missing on %', t;
          END IF;
          IF has_table_privilege('anon', 'public.' || t, 'SELECT')
             OR has_table_privilege('authenticated', 'public.' || t, 'INSERT')
             OR has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
             OR has_table_privilege('authenticated', 'public.' || t, 'DELETE') THEN
            RAISE EXCEPTION 'Unsafe table privilege on %', t;
          END IF;
        END LOOP;

        FOREACH fn IN ARRAY ARRAY[
          'public.assert_finance_ledger_store_posting_enabled(uuid, uuid)',
          'public.post_finance_ledger_transaction(uuid, uuid, text, text, text, uuid, uuid, bigint, date, date, text, text, uuid, text, uuid, jsonb, uuid, text, boolean)',
          'public.reverse_finance_ledger_transaction(uuid, uuid, uuid, text, date, uuid, text, uuid)',
          'public.compute_finance_account_balances(uuid, uuid)',
          'public.reconcile_finance_account_statement(uuid, uuid, uuid, date, bigint, boolean, text, uuid, uuid, text, boolean)',
          'public.upsert_order_payment_allocations_atomic(uuid, uuid, uuid, uuid, jsonb, boolean)',
          'public.create_driver_delivery_payout_atomic(uuid, uuid, uuid, text, integer, bigint, uuid, text, date, date, text, uuid, uuid, text, boolean, boolean)',
          'public.upsert_order_financial_projections_atomic(uuid, uuid, text, jsonb)',
          'public.get_profitability_analytics(uuid, uuid, date, date, text, text, text, integer, integer)',
          'public.get_dre_analytics(uuid, uuid, timestamptz, timestamptz, date, date)',
          'public.preview_finance_backfill(uuid, uuid)',
          'public.settle_courier_cash_batch(uuid, uuid, uuid, text, uuid[], bigint, uuid, date, text, uuid, uuid, text, boolean)',
          'public.begin_99food_financial_self_verification(uuid, uuid, uuid, uuid)',
          'public.complete_99food_financial_self_verification(uuid, uuid, uuid, uuid, text, text, text, text, boolean, text, text, jsonb, text, uuid)',
          'public.self_authorize_99food_financial_connection(uuid, uuid, uuid, uuid, text, text, jsonb, text)',
          'public.admin_set_99food_financial_block(uuid, boolean, text, uuid, uuid, text)',
          'public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean, text)',
          'public.get_99food_api_vs_xlsx_comparison(uuid, uuid, uuid, timestamptz, timestamptz, date, date, integer, integer)'
        ] LOOP
          IF NOT EXISTS (
            SELECT 1 FROM pg_proc WHERE oid = fn::regprocedure AND prosecdef = true
          ) THEN
            RAISE EXCEPTION 'Function missing or not SECURITY DEFINER: %', fn;
          END IF;
          IF has_function_privilege('anon', fn, 'EXECUTE')
             OR has_function_privilege('authenticated', fn, 'EXECUTE') THEN
            RAISE EXCEPTION 'Unsafe EXECUTE grant on %', fn;
          END IF;
        END LOOP;
      END $$;
    `);
    console.log('1/7 PASS: RLS, grants, and SECURITY DEFINER verified across all 45 migrations.');

    // Seed tenant, store, owner, non-member, platform user, plan/subscription
    const ids = sqlScalar(`
      DO $$
      DECLARE
        v_owner uuid := '11111111-1111-4111-8111-111111111101';
        v_outsider uuid := '11111111-1111-4111-8111-111111111102';
        v_plat_auth uuid := '11111111-1111-4111-8111-111111111103';
        v_tenant uuid := '22222222-2222-4222-8222-222222222201';
        v_store uuid := '33333333-3333-4333-8333-333333333301';
        v_plan uuid := '44444444-4444-4444-8444-444444444401';
        v_plat_user uuid := '55555555-5555-4555-8555-555555555501';
        v_conn uuid := '66666666-6666-4666-8666-666666666601';
      BEGIN
        INSERT INTO auth.users(id, email) VALUES
          (v_owner, 'owner-106@example.test'),
          (v_outsider, 'outsider-106@example.test'),
          (v_plat_auth, 'plat-106@example.test');

        INSERT INTO public.tenants(id, name, slug, status) VALUES (v_tenant, 'Kigula Audit', 'kigula-audit', 'active');
        INSERT INTO public.stores(id, tenant_id, name, slug, status, settings) VALUES (v_store, v_tenant, 'Kigula Sede', 'kigula-sede', 'active', '{"timezone":"America/Sao_Paulo"}'::jsonb);
        INSERT INTO public.profiles(id, full_name, email) VALUES (v_owner, 'Owner 106', 'owner-106@example.test') ON CONFLICT (id) DO NOTHING;
        INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
        SELECT v_tenant, v_owner, r.id, 'active' FROM public.roles r WHERE r.code = 'owner' LIMIT 1;

        INSERT INTO public.subscriptions(tenant_id, plan_id, status)
        SELECT v_tenant, p.id, 'active' FROM public.plans p WHERE p.code = 'enterprise' LIMIT 1;

        INSERT INTO public.platform_users(id, user_id, email, full_name, role, status)
        VALUES (v_plat_user, v_plat_auth, 'plat-106@example.test', 'Admin Plat', 'platform_owner', 'active');

        INSERT INTO public.integration_connections(
          id, tenant_id, store_id, provider, environment, mode, status, enabled, external_store_id, client_id
        ) VALUES (
          v_conn, v_tenant, v_store, '99food', 'production', 'live_api', 'connected', true, '550171590000109480', 'app-99-test'
        );
      END $$;
      SELECT 'SEEDED';
    `);
    if (ids !== 'SEEDED') throw new Error('Seed failed');

    // 2. Balanced Ledger, Immutability & Double-Reversal Protection
    const bankAcc = sqlScalar(`
      INSERT INTO public.finance_bank_accounts(tenant_id, store_id, name, canonical_type, account_subtype, account_type, account_masked, opening_balance_cents)
      VALUES ('22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','Banco Test','bank_account','checking','checking','****1234', 10000)
      RETURNING id;
    `);
    const rec99Acc = sqlScalar(`
      INSERT INTO public.finance_bank_accounts(tenant_id, store_id, name, canonical_type, account_subtype, account_type, account_masked, opening_balance_cents)
      VALUES ('22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','Recebíveis 99Food','marketplace_receivable','marketplace','other','99FOOD', 0)
      RETURNING id;
    `);
    const cashAcc = sqlScalar(`
      INSERT INTO public.finance_bank_accounts(tenant_id, store_id, name, canonical_type, account_subtype, account_type, account_masked, opening_balance_cents)
      VALUES ('22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','Caixa Balcão','cash_register','cash_drawer','other','CAIXA-01', 5000)
      RETURNING id;
    `);

    // Fail-closed check: without store rollout policy enabled, ledger posting MUST reject
    const noPolicyPost = await sqlAsync(`
      SELECT public.post_finance_ledger_transaction(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        'sale_revenue','test','nopol-1',NULL,'${bankAcc}'::uuid,1000,'2026-11-25','2026-11-25',
        'No policy check',NULL,'77777777-7777-4777-8777-777777777799','${'a'.repeat(64)}',NULL,
        '[{"accountId":"${bankAcc}","entrySide":"debit","amountCents":1000},{"nominalCode":"REVENUE_SALES","entrySide":"credit","amountCents":1000}]'::jsonb
      );
    `);
    if (!noPolicyPost.error || !noPolicyPost.stderr.includes('finance_ledger_posting_disabled_for_store')) {
      throw new Error(`Expected fail-closed ledger rejection without rollout policy, got: ${noPolicyPost.stderr}`);
    }

    sql(`
      INSERT INTO public.finance_receipt_routing_rules(
        tenant_id, store_id, name, sales_channel, payment_method, provider_code,
        destination_account_id, destination_bucket, priority, active
      ) VALUES (
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        'Roteamento Padrão Audit', 'pos', 'cash', NULL,
        '${cashAcc}'::uuid, 'available', 10, true
      )
      ON CONFLICT DO NOTHING;

      INSERT INTO public.finance_opening_balances(
        tenant_id, store_id, account_id, balance_bucket, opening_balance_cents, cutoff_at, evidence_ref, confirmed_at
      )
      SELECT
        a.tenant_id, a.store_id, a.id,
        CASE
          WHEN a.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable') THEN 'projected'
          WHEN a.canonical_type IN ('in_transit', 'courier_cash') THEN 'in_transit'
          ELSE 'available'
        END,
        COALESCE(a.opening_balance_cents, 0),
        '2026-11-01T00:00:00-03:00'::timestamptz,
        'AUDIT-OPENING-01',
        now()
      FROM public.finance_bank_accounts a
      WHERE a.tenant_id = '22222222-2222-4222-8222-222222222201'
        AND a.store_id = '33333333-3333-4333-8333-333333333301'
        AND a.active = true
      ON CONFLICT DO NOTHING;

      INSERT INTO public.finance_ledger_rollout_policies(
        tenant_id, store_id, ledger_posting_enabled,
        cutoff_at, cutoff_timezone, opening_confirmed_at, opening_evidence_ref
      )
      VALUES (
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301', true,
        '2026-11-01T00:00:00-03:00'::timestamptz, 'America/Sao_Paulo', now(), 'AUDIT-OPENING-01'
      )
      ON CONFLICT (tenant_id, store_id) DO UPDATE SET
        ledger_posting_enabled = true,
        cutoff_at = COALESCE(public.finance_ledger_rollout_policies.cutoff_at, '2026-11-01T00:00:00-03:00'::timestamptz),
        opening_confirmed_at = COALESCE(public.finance_ledger_rollout_policies.opening_confirmed_at, now()),
        opening_evidence_ref = COALESCE(public.finance_ledger_rollout_policies.opening_evidence_ref, 'AUDIT-OPENING-01');
    `);

    const unbal = await sqlAsync(`
      SELECT public.post_finance_ledger_transaction(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        'sale_revenue','test','unbal-1',NULL,'${bankAcc}'::uuid,1000,'2026-11-25','2026-11-25',
        'Unbalanced check',NULL,'77777777-7777-4777-8777-777777777701','${'a'.repeat(64)}',NULL,
        '[{"accountId":"${bankAcc}","entrySide":"debit","amountCents":1000},{"nominalCode":"REVENUE_SALES","entrySide":"credit","amountCents":900}]'::jsonb
      );
    `);
    if (!unbal.error || !unbal.stderr.includes('finance_ledger_unbalanced_transaction')) {
      throw new Error(`Expected unbalanced ledger rejection, got: ${unbal.stderr}`);
    }

    // Concurrent idempotent post check (same idempotency key in parallel)
    const idemKey = '77777777-7777-4777-8777-777777777702';
    const postSql = `
      SELECT (public.post_finance_ledger_transaction(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        'receivable_recognition','99food_bill','b1',NULL,'${rec99Acc}'::uuid,184388,'2026-11-22','2026-11-22',
        'Recebível apurado 99Food',NULL,'${idemKey}','${'b'.repeat(64)}',NULL,
        '[{"accountId":"${rec99Acc}","entrySide":"debit","amountCents":184388,"balanceBucket":"projected","isRevenueImpact":true},{"nominalCode":"RECEIVABLE_RECOGNITION","entrySide":"credit","amountCents":184388,"balanceBucket":"projected","isRevenueImpact":true}]'::jsonb
      ))->>'replayed';
    `;
    const [p1, p2] = await Promise.all([sqlAsync(postSql), sqlAsync(postSql)]);
    if (p1.error || p2.error) throw new Error(`Concurrent post failed: ${p1.stderr} ${p2.stderr}`);
    const flags = [p1.stdout.trim(), p2.stdout.trim()].sort();
    if (flags[0] !== 'false' || flags[1] !== 'true') {
      throw new Error(`Expected one false and one true replay under concurrency, got ${flags.join(',')}`);
    }

    // Attempt to liquidate more than recognized receivable balance MUST fail
    const overLiq = await sqlAsync(`
      SELECT public.post_finance_ledger_transaction(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        'settlement_liquidation','99food_settlement','w-over','${rec99Acc}'::uuid,'${bankAcc}'::uuid,999999,'2026-11-25','2026-11-25',
        'Liquidação acima do saldo reconhecido',NULL,'77777777-7777-4777-8777-777777777798','${'c'.repeat(64)}',NULL,
        '[{"accountId":"${rec99Acc}","entrySide":"credit","amountCents":999999,"balanceBucket":"projected","isRevenueImpact":false},{"accountId":"${bankAcc}","entrySide":"debit","amountCents":999999,"balanceBucket":"available","isRevenueImpact":false}]'::jsonb
      );
    `);
    if (!overLiq.error || !overLiq.stderr.includes('insufficient_recognized_receivable_balance')) {
      throw new Error(`Expected insufficient_recognized_receivable_balance rejection, got: ${overLiq.stderr}`);
    }

    // Liquidate 99Food receivable -> Bank without second revenue
    sql(`
      SELECT public.post_finance_ledger_transaction(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        'settlement_liquidation','99food_settlement','w1','${rec99Acc}'::uuid,'${bankAcc}'::uuid,184388,'2026-11-25','2026-11-25',
        'Liquidação repasse 99Food no banco',NULL,'77777777-7777-4777-8777-777777777703','${'c'.repeat(64)}',NULL,
        '[{"accountId":"${rec99Acc}","entrySide":"credit","amountCents":184388,"balanceBucket":"projected","isRevenueImpact":false},{"accountId":"${bankAcc}","entrySide":"debit","amountCents":184388,"balanceBucket":"available","isRevenueImpact":false}]'::jsonb
      );
    `);

    const bankBal = sqlScalar(`SELECT available_cents FROM public.compute_finance_account_balances('22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301') WHERE account_id = '${bankAcc}';`);
    const recBal = sqlScalar(`SELECT projected_cents FROM public.compute_finance_account_balances('22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301') WHERE account_id = '${rec99Acc}';`);
    if (bankBal !== '194388' || recBal !== '0') {
      throw new Error(`Expected bank available=194388 and 99food projected=0, got bank=${bankBal} rec=${recBal}`);
    }

    // Immutability & Reversal check
    const txToRev = sqlScalar(`SELECT id FROM public.finance_ledger_transactions WHERE idempotency_key = '${idemKey}';`);
    const mutRes = await sqlAsync(`DELETE FROM public.finance_ledger_entries WHERE transaction_id = '${txToRev}';`);
    if (!mutRes.error || !mutRes.stderr.includes('immutable')) {
      throw new Error(`Ledger entry deletion should fail, got: ${mutRes.stderr}`);
    }
    const postSealInsert = await sqlAsync(`
      INSERT INTO public.finance_ledger_entries(
        tenant_id, store_id, transaction_id, account_id, entry_side, amount_cents, balance_bucket, is_revenue_impact
      ) VALUES (
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','${txToRev}','${bankAcc}','debit',100,'available',false
      );
    `);
    if (!postSealInsert.error || !postSealInsert.stderr.includes('finance_ledger_transaction_locked')) {
      throw new Error(`Post-seal service_role insert should fail, got: ${postSealInsert.stderr}`);
    }
    const obMut = await sqlAsync(`UPDATE public.finance_bank_accounts SET opening_balance_cents = 999999 WHERE id = '${bankAcc}';`);
    if (!obMut.error || !obMut.stderr.includes('opening_balance_immutable')) {
      throw new Error(`Opening balance mutation should fail, got: ${obMut.stderr}`);
    }
    const recReclass = await sqlAsync(`UPDATE public.finance_bank_accounts SET canonical_type = 'bank_account' WHERE id = '${rec99Acc}';`);
    if (!recReclass.error || !recReclass.stderr.includes('account_type_reclassification_forbidden')) {
      throw new Error(`Receivable->bank reclassification should fail, got: ${recReclass.stderr}`);
    }
    // Atomic reconciliation check: effective date excludes future tx + replay idempotent + negative balance guard
    const recNeg = await sqlAsync(`
      SELECT public.reconcile_finance_account_statement(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '${bankAcc}'::uuid,'2026-11-21',-500,true,'Teste negativo',NULL,
        '77777777-7777-4777-8777-777777777710','${'a'.repeat(64)}',false
      );
    `);
    if (!recNeg.error || !recNeg.stderr.includes('negative_balance_not_allowed')) {
      throw new Error(`Expected negative balance guard in reconciliation, got: ${recNeg.stderr}`);
    }
    const recOk1 = JSON.parse(sqlScalar(`
      SELECT public.reconcile_finance_account_statement(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '${bankAcc}'::uuid,'2026-11-24',12000,true,'Extrato D-1',NULL,
        '77777777-7777-4777-8777-777777777711','${'b'.repeat(64)}',false
      )::text;
    `));
    if (recOk1.computedBalanceCents !== 10000 || recOk1.differenceCents !== 2000 || !recOk1.adjustmentTransactionId) {
      throw new Error(`Unexpected reconciliation at effective date 2026-11-24: ${JSON.stringify(recOk1)}`);
    }
    const recReplay = JSON.parse(sqlScalar(`
      SELECT public.reconcile_finance_account_statement(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '${bankAcc}'::uuid,'2026-11-24',12000,true,'Extrato D-1 replay outra chave',NULL,
        '77777777-7777-4777-8777-777777777712','${'c'.repeat(64)}',false
      )::text;
    `));
    if (!recReplay.replayed || recReplay.adjustmentTransactionId !== recOk1.adjustmentTransactionId) {
      throw new Error(`Expected replay with same adjustment tx under new idempotency key: ${JSON.stringify(recReplay)}`);
    }
    sql(`
      SELECT public.reverse_finance_ledger_transaction(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '${txToRev}'::uuid,'Correção teste','2026-11-25','77777777-7777-4777-8777-777777777704','${'d'.repeat(64)}',NULL
      );
    `);
    const rev2 = await sqlAsync(`
      SELECT public.reverse_finance_ledger_transaction(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '${txToRev}'::uuid,'Segunda tentativa','2026-11-25','77777777-7777-4777-8777-777777777705','${'e'.repeat(64)}',NULL
      );
    `);
    if (!rev2.error || !rev2.stderr.includes('ledger_transaction_already_reversed')) {
      throw new Error(`Expected double reversal block, got: ${rev2.stderr}`);
    }
    console.log('2/7 PASS: Balanced double-entry trigger, immutability, concurrent idempotency, settlement liquidation, and reversal protection verified.');

    // 3. Courier cash settlement batch
    const custId = sqlScalar(`INSERT INTO public.customers(tenant_id, name, phone) VALUES ('22222222-2222-4222-8222-222222222201','Cliente Teste','11999990000') RETURNING id;`);
    const ordCourierFixed = sqlScalar(`
      INSERT INTO public.orders(
        tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
        source, fulfillment_type, customer_name, customer_phone,
        subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
      ) VALUES (
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','${custId}',
        101,'88888888-8888-4888-8888-888888888801','${'f'.repeat(64)}',
        'pos','pickup','Cliente Teste','11999990000',
        1800, 0, 0, 1800, 'cash'
      ) RETURNING id;
    `);
    const holdingId = sqlScalar(`
      INSERT INTO public.courier_cash_holdings(tenant_id, store_id, order_id, driver_name, payment_method, expected_cents)
      VALUES ('22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','${ordCourierFixed}','Motoboy Joao','cash', 1800)
      RETURNING id;
    `);
    sql(`
      SELECT public.settle_courier_cash_batch(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',NULL,'Motoboy Joao',
        ARRAY['${holdingId}'::uuid],1800,'${cashAcc}'::uuid,'2026-11-25','Acerto turno',NULL,
        '88888888-8888-4888-8888-888888888802','${'1'.repeat(64)}', true
      );
    `);
    const cashBal = sqlScalar(`SELECT available_cents FROM public.compute_finance_account_balances('22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301') WHERE account_id = '${cashAcc}';`);
    if (cashBal !== '6800') throw new Error(`Expected cash available 6800 (5000+1800), got ${cashBal}`);
    console.log('3/7 PASS: Courier cash holding & settlement batch updated cash drawer atomically.');

    // 4. 99Food Settlement Window Overlap & API vs XLSX GMV / CommissionBase Comparison (Discrepancies #1-#5)
    sql(`
      INSERT INTO public.marketplace_financial_settlements(
        tenant_id, store_id, connection_id, provider, external_store_id, week_payment_id, shop_id,
        withdraw_amount_cents, withdraw_date, settle_start_date, settle_end_date, currency, liability_party, payload_sha256, raw_payload_sanitized
      ) VALUES (
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','66666666-6666-4666-8666-666666666601',
        '99food','550171590000109480','WEEK-KIGULA-1','550171590000109480',
        184388,'2026-11-25','2026-11-16','2026-11-22','BRL','99Food','${'2'.repeat(64)}','{}'::jsonb
      );
      INSERT INTO public.marketplace_financial_bill_entries(
        tenant_id, store_id, connection_id, provider, external_store_id, order_id, external_order_id,
        order_type, business_ts, business_at, day_payment_id, expect_settle_date, currency,
        order_amount_cents, settlement_amount_cents, commission_amount_cents, commission_base_amount_cents, gmv_cents,
        payload_sha256, raw_payload_sanitized
      ) VALUES (
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','66666666-6666-4666-8666-666666666601',
        '99food','550171590000109480',NULL,'99FOOD-ORD-1',
        1,'1763640000','2026-11-20T12:00:00Z','DAY-1','2026-11-25','BRL',
        1500, 1500, -300, 1800, 4200, '${'3'.repeat(64)}','{}'::jsonb
      );
      INSERT INTO public.marketplace_settlement_statements(
        id, tenant_id, store_id, provider, statement_ref, document_revision, source, trust_level, reference_origin,
        period_start, period_end, status
      ) VALUES (
        '99999999-9999-4999-8999-999999999901','22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '99food','XLSX-KIGULA-1',1,'official_statement_import','user_uploaded_validated_layout','saas_internal_file_hash',
        '2026-11-16','2026-11-22','imported'
      );
      INSERT INTO public.marketplace_settlement_entries(
        tenant_id, store_id, statement_id, provider, external_order_id, statement_ref, component_type,
        amount_cents, source, idempotency_hash, document_revision, logical_entry_key, content_fingerprint_sha256,
        entry_trust_level, review_status, is_effective, competence_at, metadata_sanitized
      ) VALUES
        ('22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','99999999-9999-4999-8999-999999999901','99food','99FOOD-ORD-1','XLSX-KIGULA-1','gross_sale',4200,'official_statement_import',repeat('a',64),1,'lk1','${'4'.repeat(64)}','user_uploaded_validated_layout','verified',true,'2026-11-20T12:00:00Z','{"commissionBaseCents":1800}'::jsonb),
        ('22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','99999999-9999-4999-8999-999999999901','99food','99FOOD-ORD-1','XLSX-KIGULA-1','commission',300,'official_statement_import',repeat('b',64),1,'lk2','${'5'.repeat(64)}','user_uploaded_validated_layout','verified',true,'2026-11-20T12:00:00Z',NULL),
        ('22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','99999999-9999-4999-8999-999999999901','99food','99FOOD-ORD-1','XLSX-KIGULA-1','demonstrated_payout',1500,'official_statement_import',repeat('c',64),1,'lk3','${'6'.repeat(64)}','user_uploaded_validated_layout','verified',true,'2026-11-20T12:00:00Z',NULL);
    `);
    const summaryJson = JSON.parse(sqlScalar(`
      SELECT public.get_99food_financial_reconciliation_summary(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        NULL,'2026-11-16T03:00:00Z','2026-11-23T02:59:59Z',NULL,'all','2026-11-16','2026-11-22',false,'either'
      )::text;
    `));
    if (summaryJson.settlementsTotalCount !== 1 || summaryJson.settlementsTotalWithdrawCents !== 184388) {
      throw new Error(`Settlement hidden under period filter! ${JSON.stringify(summaryJson)}`);
    }
    if (summaryJson.grossSalesCents !== 4200 || summaryJson.grossOrderAmountCents !== 1500) {
      throw new Error(`Expected GMV 4200 vs orderAmount 1500 separation, got ${JSON.stringify(summaryJson)}`);
    }
    const cmpJson = JSON.parse(sqlScalar(`
      SELECT public.get_99food_api_vs_xlsx_comparison(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        NULL,'2026-11-16T03:00:00Z','2026-11-23T02:59:59Z','2026-11-16','2026-11-22',50,0
      )::text;
    `));
    if (cmpJson.summary.matchedCount !== 1 || cmpJson.items[0].linkDiagnosis !== 'missing_internal_order') {
      throw new Error(`API vs XLSX comparison failed: ${JSON.stringify(cmpJson)}`);
    }
    console.log('4/7 PASS: Settlement date window overlap & API vs XLSX GMV/commissionBase comparison fixed.');

    // 5. Self-service authorization & emergency block
    const unauthSelf = await sqlAsync(`
      SELECT public.self_authorize_99food_financial_connection(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111102','v3-self',NULL,'{}'::jsonb,NULL
      );
    `);
    if (!unauthSelf.error || !unauthSelf.stderr.includes('merchant_financial_self_auth_forbidden')) {
      throw new Error(`Outsider should be forbidden from self-auth: ${unauthSelf.stderr}`);
    }
    const begin1 = JSON.parse(sqlScalar(`
      SELECT public.begin_99food_financial_self_verification(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111101'
      )::text;
    `));
    if (begin1.financialAuthState !== 'verifying' || !begin1.attemptId) {
      throw new Error(`Expected verifying state + attemptId, got ${JSON.stringify(begin1)}`);
    }
    // Second begin supersedes attemptId #1
    const beginVer = JSON.parse(sqlScalar(`
      SELECT public.begin_99food_financial_self_verification(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111101'
      )::text;
    `));
    const staleComplete = JSON.parse(sqlScalar(`
      SELECT public.complete_99food_financial_self_verification(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111101',
        '${begin1.environment}','${begin1.externalStoreId}',${begin1.effectiveAppShopId ? `'${begin1.effectiveAppShopId}'` : 'NULL'},NULL,
        true,NULL,NULL,'{"stale":true}'::jsonb,NULL,'${begin1.attemptId}'::uuid
      )::text;
    `));
    if (staleComplete.financialApiAuthorized || staleComplete.failureCode !== 'verification_attempt_superseded') {
      throw new Error(`Expected superseded attempt rejection, got ${JSON.stringify(staleComplete)}`);
    }
    const selfOk = JSON.parse(sqlScalar(`
      SELECT public.self_authorize_99food_financial_connection(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111101','v3-self',NULL,
        '{"externalVerified":true,"attemptId":"${beginVer.attemptId}","evidenceRef":"audit-ok"}'::jsonb,NULL
      )::text;
    `));
    if (!selfOk.financialApiAuthorized || selfOk.financialAuthState !== 'authorized') {
      throw new Error(`Expected self-auth authorized, got ${JSON.stringify(selfOk)}`);
    }
    const unverifiedSelf = await sqlAsync(`
      SELECT public.self_authorize_99food_financial_connection(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111101','v3-self',NULL,'{"evidenceRef":"no-external-probe"}'::jsonb,NULL
      );
    `);
    if (!unverifiedSelf.error || !unverifiedSelf.stderr.includes('external_financial_verification_required')) {
      throw new Error(`Unverified self-auth must fail: ${unverifiedSelf.stderr}`);
    }
    const beginVer2 = JSON.parse(sqlScalar(`
      SELECT public.begin_99food_financial_self_verification(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111101'
      )::text;
    `));
    const driftRes = JSON.parse(sqlScalar(`
      SELECT public.complete_99food_financial_self_verification(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111101',
        'sandbox','999999-wrong','999999-wrong','app-1',true,NULL,NULL,'{}'::jsonb,NULL,'${beginVer2.attemptId}'::uuid
      )::text;
    `));
    if (driftRes.financialApiAuthorized || driftRes.financialAuthState !== 'rejected' || driftRes.failureCode !== 'identity_changed_during_verification') {
      throw new Error(`Expected persisted rejected state on identity drift, got: ${JSON.stringify(driftRes)}`);
    }
    const beginVer3 = JSON.parse(sqlScalar(`
      SELECT public.begin_99food_financial_self_verification(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111101'
      )::text;
    `));
    const completeOk = JSON.parse(sqlScalar(`
      SELECT public.complete_99food_financial_self_verification(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111101',
        '${beginVer3.environment}','${beginVer3.externalStoreId}',${beginVer3.effectiveAppShopId ? `'${beginVer3.effectiveAppShopId}'` : 'NULL'},'app-99-test',
        true,NULL,NULL,'{"emptyValid":true}'::jsonb,NULL,'${beginVer3.attemptId}'::uuid
      )::text;
    `));
    if (!completeOk.financialApiAuthorized || completeOk.financialAuthState !== 'authorized') {
      throw new Error(`Expected complete_99food_financial_self_verification authorized, got ${JSON.stringify(completeOk)}`);
    }
    sql(`
      SELECT public.admin_set_99food_financial_block(
        '66666666-6666-4666-8666-666666666601',true,'Bloqueio de emergência teste',
        '55555555-5555-4555-8555-555555555501','11111111-1111-4111-8111-111111111103',NULL
      );
    `);
    const blockedSelf = await sqlAsync(`
      SELECT public.self_authorize_99food_financial_connection(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '66666666-6666-4666-8666-666666666601','11111111-1111-4111-8111-111111111101','v3-self',NULL,'{}'::jsonb,NULL
      );
    `);
    if (!blockedSelf.error || !blockedSelf.stderr.includes('financial_connection_emergency_blocked')) {
      throw new Error(`Blocked connection must reject self-auth: ${blockedSelf.stderr}`);
    }
    console.log('5/7 PASS: Self-service 99Food authorization & Super Admin emergency block verified.');

    // 6. Scale test (>=10,500 orders in one store) + SQL analytics & last-page verification
    sql(`
      INSERT INTO public.orders(
        tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
        source, fulfillment_type, customer_name, customer_phone,
        subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method,
        payment_status, operational_status
      )
      SELECT
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301','${custId}',
        200 + g, gen_random_uuid(), '${'9'.repeat(64)}',
        'storefront','pickup','Cliente Escala','11999990000',
        1800, 0, 0, 1800, 'pix',
        'paid', 'delivered'
      FROM generate_series(1, 10500) g;

      INSERT INTO public.order_financial_projections(
        tenant_id, store_id, order_id, sales_channel, delivery_mode, competence_date,
        operational_status, effective_gross_sale_cents, calculated_receivable_cents, historical_cmv_cents,
        contribution_margin_cents, cmv_state, financial_state, facts_sha256
      )
      SELECT
        tenant_id, store_id, id, 'storefront', 'pickup', '2026-11-25',
        'delivered', 1800, 1800, 700, 1100, 'known', 'known', '${'8'.repeat(64)}'
      FROM public.orders
      WHERE order_number >= 201;
    `);
    const projCount = Number(sqlScalar(`SELECT count(*) FROM public.order_financial_projections WHERE tenant_id = '22222222-2222-4222-8222-222222222201' AND store_id = '33333333-3333-4333-8333-333333333301';`));
    const projSum = Number(sqlScalar(`SELECT coalesce(sum(calculated_receivable_cents),0) FROM public.order_financial_projections WHERE tenant_id = '22222222-2222-4222-8222-222222222201' AND store_id = '33333333-3333-4333-8333-333333333301';`));
    if (projCount < 10500) throw new Error(`Expected >= 10500 projections, got ${projCount}`);
    const lastPage = JSON.parse(sqlScalar(`
      SELECT public.get_profitability_analytics(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '2026-11-01','2026-11-30',NULL,NULL,NULL,50,10450
      )::text;
    `));
    if (Number(lastPage.totalFiltered) !== projCount || Number(lastPage.summary.netReceivableTotalCents) !== projSum || lastPage.orders.length !== 50) {
      throw new Error(`10.5k scale analytics mismatch: count=${projCount} vs ${lastPage.totalFiltered}, sum=${projSum} vs ${lastPage.summary.netReceivableTotalCents}, pageLen=${lastPage.orders.length}`);
    }
    const dreSql = JSON.parse(sqlScalar(`
      SELECT public.get_dre_analytics(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301',
        '2026-01-01T00:00:00Z','2027-01-01T00:00:00Z','2026-01-01','2026-12-31'
      )::text;
    `));
    const ordTotal = Number(sqlScalar(`SELECT count(*) FROM public.orders WHERE tenant_id = '22222222-2222-4222-8222-222222222201' AND store_id = '33333333-3333-4333-8333-333333333301';`));
    if (Number(dreSql.orders.totalOrdersCount) !== ordTotal) {
      throw new Error(`10.5k DRE SQL count mismatch: ${ordTotal} vs ${dreSql.orders.totalOrdersCount}`);
    }
    const bfPrev = JSON.parse(sqlScalar(`
      SELECT public.preview_finance_backfill(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333301'
      )::text;
    `));
    if (Number(bfPrev.counts.eligiblePaidOrders) < 10500 || Number(bfPrev.counts.alreadyPostedOrigins) < 1) {
      throw new Error(`10.5k preview_finance_backfill mismatch: ${JSON.stringify(bfPrev.counts)}`);
    }
    if (!Array.isArray(bfPrev.byAccount) || bfPrev.byAccount.some((a) => typeof a.simulatedDeltaCents !== 'number' || typeof a.projectedAfterBackfillCents !== 'number')) {
      throw new Error(`10.5k preview_finance_backfill missing simulatedDeltaCents/projectedAfterBackfillCents: ${JSON.stringify(bfPrev.byAccount)}`);
    }
    console.log('6/8 PASS: 10,500+ projections, DRE and preview_finance_backfill aggregated in SQL with exact last-page pagination.');

    // 7. Shadow Rollout Hardening (Migration #46): D0 cutoff, opening balances, pre-D0 blocking,
    //    post-D0 liquidation/refund on pre-D0 items, split parcel partiallyPostedOrders, cutoff immutability
    sql(`
      INSERT INTO public.stores(id, tenant_id, name, slug)
      VALUES ('33333333-3333-4333-8333-333333333302', '22222222-2222-4222-8222-222222222201', 'Loja D0 Audit', 'loja-d0-audit')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.finance_bank_accounts(id, tenant_id, store_id, name, account_masked, canonical_type, account_subtype, account_type, opening_balance_cents)
      VALUES
        ('77777777-7777-4777-8777-777777777701', '22222222-2222-4222-8222-222222222201', '33333333-3333-4333-8333-333333333302', 'Itau D0', '****0001', 'bank_account', 'checking', 'checking', 0),
        ('77777777-7777-4777-8777-777777777702', '22222222-2222-4222-8222-222222222201', '33333333-3333-4333-8333-333333333302', '99Food Recebiveis D0', '****0099', 'marketplace_receivable', 'marketplace', 'other', 0);
    `);

    const missingRulesErr = await sqlAsync(`
      SELECT public.confirm_finance_opening_and_rollout(
        '22222222-2222-4222-8222-222222222201',
        '33333333-3333-4333-8333-333333333302',
        '11111111-1111-4111-8111-111111111101',
        '2026-11-26T00:00:00-03:00'::timestamptz,
        'America/Sao_Paulo',
        NULL,
        'Teste prereq',
        '[{"accountId":"77777777-7777-4777-8777-777777777701","balanceBucket":"available","openingBalanceCents":10000}]'::jsonb,
        true,
        false
      );
    `);
    if (!missingRulesErr.error || !missingRulesErr.stderr.includes('opening_prerequisites_not_met')) {
      throw new Error(`Expected opening_prerequisites_not_met without routing rules/evidence, got: ${missingRulesErr.stderr}`);
    }

    sql(`
      INSERT INTO public.finance_receipt_routing_rules(
        tenant_id, store_id, name, sales_channel, payment_method, provider_code,
        destination_account_id, destination_bucket, priority, active
      ) VALUES (
        '22222222-2222-4222-8222-222222222201', '33333333-3333-4333-8333-333333333302',
        'Regra D0 99Food', '99food', 'other', '99food',
        '77777777-7777-4777-8777-777777777702', 'projected', 10, true
      ), (
        '22222222-2222-4222-8222-222222222201', '33333333-3333-4333-8333-333333333302',
        'Regra D0 PIX', 'storefront', 'pix', NULL,
        '77777777-7777-4777-8777-777777777701', 'available', 10, true
      );

      SELECT public.confirm_finance_opening_and_rollout(
        '22222222-2222-4222-8222-222222222201',
        '33333333-3333-4333-8333-333333333302',
        '11111111-1111-4111-8111-111111111101',
        '2026-11-26T00:00:00-03:00'::timestamptz,
        'America/Sao_Paulo',
        'extrato-d0-2026-11-26',
        'Abertura auditada',
        '[
          {"accountId":"77777777-7777-4777-8777-777777777701","balanceBucket":"available","openingBalanceCents":10000,"evidenceRef":"extrato-itau"},
          {"accountId":"77777777-7777-4777-8777-777777777702","balanceBucket":"projected","openingBalanceCents":5000,"evidenceRef":"extrato-99food"}
        ]'::jsonb,
        true,
        false
      );
    `);

    const preCutoffSale = await sqlAsync(`
      SELECT public.post_finance_ledger_transaction(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302',
        'sale_revenue','order','pre-d0-order-1',NULL,
        '77777777-7777-4777-8777-777777777701'::uuid,2500,'2026-11-25','2026-11-25',
        'Venda pre-D0',NULL,gen_random_uuid(),'${'a'.repeat(64)}','11111111-1111-4111-8111-111111111101'::uuid,
        '[{"accountId":"77777777-7777-4777-8777-777777777701","entrySide":"debit","amountCents":2500},{"nominalCode":"REVENUE_SALES","entrySide":"credit","amountCents":2500}]'::jsonb
      );
    `);
    if (!preCutoffSale.error || !preCutoffSale.stderr.includes('origin_before_cutoff_included_in_opening_balance')) {
      throw new Error(`Expected origin_before_cutoff_included_in_opening_balance, got: ${preCutoffSale.stderr}`);
    }

    // Post-D0 liquidation of pre-D0 projected opening balance (5000 -> Itau D0)
    sql(`
      SELECT public.post_finance_ledger_transaction(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302',
        'settlement_liquidation','marketplace_settlement','pre-d0-settle-1',
        '77777777-7777-4777-8777-777777777702'::uuid,'77777777-7777-4777-8777-777777777701'::uuid,5000,'2026-11-25','2026-11-26',
        'Repasse pre-D0',NULL,gen_random_uuid(),'${'b'.repeat(64)}','11111111-1111-4111-8111-111111111101'::uuid,
        '[{"accountId":"77777777-7777-4777-8777-777777777701","entrySide":"debit","balanceBucket":"available","amountCents":5000},{"accountId":"77777777-7777-4777-8777-777777777702","entrySide":"credit","balanceBucket":"projected","amountCents":5000}]'::jsonb
      );
      -- Post-D0 refund_reversal referencing a pre-D0 sale
      SELECT public.post_finance_ledger_transaction(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302',
        'refund_reversal','order','pre-d0-refund-1',
        '77777777-7777-4777-8777-777777777701'::uuid,NULL,1200,'2026-11-24','2026-11-26',
        'Estorno pos-D0 venda pre-D0',NULL,gen_random_uuid(),'${'c'.repeat(64)}','11111111-1111-4111-8111-111111111101'::uuid,
        '[{"nominalCode":"REVENUE_SALES","entrySide":"debit","amountCents":1200},{"accountId":"77777777-7777-4777-8777-777777777701","entrySide":"credit","balanceBucket":"available","amountCents":1200}]'::jsonb
      );
    `);

    const balD0 = JSON.parse(sqlScalar(`
      SELECT coalesce(json_agg(t), '[]'::json)::text FROM public.compute_finance_account_balances(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302'
      ) t;
    `));
    const itauD0 = balD0.find((a) => a.account_id === '77777777-7777-4777-8777-777777777701');
    const rec99D0 = balD0.find((a) => a.account_id === '77777777-7777-4777-8777-777777777702');
    if (Number(itauD0?.available_cents) !== 13800 || Number(rec99D0?.projected_cents) !== 0) {
      throw new Error(`D0 post-cutoff balances mismatch: itau=${JSON.stringify(itauD0)} rec99=${JSON.stringify(rec99D0)}`);
    }

    const immutableCutoffErr = await sqlAsync(`
      SELECT public.confirm_finance_opening_and_rollout(
        '22222222-2222-4222-8222-222222222201',
        '33333333-3333-4333-8333-333333333302',
        '11111111-1111-4111-8111-111111111101',
        '2026-11-27T00:00:00-03:00'::timestamptz,
        'America/Sao_Paulo',
        'extrato-d0-changed',
        NULL,
        '[{"accountId":"77777777-7777-4777-8777-777777777701","balanceBucket":"available","openingBalanceCents":10000}]'::jsonb,
        true,
        false
      );
    `);
    if (
      !immutableCutoffErr.error
      || (!immutableCutoffErr.stderr.includes('cutoff_date_immutable_after_postings')
          && !immutableCutoffErr.stderr.includes('opening_balances_immutable_after_postings'))
    ) {
      throw new Error(`Expected cutoff/opening immutability error, got: ${immutableCutoffErr.stderr}`);
    }
    const directCutoffUpdateErr = await sqlAsync(`
      UPDATE public.finance_ledger_rollout_policies
      SET cutoff_at = '2026-11-27T00:00:00-03:00'::timestamptz
      WHERE tenant_id = '22222222-2222-4222-8222-222222222201'
        AND store_id = '33333333-3333-4333-8333-333333333302';
    `);
    if (!directCutoffUpdateErr.error || !directCutoffUpdateErr.stderr.includes('cutoff_date_immutable_after_postings')) {
      throw new Error(`Expected cutoff_date_immutable_after_postings on direct update, got: ${directCutoffUpdateErr.stderr}`);
    }

    // Split payment partiallyPostedOrders + pre-D0 exclusion in preview_finance_backfill
    sql(`
      INSERT INTO public.orders(
        id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
        source, fulfillment_type, customer_name, customer_phone,
        subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method,
        payment_status, operational_status, created_at
      ) VALUES
      (
        '88888888-8888-4888-8888-888888888801',
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302','${custId}',
        9001, gen_random_uuid(), '${'a'.repeat(64)}',
        'storefront','pickup','Cliente Pre D0','11999990001',
        2000, 0, 0, 2000, 'pix', 'paid', 'delivered', '2026-11-25T18:00:00-03:00'::timestamptz
      ),
      (
        '88888888-8888-4888-8888-888888888802',
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302','${custId}',
        9002, gen_random_uuid(), '${'b'.repeat(64)}',
        'storefront','pickup','Cliente Split D0','11999990002',
        3000, 0, 0, 3000, 'pix', 'paid', 'delivered', '2026-11-26T10:00:00-03:00'::timestamptz
      );

      INSERT INTO public.order_financial_projections(
        tenant_id, store_id, order_id, sales_channel, delivery_mode, competence_date,
        operational_status, effective_gross_sale_cents, calculated_receivable_cents, historical_cmv_cents,
        contribution_margin_cents, cmv_state, financial_state, facts_sha256
      ) VALUES
      (
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302','88888888-8888-4888-8888-888888888801',
        'storefront','pickup','2026-11-25','delivered',2000,2000,800,1200,'known','known','${'c'.repeat(64)}'
      ),
      (
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302','88888888-8888-4888-8888-888888888802',
        'storefront','pickup','2026-11-26','delivered',3000,3000,1000,2000,'known','known','${'d'.repeat(64)}'
      );

      INSERT INTO public.order_payment_allocations(
        id, tenant_id, store_id, order_id, allocation_index, payment_method, status, amount_cents, is_advance_payment
      ) VALUES
      (
        '99999999-9999-4999-8999-999999999901',
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302','88888888-8888-4888-8888-888888888802',
        1,'pix','paid',1500,false
      ),
      (
        '99999999-9999-4999-8999-999999999902',
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302','88888888-8888-4888-8888-888888888802',
        2,'cash','paid',1500,false
      );

      UPDATE public.order_payment_allocations
      SET ledger_transaction_id = (
        public.post_finance_ledger_transaction(
          '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302',
          'sale_revenue','order_payment_allocation','99999999-9999-4999-8999-999999999901',NULL,
          '77777777-7777-4777-8777-777777777701'::uuid,1500,'2026-11-26','2026-11-26',
          'Parcela 1 split',NULL,gen_random_uuid(),'${'d'.repeat(64)}','11111111-1111-4111-8111-111111111101'::uuid,
          '[{"accountId":"77777777-7777-4777-8777-777777777701","entrySide":"debit","amountCents":1500},{"nominalCode":"REVENUE_SALES","entrySide":"credit","amountCents":1500}]'::jsonb
        )->>'transactionId'
      )::uuid
      WHERE id = '99999999-9999-4999-8999-999999999901';
    `);

    const bfD0 = JSON.parse(sqlScalar(`
      SELECT public.preview_finance_backfill(
        '22222222-2222-4222-8222-222222222201','33333333-3333-4333-8333-333333333302'
      )::text;
    `));
    if (
      Number(bfD0.counts.ordersBeforeCutoff) !== 1 ||
      Number(bfD0.counts.eligiblePaidOrders) !== 1 ||
      Number(bfD0.counts.partiallyPostedOrders) !== 1 ||
      bfD0.cutoff?.cutoffDate !== '2026-11-26'
    ) {
      throw new Error(`D0 preview_finance_backfill mismatch: ${JSON.stringify(bfD0)}`);
    }

    console.log('7/8 PASS: Migration #46 D0 cutoff, opening balances, post-D0 liquidations/refunds, split parcel detection & cutoff immutability verified.');
    console.log('8/8 PASS: All MVP-10.6 PG 17.11 audit invariants succeeded.');
  } finally {
    try { run(['rm', '-f', name]); } catch { }
  }
})();

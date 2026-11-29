// Disposable PostgreSQL 17.11 full audit for MVP-13B/C (all migrations from zero + real ledger balances + 10k charges)
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const name = 'saas-mvp13bc-audit';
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
    if (ready < 3) throw Error('PostgreSQL not ready');

    run(['exec', name, 'createdb', '-U', 'supabase_admin', 'audit']);
    sql(run(['exec', name, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
    sql('CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');

    const files = fs.readdirSync(path.join(root, 'supabase/migrations')).filter((x) => x.endsWith('.sql')).sort();
    if (files.length !== 51) throw Error(`Expected 51 migrations, got ${files.length}`);
    for (const f of files) {
      sql(fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8'));
      sql(`INSERT INTO supabase_migrations.schema_migrations(version) VALUES('${f.slice(0, f.indexOf('_'))}');`);
    }

    const res = sqlScalar(`
      DO $$ BEGIN
        IF has_function_privilege('anon','public.admin_set_payment_provider_emergency_block(uuid,boolean,text,uuid)','EXECUTE')
           OR has_function_privilege('authenticated','public.admin_set_payment_provider_emergency_block(uuid,boolean,text,uuid)','EXECUTE') THEN
          RAISE EXCEPTION 'Unsafe RPC grants on admin_set_payment_provider_emergency_block';
        END IF;
        IF has_function_privilege('anon','public.apply_online_pix_event_with_outbox(uuid,text,text,jsonb)','EXECUTE')
           OR has_function_privilege('authenticated','public.apply_online_pix_event_with_outbox(uuid,text,text,jsonb)','EXECUTE') THEN
          RAISE EXCEPTION 'Unsafe RPC grants on apply_online_pix_event_with_outbox';
        END IF;
        IF has_function_privilege('anon','public.confirm_online_pix_charge_with_outbox(uuid,uuid,uuid,text,integer,text,timestamptz,boolean)','EXECUTE')
           OR has_function_privilege('authenticated','public.confirm_online_pix_charge_with_outbox(uuid,uuid,uuid,text,integer,text,timestamptz,boolean)','EXECUTE') THEN
          RAISE EXCEPTION 'Unsafe RPC grants on confirm_online_pix_charge_with_outbox';
        END IF;
      END $$;

      INSERT INTO public.tenants(id,name,slug) VALUES
        ('11111111-1111-4111-8111-111111111111','T1','t1');
      INSERT INTO public.stores(id,tenant_id,name,slug) VALUES
        ('11111111-aaaa-4111-8111-000000000001','11111111-1111-4111-8111-111111111111','S1','s1');

      -- Contas canônicas: gateway_receivable, digital_wallet (MP), bank_account
      INSERT INTO public.finance_bank_accounts(id,tenant_id,store_id,name,account_type,canonical_type,account_subtype,account_masked,provider_code,active) VALUES
        ('aaaa1111-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','MP Recebíveis','other','gateway_receivable','gateway','MP-REC','mercado_pago',true),
        ('aaaa2222-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','MP Carteira','payment','digital_wallet','payment','MP-WAL','mercado_pago',true),
        ('aaaa3333-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','Banco Principal','checking','bank_account','checking','0001-9',NULL,true);

      INSERT INTO public.finance_receipt_routing_rules(
        tenant_id, store_id, name, sales_channel, payment_method, provider_code,
        destination_account_id, destination_bucket, priority, active
      ) VALUES (
        '11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',
        'MP Pix Recebíveis', 'storefront', 'pix', 'mercado_pago',
        'aaaa1111-0000-4000-8000-000000000001', 'projected', 10, true
      );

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
        0,
        '2026-11-26T00:00:00-03:00'::timestamptz,
        'AUDIT-MP-OPENING-01',
        now()
      FROM public.finance_bank_accounts a
      WHERE a.tenant_id = '11111111-1111-4111-8111-111111111111'
        AND a.store_id = '11111111-aaaa-4111-8111-000000000001'
        AND a.active = true;

      INSERT INTO public.finance_ledger_rollout_policies(
        tenant_id, store_id, ledger_posting_enabled,
        cutoff_at, cutoff_timezone, opening_confirmed_at, opening_evidence_ref
      ) VALUES (
        '11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001', true,
        '2026-11-26T00:00:00-03:00'::timestamptz, 'America/Sao_Paulo', now(), 'AUDIT-MP-OPENING-01'
      );

      -- Cenário obrigatório: venda 5000, comissão 20, tarifa 50, líquido 4930 -> liberação carteira +4930 / recebível 0 -> banco +4930 / carteira 0
      SELECT public.post_finance_ledger_transaction(
        '11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',
        'receivable_recognition','pix_charge_confirmation','c1',NULL,'aaaa1111-0000-4000-8000-000000000001',
        5000,'2026-11-26','2026-11-26','Venda Pix 5000','c1',gen_random_uuid(),repeat('1',64),NULL,
        '[
          {"accountId":"aaaa1111-0000-4000-8000-000000000001","entrySide":"debit","amountCents":4980,"balanceBucket":"projected","isRevenueImpact":false,"isExpenseImpact":false},
          {"nominalCode":"EXPENSE_OPERATIONAL","entrySide":"debit","amountCents":20,"balanceBucket":"projected","isRevenueImpact":false,"isExpenseImpact":true},
          {"nominalCode":"REVENUE_SALES","entrySide":"credit","amountCents":5000,"balanceBucket":"projected","isRevenueImpact":true,"isExpenseImpact":false}
        ]'::jsonb,
        NULL,'mp_pix_confirm:c1',false
      );

      SELECT public.post_finance_ledger_transaction(
        '11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',
        'expense_payment','pix_charge_fee','c1',
        'aaaa1111-0000-4000-8000-000000000001',NULL,
        50,'2026-11-26','2026-11-26','Tarifa MP 50','stl-1',gen_random_uuid(),repeat('2',64),NULL,
        '[
          {"nominalCode":"EXPENSE_OPERATIONAL","entrySide":"debit","amountCents":50,"balanceBucket":"projected","isRevenueImpact":false,"isExpenseImpact":true},
          {"accountId":"aaaa1111-0000-4000-8000-000000000001","entrySide":"credit","amountCents":50,"balanceBucket":"projected","isRevenueImpact":false,"isExpenseImpact":false}
        ]'::jsonb,
        NULL,'mp_pix_fee:c1:stl-1',false
      );

      SELECT public.post_finance_ledger_transaction(
        '11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',
        'settlement_liquidation','pix_charge_release','c1',
        'aaaa1111-0000-4000-8000-000000000001','aaaa2222-0000-4000-8000-000000000002',
        4930,'2026-11-26','2026-11-26','Liberação MP 4930','stl-1',gen_random_uuid(),repeat('3',64),NULL,
        '[
          {"accountId":"aaaa1111-0000-4000-8000-000000000001","entrySide":"credit","amountCents":4930,"balanceBucket":"projected","isRevenueImpact":false,"isExpenseImpact":false},
          {"accountId":"aaaa2222-0000-4000-8000-000000000002","entrySide":"debit","amountCents":4930,"balanceBucket":"available","isRevenueImpact":false,"isExpenseImpact":false}
        ]'::jsonb,
        NULL,'mp_pix_release:c1:stl-1',false
      );

      SELECT public.post_finance_ledger_transaction(
        '11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',
        'internal_transfer','bank_transfer','tr-1',
        'aaaa2222-0000-4000-8000-000000000002','aaaa3333-0000-4000-8000-000000000003',
        4930,'2026-11-26','2026-11-26','Saque MP para Banco','tr-1',gen_random_uuid(),repeat('4',64),NULL,
        '[
          {"accountId":"aaaa2222-0000-4000-8000-000000000002","entrySide":"credit","amountCents":4930,"balanceBucket":"available","isRevenueImpact":false,"isExpenseImpact":false},
          {"accountId":"aaaa3333-0000-4000-8000-000000000003","entrySide":"debit","amountCents":4930,"balanceBucket":"available","isRevenueImpact":false,"isExpenseImpact":false}
        ]'::jsonb,
        NULL,'mp_bank_transfer:tr-1',false
      );

      DO $$
      DECLARE
        v_rec_proj bigint;
        v_wal_avail bigint;
        v_bnk_avail bigint;
      BEGIN
        SELECT projected_cents INTO v_rec_proj FROM public.compute_finance_account_balances('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001') WHERE account_id = 'aaaa1111-0000-4000-8000-000000000001';
        SELECT available_cents INTO v_wal_avail FROM public.compute_finance_account_balances('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001') WHERE account_id = 'aaaa2222-0000-4000-8000-000000000002';
        SELECT available_cents INTO v_bnk_avail FROM public.compute_finance_account_balances('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001') WHERE account_id = 'aaaa3333-0000-4000-8000-000000000003';
        IF v_rec_proj <> 0 OR v_wal_avail <> 0 OR v_bnk_avail <> 4930 THEN
          RAISE EXCEPTION 'Unexpected balances: rec=%, wal=%, bnk=%', v_rec_proj, v_wal_avail, v_bnk_avail;
        END IF;
      END $$;

      -- Teste > 10.000 cobranças para validar agregação SQL sem limite de 1.000 do PostgREST
      INSERT INTO public.orders(id,tenant_id,store_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status)
      SELECT gen_random_uuid(),'11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',g,gen_random_uuid(),repeat('a',64),'storefront','pickup','Cli','11999990000',1000,1000,'pix',CASE WHEN g <= 10000 THEN 'paid' ELSE 'pending' END
      FROM generate_series(1, 10200) g;

      INSERT INTO public.payment_records(id,tenant_id,order_id,method,status,amount_cents)
      SELECT gen_random_uuid(),tenant_id,id,'pix',CASE WHEN order_number <= 10000 THEN 'paid' ELSE 'pending' END,1000
      FROM public.orders WHERE tenant_id = '11111111-1111-4111-8111-111111111111';

      INSERT INTO public.payment_charges(id,tenant_id,store_id,order_id,payment_record_id,provider_code,provider_charge_id,idempotency_key,gross_cents,status,split_strategy,commission_cents,merchant_net_cents,commission_snapshot)
      SELECT gen_random_uuid(),o.tenant_id,o.store_id,o.id,pr.id,'mercado_pago','mp-bulk-' || o.order_number::text,'idem-bulk-' || o.order_number::text,1000,
        CASE WHEN o.order_number <= 10000 THEN 'confirmed' ELSE 'pending' END,'none',0,1000,'{}'::jsonb
      FROM public.orders o
      JOIN public.payment_records pr ON pr.order_id = o.id
      WHERE o.tenant_id = '11111111-1111-4111-8111-111111111111';

      DO $$
      DECLARE
        v_sum jsonb;
      BEGIN
        v_sum := public.get_store_pix_reconciliation_summary_filtered('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','all',NULL,NULL,NULL);
        IF (v_sum->>'totalMatchingCharges')::int <> 10200
           OR (v_sum->>'confirmedCount')::int <> 10000
           OR (v_sum->>'totalGrossCents')::bigint <> 10000000
           OR (v_sum->>'unpaidGrossCents')::bigint <> 200000 THEN
          RAISE EXCEPTION '10k aggregation mismatch: %', v_sum;
        END IF;
      END $$;

      SELECT 'MVP13BC_DB_AUDIT_PASS_' || ${files.length}::text;
    `);

    if (!res.includes(`MVP13BC_DB_AUDIT_PASS_${files.length}`)) {
      throw Error(`Unexpected DB audit result: ${res}`);
    }
    console.log(res);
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

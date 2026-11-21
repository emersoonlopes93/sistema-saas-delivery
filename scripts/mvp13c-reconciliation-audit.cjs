// Disposable PostgreSQL 17.11 adversarial reconciliation test for MVP-13C.
const { execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const execAsync = promisify(require('node:child_process').execFile);
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const name = 'saas-mvp13c-audit';
const run = (args, input) =>
  execFileSync('docker', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
const sql = input =>
  run(['exec', '-i', name, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit'], input);
const sqlScalar = input =>
  run(['exec', '-i', name, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit'], input).trim();

(async () => {
  let created = false;
  try {
    if (run(['ps', '-aq', '--filter', `name=^/${name}$`]).trim()) throw Error('Audit container already exists');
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
      await new Promise(r => setTimeout(r, 500));
    }
    if (ready < 3) throw Error('PostgreSQL not ready');

    run(['exec', name, 'createdb', '-U', 'supabase_admin', 'audit']);
    sql(run(['exec', name, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
    sql('CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');

    const files = fs.readdirSync(path.join(root, 'supabase/migrations')).filter(x => x.endsWith('.sql')).sort();
    if (files.length !== 36) throw Error(`Expected 36 migrations, got ${files.length}`);
    for (const f of files) {
      sql(fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8'));
      sql(`INSERT INTO supabase_migrations.schema_migrations(version) VALUES('${f.slice(0, f.indexOf('_'))}');`);
    }

    // 1. Schema, RLS and role privileges check
    const sec = sqlScalar(`
      DO $$ BEGIN
        IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.payment_settlement_reconciliations'::regclass) THEN
          RAISE EXCEPTION 'RLS missing';
        END IF;
        IF has_table_privilege('anon','public.payment_settlement_reconciliations','SELECT')
           OR has_table_privilege('authenticated','public.payment_settlement_reconciliations','INSERT') THEN
          RAISE EXCEPTION 'Unsafe table grants';
        END IF;
        IF has_function_privilege('anon','public.reconcile_online_pix_settlement(uuid,uuid,uuid,text,text,text,text,text,integer,integer,integer,integer,timestamptz,jsonb)','EXECUTE')
           OR has_function_privilege('authenticated','public.reconcile_online_pix_settlement(uuid,uuid,uuid,text,text,text,text,text,integer,integer,integer,integer,timestamptz,jsonb)','EXECUTE') THEN
          RAISE EXCEPTION 'Unsafe RPC grants';
        END IF;
      END $$;
      SELECT 'MVP13C_SCHEMA_SECURITY_PASS';
    `);
    if (sec !== 'MVP13C_SCHEMA_SECURITY_PASS') throw Error('Security check failed');

    // 2. Multi-tenant fixtures
    sql(`
      INSERT INTO public.tenants(id,name,slug) VALUES
        ('11111111-1111-4111-8111-111111111111','T1','t1'),
        ('22222222-2222-4222-8222-222222222222','T2','t2');
      INSERT INTO public.stores(id,tenant_id,name,slug) VALUES
        ('11111111-aaaa-4111-8111-000000000001','11111111-1111-4111-8111-111111111111','S1','s1'),
        ('22222222-bbbb-4222-8222-000000000001','22222222-2222-4222-8222-222222222222','S2','s2');
      INSERT INTO public.orders(id,tenant_id,store_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status) VALUES
        ('aaaa0001-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',1,gen_random_uuid(),repeat('1',64),'storefront','pickup','Cli 1','11999990001',5000,5000,'pix','pending'),
        ('aaaa0002-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',2,gen_random_uuid(),repeat('2',64),'storefront','pickup','Cli 2','11999990002',3000,3000,'pix','pending'),
        ('aaaa0003-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',3,gen_random_uuid(),repeat('3',64),'storefront','pickup','Cli 3','11999990003',4000,4000,'pix','pending');
      INSERT INTO public.payment_records(id,tenant_id,order_id,method,status,amount_cents) VALUES
        ('bbbb0001-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','aaaa0001-0000-4000-8000-000000000001','pix','pending',5000),
        ('bbbb0002-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','aaaa0002-0000-4000-8000-000000000002','pix','pending',3000),
        ('bbbb0003-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','aaaa0003-0000-4000-8000-000000000003','pix','pending',4000);
      INSERT INTO public.payment_charges(id,tenant_id,store_id,order_id,payment_record_id,provider_code,provider_charge_id,idempotency_key,gross_cents,status,split_strategy,commission_cents,merchant_net_cents,commission_snapshot) VALUES
        ('cccc0001-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','aaaa0001-0000-4000-8000-000000000001','bbbb0001-0000-4000-8000-000000000001','mercado_pago','mp-c1','idem-c1',5000,'pending','ledger_receivable',20,4980,'{"ruleId":"pix_default_fixed","ruleVersion":1,"feeCents":20}'::jsonb),
        ('cccc0002-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','aaaa0002-0000-4000-8000-000000000002','bbbb0002-0000-4000-8000-000000000002','mercado_pago','mp-c2','idem-c2',3000,'pending','ledger_receivable',20,2980,'{"ruleId":"pix_default_fixed","ruleVersion":1,"feeCents":20}'::jsonb),
        ('cccc0003-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','aaaa0003-0000-4000-8000-000000000003','bbbb0003-0000-4000-8000-000000000003','mercado_pago','mp-c3','idem-c3',4000,'pending','ledger_receivable',20,3980,'{"ruleId":"pix_default_fixed","ruleVersion":1,"feeCents":20}'::jsonb);
    `);

    // 3. Cannot reconcile unconfirmed charge, cross-tenant, or gross mismatch
    sql(`
      DO $$ BEGIN
        BEGIN
          PERFORM public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0001-0000-4000-8000-000000000001','mercado_pago','mp-c1','stl-unconf','sandbox_synthetic_fixture',repeat('a',64),5000,49,20,4931,'2026-11-20T18:00:00Z');
          RAISE EXCEPTION 'Should fail unconfirmed';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM <> 'cannot_reconcile_unconfirmed_charge' THEN RAISE EXCEPTION 'Unexpected: %', SQLERRM; END IF;
        END;

        BEGIN
          PERFORM public.reconcile_online_pix_settlement('22222222-2222-4222-8222-222222222222','22222222-bbbb-4222-8222-000000000001','cccc0001-0000-4000-8000-000000000001','mercado_pago','mp-c1','stl-xtenant','sandbox_synthetic_fixture',repeat('a',64),5000,49,20,4931,'2026-11-20T18:00:00Z');
          RAISE EXCEPTION 'Should fail cross-tenant';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM <> 'payment_charge_not_found' THEN RAISE EXCEPTION 'Unexpected: %', SQLERRM; END IF;
        END;
      END $$;
    `);

    // Confirm c1 & c2 & c3
    sql(`
      SELECT public.confirm_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0001-0000-4000-8000-000000000001','mp-c1',5000,'approved',NULL,now(),true,'accrued');
      SELECT public.confirm_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0002-0000-4000-8000-000000000002','mp-c2',3000,'approved',NULL,now(),true,'accrued');
      SELECT public.confirm_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0003-0000-4000-8000-000000000003','mp-c3',4000,'approved',NULL,now(),true,'accrued');
    `);

    // 4. Concurrent reconciliation race on c1 + divergent settled vs estimated net (4931 vs 4980 = -49)
    const race = await Promise.all([1, 2].map(() =>
      execAsync('docker', [
        'exec', '-i', name, 'psql', '-X', '-tA', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit', '-c',
        `SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0001-0000-4000-8000-000000000001','mercado_pago','mp-c1','stl-c1','sandbox_synthetic_fixture','${'a'.repeat(64)}',5000,49,20,4931,'2026-11-20T18:05:00Z');`,
      ]),
    ));
    const replays = race.filter(r => r.stdout.includes('"idempotentReplay": true')).length;
    const fresh = race.filter(r => r.stdout.includes('"idempotentReplay": false')).length;
    if (fresh !== 1 || replays !== 1) throw Error(`Expected 1 fresh + 1 replay, got fresh=${fresh} replays=${replays}`);

    const c1State = JSON.parse(sqlScalar(`
      SELECT json_build_object(
        'reconciliation_status', reconciliation_status,
        'gateway_fee_cents', gateway_fee_cents,
        'settled_merchant_net_cents', settled_merchant_net_cents,
        'merchant_net_cents', merchant_net_cents,
        'divergence', reconciliation_divergence_cents,
        'gateway_entries', (SELECT count(*) FROM public.platform_commission_entries WHERE charge_id='cccc0001-0000-4000-8000-000000000001' AND entry_type='gateway_fee'),
        'settled_entries', (SELECT count(*) FROM public.platform_commission_entries WHERE charge_id='cccc0001-0000-4000-8000-000000000001' AND entry_type='settled')
      ) FROM public.payment_charges WHERE id='cccc0001-0000-4000-8000-000000000001';
    `));
    if (
      c1State.reconciliation_status !== 'divergent' ||
      c1State.gateway_fee_cents !== 49 ||
      c1State.settled_merchant_net_cents !== 4931 ||
      c1State.merchant_net_cents !== 4980 ||
      c1State.divergence !== -49 ||
      c1State.gateway_entries !== 1 ||
      c1State.settled_entries !== 1
    ) throw Error('Divergence/ledger check failed: ' + JSON.stringify(c1State));

    // 5. Conflicting evidence_hash for same settlement_reference AND out-of-order stale settlement rejected
    sql(`
      DO $$ BEGIN
        BEGIN
          PERFORM public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0001-0000-4000-8000-000000000001','mercado_pago','mp-c1','stl-c1','sandbox_synthetic_fixture',repeat('b',64),5000,99,20,4881,'2026-11-20T18:05:00Z');
          RAISE EXCEPTION 'Should fail conflicting_settlement_evidence';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM <> 'conflicting_settlement_evidence' THEN RAISE EXCEPTION 'Unexpected: %', SQLERRM; END IF;
        END;

        BEGIN
          PERFORM public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0001-0000-4000-8000-000000000001','mercado_pago','mp-c1','stl-c1-older','sandbox_synthetic_fixture',repeat('c',64),5000,49,20,4931,'2026-11-20T18:00:00Z');
          RAISE EXCEPTION 'Should fail stale_out_of_order_settlement';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM <> 'stale_out_of_order_settlement' THEN RAISE EXCEPTION 'Unexpected: %', SQLERRM; END IF;
        END;
      END $$;
    `);

    // 6. Partial refund (c2) + full refund (c3) + unknown fee NULL preservation
    sql(`
      INSERT INTO public.payment_refund_operations(tenant_id,charge_id,idempotency_key,amount_cents,status,provider_refund_id)
      VALUES
        ('11111111-1111-4111-8111-111111111111','cccc0002-0000-4000-8000-000000000002','ref-c2',1500,'confirmed','mp-ref-c2'),
        ('11111111-1111-4111-8111-111111111111','cccc0003-0000-4000-8000-000000000003','ref-c3',4000,'confirmed','mp-ref-c3');
      SELECT public.refund_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0002-0000-4000-8000-000000000002',1500,'Estorno parcial','refunded',NULL,now(),NULL,true);
      SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0002-0000-4000-8000-000000000002','mercado_pago','mp-c2','stl-c2-partial','sandbox_synthetic_fixture',repeat('d',64),3000,NULL,NULL,NULL,NULL);
      SELECT public.refund_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0003-0000-4000-8000-000000000003',4000,'Estorno total','refunded',NULL,now(),NULL,true);
      SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0003-0000-4000-8000-000000000003','mercado_pago','mp-c3','stl-c3-full','sandbox_synthetic_fixture',repeat('e',64),4000,40,0,3960,'2026-11-20T18:10:00Z');
    `);

    const c2State = JSON.parse(sqlScalar(`SELECT json_build_object('status',status,'rec_status',reconciliation_status,'fee',gateway_fee_cents,'settled_net',settled_merchant_net_cents,'refunded',refunded_cents) FROM public.payment_charges WHERE id='cccc0002-0000-4000-8000-000000000002';`));
    const c3State = JSON.parse(sqlScalar(`SELECT json_build_object('status',status,'rec_status',reconciliation_status,'refunded',refunded_cents,'rev',(SELECT amount_cents FROM public.platform_commission_entries WHERE charge_id='cccc0003-0000-4000-8000-000000000003' AND entry_type='reversed')) FROM public.payment_charges WHERE id='cccc0003-0000-4000-8000-000000000003';`));
    if (c2State.status !== 'partially_refunded' || c2State.rec_status !== 'partially_refunded' || c2State.fee !== null || c2State.settled_net !== null || c2State.refunded !== 1500) {
      throw Error('Partial refund / NULL fee check failed: ' + JSON.stringify(c2State));
    }
    if (c3State.status !== 'refunded' || c3State.rec_status !== 'refunded' || c3State.refunded !== 4000 || c3State.rev !== 20) {
      throw Error('Full refund check failed: ' + JSON.stringify(c3State));
    }

    // 7. MVP-13C.2 Report Ingestion: duplicate report, conflicting checksum, repeated/conflicting lines,
    //    multi-tenant/account isolation, crash recovery, and simultaneous contention
    sql(`
      INSERT INTO public.orders(id,tenant_id,store_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status) VALUES
        ('aaaa0004-0000-4000-8000-000000000004','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',4,gen_random_uuid(),repeat('4',64),'storefront','pickup','Cli 4','11999990004',6000,6000,'pix','pending'),
        ('aaaa0005-0000-4000-8000-000000000005','22222222-2222-4222-8222-222222222222','22222222-bbbb-4222-8222-000000000001',5,gen_random_uuid(),repeat('5',64),'storefront','pickup','Cli 5','11999990005',6000,6000,'pix','pending');
      INSERT INTO public.payment_records(id,tenant_id,order_id,method,status,amount_cents) VALUES
        ('bbbb0004-0000-4000-8000-000000000004','11111111-1111-4111-8111-111111111111','aaaa0004-0000-4000-8000-000000000004','pix','pending',6000),
        ('bbbb0005-0000-4000-8000-000000000005','22222222-2222-4222-8222-222222222222','aaaa0005-0000-4000-8000-000000000005','pix','pending',6000);
      INSERT INTO public.payment_charges(id,tenant_id,store_id,order_id,payment_record_id,provider_code,provider_charge_id,idempotency_key,gross_cents,status,split_strategy,commission_cents,merchant_net_cents,commission_snapshot,receiving_account_id) VALUES
        ('cccc0004-0000-4000-8000-000000000004','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','aaaa0004-0000-4000-8000-000000000004','bbbb0004-0000-4000-8000-000000000004','mercado_pago','mp-c4','idem-c4',6000,'pending','ledger_receivable',20,5980,'{"ruleId":"pix_default_fixed","ruleVersion":1,"feeCents":20}'::jsonb,'seller-t1'),
        ('cccc0005-0000-4000-8000-000000000005','22222222-2222-4222-8222-222222222222','22222222-bbbb-4222-8222-000000000001','aaaa0005-0000-4000-8000-000000000005','bbbb0005-0000-4000-8000-000000000005','mercado_pago','mp-c5','idem-c5',6000,'pending','ledger_receivable',20,5980,'{"ruleId":"pix_default_fixed","ruleVersion":1,"feeCents":20}'::jsonb,'seller-t2');
      SELECT public.confirm_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0004-0000-4000-8000-000000000004','mp-c4',6000,'approved',NULL,now(),true,'accrued');
      SELECT public.confirm_online_pix_charge('22222222-2222-4222-8222-222222222222','22222222-bbbb-4222-8222-000000000001','cccc0005-0000-4000-8000-000000000005','mp-c5',6000,'approved',NULL,now(),true,'accrued');
    `);

    const begin1 = JSON.parse(sqlScalar(`SELECT public.begin_pix_settlement_report_ingestion('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','rep-001','${'1'.repeat(64)}','release_report','sandbox_synthetic_fixture','seller-t1',NULL,'2026-11-20T00:00:00Z','2026-11-20T23:59:59Z',4);`));
    const repId = begin1.reportId;

    // Simultaneous line ingestion race on the same line_key
    const lineRace = await Promise.all([1, 2].map(() =>
      execAsync('docker', [
        'exec', '-i', name, 'psql', '-X', '-tA', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit', '-c',
        `SELECT public.ingest_pix_settlement_report_line('${repId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','mp-c4:release:1','${'2'.repeat(64)}','release','mp-c4','aaaa0004-0000-4000-8000-000000000004',6000,60,20,5920,NULL,'2026-11-20T19:00:00Z','{}');`,
      ]),
    ));
    const recCount = lineRace.filter(r => r.stdout.includes('"reconciled"')).length;
    const dupCount = lineRace.filter(r => r.stdout.includes('"ignored_duplicate"')).length;
    if (recCount !== 1 || dupCount !== 1) throw Error(`Line race failed: rec=${recCount} dup=${dupCount}`);

    // Cross-tenant line (mp-c5 inside T1), conflicting line payload on existing line_key, balance skip, and failure recovery
    const lineCrossTenant = JSON.parse(sqlScalar(`SELECT public.ingest_pix_settlement_report_line('${repId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','mp-c5:release:2','${'4'.repeat(64)}','release','mp-c5',NULL,6000,60,20,5920,NULL,'2026-11-20T19:00:00Z','{}');`));
    const lineConflict = JSON.parse(sqlScalar(`SELECT public.ingest_pix_settlement_report_line('${repId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','mp-c5:release:2','${'3'.repeat(64)}','release','mp-c5',NULL,6000,99,20,5881,NULL,'2026-11-20T19:00:00Z','{}');`));
    const lineBalance = JSON.parse(sqlScalar(`SELECT public.ingest_pix_settlement_report_line('${repId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','bal:1','${'5'.repeat(64)}','initial_available_balance',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'{}');`));
    if (lineCrossTenant.status !== 'quarantined' || lineCrossTenant.reason !== 'unmatched_charge_in_store' || lineConflict.status !== 'conflicting_duplicate' || lineBalance.status !== 'skipped_non_charge') {
      throw Error('Line isolation/conflict check failed');
    }

    // Crash recovery: finalize as failed, then resume with same checksum -> completed/partially_quarantined, and replay returns idempotentReplay
    sql(`SELECT public.finalize_pix_settlement_report('${repId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','simulated_crash');`);
    const resumed = JSON.parse(sqlScalar(`SELECT public.begin_pix_settlement_report_ingestion('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','rep-001','${'1'.repeat(64)}','release_report','sandbox_synthetic_fixture','seller-t1',NULL,NULL,NULL,4);`));
    const finRep = JSON.parse(sqlScalar(`SELECT public.finalize_pix_settlement_report('${repId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',NULL);`));
    const replayRep = JSON.parse(sqlScalar(`SELECT public.begin_pix_settlement_report_ingestion('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','rep-001','${'1'.repeat(64)}','release_report','sandbox_synthetic_fixture','seller-t1',NULL,NULL,NULL,4);`));
    if (!resumed.resumedAfterFailure || finRep.status !== 'partially_quarantined' || !replayRep.idempotentReplay) {
      throw Error('Report recovery/replay check failed');
    }

    // Conflicting report checksum rejected
    sql(`
      DO $$ BEGIN
        BEGIN
          PERFORM public.begin_pix_settlement_report_ingestion('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','rep-001',repeat('9',64),'release_report','sandbox_synthetic_fixture');
          RAISE EXCEPTION 'Should fail conflicting_report_checksum';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM <> 'conflicting_report_checksum' THEN RAISE EXCEPTION 'Unexpected: %', SQLERRM; END IF;
        END;
      END $$;
    `);

    // 8. Provenance hardening:
    // - manual_upload_fixture MUST NOT settle payment_charges or insert ledger entries (quarantined as unverified_manual_import)
    // - provider_api_async_task MUST require authorized provider_account_id
    // - unsupported record_type & missing gross_amount MUST be quarantined
    sql(`
      INSERT INTO public.orders(id,tenant_id,store_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status) VALUES
        ('aaaa0006-0000-4000-8000-000000000006','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',6,gen_random_uuid(),repeat('6',64),'storefront','pickup','Cli 6','11999990006',7000,7000,'pix','pending');
      INSERT INTO public.payment_records(id,tenant_id,order_id,method,status,amount_cents) VALUES
        ('bbbb0006-0000-4000-8000-000000000006','11111111-1111-4111-8111-111111111111','aaaa0006-0000-4000-8000-000000000006','pix','pending',7000);
      INSERT INTO public.payment_charges(id,tenant_id,store_id,order_id,payment_record_id,provider_code,provider_charge_id,idempotency_key,gross_cents,status,split_strategy,commission_cents,merchant_net_cents,commission_snapshot,receiving_account_id) VALUES
        ('cccc0006-0000-4000-8000-000000000006','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','aaaa0006-0000-4000-8000-000000000006','bbbb0006-0000-4000-8000-000000000006','mercado_pago','mp-c6','idem-c6',7000,'pending','ledger_receivable',20,6980,'{"ruleId":"pix_default_fixed","ruleVersion":1,"feeCents":20}'::jsonb,'seller-t1');
      SELECT public.confirm_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0006-0000-4000-8000-000000000006','mp-c6',7000,'approved',NULL,now(),true,'accrued');
    `);

    const manualRep = JSON.parse(sqlScalar(`SELECT public.begin_pix_settlement_report_ingestion('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','rep-manual-1','${'a'.repeat(64)}','release_report','manual_upload_fixture','seller-t1',NULL,NULL,NULL,1);`));
    const manualLine = JSON.parse(sqlScalar(`SELECT public.ingest_pix_settlement_report_line('${manualRep.reportId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','mp-c6:release:1','${'b'.repeat(64)}','release','mp-c6','aaaa0006-0000-4000-8000-000000000006',7000,70,20,6910,NULL,'2026-11-20T20:00:00Z','{}');`));
    const manualFin = JSON.parse(sqlScalar(`SELECT public.finalize_pix_settlement_report('${manualRep.reportId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',NULL);`));
    const c6AfterManual = JSON.parse(sqlScalar(`SELECT json_build_object('rec_status',reconciliation_status,'settled_net',settled_merchant_net_cents,'fee',gateway_fee_cents,'rec_count',(SELECT count(*) FROM public.payment_settlement_reconciliations WHERE charge_id='cccc0006-0000-4000-8000-000000000006')) FROM public.payment_charges WHERE id='cccc0006-0000-4000-8000-000000000006';`));
    if (manualLine.status !== 'quarantined' || manualLine.reason !== 'unverified_manual_import' || manualFin.status !== 'quarantined' || c6AfterManual.rec_status !== 'pending_settlement' || c6AfterManual.settled_net !== null || c6AfterManual.fee !== null || c6AfterManual.rec_count !== 0) {
      throw Error('Manual unverified upload mutated settlement state: ' + JSON.stringify({ manualLine, manualFin, c6AfterManual }));
    }

    // provider_api_async_task without authorized provider_account_id MUST fail
    sql(`
      DO $$ BEGIN
        BEGIN
          PERFORM public.begin_pix_settlement_report_ingestion('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','rep-prov-unauth',repeat('c',64),'release_report','provider_api_async_task','seller-t1',NULL);
          RAISE EXCEPTION 'Should fail provider_account_required_for_verified_report';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM <> 'provider_account_required_for_verified_report' THEN RAISE EXCEPTION 'Unexpected: %', SQLERRM; END IF;
        END;
      END $$;
    `);

    // unsupported_record_type and missing_gross_amount MUST be quarantined
    const lineAdj = JSON.parse(sqlScalar(`SELECT public.ingest_pix_settlement_report_line('${repId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','mp-c6:adjustment:1','${'d'.repeat(64)}','adjustment','mp-c6','aaaa0006-0000-4000-8000-000000000006',7000,70,20,6910,NULL,'2026-11-20T20:00:00Z','{}');`));
    const lineNoGross = JSON.parse(sqlScalar(`SELECT public.ingest_pix_settlement_report_line('${repId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','mp-c6:release:nogross','${'e'.repeat(64)}','release','mp-c6','aaaa0006-0000-4000-8000-000000000006',NULL,70,20,6910,NULL,'2026-11-20T20:00:00Z','{}');`));
    if (lineAdj.reason !== 'unsupported_record_type' || lineNoGross.reason !== 'missing_gross_amount') {
      throw Error('Unsupported record_type or missing_gross_amount quarantine failed: ' + JSON.stringify({ lineAdj, lineNoGross }));
    }

    // 9. Independent review fixes:
    // (a) Distinct settlement_reference with equal values MUST NOT duplicate ledger entries
    // (b) Distinct settlement_reference with newer settled_at and different values posts ONLY delta
    // (c) Distinct settlement_reference at same settled_at with conflicting net raises conflicting_settlement_evidence
    // (d) Incomplete later evidence (NULL net/settled_at) MUST NOT regress already reconciled/divergent charge
    // (e) ingest_pix_settlement_report_line rejects provider_code mismatch against report
    sql(`
      -- (a) Same economic values as stl-c1-1 (fee=49, comm=20) with new reference
      SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0001-0000-4000-8000-000000000001','mercado_pago','mp-c1','stl-c1-dup-ref','provider_settlement_report',repeat('f',64),5000,49,20,4931,'2026-11-20T18:05:00Z');
      -- (d) Incomplete NULL evidence must preserve divergent / 4931 / -49 / settled_at
      SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0001-0000-4000-8000-000000000001','mercado_pago','mp-c1','stl-c1-incomplete','provider_api_fee_details',repeat('1',64),5000,NULL,NULL,NULL,NULL);
    `);
    const c1NoDup = JSON.parse(sqlScalar(`SELECT json_build_object('fee_sum',(SELECT COALESCE(SUM(amount_cents),0) FROM public.platform_commission_entries WHERE charge_id='cccc0001-0000-4000-8000-000000000001' AND entry_type='gateway_fee'),'settled_sum',(SELECT COALESCE(SUM(amount_cents),0) FROM public.platform_commission_entries WHERE charge_id='cccc0001-0000-4000-8000-000000000001' AND entry_type='settled'),'rec_status',(SELECT reconciliation_status FROM public.payment_charges WHERE id='cccc0001-0000-4000-8000-000000000001'),'settled_net',(SELECT settled_merchant_net_cents FROM public.payment_charges WHERE id='cccc0001-0000-4000-8000-000000000001'),'div',(SELECT reconciliation_divergence_cents FROM public.payment_charges WHERE id='cccc0001-0000-4000-8000-000000000001'));`));
    if (c1NoDup.fee_sum !== 49 || c1NoDup.settled_sum !== 20 || c1NoDup.rec_status !== 'divergent' || c1NoDup.settled_net !== 4931 || c1NoDup.div !== -49) {
      throw Error('Deduplication or no-regression check failed: ' + JSON.stringify(c1NoDup));
    }

    // (b) Legitimate adjustment at newer settled_at posts ONLY delta (+11 fee, +5 settled)
    sql(`
      SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0001-0000-4000-8000-000000000001','mercado_pago','mp-c1','stl-c1-adj-newer','provider_settlement_report',repeat('2',64),5000,60,25,4915,'2026-11-20T18:10:00Z');
    `);
    const c1Adj = JSON.parse(sqlScalar(`SELECT json_build_object('fee_sum',(SELECT COALESCE(SUM(amount_cents),0) FROM public.platform_commission_entries WHERE charge_id='cccc0001-0000-4000-8000-000000000001' AND entry_type='gateway_fee'),'settled_sum',(SELECT COALESCE(SUM(amount_cents),0) FROM public.platform_commission_entries WHERE charge_id='cccc0001-0000-4000-8000-000000000001' AND entry_type='settled'),'fee_count',(SELECT count(*) FROM public.platform_commission_entries WHERE charge_id='cccc0001-0000-4000-8000-000000000001' AND entry_type='gateway_fee'));`));
    if (c1Adj.fee_sum !== 60 || c1Adj.settled_sum !== 25 || c1Adj.fee_count !== 2) {
      throw Error('Delta adjustment ledger check failed: ' + JSON.stringify(c1Adj));
    }

    // (c) Conflicting net at same settled_at with distinct reference MUST fail
    sql(`
      DO $$ BEGIN
        BEGIN
          PERFORM public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0001-0000-4000-8000-000000000001','mercado_pago','mp-c1','stl-c1-conflict-same-ts','provider_settlement_report',repeat('3',64),5000,60,25,4900,'2026-11-20T18:10:00Z');
          RAISE EXCEPTION 'Should fail conflicting_settlement_evidence';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM <> 'conflicting_settlement_evidence' THEN RAISE EXCEPTION 'Unexpected: %', SQLERRM; END IF;
        END;
      END $$;
    `);

    // (e) Provider mismatch on report line MUST fail
    sql(`
      DO $$ BEGIN
        BEGIN
          PERFORM public.ingest_pix_settlement_report_line('${repId}','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','other_provider','mp-c6:release:mismatch',repeat('4',64),'release','mp-c6',NULL,7000,70,20,6910,NULL,'2026-11-20T20:00:00Z','{}');
          RAISE EXCEPTION 'Should fail settlement_report_provider_mismatch';
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM <> 'settlement_report_provider_mismatch' THEN RAISE EXCEPTION 'Unexpected: %', SQLERRM; END IF;
        END;
      END $$;
    `);

    const store1Summary = JSON.parse(sqlScalar(`SELECT public.get_store_pix_reconciliation_summary('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',NULL);`));
    if (store1Summary.totalMatchingCharges !== 5 || store1Summary.totalGrossCents !== 25000) {
      throw Error('Store summary aggregation check failed: ' + JSON.stringify(store1Summary));
    }

    // 10. Refund reversals MUST NOT pollute settlement commission deduplication:
    // (a) Settlement -> partial refund -> new settlement evidence (no duplicate settled)
    // (b) Settlement -> full refund -> replay with distinct reference (no duplicate settled)
    // (c) Refund confirmed BEFORE first settlement -> first settlement posts exact 20 (not 40!)
    // (d) Concurrent refund_online_pix_charge + reconcile_online_pix_settlement
    sql(`
      INSERT INTO public.orders(id,tenant_id,store_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status) VALUES
        ('aaaa0007-0000-4000-8000-000000000007','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',7,gen_random_uuid(),repeat('7',64),'storefront','pickup','Cli 7','11999990007',4000,4000,'pix','pending'),
        ('aaaa0008-0000-4000-8000-000000000008','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',8,gen_random_uuid(),repeat('8',64),'storefront','pickup','Cli 8','11999990008',4000,4000,'pix','pending'),
        ('aaaa0009-0000-4000-8000-000000000009','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001',9,gen_random_uuid(),repeat('9',64),'storefront','pickup','Cli 9','11999990009',4000,4000,'pix','pending');
      INSERT INTO public.payment_records(id,tenant_id,order_id,method,status,amount_cents) VALUES
        ('bbbb0007-0000-4000-8000-000000000007','11111111-1111-4111-8111-111111111111','aaaa0007-0000-4000-8000-000000000007','pix','pending',4000),
        ('bbbb0008-0000-4000-8000-000000000008','11111111-1111-4111-8111-111111111111','aaaa0008-0000-4000-8000-000000000008','pix','pending',4000),
        ('bbbb0009-0000-4000-8000-000000000009','11111111-1111-4111-8111-111111111111','aaaa0009-0000-4000-8000-000000000009','pix','pending',4000);
      INSERT INTO public.payment_charges(id,tenant_id,store_id,order_id,payment_record_id,provider_code,provider_charge_id,idempotency_key,gross_cents,status,split_strategy,commission_cents,merchant_net_cents,commission_snapshot,receiving_account_id) VALUES
        ('cccc0007-0000-4000-8000-000000000007','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','aaaa0007-0000-4000-8000-000000000007','bbbb0007-0000-4000-8000-000000000007','mercado_pago','mp-c7','idem-c7',4000,'pending','ledger_receivable',20,3980,'{"ruleId":"pix_default_fixed","ruleVersion":1,"feeCents":20}'::jsonb,'seller-t1'),
        ('cccc0008-0000-4000-8000-000000000008','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','aaaa0008-0000-4000-8000-000000000008','bbbb0008-0000-4000-8000-000000000008','mercado_pago','mp-c8','idem-c8',4000,'pending','ledger_receivable',20,3980,'{"ruleId":"pix_default_fixed","ruleVersion":1,"feeCents":20}'::jsonb,'seller-t1'),
        ('cccc0009-0000-4000-8000-000000000009','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','aaaa0009-0000-4000-8000-000000000009','bbbb0009-0000-4000-8000-000000000009','mercado_pago','mp-c9','idem-c9',4000,'pending','ledger_receivable',20,3980,'{"ruleId":"pix_default_fixed","ruleVersion":1,"feeCents":20}'::jsonb,'seller-t1');
      SELECT public.confirm_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0007-0000-4000-8000-000000000007','mp-c7',4000,'approved',NULL,now(),true,'accrued');
      SELECT public.confirm_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0008-0000-4000-8000-000000000008','mp-c8',4000,'approved',NULL,now(),true,'accrued');
      SELECT public.confirm_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0009-0000-4000-8000-000000000009','mp-c9',4000,'approved',NULL,now(),true,'accrued');

      -- (a) c7: settlement -> partial refund -> new settlement evidence
      SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0007-0000-4000-8000-000000000007','mercado_pago','mp-c7','stl-c7-1','provider_settlement_report',repeat('a',64),4000,40,20,3940,'2026-11-20T21:00:00Z');
      SELECT public.refund_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0007-0000-4000-8000-000000000007',2000,'Estorno parcial c7','refunded',NULL,now(),NULL,true);
      SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0007-0000-4000-8000-000000000007','mercado_pago','mp-c7','stl-c7-2','provider_settlement_report',repeat('b',64),4000,40,20,3940,'2026-11-20T21:05:00Z');

      -- (b) c3 (already fully refunded with reversed=20): settle with 20, then replay with another reference -> must stay 20 (never 40!)
      SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0003-0000-4000-8000-000000000003','mercado_pago','mp-c3','stl-c3-replay-ref','provider_settlement_report',repeat('c',64),4000,40,20,3960,'2026-11-20T21:05:00Z');
      SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0003-0000-4000-8000-000000000003','mercado_pago','mp-c3','stl-c3-replay-ref-2','provider_settlement_report',repeat('f',64),4000,40,20,3960,'2026-11-20T21:06:00Z');

      -- (c) c8: full refund BEFORE first settlement -> first settlement must post 20 (not 40!)
      SELECT public.refund_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0008-0000-4000-8000-000000000008',4000,'Estorno total antes da liquidação','refunded',NULL,now(),NULL,true);
      SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0008-0000-4000-8000-000000000008','mercado_pago','mp-c8','stl-c8-1','provider_settlement_report',repeat('d',64),4000,40,20,3940,'2026-11-20T21:10:00Z');
    `);

    // (d) Concurrent refund + settlement on c9
    await Promise.all([
      execAsync('docker', [
        'exec', '-i', name, 'psql', '-X', '-tA', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit', '-c',
        `SELECT public.refund_online_pix_charge('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0009-0000-4000-8000-000000000009',4000,'Estorno concorrente c9','refunded',NULL,now(),NULL,true);`,
      ]),
      execAsync('docker', [
        'exec', '-i', name, 'psql', '-X', '-tA', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit', '-c',
        `SELECT public.reconcile_online_pix_settlement('11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','cccc0009-0000-4000-8000-000000000009','mercado_pago','mp-c9','stl-c9-conc','provider_settlement_report',repeat('e',64),4000,40,20,3940,'2026-11-20T21:15:00Z');`,
      ]),
    ]);

    const refundLedgerCheck = JSON.parse(sqlScalar(`
      SELECT json_build_object(
        'c7_settled', (SELECT COALESCE(SUM(amount_cents),0) FROM public.platform_commission_entries WHERE charge_id='cccc0007-0000-4000-8000-000000000007' AND entry_type='settled'),
        'c7_reversed', (SELECT COALESCE(SUM(amount_cents),0) FROM public.platform_commission_entries WHERE charge_id='cccc0007-0000-4000-8000-000000000007' AND entry_type='reversed'),
        'c3_settled', (SELECT COALESCE(SUM(amount_cents),0) FROM public.platform_commission_entries WHERE charge_id='cccc0003-0000-4000-8000-000000000003' AND entry_type='settled'),
        'c8_settled', (SELECT COALESCE(SUM(amount_cents),0) FROM public.platform_commission_entries WHERE charge_id='cccc0008-0000-4000-8000-000000000008' AND entry_type='settled'),
        'c9_settled', (SELECT COALESCE(SUM(amount_cents),0) FROM public.platform_commission_entries WHERE charge_id='cccc0009-0000-4000-8000-000000000009' AND entry_type='settled'),
        'c9_reversed', (SELECT COALESCE(SUM(amount_cents),0) FROM public.platform_commission_entries WHERE charge_id='cccc0009-0000-4000-8000-000000000009' AND entry_type='reversed')
      );
    `));
    if (
      refundLedgerCheck.c7_settled !== 20 ||
      refundLedgerCheck.c7_reversed !== 0 ||
      refundLedgerCheck.c3_settled !== 20 ||
      refundLedgerCheck.c8_settled !== 20 ||
      refundLedgerCheck.c9_settled !== 20 ||
      refundLedgerCheck.c9_reversed !== 20
    ) {
      throw Error('Refund vs settlement separation check failed: ' + JSON.stringify(refundLedgerCheck));
    }

    console.log('MVP13C_RECONCILIATION_AUDIT_PASS migrations=36 concurrency=1_fresh_1_replay divergence=-49 partial_refund_null_fee=preserved full_refund_reversed=20 reports=idempotent_quarantine_recovery provenance=hardened ledger_dedup=verified refund_sep=verified');
  } finally {
    if (created) {
      try { run(['rm', '-f', name]); } catch { }
    }
  }
})();

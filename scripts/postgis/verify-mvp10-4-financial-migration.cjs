// Verificação real de upgrade da 31ª migration (MVP-10.4 Fase 2B Hardened) sobre as 30 migrations
// anteriores em PostgreSQL/PostGIS 17.11 descartável (sem conexão com DEV):
//   - FKs compostas ON DELETE SET NULL (coluna específica) vs ON DELETE RESTRICT
//   - Imutabilidade de auditoria (GRANT SELECT + triggers BEFORE UPDATE/DELETE/TRUNCATE)
//   - Coerência estrita de tenant/loja/provider entre pedido, fatura e lote
//   - Comprovação obrigatória de documento/lote 'transferred' para liquidação
//   - Idempotência, concorrência paralela, precedência, saldos negativos e zero efeitos colaterais
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const suffix = `${process.pid}-${Date.now()}`;
const network = `saas-mvp104-upg-net-${suffix}`;
const dbContainer = `saas-mvp104-upg-db-${suffix}`;
const password = crypto.randomBytes(16).toString('hex');
const targetDb = 'saas_mvp104_upgrade';

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  });
}

function sql(database, statement) {
  return run(
    'docker',
    ['exec', '-i', dbContainer, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database],
    { input: statement },
  ).trim();
}

function sqlAsRole(database, role, statement) {
  return sql(database, `BEGIN;\nSET LOCAL ROLE ${role};\n${statement}\nCOMMIT;`);
}

function sqlAsync(database, statement) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'docker',
      ['exec', '-i', dbContainer, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database],
      { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c.toString(); });
    child.stderr.on('data', (c) => { err += c.toString(); });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(out.trim());
      else reject(new Error(`psql failed (${code}): ${err}`));
    });
    child.stdin.end(statement);
  });
}

async function waitReady() {
  for (let i = 0; i < 90; i += 1) {
    try {
      const comm = run('docker', ['exec', dbContainer, 'cat', '/proc/1/comm']).trim();
      const ready = run('docker', ['exec', dbContainer, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']);
      if (comm === '.postgres-wrapp' && ready.includes('accepting connections')) return;
    } catch {
      // aguarda inicialização
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('PostgreSQL container did not become ready in time');
}

(async () => {
  try {
    run('docker', ['network', 'create', '--internal', network]);
    run('docker', [
      'run',
      '-d',
      '--name',
      dbContainer,
      '--network',
      network,
      '--memory',
      '1g',
      '--tmpfs',
      '/var/lib/postgresql/data:rw,size=512m',
      '-e',
      `POSTGRES_PASSWORD=${password}`,
      'supabase/postgres:17.11.0.011',
    ]);
    await waitReady();

    run('docker', [
      'exec',
      dbContainer,
      'psql',
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'supabase_admin',
      '-d',
      'template1',
      '-c',
      `CREATE DATABASE ${targetDb} TEMPLATE template0`,
    ]);

    const authSchema = run('docker', [
      'exec',
      dbContainer,
      'pg_dump',
      '-s',
      '-U',
      'supabase_admin',
      '-n',
      'auth',
      'postgres',
    ]);
    sql(targetDb, authSchema);
    sql(
      targetDb,
      `
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS storage.buckets (
        id text PRIMARY KEY,
        name text,
        public boolean,
        file_size_limit bigint,
        allowed_mime_types text[]
      );
      CREATE SCHEMA IF NOT EXISTS extensions;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;
      `,
    );

    const migDir = path.join(root, 'supabase', 'migrations');
    const allMigs = fs
      .readdirSync(migDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const mvp104Mig = '20261116030040_mvp10_4_official_financial_reconciliation.sql';
    const pre31Migs = allMigs.filter((f) => f < '20261116030040_');
    if (pre31Migs.length !== 30 || !allMigs.includes(mvp104Mig)) {
      throw new Error(`Expected 30 pre-MVP-10.4 migrations + ${mvp104Mig}, found pre=${pre31Migs.length}`);
    }

    for (const file of pre31Migs) {
      sql(targetDb, fs.readFileSync(path.join(migDir, file), 'utf8'));
    }

    // Seed pré-migration #31 com pedido histórico #349004
    sql(
      targetDb,
      `
      INSERT INTO auth.users (id, email)
      VALUES ('11111111-1111-4111-8111-111111111111', 'owner@mvp104-test.invalid')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.tenants (id, name, slug, status)
      VALUES
        ('22222222-2222-4222-8222-222222222222', 'Tenant A', 'tenant-a', 'active'),
        ('22222222-2222-4222-8222-222222222229', 'Tenant B', 'tenant-b', 'active');

      INSERT INTO public.stores (id, tenant_id, name, slug, status)
      VALUES
        ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'Loja Matriz', 'matriz', 'active'),
        ('33333333-3333-4333-8333-333333333334', '22222222-2222-4222-8222-222222222222', 'Loja Filial', 'filial', 'active'),
        ('33333333-3333-4333-8333-333333333339', '22222222-2222-4222-8222-222222222229', 'Loja Tenant B', 'loja-b', 'active');

      INSERT INTO public.integration_connections (id, tenant_id, store_id, provider, status, environment, mode, enabled)
      VALUES
        ('66666666-6666-4666-8666-666666666666', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '99food', 'connected', 'production', 'live_api', true),
        ('66666666-6666-4666-8666-666666666667', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', 'ifood', 'connected', 'production', 'live_api', true);

      SELECT public.import_external_marketplace_order(
        '22222222-2222-4222-8222-222222222222'::uuid,
        '33333333-3333-4333-8333-333333333333'::uuid,
        '66666666-6666-4666-8666-666666666666'::uuid,
        '99food',
        '5764700831228168157',
        'evt-hist-349004',
        jsonb_build_object(
          'displayId', '349004',
          'fulfillmentType', 'delivery',
          'deliveryOwnership', 'marketplace',
          'paymentType', 'platform_online',
          'paymentMethod', 'pix',
          'externalPaymentStatus', 'paid',
          'collectionResponsibility', 'marketplace',
          'subtotalCents', 6199,
          'deliveryFeeCents', 0,
          'discountCents', 5259,
          'totalCents', 940,
          'serviceFeeCents', 151,
          'merchantFundedDiscountCents', 2360,
          'platformFundedDiscountCents', 2899,
          'customerPaidCents', 940,
          'amountToCollectCents', 0,
          'items', jsonb_build_array(
            jsonb_build_object('productName', 'Acai Ninho 770ml', 'quantity', 1, 'unitPriceCents', 6199, 'totalCents', 6199)
          )
        )
      );
      `,
    );

    // Aplica a 31ª migration
    sql(targetDb, fs.readFileSync(path.join(migDir, mvp104Mig), 'utf8'));

    // Validações completas
    sql(
      targetDb,
      `
      DO $$
      DECLARE
        v_ord public.orders%ROWTYPE;
        v_rls_count integer;
        v_anon_privs integer;
        v_audit_svc_privs text[];
        v_fn_privs integer;
        v_total_chk_preserved integer;
        v_res jsonb;
        v_res2 jsonb;
        v_cnt integer;
        v_notif_before integer;
        v_notif_after integer;
        v_hist_before integer;
        v_hist_after integer;
        v_inv_before integer;
        v_inv_after integer;
        v_cash_before integer;
        v_cash_after integer;
        v_caught boolean;
        v_stmt_99_1 uuid;
        v_stmt_99_2 uuid;
        v_stmt_ifood uuid;
        v_stmt_orphan uuid;
        v_batch_99_sched uuid;
        v_batch_99_paid uuid;
        v_batch_99_rev2 uuid;
        v_batch_ifood uuid;
        v_batch_orphan uuid;
        v_del_ord_id uuid;
        v_entry_del_id uuid;
        v_entry_row public.marketplace_settlement_entries%ROWTYPE;
        v_batch_row public.marketplace_payout_batches%ROWTYPE;
      BEGIN
        -- 0. Pedido histórico pré-migration permanece intocado (sem backfill)
        SELECT * INTO v_ord
        FROM public.orders
        WHERE external_order_id = '5764700831228168157';
        IF v_ord.platform_commission_cents IS NOT NULL
           OR v_ord.platform_logistics_cost_cents IS NOT NULL
           OR v_ord.payment_processing_fee_cents IS NOT NULL
           OR v_ord.demonstrated_payout_cents IS NOT NULL
           OR v_ord.confirmed_payout_cents IS NOT NULL THEN
          RAISE EXCEPTION 'historical_order_was_retroactively_modified';
        END IF;

        -- Constraints comerciais não-relacionadas preservadas (ex: total_cents >= 0, subtotal_cents >= 0)
        SELECT count(*) INTO v_total_chk_preserved
        FROM pg_constraint c
        WHERE c.conrelid = 'public.orders'::regclass
          AND c.contype = 'c'
          AND (pg_get_constraintdef(c.oid) LIKE '%total_cents%' OR pg_get_constraintdef(c.oid) LIKE '%subtotal_cents%');
        IF v_total_chk_preserved < 2 THEN
          RAISE EXCEPTION 'unrelated_order_constraints_unexpectedly_dropped';
        END IF;

        -- 1. RLS, grants e auditoria somente-leitura para service_role
        SELECT count(*) INTO v_rls_count
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN (
            'marketplace_settlement_statements',
            'marketplace_payout_batches',
            'marketplace_settlement_entries',
            'marketplace_financial_reconciliation_audits'
          )
          AND c.relrowsecurity = true;
        IF v_rls_count <> 4 THEN
          RAISE EXCEPTION 'expected_rls_on_4_tables, got %', v_rls_count;
        END IF;

        SELECT count(*) INTO v_anon_privs
        FROM information_schema.table_privileges
        WHERE table_schema = 'public'
          AND table_name IN (
            'marketplace_settlement_statements',
            'marketplace_payout_batches',
            'marketplace_settlement_entries',
            'marketplace_financial_reconciliation_audits'
          )
          AND grantee IN ('anon', 'authenticated', 'PUBLIC');
        IF v_anon_privs <> 0 THEN
          RAISE EXCEPTION 'unexpected_non_service_role_table_privileges: %', v_anon_privs;
        END IF;

        SELECT array_agg(privilege_type::text ORDER BY privilege_type) INTO v_audit_svc_privs
        FROM information_schema.table_privileges
        WHERE table_schema = 'public'
          AND table_name = 'marketplace_financial_reconciliation_audits'
          AND grantee = 'service_role';
        IF v_audit_svc_privs IS DISTINCT FROM ARRAY['SELECT'] THEN
          RAISE EXCEPTION 'expected_service_role_only_SELECT_on_audit, got %', v_audit_svc_privs;
        END IF;

        SELECT count(*) INTO v_fn_privs
        FROM information_schema.routine_privileges
        WHERE routine_schema = 'public'
          AND routine_name IN ('reconcile_external_order_financials', 'import_external_marketplace_order')
          AND grantee IN ('anon', 'authenticated', 'PUBLIC');
        IF v_fn_privs <> 0 THEN
          RAISE EXCEPTION 'unexpected_non_service_role_fn_privileges: %', v_fn_privs;
        END IF;

        -- 2. Isolamento multi-loja/multi-tenant
        v_caught := false;
        BEGIN
          PERFORM public.reconcile_external_order_financials(
            '22222222-2222-4222-8222-222222222222'::uuid,
            '33333333-3333-4333-8333-333333333334'::uuid,
            '99food',
            '5764700831228168157',
            '{"source":"official_order_api","platformCommissionCents":387}'::jsonb
          );
        EXCEPTION WHEN SQLSTATE 'P0002' THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN
          RAISE EXCEPTION 'expected_cross_store_isolation_rejection';
        END IF;

        -- Snapshot de contadores operacionais antes da conciliação
        SELECT count(*) INTO v_notif_before FROM public.operational_notifications WHERE order_id = v_ord.id;
        SELECT count(*) INTO v_hist_before FROM public.order_status_history WHERE order_id = v_ord.id;
        SELECT count(*) INTO v_inv_before FROM public.inventory_movements;
        SELECT count(*) INTO v_cash_before FROM public.cash_movements;

        -- 3. Conciliação Fase 2A (#349004) via API oficial de pedidos + idempotência
        v_res := public.reconcile_external_order_financials(
          '22222222-2222-4222-8222-222222222222'::uuid,
          '33333333-3333-4333-8333-333333333333'::uuid,
          '99food',
          '5764700831228168157',
          jsonb_build_object(
            'source', 'official_order_api',
            'statementRef', 'order_api:5764700831228168157',
            'platformCommissionCents', 387,
            'logisticsCostCents', 949,
            'storeChargedDeliveryPriceCents', 1799,
            'merchantItemDiscountCents', 1860,
            'platformItemDiscountCents', 1600,
            'merchantDeliverySubsidyCents', 500,
            'platformDeliverySubsidyCents', 1299
          )
        );
        IF (v_res->>'appliedCount')::integer <> 7 THEN
          RAISE EXCEPTION 'expected_7_applied, got %', v_res;
        END IF;

        v_res2 := public.reconcile_external_order_financials(
          '22222222-2222-4222-8222-222222222222'::uuid,
          '33333333-3333-4333-8333-333333333333'::uuid,
          '99food',
          '5764700831228168157',
          jsonb_build_object(
            'source', 'official_order_api',
            'statementRef', 'order_api:5764700831228168157',
            'platformCommissionCents', 387,
            'logisticsCostCents', 949,
            'storeChargedDeliveryPriceCents', 1799,
            'merchantItemDiscountCents', 1860,
            'platformItemDiscountCents', 1600,
            'merchantDeliverySubsidyCents', 500,
            'platformDeliverySubsidyCents', 1299
          )
        );
        IF (v_res2->>'appliedCount')::integer <> 0 THEN
          RAISE EXCEPTION 'expected_idempotent_zero_applied, got %', v_res2;
        END IF;

        -- 4. Imutabilidade da auditoria: tentativa de UPDATE/DELETE falha mesmo como owner
        v_caught := false;
        BEGIN
          UPDATE public.marketplace_financial_reconciliation_audits
          SET new_value_cents = 999
          WHERE order_id = v_ord.id;
        EXCEPTION WHEN SQLSTATE '42501' THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN
          RAISE EXCEPTION 'expected_audit_UPDATE_blocked';
        END IF;

        v_caught := false;
        BEGIN
          DELETE FROM public.marketplace_financial_reconciliation_audits
          WHERE order_id = v_ord.id;
        EXCEPTION WHEN SQLSTATE '42501' THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN
          RAISE EXCEPTION 'expected_audit_DELETE_blocked';
        END IF;

        -- 5. Payload arbitrário com official_statement_import SEM fatura persistida deve ser rejeitado
        v_res := public.reconcile_external_order_financials(
          '22222222-2222-4222-8222-222222222222'::uuid,
          '33333333-3333-4333-8333-333333333333'::uuid,
          '99food',
          '5764700831228168157',
          jsonb_build_object(
            'source', 'official_statement_import',
            'statementRef', 'STMT-FANTASMA',
            'batchRef', 'BATCH-FANTASMA',
            'settledAt', '2026-11-16T10:00:00Z',
            'paymentProcessingFeeCents', 139,
            'confirmedPayoutCents', 2364
          )
        );
        IF (v_res->'decisions'->>'payment_processing_fee') <> 'rejected_unverified_source'
           OR (v_res->'decisions'->>'confirmed_payout') <> 'rejected_unverified_source' THEN
          RAISE EXCEPTION 'expected_arbitrary_statement_rejected, got %', v_res;
        END IF;

        -- 6. Coerência entre provider (99food vs ifood) em FKs e RPC
        INSERT INTO public.marketplace_settlement_statements (
          tenant_id, store_id, provider, statement_ref, source, period_start, period_end, expected_period_payout_cents
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          'ifood', 'STMT-IFOOD-W46', 'official_statement_import', '2026-11-09', '2026-11-15', 5000
        ) RETURNING id INTO v_stmt_ifood;

        INSERT INTO public.marketplace_payout_batches (
          tenant_id, store_id, statement_id, provider, batch_ref, statement_ref, source, net_transfer_cents, transfer_status, transferred_at
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          v_stmt_ifood, 'ifood', 'BATCH-IFOOD-W46', 'STMT-IFOOD-W46', 'official_statement_import', 5000, 'transferred', '2026-11-16T10:00:00Z'
        ) RETURNING id INTO v_batch_ifood;

        -- FK composta bloqueia lote 99food apontando para fatura iFood no mesmo tenant/loja
        v_caught := false;
        BEGIN
          INSERT INTO public.marketplace_payout_batches (
            tenant_id, store_id, statement_id, provider, batch_ref, statement_ref, source, net_transfer_cents, transfer_status, transferred_at
          ) VALUES (
            '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
            v_stmt_ifood, '99food', 'BATCH-CROSS-PROVIDER', 'STMT-IFOOD-W46', 'official_statement_import', 1000, 'transferred', '2026-11-16T10:00:00Z'
          );
        EXCEPTION WHEN SQLSTATE '23503' THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN
          RAISE EXCEPTION 'expected_fk_provider_mismatch_batch_statement_rejected';
        END IF;

        -- RPC bloqueia conciliar pedido 99food com fatura iFood (por statementId ou statementRef)
        v_caught := false;
        BEGIN
          PERFORM public.reconcile_external_order_financials(
            '22222222-2222-4222-8222-222222222222'::uuid,
            '33333333-3333-4333-8333-333333333333'::uuid,
            '99food',
            '5764700831228168157',
            jsonb_build_object(
              'source', 'official_statement_import',
              'statementId', v_stmt_ifood,
              'batchId', v_batch_ifood,
              'confirmedPayoutCents', 2364
            )
          );
        EXCEPTION WHEN SQLSTATE 'P0002' THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN
          RAISE EXCEPTION 'expected_rpc_cross_provider_statementId_rejected';
        END IF;

        -- 7. Fatura 99Food válida + lote ainda agendado ('scheduled'):
        --    permite demonstrado (2364) MAS mantém status 'pending_settlement' e bloqueia confirmed_payout!
        INSERT INTO public.marketplace_settlement_statements (
          tenant_id, store_id, provider, statement_ref, source, period_start, period_end, expected_period_payout_cents
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          '99food', 'STMT-2026-W46', 'official_statement_import', '2026-11-09', '2026-11-15', 2164
        ) RETURNING id INTO v_stmt_99_1;

        INSERT INTO public.marketplace_payout_batches (
          tenant_id, store_id, statement_id, provider, batch_ref, statement_ref, source, net_transfer_cents, transfer_status, scheduled_at
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          v_stmt_99_1, '99food', 'BATCH-2026-W46-SCHED', 'STMT-2026-W46', 'official_statement_import', 2164, 'scheduled', '2026-11-16T10:00:00Z'
        ) RETURNING id INTO v_batch_99_sched;

        v_res := public.reconcile_external_order_financials(
          '22222222-2222-4222-8222-222222222222'::uuid,
          '33333333-3333-4333-8333-333333333333'::uuid,
          '99food',
          '5764700831228168157',
          jsonb_build_object(
            'source', 'official_statement_import',
            'statementRef', 'STMT-2026-W46',
            'batchRef', 'BATCH-2026-W46-SCHED',
            'paymentProcessingFeeCents', 139,
            'platformAdjustmentsCents', -200,
            'demonstratedPayoutCents', 2364,
            'confirmedPayoutCents', 2164
          )
        );
        IF (v_res->'decisions'->>'demonstrated_payout') <> 'applied'
           OR (v_res->'decisions'->>'confirmed_payout') <> 'rejected_unverified_source'
           OR (v_res->>'financialReconciliationStatus') <> 'pending_settlement' THEN
          RAISE EXCEPTION 'expected_demonstrated_without_settled_on_scheduled_batch, got %', v_res;
        END IF;

        -- 8. Lote transferido ('transferred') + validação de moeda e confirmação de liquidação
        INSERT INTO public.marketplace_payout_batches (
          tenant_id, store_id, statement_id, provider, batch_ref, statement_ref, source, net_transfer_cents, transfer_status, transferred_at
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          v_stmt_99_1, '99food', 'BATCH-2026-W46-01', 'STMT-2026-W46', 'official_statement_import', 2164, 'transferred', '2026-11-16T10:00:00Z'
        ) RETURNING id INTO v_batch_99_paid;

        -- Moeda divergente (USD vs BRL) bloqueada
        v_res := public.reconcile_external_order_financials(
          '22222222-2222-4222-8222-222222222222'::uuid,
          '33333333-3333-4333-8333-333333333333'::uuid,
          '99food',
          '5764700831228168157',
          jsonb_build_object(
            'source', 'official_statement_import',
            'statementRef', 'STMT-2026-W46',
            'batchRef', 'BATCH-2026-W46-01',
            'currency', 'USD',
            'confirmedPayoutCents', 2164
          )
        );
        IF (v_res->'decisions'->>'confirmed_payout') <> 'rejected_unverified_source' THEN
          RAISE EXCEPTION 'expected_currency_mismatch_rejected, got %', v_res;
        END IF;

        -- Liquidação válida BRL
        v_res := public.reconcile_external_order_financials(
          '22222222-2222-4222-8222-222222222222'::uuid,
          '33333333-3333-4333-8333-333333333333'::uuid,
          '99food',
          '5764700831228168157',
          jsonb_build_object(
            'source', 'official_statement_import',
            'statementRef', 'STMT-2026-W46',
            'batchRef', 'BATCH-2026-W46-01',
            'confirmedPayoutCents', 2164
          )
        );
        IF (v_res->>'financialReconciliationStatus') <> 'settled'
           OR (v_res->>'confirmedPayoutCents')::integer <> 2164 THEN
          RAISE EXCEPTION 'expected_settled_2164, got %', v_res;
        END IF;

        -- Tentativa antiga da API de pedidos não altera pedido liquidado
        v_res := public.reconcile_external_order_financials(
          '22222222-2222-4222-8222-222222222222'::uuid,
          '33333333-3333-4333-8333-333333333333'::uuid,
          '99food',
          '5764700831228168157',
          jsonb_build_object(
            'source', 'official_order_api',
            'statementRef', 'order_api:5764700831228168157',
            'platformCommissionCents', 410
          )
        );
        IF (v_res->'decisions'->>'platform_commission') <> 'skipped_precedence'
           OR (v_res->>'financialReconciliationStatus') <> 'settled' THEN
          RAISE EXCEPTION 'settled_order_regressed_or_overwritten: %', v_res;
        END IF;

        -- 9. Saldo líquido negativo (-150) via documento revisão 2 + lote transferido próprio
        INSERT INTO public.marketplace_settlement_statements (
          tenant_id, store_id, provider, statement_ref, document_revision, source, period_start, period_end, expected_period_payout_cents
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          '99food', 'STMT-2026-W47-ADJ', 2, 'official_statement_import', '2026-11-16', '2026-11-22', -150
        ) RETURNING id INTO v_stmt_99_2;

        INSERT INTO public.marketplace_payout_batches (
          tenant_id, store_id, statement_id, provider, batch_ref, statement_ref, source, net_transfer_cents, transfer_status, transferred_at
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          v_stmt_99_2, '99food', 'BATCH-2026-W47-01', 'STMT-2026-W47-ADJ', 'official_statement_import', -150, 'transferred', '2026-11-23T10:00:00Z'
        ) RETURNING id INTO v_batch_99_rev2;

        v_res := public.reconcile_external_order_financials(
          '22222222-2222-4222-8222-222222222222'::uuid,
          '33333333-3333-4333-8333-333333333333'::uuid,
          '99food',
          '5764700831228168157',
          jsonb_build_object(
            'source', 'official_statement_import',
            'statementRef', 'STMT-2026-W47-ADJ',
            'batchRef', 'BATCH-2026-W47-01',
            'documentRevision', 2,
            'demonstratedPayoutCents', -150,
            'confirmedPayoutCents', -150
          )
        );
        IF (v_res->>'confirmedPayoutCents')::integer <> -150
           OR (v_res->>'demonstratedPayoutCents')::integer <> -150 THEN
          RAISE EXCEPTION 'expected_negative_net_payout_supported, got %', v_res;
        END IF;

        -- Validação zero efeitos colaterais operacionais/estoque/caixa/notificações
        SELECT * INTO v_ord FROM public.orders WHERE id = v_ord.id;
        IF v_ord.subtotal_cents <> 6199 OR v_ord.total_cents <> 940 OR v_ord.operational_status <> 'pending'
           OR v_ord.platform_adjustments_cents <> -200 OR v_ord.payment_processing_fee_cents <> 139 THEN
          RAISE EXCEPTION 'unexpected_order_state_after_reconcile';
        END IF;
        SELECT count(*) INTO v_notif_after FROM public.operational_notifications WHERE order_id = v_ord.id;
        SELECT count(*) INTO v_hist_after FROM public.order_status_history WHERE order_id = v_ord.id;
        SELECT count(*) INTO v_inv_after FROM public.inventory_movements;
        SELECT count(*) INTO v_cash_after FROM public.cash_movements;
        IF v_notif_before <> v_notif_after OR v_hist_before <> v_hist_after
           OR v_inv_before <> v_inv_after OR v_cash_before <> v_cash_after THEN
          RAISE EXCEPTION 'operational_side_effects_detected';
        END IF;

        -- 10. FKs compostas ON DELETE SET NULL (coluna específica) vs ON DELETE RESTRICT
        -- 10A) Exclusão de fatura vinculada a lote sem entries -> anula apenas statement_id preservando tenant/store/provider
        INSERT INTO public.marketplace_settlement_statements (
          tenant_id, store_id, provider, statement_ref, source
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          '99food', 'STMT-DEL-ORPHAN', 'official_statement_import'
        ) RETURNING id INTO v_stmt_orphan;

        INSERT INTO public.marketplace_payout_batches (
          tenant_id, store_id, statement_id, provider, batch_ref, statement_ref, source, net_transfer_cents, transfer_status
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          v_stmt_orphan, '99food', 'BATCH-DEL-ORPHAN', 'STMT-DEL-ORPHAN', 'official_statement_import', 100, 'scheduled'
        ) RETURNING id INTO v_batch_orphan;

        DELETE FROM public.marketplace_settlement_statements WHERE id = v_stmt_orphan;
        SELECT * INTO v_batch_row FROM public.marketplace_payout_batches WHERE id = v_batch_orphan;
        IF v_batch_row.statement_id IS NOT NULL
           OR v_batch_row.tenant_id <> '22222222-2222-4222-8222-222222222222'::uuid
           OR v_batch_row.store_id <> '33333333-3333-4333-8333-333333333333'::uuid
           OR v_batch_row.provider <> '99food' THEN
          RAISE EXCEPTION 'expected_only_statement_id_set_null_preserving_context';
        END IF;

        -- 10B) Exclusão de pedido opcional com lançamento (sem auditoria) -> anula apenas order_id mantendo tenant/store/provider
        INSERT INTO public.orders (
          tenant_id, store_id, order_number, idempotency_key, request_hash, source, fulfillment_type,
          customer_name, subtotal_cents, delivery_fee_cents, discount_cents, total_cents,
          payment_method, payment_status, operational_status, external_provider, external_order_id
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          999001, gen_random_uuid(), repeat('d', 64), '99food', 'pickup',
          'Pedido Deletavel', 1500, 0, 0, 1500,
          'pix', 'paid', 'pending', '99food', 'EXT-DEL-999001'
        ) RETURNING id INTO v_del_ord_id;

        INSERT INTO public.marketplace_settlement_entries (
          tenant_id, store_id, order_id, provider, external_order_id, statement_ref,
          component_type, amount_cents, source, idempotency_hash
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          v_del_ord_id, '99food', 'EXT-DEL-999001', 'order_api:EXT-DEL-999001',
          'commission', 120, 'official_order_api', repeat('e', 64)
        ) RETURNING id INTO v_entry_del_id;

        DELETE FROM public.orders WHERE id = v_del_ord_id;
        SELECT * INTO v_entry_row FROM public.marketplace_settlement_entries WHERE id = v_entry_del_id;
        IF v_entry_row.order_id IS NOT NULL
           OR v_entry_row.tenant_id <> '22222222-2222-4222-8222-222222222222'::uuid
           OR v_entry_row.store_id <> '33333333-3333-4333-8333-333333333333'::uuid
           OR v_entry_row.provider <> '99food' THEN
          RAISE EXCEPTION 'expected_only_order_id_set_null_preserving_context';
        END IF;

        -- 10C) Evidência financeira/auditoria bloqueia exclusão de fatura/pedido referenciado (ON DELETE RESTRICT)
        v_caught := false;
        BEGIN
          DELETE FROM public.marketplace_settlement_statements WHERE id = v_stmt_99_1;
        EXCEPTION WHEN SQLSTATE '23503' THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN
          RAISE EXCEPTION 'expected_statement_restrict_when_referenced_by_entries';
        END IF;

        v_caught := false;
        BEGIN
          DELETE FROM public.orders WHERE id = v_ord.id;
        EXCEPTION WHEN SQLSTATE '23503' THEN
          v_caught := true;
        END;
        IF NOT v_caught THEN
          RAISE EXCEPTION 'expected_audited_order_delete_restricted';
        END IF;
      END $$;
      `,
    );

    // 11. Testa service_role direto bloqueado em INSERT/UPDATE/DELETE na auditoria e funções internas
    let serviceInsertBlocked = false;
    let serviceUpdateBlocked = false;
    let serviceDeleteBlocked = false;
    try {
      sqlAsRole(
        targetDb,
        'service_role',
        `INSERT INTO public.marketplace_financial_reconciliation_audits
          (tenant_id, store_id, order_id, provider, external_order_id, component_name, new_source, decision)
         VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '99food', 'x', 'c', 'unknown', 'applied');`,
      );
    } catch {
      serviceInsertBlocked = true;
    }
    try {
      sqlAsRole(
        targetDb,
        'service_role',
        `UPDATE public.marketplace_financial_reconciliation_audits SET new_value_cents = 999 WHERE true;`,
      );
    } catch {
      serviceUpdateBlocked = true;
    }
    try {
      sqlAsRole(
        targetDb,
        'service_role',
        `DELETE FROM public.marketplace_financial_reconciliation_audits WHERE true;`,
      );
    } catch {
      serviceDeleteBlocked = true;
    }
    if (!serviceInsertBlocked || !serviceUpdateBlocked || !serviceDeleteBlocked) {
      throw new Error(
        `Expected service_role INSERT/UPDATE/DELETE blocked: ins=${serviceInsertBlocked} upd=${serviceUpdateBlocked} del=${serviceDeleteBlocked}`,
      );
    }

    // 12. Teste real de concorrência em 2 conexões paralelas
    sql(
      targetDb,
      `
      SELECT public.import_external_marketplace_order(
        '22222222-2222-4222-8222-222222222222'::uuid,
        '33333333-3333-4333-8333-333333333333'::uuid,
        '66666666-6666-4666-8666-666666666666'::uuid,
        '99food',
        '5764700831228169999',
        'evt-conc-9999',
        jsonb_build_object(
          'displayId', '349999',
          'fulfillmentType', 'pickup',
          'paymentType', 'platform_online',
          'paymentMethod', 'pix',
          'subtotalCents', 3000,
          'deliveryFeeCents', 0,
          'discountCents', 0,
          'totalCents', 3000,
          'items', jsonb_build_array(
            jsonb_build_object('productName', 'Item Conc', 'quantity', 1, 'unitPriceCents', 3000, 'totalCents', 3000)
          )
        )
      );
      `,
    );

    const concStmt = `
      SELECT public.reconcile_external_order_financials(
        '22222222-2222-4222-8222-222222222222'::uuid,
        '33333333-3333-4333-8333-333333333333'::uuid,
        '99food',
        '5764700831228169999',
        '{"source":"official_order_api","statementRef":"order_api:conc","platformCommissionCents":240,"logisticsCostCents":0}'::jsonb
      );
    `;
    const [c1, c2] = await Promise.all([
      sqlAsync(targetDb, concStmt),
      sqlAsync(targetDb, concStmt),
    ]);
    const r1 = JSON.parse(c1);
    const r2 = JSON.parse(c2);
    const totalAppliedConc = Number(r1.appliedCount) + Number(r2.appliedCount);
    if (totalAppliedConc !== 2) {
      throw new Error(`Concurrency mismatch: expected 2 total applied across concurrent calls, got ${totalAppliedConc}`);
    }

    console.log('MVP10_4_UPGRADE_VERIFICATION_OK', JSON.stringify({
      migration: mvp104Mig,
      serviceInsertBlocked,
      concurrencyAppliedTotal: totalAppliedConc,
      status: 'PASSED',
    }));
  } finally {
    try { run('docker', ['rm', '-f', dbContainer]); } catch {}
    try { run('docker', ['network', 'rm', network]); } catch {}
  }
})().catch((err) => {
  console.error('MVP10_4_UPGRADE_VERIFICATION_FAILED:', err.message);
  process.exitCode = 1;
});

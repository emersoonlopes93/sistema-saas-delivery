// Verificação real de upgrade da 31ª migration (MVP-10.4 Fase 2B) sobre as 30 migrations anteriores
// em PostgreSQL/PostGIS descartável (RLS, grants, isolamento tenant/loja, idempotência, concorrência,
// precedência de fontes, ajustes negativos e preservação estrita de pedido histórico/estoque/caixa/notificações).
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

    // Seed pré-migration #31 com pedido histórico 349004 já persistido nas 30 migrations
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
        ('66666666-6666-4666-8666-666666666666', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '99food', 'connected', 'production', 'live_api', true);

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

    // Aplica a 31ª migration exatamente como em ambiente limpo/DEV
    sql(targetDb, fs.readFileSync(path.join(migDir, mvp104Mig), 'utf8'));

    // Verifica que a migration NÃO alterou automaticamente o pedido histórico pré-existente (#349004)
    sql(
      targetDb,
      `
      DO $$
      DECLARE
        v_ord public.orders%ROWTYPE;
        v_rls_count integer;
        v_anon_privs integer;
        v_fn_privs integer;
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
        v_stmt_id uuid;
        v_batch_id uuid;
      BEGIN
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

        -- 1. RLS e revogação total para PUBLIC/anon/authenticated nas 4 novas tabelas e 2 RPCs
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

        SELECT count(*) INTO v_fn_privs
        FROM information_schema.routine_privileges
        WHERE routine_schema = 'public'
          AND routine_name IN ('reconcile_external_order_financials', 'import_external_marketplace_order')
          AND grantee IN ('anon', 'authenticated', 'PUBLIC');
        IF v_fn_privs <> 0 THEN
          RAISE EXCEPTION 'unexpected_non_service_role_fn_privileges: %', v_fn_privs;
        END IF;

        -- 2. Isolamento multi-tenant / multi-loja
        v_caught := false;
        BEGIN
          PERFORM public.reconcile_external_order_financials(
            '22222222-2222-4222-8222-222222222222'::uuid,
            '33333333-3333-4333-8333-333333333334'::uuid, -- outra loja do mesmo tenant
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

        -- 3. Conciliação Fase 2A (#349004) via API oficial de pedidos (nunca inventa taxa processamento/repasse)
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

        -- Idempotência na repetição do mesmo payload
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

        SELECT count(*) INTO v_cnt FROM public.marketplace_settlement_entries WHERE order_id = v_ord.id;
        IF v_cnt <> 6 THEN
          RAISE EXCEPTION 'expected_6_entries_without_duplication, got %', v_cnt;
        END IF;

        -- 4. Bloqueio de proveniência não comprovada para payment_processing_fee e confirmed_payout
        v_res := public.reconcile_external_order_financials(
          '22222222-2222-4222-8222-222222222222'::uuid,
          '33333333-3333-4333-8333-333333333333'::uuid,
          '99food',
          '5764700831228168157',
          jsonb_build_object(
            'source', 'internally_calculated',
            'platformCommissionCents', 999,
            'paymentProcessingFeeCents', 139,
            'confirmedPayoutCents', 2364
          )
        );
        IF (v_res->'decisions'->>'platform_commission') <> 'skipped_precedence'
           OR (v_res->'decisions'->>'payment_processing_fee') <> 'rejected_unverified_source'
           OR (v_res->'decisions'->>'confirmed_payout') <> 'rejected_unverified_source' THEN
          RAISE EXCEPTION 'expected_precedence_and_source_gate_rejections, got %', v_res;
        END IF;

        -- 5. Liquidação oficial via fatura + lote bancário + ajuste negativo
        INSERT INTO public.marketplace_settlement_statements (
          tenant_id, store_id, provider, statement_ref, source, period_start, period_end, expected_period_payout_cents
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          '99food', 'STMT-2026-W46', 'official_statement_import', '2026-11-09', '2026-11-15', 2164
        ) RETURNING id INTO v_stmt_id;

        INSERT INTO public.marketplace_payout_batches (
          tenant_id, store_id, statement_id, provider, batch_ref, statement_ref, source, net_transfer_cents, transfer_status, transferred_at
        ) VALUES (
          '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333',
          v_stmt_id, '99food', 'BATCH-2026-W46-01', 'STMT-2026-W46', 'official_statement_import', 2164, 'transferred', '2026-11-16T10:00:00Z'
        ) RETURNING id INTO v_batch_id;

        v_res := public.reconcile_external_order_financials(
          '22222222-2222-4222-8222-222222222222'::uuid,
          '33333333-3333-4333-8333-333333333333'::uuid,
          '99food',
          '5764700831228168157',
          jsonb_build_object(
            'source', 'official_statement_import',
            'statementId', v_stmt_id,
            'batchId', v_batch_id,
            'statementRef', 'STMT-2026-W46',
            'batchRef', 'BATCH-2026-W46-01',
            'settledAt', '2026-11-16T10:00:00Z',
            'paymentProcessingFeeCents', 139,
            'platformAdjustmentsCents', -200,
            'demonstratedPayoutCents', 2364,
            'confirmedPayoutCents', 2164
          )
        );
        IF (v_res->>'financialReconciliationStatus') <> 'settled'
           OR (v_res->>'confirmedPayoutCents')::integer <> 2164 THEN
          RAISE EXCEPTION 'expected_settled_2164, got %', v_res;
        END IF;

        -- Tentativa antiga da API de pedidos não pode regredir liquidação confirmada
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

        -- Valida ausência de efeitos colaterais operacionais/estoque/caixa/notificações e preservação dos totais comerciais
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

        -- 6. Saldo líquido negativo devido à plataforma permitido em ajuste/estorno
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
            'settledAt', '2026-11-23T10:00:00Z',
            'demonstratedPayoutCents', -150,
            'confirmedPayoutCents', -150
          )
        );
        IF (v_res->>'confirmedPayoutCents')::integer <> -150 THEN
          RAISE EXCEPTION 'expected_negative_net_payout_supported, got %', v_res;
        END IF;
      END $$;
      `,
    );

    // 7. Teste real de concorrência em 2 conexões paralelas usando pedido novo da Loja Matriz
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

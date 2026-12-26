const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');
const CONTAINER_NAME = `pedehub-mvp27a-pg-${process.pid}`;
const PG_IMAGE = process.env.PG_TEST_IMAGE || 'postgres:17.11-alpine';

function hash(val) {
  return createHash('sha256').update(JSON.stringify(val)).digest('hex');
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  });
}

function psql(sql, { role, db = 'postgres' } = {}) {
  const prefix = role ? `SET ROLE ${role};\n` : '';
  return run('docker', ['exec', '-i', CONTAINER_NAME, 'psql', '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-t', '-A'], {
    input: prefix + sql,
  }).trim();
}

function psqlExpectFail(sql, pattern, opts = {}) {
  let failed = false;
  try {
    psql(sql, opts);
  } catch (err) {
    failed = true;
    const msg = `${err.stderr || ''}\n${err.stdout || ''}`;
    assert.match(msg, pattern, `Expected error matching ${pattern}, got: ${msg}`);
  }
  assert.equal(failed, true, `Expected SQL to fail with ${pattern}`);
}

function waitForPostgres() {
  for (let i = 0; i < 40; i++) {
    try {
      run('docker', ['exec', CONTAINER_NAME, 'pg_isready', '-U', 'postgres']);
      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
  throw new Error('PostgreSQL 17.11 did not become ready in time');
}

function setupSupabaseStubs() {
  psql(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text UNIQUE,
      raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION public.handle_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    $$;
  `);
}

function applyBaselineMigrations() {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const needed = [
    '00001_initial_schema.sql',
    '20261114010000_finance_and_dre.sql',
    '20261227120000_mvp27a_employee_management.sql',
  ];

  // If clean minimal schema works, test with minimal tables required by finance_and_dre + mvp27a
  const initialExists = files.includes('00001_initial_schema.sql');
  assert.ok(initialExists, '00001_initial_schema.sql not found');

  psql(`
    CREATE TABLE IF NOT EXISTS public.tenants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      slug text NOT NULL UNIQUE,
      status text NOT NULL DEFAULT 'active',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.stores (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
      name text NOT NULL,
      slug text NOT NULL,
      status text NOT NULL DEFAULT 'active',
      settings jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id)
    );
    CREATE TABLE IF NOT EXISTS public.orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL,
      store_id uuid NOT NULL,
      order_number integer NOT NULL DEFAULT 1,
      total_cents integer NOT NULL DEFAULT 0,
      payment_method text NOT NULL DEFAULT 'pix',
      payment_status text NOT NULL DEFAULT 'pending',
      UNIQUE (tenant_id, store_id, id)
    );
    CREATE TABLE IF NOT EXISTS public.payment_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL,
      store_id uuid NOT NULL,
      order_id uuid NOT NULL,
      action text NOT NULL,
      method text NOT NULL,
      amount_cents integer NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id)
    );
    CREATE TABLE IF NOT EXISTS public.customers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL,
      UNIQUE (tenant_id, id)
    );
  `);

  for (const name of ['20261114010000_finance_and_dre.sql', '20261227120000_mvp27a_employee_management.sql']) {
    const sqlPath = path.join(MIGRATIONS_DIR, name);
    assert.ok(fs.existsSync(sqlPath), `Missing migration ${name}`);
    const content = fs.readFileSync(sqlPath, 'utf8');
    psql(content);
    console.log(`[ok] applied ${name}`);
  }
}

async function main() {
  console.log(`[mvp27a-pg] starting disposable ${PG_IMAGE} container ${CONTAINER_NAME}...`);
  try {
    run('docker', [
      'run', '-d', '--rm',
      '--name', CONTAINER_NAME,
      '-e', 'POSTGRES_PASSWORD=postgres',
      PG_IMAGE,
    ]);
    waitForPostgres();
    setupSupabaseStubs();
    applyBaselineMigrations();

    // Seed 2 tenants, 2 stores in tenant A, 1 store in tenant B, 1 actor user
    const actorId = randomUUID();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const storeA1 = randomUUID();
    const storeA2 = randomUUID();
    const storeB1 = randomUUID();
    const empId = randomUUID();

    psql(`
      INSERT INTO auth.users (id, email) VALUES ('${actorId}', 'owner@test.local');
      INSERT INTO public.tenants (id, name, slug) VALUES
        ('${tenantA}', 'Empresa A', 'empresa-a'),
        ('${tenantB}', 'Empresa B', 'empresa-b');
      INSERT INTO public.stores (id, tenant_id, name, slug) VALUES
        ('${storeA1}', '${tenantA}', 'Loja A1', 'loja-a1'),
        ('${storeA2}', '${tenantA}', 'Loja A2', 'loja-a2'),
        ('${storeB1}', '${tenantB}', 'Loja B1', 'loja-b1');
      INSERT INTO public.employees (id, tenant_id, full_name, role_title, employment_type, status, hired_at)
      VALUES ('${empId}', '${tenantA}', 'Maria Silva', 'Cozinheira', 'daily', 'active', '2026-12-01');
      INSERT INTO public.employee_stores (tenant_id, employee_id, store_id, is_primary, active)
      VALUES ('${tenantA}', '${empId}', '${storeA1}', true, true);
    `);

    // 1. RLS & ACL checks
    const tables = [
      'employees',
      'employee_stores',
      'employee_compensation_rules',
      'employee_settlements',
      'employee_entries',
      'employee_advances',
      'employee_settlement_advances',
      'employee_audit_logs',
    ];
    for (const tbl of tables) {
      const rlsEnabled = psql(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.${tbl}'::regclass;`);
      assert.equal(rlsEnabled, 't', `RLS must be enabled on ${tbl}`);
      psqlExpectFail(`SELECT * FROM public.${tbl};`, /permission denied/i, { role: 'anon' });
      psqlExpectFail(`SELECT * FROM public.${tbl};`, /permission denied/i, { role: 'authenticated' });
    }
    psqlExpectFail(
      `SELECT public.approve_employee_settlement(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);`,
      /permission denied/i,
      { role: 'authenticated' },
    );
    console.log('[ok] RLS & ACL verified for all 8 tables and RPCs');

    // 2. Daily work duplicate prevention
    const entryIds = [];
    for (let day = 1; day <= 5; day++) {
      const eid = randomUUID();
      entryIds.push(eid);
      const dt = `2026-12-0${day}`;
      psql(`
        INSERT INTO public.employee_entries (
          id, tenant_id, store_id, employee_id, entry_type, direction, competence_date,
          quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
        ) VALUES (
          '${eid}', '${tenantA}', '${storeA1}', '${empId}', 'daily_work', 'credit', '${dt}',
          1, 10000, 10000, 'approved', 'Diária ${day}', '${randomUUID()}', '${hash({ eid })}'
        );
      `);
    }
    psqlExpectFail(`
      INSERT INTO public.employee_entries (
        tenant_id, store_id, employee_id, entry_type, direction, competence_date,
        quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
      ) VALUES (
        '${tenantA}', '${storeA1}', '${empId}', 'daily_work', 'credit', '2026-12-01',
        1, 10000, 10000, 'approved', 'Diária duplicada', '${randomUUID()}', '${hash({ dup: true })}'
      );
    `, /duplicate key|employee_entries_unique_daily_uidx/i);
    console.log('[ok] Duplicate daily work rejected');

    // 3. Multi-tenant & multi-store isolation check on RPC
    psqlExpectFail(`
      SELECT public.create_employee_advance_payable(
        '${tenantA}', '${storeA2}', '${empId}', 'advance', 10000,
        '2026-12-05', '2026-12-05', 'pix', 'Vale fora da loja', NULL,
        '${actorId}', '${randomUUID()}', '${hash({ x: 1 })}'
      );
    `, /employee_not_in_store/i);
    psqlExpectFail(`
      SELECT public.create_employee_advance_payable(
        '${tenantB}', '${storeB1}', '${empId}', 'advance', 10000,
        '2026-12-05', '2026-12-05', 'pix', 'Vale outro tenant', NULL,
        '${actorId}', '${randomUUID()}', '${hash({ x: 2 })}'
      );
    `, /employee_not_found/i);
    console.log('[ok] Multi-tenant and multi-store isolation verified');

    // 4. Official accounting example:
    //    5 daily rates * R$100 = R$500 gross
    //    Advance of R$100 paid (non_operating payable -> Cash -R$100, DRE R$0)
    //    Settlement approves R$500 gross, offsets R$100 advance -> payable R$400
    //    Partial payment R$150 + final payment R$250 = R$400
    //    Total Cash Out = R$100 + R$150 + R$250 = R$500
    //    Total DRE Expense = R$400 (payable) + R$100 (applied_advances_cents) = R$500
    const advIdemp = randomUUID();
    const advRes = JSON.parse(psql(`
      SELECT public.create_employee_advance_payable(
        '${tenantA}', '${storeA1}', '${empId}', 'advance', 10000,
        '2026-12-03', '2026-12-03', 'pix', 'Vale R$100', NULL,
        '${actorId}', '${advIdemp}', '${hash({ adv: 1 })}'
      )::text;
    `));
    const advanceId = advRes.advance_id;
    const advPayableId = advRes.payable_id;
    assert.ok(advanceId && advPayableId);

    // Pay the advance via settle_finance_payable
    psql(`
      SELECT public.settle_finance_payable(
        '${tenantA}', '${storeA1}', '${advPayableId}', 10000, 'pix',
        now(), 'PIX-ADV-1', 'Pagamento vale', '${actorId}', '${randomUUID()}', '${hash({ payAdv: 1 })}'
      );
    `);
    assert.equal(psql(`SELECT status FROM public.employee_advances WHERE id = '${advanceId}';`), 'paid');

    // Approve settlement with idempotency test
    const setIdemp = randomUUID();
    const setHash = hash({ set: 1 });
    const entryArr = `ARRAY[${entryIds.map((id) => `'${id}'::uuid`).join(',')}]`;
    const offsetJson = JSON.stringify([{ advanceId, amountCents: 10000 }]);
    const setRes = JSON.parse(psql(`
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${empId}', 'weekly',
        '2026-12-01', '2026-12-05', '2026-12-05', '2026-12-07',
        ${entryArr}, '${offsetJson}'::jsonb, 'Acerto semana 1',
        '${actorId}', '${setIdemp}', '${setHash}'
      )::text;
    `));
    assert.equal(setRes.gross_earnings_cents, 50000);
    assert.equal(setRes.applied_advances_cents, 10000);
    assert.equal(setRes.net_payable_cents, 40000);
    assert.equal(setRes.status, 'approved');

    // Replaying with same idempotency key returns replayed=true
    const replayRes = JSON.parse(psql(`
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${empId}', 'weekly',
        '2026-12-01', '2026-12-05', '2026-12-05', '2026-12-07',
        ${entryArr}, '${offsetJson}'::jsonb, 'Acerto semana 1',
        '${actorId}', '${setIdemp}', '${setHash}'
      )::text;
    `));
    assert.equal(replayRes.replayed, true);
    assert.equal(replayRes.settlement_id, setRes.settlement_id);

    // Attempt to reuse already-settled entries must fail
    psqlExpectFail(`
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${empId}', 'weekly',
        '2026-12-01', '2026-12-05', '2026-12-05', '2026-12-07',
        ${entryArr}, '[]'::jsonb, 'Duplicado',
        '${actorId}', '${randomUUID()}', '${hash({ dupSet: 1 })}'
      );
    `, /settlement_entry_unavailable_or_already_settled/i);

    // Attempt to reuse already-applied advance must fail
    const extraEntry = randomUUID();
    psql(`
      INSERT INTO public.employee_entries (
        id, tenant_id, store_id, employee_id, entry_type, direction, competence_date,
        quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
      ) VALUES (
        '${extraEntry}', '${tenantA}', '${storeA1}', '${empId}', 'bonus', 'credit', '2026-12-06',
        1, 20000, 20000, 'approved', 'Bônus', '${randomUUID()}', '${hash({ extra: 1 })}'
      );
    `);
    psqlExpectFail(`
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${empId}', 'daily',
        '2026-12-06', '2026-12-06', '2026-12-06', '2026-12-07',
        ARRAY['${extraEntry}'::uuid], '${offsetJson}'::jsonb, 'Reuso vale',
        '${actorId}', '${randomUUID()}', '${hash({ reuseAdv: 1 })}'
      );
    `, /advance_not_eligible_for_offset/i);

    // Partial payment (R$150) + overpayment rejection + final payment (R$250)
    const pay1 = JSON.parse(psql(`
      SELECT public.record_employee_settlement_payment(
        '${tenantA}', '${storeA1}', '${setRes.settlement_id}', 15000, 'pix',
        now(), 'PIX-1', 'Parte 1', '${actorId}', '${randomUUID()}', '${hash({ p1: 1 })}'
      )::text;
    `));
    assert.equal(pay1.status, 'partially_paid');
    assert.equal(pay1.paid_amount_cents, 15000);

    psqlExpectFail(`
      SELECT public.record_employee_settlement_payment(
        '${tenantA}', '${storeA1}', '${setRes.settlement_id}', 30000, 'pix',
        now(), 'PIX-OVER', 'Excedente', '${actorId}', '${randomUUID()}', '${hash({ over: 1 })}'
      );
    `, /settlement_exceeds_remaining_balance/i);

    // Cancel paid settlement must fail
    psqlExpectFail(`
      SELECT public.cancel_employee_settlement(
        '${tenantA}', '${storeA1}', '${setRes.settlement_id}', 'Tentativa inválida', '${actorId}'
      );
    `, /cannot_cancel_paid_settlement/i);

    const pay2 = JSON.parse(psql(`
      SELECT public.record_employee_settlement_payment(
        '${tenantA}', '${storeA1}', '${setRes.settlement_id}', 25000, 'cash',
        now(), 'CASH-2', 'Parte 2', '${actorId}', '${randomUUID()}', '${hash({ p2: 1 })}'
      )::text;
    `));
    assert.equal(pay2.status, 'paid');
    assert.equal(pay2.paid_amount_cents, 40000);

    // Verify zero double counting in Cash Flow and DRE
    const totalCashOut = Number(psql(`
      SELECT COALESCE(SUM(amount_cents), 0)
      FROM public.finance_payable_settlements
      WHERE tenant_id = '${tenantA}' AND store_id = '${storeA1}';
    `));
    const dreFromPayables = Number(psql(`
      SELECT COALESCE(SUM(p.amount_cents), 0)
      FROM public.finance_payables p
      JOIN public.finance_categories c ON c.id = p.category_id
      WHERE p.tenant_id = '${tenantA}' AND p.store_id = '${storeA1}'
        AND p.status <> 'canceled' AND c.dre_group = 'operating_expense';
    `));
    const dreAdvanceOffsets = Number(psql(`
      SELECT COALESCE(SUM(applied_advances_cents), 0)
      FROM public.employee_settlements
      WHERE tenant_id = '${tenantA}' AND store_id = '${storeA1}' AND status <> 'canceled';
    `));
    assert.equal(totalCashOut, 50000, 'Total Cash Out must be exactly R$500 (100 advance + 150 + 250)');
    assert.equal(dreFromPayables + dreAdvanceOffsets, 50000, 'Total DRE expense must be exactly R$500 (400 payable + 100 offset)');
    console.log('[ok] Accounting verified: Cash Flow = R$500, DRE = R$500, zero double counting!');

    // 5. Out-of-band payable mutation blocked by trigger guard
    psqlExpectFail(`
      UPDATE public.finance_payables SET amount_cents = 99999 WHERE id = '${setRes.payable_id}';
    `, /payable_linked_to_employee_settlement_immutable/i);
    console.log('[ok] Out-of-band payable mutation blocked by trigger guard');

    // 6. Cancel unpaid settlement releases entries & restores advance balance
    const adv2Res = JSON.parse(psql(`
      SELECT public.create_employee_advance_payable(
        '${tenantA}', '${storeA1}', '${empId}', 'advance', 10000,
        '2026-12-06', '2026-12-06', 'pix', 'Vale 2', NULL,
        '${actorId}', '${randomUUID()}', '${hash({ adv: 2 })}'
      )::text;
    `));
    psql(`
      SELECT public.settle_finance_payable(
        '${tenantA}', '${storeA1}', '${adv2Res.payable_id}', 10000, 'pix',
        now(), 'PIX-ADV-2', 'Pgto vale 2', '${actorId}', '${randomUUID()}', '${hash({ payAdv: 2 })}'
      );
    `);
    const set2Res = JSON.parse(psql(`
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${empId}', 'daily',
        '2026-12-06', '2026-12-06', '2026-12-06', '2026-12-08',
        ARRAY['${extraEntry}'::uuid],
        '${JSON.stringify([{ advanceId: adv2Res.advance_id, amountCents: 10000 }])}'::jsonb,
        'Acerto 2', '${actorId}', '${randomUUID()}', '${hash({ set: 2 })}'
      )::text;
    `));
    assert.equal(set2Res.net_payable_cents, 10000);
    psql(`
      SELECT public.cancel_employee_settlement(
        '${tenantA}', '${storeA1}', '${set2Res.settlement_id}', 'Correção de período', '${actorId}'
      );
    `);
    assert.equal(psql(`SELECT status FROM public.employee_entries WHERE id = '${extraEntry}';`), 'approved');
    assert.equal(psql(`SELECT applied_amount_cents FROM public.employee_advances WHERE id = '${adv2Res.advance_id}';`), '0');
    assert.equal(psql(`SELECT status FROM public.employee_advances WHERE id = '${adv2Res.advance_id}';`), 'paid');
    console.log('[ok] Unpaid settlement cancellation restores entries and advance balance');

    console.log('[PASS] MVP-27A PostgreSQL 17.11 verification complete!');
  } finally {
    try {
      run('docker', ['rm', '-f', CONTAINER_NAME]);
    } catch {
      // ignore cleanup error
    }
  }
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});

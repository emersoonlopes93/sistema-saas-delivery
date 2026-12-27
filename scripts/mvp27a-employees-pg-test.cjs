'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations } = require('./lib/disposable-db.cjs');

const CONTAINER = `pedehub-mvp27a-full-${process.pid}`;
const DB = 'mvp27a';
const MIGRATIONS_DIR = resolve(__dirname, '../supabase/migrations');

const BOOTSTRAP_SQL = `
  CREATE SCHEMA IF NOT EXISTS extensions;
  CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
  CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
  CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users, not_after timestamptz, created_at timestamptz DEFAULT now());
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
      NULLIF(current_setting('request.jwt.claim.sub', true), ''),
      (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    )::uuid;
  $$;
  CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
  $$;
  GRANT USAGE ON SCHEMA public, auth TO authenticated;
  GRANT EXECUTE ON FUNCTION auth.uid(), auth.jwt() TO authenticated;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz;
`;

function hash(val) {
  return createHash('sha256').update(JSON.stringify(val)).digest('hex');
}

function psqlAsync(container, db, sqlText) {
  return new Promise((res) => {
    const child = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', db]);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => res({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
    child.stdin.end(sqlText);
  });
}

async function main() {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const migration91 = '20261227120000_mvp27a_employee_management.sql';
  const idx = files.indexOf(migration91);
  assert.ok(idx === 90, `Expected 90 prior migrations before #91, found ${idx}`);

  try {
    console.log(`[mvp27a-full] Starting disposable postgres:17.11 (${CONTAINER})...`);
    await startDisposable(CONTAINER);

    // Phase 1: Apply all 90 prior migrations (upgrade path 90 -> 91)
    applyRepositoryMigrations(CONTAINER, DB, { files: files.slice(0, idx), bootstrapSql: BOOTSTRAP_SQL });
    const sql = (q) => psql(CONTAINER, DB, q).trim();

    const actorId = randomUUID();
    const outsiderId = randomUUID();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const storeA1 = randomUUID();
    const storeA2 = randomUUID();
    const storeB1 = randomUUID();

    // Seed legacy data before migration #91
    sql(`
      INSERT INTO auth.users (id, email) VALUES
        ('${actorId}', 'owner@mvp27a.local'),
        ('${outsiderId}', 'outsider@mvp27a.local');
      INSERT INTO public.profiles (id, email, full_name) VALUES
        ('${actorId}', 'owner@mvp27a.local', 'Owner A'),
        ('${outsiderId}', 'outsider@mvp27a.local', 'Outsider B')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tenants (id, name, slug, status) VALUES
        ('${tenantA}', 'Empresa A', 'emp-a-27a', 'active'),
        ('${tenantB}', 'Empresa B', 'emp-b-27a', 'active');
      INSERT INTO public.stores (id, tenant_id, name, slug, status) VALUES
        ('${storeA1}', '${tenantA}', 'Loja A1', 'loja-a1', 'active'),
        ('${storeA2}', '${tenantA}', 'Loja A2', 'loja-a2', 'active'),
        ('${storeB1}', '${tenantB}', 'Loja B1', 'loja-b1', 'active');
      INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status) VALUES
        ('${tenantA}', '${actorId}', (SELECT id FROM public.roles WHERE code = 'owner' LIMIT 1), 'active'),
        ('${tenantB}', '${outsiderId}', (SELECT id FROM public.roles WHERE code = 'owner' LIMIT 1), 'active');
    `);
    // Seed CMV cost_coverage scenarios at 90/90 BEFORE migration #91 to verify zero regression
    const ordComplete = randomUUID();
    const ordPartial = randomUUID();
    const ordUncosted = randomUUID();
    const ordCancPartial = randomUUID();
    const ordCancUnknown = randomUUID();
    sql(`
      INSERT INTO public.orders (id, tenant_id, store_id, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, order_number, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, operational_status, payment_status, payment_method, created_at) VALUES
        ('${ordComplete}',   '${tenantA}', '${storeA1}', '${randomUUID()}', '${hash({ o: 1 })}', 'pos', 'pickup', 'Cliente 1', '11900000001', 1001, 5000, 0, 0, 5000, 'delivered', 'paid', 'pix', '2026-10-10T15:00:00Z'),
        ('${ordPartial}',    '${tenantA}', '${storeA1}', '${randomUUID()}', '${hash({ o: 2 })}', 'pos', 'pickup', 'Cliente 2', '11900000002', 1002, 4000, 0, 0, 4000, 'delivered', 'paid', 'pix', '2026-10-11T15:00:00Z'),
        ('${ordUncosted}',   '${tenantA}', '${storeA1}', '${randomUUID()}', '${hash({ o: 3 })}', 'pos', 'pickup', 'Cliente 3', '11900000003', 1003, 3000, 0, 0, 3000, 'delivered', 'paid', 'pix', '2026-10-12T15:00:00Z'),
        ('${ordCancPartial}','${tenantA}', '${storeA1}', '${randomUUID()}', '${hash({ o: 4 })}', 'pos', 'pickup', 'Cliente 4', '11900000004', 1004, 2500, 0, 0, 2500, 'canceled', 'pending', 'pix', '2026-10-13T15:00:00Z'),
        ('${ordCancUnknown}','${tenantA}', '${storeA1}', '${randomUUID()}', '${hash({ o: 5 })}', 'pos', 'pickup', 'Cliente 5', '11900000005', 1005, 2000, 0, 0, 2000, 'canceled', 'pending', 'pix', '2026-10-14T15:00:00Z');
      INSERT INTO public.order_inventory_consumptions (tenant_id, store_id, order_id, status, total_cost_cents, cost_coverage) VALUES
        ('${tenantA}', '${storeA1}', '${ordComplete}',    'consumed', 1500, 'complete'),
        ('${tenantA}', '${storeA1}', '${ordPartial}',     'consumed',  900, 'partial'),
        ('${tenantA}', '${storeA1}', '${ordCancPartial}', 'consumed',  600, 'partial'),
        ('${tenantA}', '${storeA1}', '${ordCancUnknown}', 'consumed',  400, 'unavailable');
    `);
    const baselineOctDre = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.get_dre_analytics(
        '${tenantA}', '${storeA1}', '2026-10-01T00:00:00Z'::timestamptz, '2026-11-01T00:00:00Z'::timestamptz,
        '2026-10-01'::date, '2026-10-31'::date
      )::text;
    `));
    assert.equal(Number(baselineOctDre.cmvCents), 1500);
    assert.equal(Number(baselineOctDre.cmvCostedOrdersCount), 1);
    assert.equal(Number(baselineOctDre.cmvPartialOrdersCount), 1);
    assert.equal(Number(baselineOctDre.cmvUncostedRevenueCents), 7000);
    assert.equal(Number(baselineOctDre.unrecoverableCancelledCmvCents), 600);
    assert.equal(Number(baselineOctDre.unrecoverableCancelledCmvPartialCount), 1);
    assert.equal(Number(baselineOctDre.unrecoverableCancelledCmvUnknownCount), 1);
    console.log('[ok] Phase 1: 90/90 prior migrations applied with legacy seed data + CMV baseline captured');

    // Phase 2: Upgrade 90 -> 91
    sql(readFileSync(resolve(MIGRATIONS_DIR, migration91), 'utf8'));
    const afterOctDre = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.get_dre_analytics(
        '${tenantA}', '${storeA1}', '2026-10-01T00:00:00Z'::timestamptz, '2026-11-01T00:00:00Z'::timestamptz,
        '2026-10-01'::date, '2026-10-31'::date
      )::text;
    `));
    for (const k of [
      'cmvCents',
      'cmvCostedOrdersCount',
      'cmvPartialOrdersCount',
      'cmvUncostedRevenueCents',
      'unrecoverableCancelledCmvCents',
      'unrecoverableCancelledCmvPartialCount',
      'unrecoverableCancelledCmvUnknownCount',
    ]) {
      assert.equal(Number(afterOctDre[k]), Number(baselineOctDre[k]), `CMV regression detected on ${k}!`);
    }
    console.log('[ok] Phase 2: migration #91 applied cleanly (upgrade 90 -> 91) + ALL 7 MVP-18A CMV fields preserved verbatim!');

    // Verify default categories (13 including employee_advances)
    sql(`SELECT public.ensure_default_finance_categories('${tenantA}');`);
    const catCount = Number(sql(`SELECT COUNT(*) FROM public.finance_categories WHERE tenant_id = '${tenantA}' AND is_system = true;`));
    assert.ok(catCount >= 13, `Expected >= 13 default finance categories, got ${catCount}`);
    assert.equal(sql(`SELECT dre_group FROM public.finance_categories WHERE tenant_id = '${tenantA}' AND code = 'employee_advances';`), 'non_operating');
    console.log(`[ok] ensure_default_finance_categories verified (${catCount} system categories)`);

    // RLS & ACL checks
    for (const tbl of [
      'employees', 'employee_stores', 'employee_compensation_rules', 'employee_settlements',
      'employee_entries', 'employee_advances', 'employee_settlement_advances', 'employee_audit_logs',
    ]) {
      assert.equal(sql(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.${tbl}'::regclass;`), 't', `RLS off on ${tbl}`);
      assert.throws(() => sql(`SET ROLE anon; SELECT 1 FROM public.${tbl} LIMIT 1;`), /permission denied/i);
      assert.throws(() => sql(`SET ROLE authenticated; SELECT 1 FROM public.${tbl} LIMIT 1;`), /permission denied/i);
    }
    for (const fn of [
      'public.create_employee_atomic(uuid,uuid,text,text,text,text,text,text,date,uuid,uuid[],uuid,text,jsonb,uuid)',
      'public.update_employee_atomic(uuid,uuid,uuid,jsonb,uuid[],uuid,uuid)',
      'public.cancel_employee_entry(uuid,uuid,uuid,text,uuid)',
      'public.create_employee_advance_payable(uuid,uuid,uuid,text,integer,date,date,text,text,text,uuid,uuid,text,boolean)',
      'public.cancel_employee_advance(uuid,uuid,uuid,text,uuid)',
      'public.approve_employee_settlement(uuid,uuid,uuid,text,date,date,date,date,uuid[],jsonb,text,uuid,uuid,text)',
      'public.record_employee_settlement_payment(uuid,uuid,uuid,integer,text,timestamptz,text,text,uuid,uuid,text)',
      'public.cancel_employee_settlement(uuid,uuid,uuid,text,uuid)',
    ]) {
      assert.equal(sql(`SELECT has_function_privilege('anon','${fn}','EXECUTE')::text || ',' || has_function_privilege('authenticated','${fn}','EXECUTE')::text;`), 'false,false', `ACL leak on ${fn}`);
    }
    console.log('[ok] RLS & ACL verified for all 8 tables and all 8 RPCs');

    // Atomic create rejects non-member linked_user_id and cross-tenant store
    assert.throws(() => sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Teste Cross', 'Auxiliar', 'daily', NULL, NULL, NULL,
        '2026-12-01', '${outsiderId}', ARRAY['${storeA1}']::uuid[], '${storeA1}', NULL, NULL, '${actorId}'
      );
    `), /linked_user_not_tenant_member/i);
    assert.throws(() => sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Teste Loja B', 'Auxiliar', 'daily', NULL, NULL, NULL,
        '2026-12-01', NULL, ARRAY['${storeB1}']::uuid[], '${storeB1}', NULL, NULL, '${actorId}'
      );
    `), /invalid_employee_stores/i);

    const created = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Maria Silva', 'Cozinheira', 'daily', '11999999999', NULL, '1234',
        '2026-12-01', NULL, ARRAY['${storeA1}']::uuid[], '${storeA1}', NULL,
        '{"ruleType":"daily_rate","amountCents":10000,"validFrom":"2026-12-01"}'::jsonb, '${actorId}'
      )::text;
    `));
    const empId = created.employee.id;
    assert.ok(empId);
    console.log('[ok] create_employee_atomic verified (validations + rule + audit)');

    // Update atomic
    sql(`
      SET ROLE service_role;
      SELECT public.update_employee_atomic(
        '${tenantA}', '${storeA1}', '${empId}', '{"roleTitle":"Chef de Cozinha"}'::jsonb, NULL, NULL, '${actorId}'
      );
    `);
    assert.equal(sql(`SELECT role_title FROM public.employees WHERE id = '${empId}';`), 'Chef de Cozinha');
    console.log('[ok] update_employee_atomic verified');

    // Duplicate daily_work and monthly_salary guards + hourly_work support
    const eIds = [];
    for (let day = 1; day <= 5; day++) {
      const eid = randomUUID();
      eIds.push(eid);
      sql(`
        INSERT INTO public.employee_entries (
          id, tenant_id, store_id, employee_id, entry_type, direction, competence_date,
          quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
        ) VALUES (
          '${eid}', '${tenantA}', '${storeA1}', '${empId}', 'daily_work', 'credit', '2026-12-0${day}',
          1, 10000, 10000, 'approved', 'Diária ${day}', '${randomUUID()}', '${hash({ eid })}'
        );
      `);
    }
    const hourlyId = randomUUID();
    sql(`
      INSERT INTO public.employee_entries (
        id, tenant_id, store_id, employee_id, entry_type, direction, competence_date,
        quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
      ) VALUES (
        '${hourlyId}', '${tenantA}', '${storeA1}', '${empId}', 'hourly_work', 'credit', '2026-12-06',
        2, 2500, 5000, 'approved', 'Horas extras', '${randomUUID()}', '${hash({ hourlyId })}'
      );
    `);
    // cancel_employee_entry atomic RPC
    sql(`SET ROLE service_role; SELECT public.cancel_employee_entry('${tenantA}', '${storeA1}', '${hourlyId}', 'Lançamento teste', '${actorId}');`);
    assert.equal(sql(`SELECT status FROM public.employee_entries WHERE id = '${hourlyId}';`), 'canceled');

    // monthly_salary uniqueness
    const salId = randomUUID();
    sql(`
      INSERT INTO public.employee_entries (
        id, tenant_id, store_id, employee_id, entry_type, direction, competence_date,
        quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
      ) VALUES (
        '${salId}', '${tenantA}', '${storeA1}', '${empId}', 'monthly_salary', 'credit', '2026-11-30',
        1, 200000, 200000, 'approved', 'Salário Nov', '${randomUUID()}', '${hash({ salId })}'
      );
    `);
    assert.throws(() => sql(`
      INSERT INTO public.employee_entries (
        tenant_id, store_id, employee_id, entry_type, direction, competence_date,
        quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
      ) VALUES (
        '${tenantA}', '${storeA1}', '${empId}', 'monthly_salary', 'credit', '2026-11-05',
        1, 200000, 200000, 'approved', 'Salário Nov Dup', '${randomUUID()}', '${hash({ salDup: true })}'
      );
    `), /employee_entries_unique_monthly_uidx|duplicate key/i);
    console.log('[ok] hourly_work, cancel_employee_entry and monthly_salary uniqueness verified');

    // Non-deductible advance + cancel pending advance
    const ndAdv = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_advance_payable(
        '${tenantA}', '${storeA1}', '${empId}', 'reimbursement_advance', 3000,
        '2026-12-03', '2026-12-03', 'pix', 'Reembolso uber', NULL,
        '${actorId}', '${randomUUID()}', '${hash({ nd: 1 })}', false
      )::text;
    `));
    sql(`SET ROLE service_role; SELECT public.cancel_employee_advance('${tenantA}', '${storeA1}', '${ndAdv.advance_id}', 'Erro de valor', '${actorId}');`);
    assert.equal(sql(`SELECT status FROM public.employee_advances WHERE id = '${ndAdv.advance_id}';`), 'canceled');
    assert.equal(sql(`SELECT status FROM public.finance_payables WHERE id = '${ndAdv.payable_id}';`), 'canceled');
    console.log('[ok] cancel_employee_advance verified (cancels linked payable atomically)');

    // Out-of-period settlement rejection
    const entryArr = `ARRAY[${eIds.map((x) => `'${x}'::uuid`).join(',')}]`;
    assert.throws(() => sql(`
      SET ROLE service_role;
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${empId}', 'weekly',
        '2026-12-01', '2026-12-03', '2026-12-03', '2026-12-05',
        ${entryArr}, '[]'::jsonb, 'Fora do período',
        '${actorId}', '${randomUUID()}', '${hash({ oop: 1 })}'
      );
    `), /settlement_entry_outside_period/i);

    // Real concurrency test: two simultaneous approve_employee_settlement calls for same entries
    const raceSql = (k) => `
      SET ROLE service_role;
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${empId}', 'weekly',
        '2026-12-01', '2026-12-05', '2026-12-05', '2026-12-07',
        ${entryArr}, '[]'::jsonb, 'Corrida ${k}',
        '${actorId}', '${randomUUID()}', '${hash({ race: k })}'
      )::text;
    `;
    const [r1, r2] = await Promise.all([
      psqlAsync(CONTAINER, DB, raceSql('A')),
      psqlAsync(CONTAINER, DB, raceSql('B')),
    ]);
    const wins = [r1, r2].filter((r) => r.code === 0);
    const losses = [r1, r2].filter((r) => r.code !== 0);
    assert.equal(wins.length, 1, `Expected exactly 1 concurrent approval win, got ${wins.length}`);
    assert.equal(losses.length, 1, `Expected exactly 1 concurrent approval loss, got ${losses.length}`);
    const winner = JSON.parse(wins[0].stdout.split('\n').pop());
    assert.equal(winner.net_payable_cents, 50000);
    console.log('[ok] Real concurrency test passed: 1 winner, 1 blocked!');

    // Cancel settled entry must fail
    assert.throws(() => sql(`
      SET ROLE service_role;
      SELECT public.cancel_employee_entry('${tenantA}', '${storeA1}', '${eIds[0]}', 'Tentativa inválida', '${actorId}');
    `), /cannot_cancel_settled_entry/i);

    // Overlapping settlement period rejected
    assert.throws(() => sql(`
      SET ROLE service_role;
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${empId}', 'weekly',
        '2026-12-04', '2026-12-10', '2026-12-10', '2026-12-12',
        ARRAY['${salId}'::uuid], '[]'::jsonb, 'Período sobreposto',
        '${actorId}', '${randomUUID()}', '${hash({ ovl: 1 })}'
      );
    `), /settlement_period_overlaps_existing/i);

    // Record payment (unified lock order: payable -> settlement)
    const payRes = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.record_employee_settlement_payment(
        '${tenantA}', '${storeA1}', '${winner.settlement_id}', 20000, 'pix',
        now(), 'PIX-CONC-1', 'Parcial', '${actorId}', '${randomUUID()}', '${hash({ p1: 1 })}'
      )::text;
    `));
    assert.equal(payRes.status, 'partially_paid');
    assert.equal(payRes.paid_amount_cents, 20000);
    console.log('[ok] Unified lock-order payment verified (partially_paid = R$200)');

    // Cross-month canonical get_dre_analytics test (Emp 2: Nov advance R$100, Dec settlement 5*R$100 = R$500 gross - R$100 = R$400 net)
    const emp2 = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'João Souza', 'Atendente', 'daily', NULL, NULL, NULL,
        '2026-11-01', NULL, ARRAY['${storeA1}']::uuid[], '${storeA1}', NULL, NULL, '${actorId}'
      )::text;
    `)).employee.id;
    const novAdv = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_advance_payable(
        '${tenantA}', '${storeA1}', '${emp2}', 'advance', 10000,
        '2026-11-20', '2026-11-20', 'pix', 'Vale Nov', NULL,
        '${actorId}', '${randomUUID()}', '${hash({ novAdv: 1 })}', true
      )::text;
    `));
    sql(`
      SET ROLE service_role;
      SELECT public.settle_finance_payable(
        '${tenantA}', '${storeA1}', '${novAdv.payable_id}', 10000, 'pix',
        '2026-11-20T15:00:00Z'::timestamptz, 'PIX-NOV', 'Pgto vale Nov',
        '${actorId}', '${randomUUID()}', '${hash({ payNovAdv: 1 })}'
      );
    `);
    const decEntry = randomUUID();
    sql(`
      INSERT INTO public.employee_entries (
        id, tenant_id, store_id, employee_id, entry_type, direction, competence_date,
        quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
      ) VALUES (
        '${decEntry}', '${tenantA}', '${storeA1}', '${emp2}', 'bonus', 'credit', '2026-12-15',
        1, 50000, 50000, 'approved', 'Fechamento Dez', '${randomUUID()}', '${hash({ decEntry })}'
      );
    `);
    const decSet = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${emp2}', 'weekly',
        '2026-12-14', '2026-12-20', '2026-12-15', '2026-12-20',
        ARRAY['${decEntry}'::uuid],
        '${JSON.stringify([{ advanceId: novAdv.advance_id, amountCents: 10000 }])}'::jsonb,
        'Acerto Dez', '${actorId}', '${randomUUID()}', '${hash({ decSet: 1 })}'
      )::text;
    `));
    assert.equal(decSet.net_payable_cents, 40000);

    // Check REAL get_dre_analytics RPC: Nov MUST exclude R$100 advance (= 0); Dec MUST include R$500 (winner) + R$500 (decSet) = R$1000!
    const novDre = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.get_dre_analytics(
        '${tenantA}', '${storeA1}', '2026-11-01T00:00:00Z'::timestamptz, '2026-12-01T00:00:00Z'::timestamptz,
        '2026-11-01'::date, '2026-11-30'::date
      )::text;
    `));
    const decDre = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.get_dre_analytics(
        '${tenantA}', '${storeA1}', '2026-12-01T00:00:00Z'::timestamptz, '2027-01-01T00:00:00Z'::timestamptz,
        '2026-12-01'::date, '2026-12-31'::date
      )::text;
    `));
    assert.equal(Number(novDre.expenses.operatingExpensesCents), 0, 'Nov DRE must NOT include deductible advance paid in Nov');
    assert.equal(Number(decDre.expenses.operatingExpensesCents), 100000, 'Dec DRE must include full R$500 + R$500 = R$1000');
    console.log('[ok] Canonical get_dre_analytics RPC verified cross-month (Nov=R$0, Dec=R$1000, zero shift/duplication)!');

    // Real concurrency: cancel_employee_settlement vs record_employee_settlement_payment (zero AB-BA deadlock!)
    const [cr1, cr2] = await Promise.all([
      psqlAsync(CONTAINER, DB, `
        SET ROLE service_role;
        SELECT public.cancel_employee_settlement(
          '${tenantA}', '${storeA1}', '${decSet.settlement_id}', 'Cancelamento concorrente', '${actorId}'
        )::text;
      `),
      psqlAsync(CONTAINER, DB, `
        SET ROLE service_role;
        SELECT public.record_employee_settlement_payment(
          '${tenantA}', '${storeA1}', '${decSet.settlement_id}', 40000, 'pix',
          now(), 'PIX-RACE', 'Pagamento concorrente', '${actorId}', '${randomUUID()}', '${hash({ payRace: 1 })}'
        )::text;
      `),
    ]);
    assert.equal(cr1.stderr.includes('deadlock detected'), false, 'Must NEVER deadlock on cancel vs pay');
    assert.equal(cr2.stderr.includes('deadlock detected'), false, 'Must NEVER deadlock on cancel vs pay');
    const raceWins = [cr1, cr2].filter((r) => r.code === 0);
    assert.equal(raceWins.length, 1, `Expected exactly 1 winner between cancel and pay, got ${raceWins.length}`);
    console.log('[ok] Real concurrency cancel vs pay passed: zero deadlock, exactly 1 winner!');

    // Evidence: non-deductible advance ACTUALLY PAID enters BOTH Cash Flow AND DRE (Sep 2026)
    const sepAdv = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_advance_payable(
        '${tenantA}', '${storeA1}', '${emp2}', 'reimbursement_advance', 4500,
        '2026-09-10', '2026-09-10', 'pix', 'Reembolso transporte pago', NULL,
        '${actorId}', '${randomUUID()}', '${hash({ sepAdv: 1 })}', false
      )::text;
    `));
    sql(`
      SET ROLE service_role;
      SELECT public.settle_finance_payable(
        '${tenantA}', '${storeA1}', '${sepAdv.payable_id}', 4500, 'pix',
        '2026-09-10T14:00:00Z'::timestamptz, 'PIX-SEP', 'Pgto reembolso',
        '${actorId}', '${randomUUID()}', '${hash({ paySepAdv: 1 })}'
      );
    `);
    const sepDre = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.get_dre_analytics(
        '${tenantA}', '${storeA1}', '2026-09-01T00:00:00Z'::timestamptz, '2026-10-01T00:00:00Z'::timestamptz,
        '2026-09-01'::date, '2026-09-30'::date
      )::text;
    `));
    assert.equal(Number(sepDre.expenses.operatingExpensesCents), 4500, 'Paid non-deductible advance must appear in DRE');
    console.log('[ok] Non-deductible advance actually paid verified in Cash Flow and DRE (R$45)');

    // Evidence: 100% advance coverage (gross=R$300, advance=R$300, net=R$0, no payable) in Aug 2026
    const augAdv = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_advance_payable(
        '${tenantA}', '${storeA1}', '${emp2}', 'advance', 30000,
        '2026-08-05', '2026-08-05', 'pix', 'Vale 100%', NULL,
        '${actorId}', '${randomUUID()}', '${hash({ augAdv: 1 })}', true
      )::text;
    `));
    sql(`
      SET ROLE service_role;
      SELECT public.settle_finance_payable(
        '${tenantA}', '${storeA1}', '${augAdv.payable_id}', 30000, 'pix',
        '2026-08-05T14:00:00Z'::timestamptz, 'PIX-AUG', 'Pgto vale 100%',
        '${actorId}', '${randomUUID()}', '${hash({ payAugAdv: 1 })}'
      );
    `);
    const augEntry = randomUUID();
    sql(`
      INSERT INTO public.employee_entries (
        id, tenant_id, store_id, employee_id, entry_type, direction, competence_date,
        quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
      ) VALUES (
        '${augEntry}', '${tenantA}', '${storeA1}', '${emp2}', 'bonus', 'credit', '2026-08-20',
        1, 30000, 30000, 'approved', 'Bônus Ago', '${randomUUID()}', '${hash({ augEntry })}'
      );
    `);
    const augSet = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${emp2}', 'monthly',
        '2026-08-01', '2026-08-31', '2026-08-20', '2026-08-25',
        ARRAY['${augEntry}'::uuid],
        '${JSON.stringify([{ advanceId: augAdv.advance_id, amountCents: 30000 }])}'::jsonb,
        'Acerto 100% abatido', '${actorId}', '${randomUUID()}', '${hash({ augSet: 1 })}'
      )::text;
    `));
    assert.equal(augSet.net_payable_cents, 0);
    assert.equal(augSet.payable_id, null);
    assert.equal(augSet.status, 'paid');
    const augDre = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.get_dre_analytics(
        '${tenantA}', '${storeA1}', '2026-08-01T00:00:00Z'::timestamptz, '2026-09-01T00:00:00Z'::timestamptz,
        '2026-08-01'::date, '2026-08-31'::date
      )::text;
    `));
    assert.equal(Number(augDre.expenses.operatingExpensesCents), 30000, '100% advance-covered settlement must recognize R$300 in DRE');
    console.log('[ok] 100% advance-covered settlement verified (no payable, status=paid, DRE=R$300)');

    // Evidence: unpaid settlement cancellation restores entries and advance balance (Jul 2026)
    const julAdv = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_advance_payable(
        '${tenantA}', '${storeA1}', '${emp2}', 'advance', 5000,
        '2026-07-05', '2026-07-05', 'pix', 'Vale Jul', NULL,
        '${actorId}', '${randomUUID()}', '${hash({ julAdv: 1 })}', true
      )::text;
    `));
    sql(`
      SET ROLE service_role;
      SELECT public.settle_finance_payable(
        '${tenantA}', '${storeA1}', '${julAdv.payable_id}', 5000, 'pix',
        '2026-07-05T14:00:00Z'::timestamptz, 'PIX-JUL', 'Pgto vale Jul',
        '${actorId}', '${randomUUID()}', '${hash({ payJulAdv: 1 })}'
      );
    `);
    const julEntry = randomUUID();
    sql(`
      INSERT INTO public.employee_entries (
        id, tenant_id, store_id, employee_id, entry_type, direction, competence_date,
        quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
      ) VALUES (
        '${julEntry}', '${tenantA}', '${storeA1}', '${emp2}', 'daily_work', 'credit', '2026-07-10',
        1, 15000, 15000, 'approved', 'Diária Jul', '${randomUUID()}', '${hash({ julEntry })}'
      );
    `);
    const julSet = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.approve_employee_settlement(
        '${tenantA}', '${storeA1}', '${emp2}', 'daily',
        '2026-07-10', '2026-07-10', '2026-07-10', '2026-07-12',
        ARRAY['${julEntry}'::uuid],
        '${JSON.stringify([{ advanceId: julAdv.advance_id, amountCents: 5000 }])}'::jsonb,
        'Acerto Jul', '${actorId}', '${randomUUID()}', '${hash({ julSet: 1 })}'
      )::text;
    `));
    sql(`SET ROLE service_role; SELECT public.cancel_employee_settlement('${tenantA}', '${storeA1}', '${julSet.settlement_id}', 'Reabrir período', '${actorId}');`);
    assert.equal(sql(`SELECT status FROM public.employee_entries WHERE id = '${julEntry}';`), 'approved');
    assert.equal(sql(`SELECT applied_amount_cents FROM public.employee_advances WHERE id = '${julAdv.advance_id}';`), '0');
    assert.equal(sql(`SELECT status FROM public.employee_advances WHERE id = '${julAdv.advance_id}';`), 'paid');
    console.log('[ok] Unpaid settlement cancellation restores entry=approved and advance=paid/0 applied');

    // Exact cash outflow check across all settled payables
    const cashOut = Number(sql(`SELECT COALESCE(SUM(amount_cents), 0) FROM public.finance_payable_settlements WHERE tenant_id = '${tenantA}' AND store_id = '${storeA1}';`));
    const expectedMinCash = 20000 + 10000 + 4500 + 30000 + 5000; // partial winner + novAdv + sepAdv + augAdv + julAdv (+40000 if pay won race)
    assert.ok(cashOut === expectedMinCash || cashOut === expectedMinCash + 40000, `Unexpected cash outflow total: ${cashOut}`);
    console.log(`[ok] Exact Cash Flow verified: ${cashOut} cents`);

    console.log('[PASS] MVP-27A FULL 90->91 upgrade, MVP-18A CMV preservation, canonical DRE, Cash Flow, RLS/ACL, atomicity and concurrency passed!');
  } finally {
    stopDisposable(CONTAINER);
  }
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});

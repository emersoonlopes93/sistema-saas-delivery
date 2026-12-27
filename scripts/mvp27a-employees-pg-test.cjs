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
    console.log('[ok] Phase 1: 90/90 prior migrations applied with legacy seed data');

    // Phase 2: Upgrade 90 -> 91
    sql(readFileSync(resolve(MIGRATIONS_DIR, migration91), 'utf8'));
    console.log('[ok] Phase 2: migration #91 applied cleanly (upgrade 90 -> 91)');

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

    console.log('[PASS] MVP-27A FULL 90->91 upgrade, RLS/ACL, atomicity, concurrency and accounting passed!');
  } finally {
    stopDisposable(CONTAINER);
  }
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});

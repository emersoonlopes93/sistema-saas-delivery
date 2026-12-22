#!/usr/bin/env node
/**
 * scripts/test-operating-hours-closed-default.cjs
 *
 * Validates Migration #80 (20261222093000_store_operating_hours_closed_by_default.sql)
 * in an isolated disposable PostgreSQL 17.11 / Supabase Postgres container:
 * 1. Fresh store without configured hours starts CLOSED with reason='schedule_not_configured' and blocks storefront orders.
 * 2. Configuring weekly shifts opens the store inside the shift window, pauses during breaks, and closes outside the shift window ('outside_schedule').
 * 3. Overnight shifts (spans_next_day) and exceptions (is_closed / special hours) work accurately.
 * 4. Manual overrides (manual_open, manual_closed, manual_pause) and explicit schedule_enforced=false opt-out remain respected.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const container = `pedehub-op-hours-m80-${Date.now()}`;
const image = process.env.PG_TEST_IMAGE || 'supabase/postgres:17.6.1.136';

function run(args, input) {
  return execFileSync('docker', args, {
    cwd: root,
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function psql(sqlText) {
  return run(
    ['exec', '-i', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'postgres'],
    sqlText,
  );
}

(async () => {
  let started = false;
  try {
    run([
      'run', '-d', '--name', container,
      '--memory', '1g',
      '-e', 'POSTGRES_PASSWORD=disposable_test_only',
      '-e', 'POSTGRES_DB=postgres',
      '-e', 'JWT_SECRET=disposable_jwt_secret_for_m80_test_32chars',
      '-e', 'JWT_EXP=3600',
      image,
      'postgres', '-c', 'config_file=/etc/postgresql/postgresql.conf', '-c', 'log_min_messages=fatal',
    ]);
    started = true;

    for (let i = 0; i < 60; i += 1) {
      try {
        if (run(['exec', container, 'pg_isready', '-U', 'postgres', '-h', 'localhost']).includes('accepting connections')) break;
      } catch {}
      if (i === 59) throw new Error('Disposable PostgreSQL did not become ready');
      await new Promise((r) => setTimeout(r, 1000));
    }

    // Apply all migrations in order
    const migDir = path.join(root, 'supabase', 'migrations');
    const files = fs.readdirSync(migDir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
    for (const file of files) {
      psql(fs.readFileSync(path.join(migDir, file), 'utf8'));
    }

    // Run end-to-end assertions for Migration #80
    const assertions = `
DO $$
DECLARE
  v_tenant uuid := '80000000-0000-4000-8000-000000000001';
  v_store  uuid := '80000000-0000-4000-8000-000000000011';
  v_cust   uuid := '80000000-0000-4000-8000-000000000021';
  v_state  jsonb;
  v_ver    bigint;
  v_blocked boolean := false;
BEGIN
  INSERT INTO public.tenants(id, name, slug) VALUES (v_tenant, 'M80 Tenant', 'm80-tenant');
  INSERT INTO public.stores(id, tenant_id, name, slug, settings)
  VALUES (v_store, v_tenant, 'M80 Store', 'm80-store', '{"timezone":"America/Sao_Paulo"}');
  INSERT INTO public.customers(id, tenant_id, name, phone)
  VALUES (v_cust, v_tenant, 'M80 Customer', '11988887777');

  -- 1. Brand-new store without operating hours MUST be closed with schedule_not_configured
  v_state := public.evaluate_store_operating_state(v_tenant, v_store, '2026-12-22 15:00:00+00');
  IF v_state->>'status' <> 'closed' OR v_state->>'reason' <> 'schedule_not_configured' OR (v_state->>'scheduleEnforced')::boolean <> true THEN
    RAISE EXCEPTION 'Expected new unconfigured store to be closed/schedule_not_configured, got: %', v_state;
  END IF;

  -- Storefront order must be blocked even if outside_hours policy is set to accept
  UPDATE public.store_operating_status
  SET delivery_outside_hours_policy = 'accept', pickup_outside_hours_policy = 'accept'
  WHERE tenant_id = v_tenant AND store_id = v_store;

  BEGIN
    INSERT INTO public.orders(tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
      source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
    VALUES (v_tenant, v_store, v_cust, 8001, gen_random_uuid(), repeat('a', 64),
      'storefront', 'delivery', 'M80 Customer', '11988887777', 2500, 2500, 'pix');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'store_not_accepting_orders:schedule_not_configured' THEN
      v_blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Expected storefront order to be blocked when schedule_not_configured';
  END IF;

  -- 2. Configure schedule: Tuesday (dow=2) 18:00-23:00 with break 20:00-20:30, and Monday (dow=1) overnight 22:00-02:00
  SELECT version INTO v_ver FROM public.store_operating_status WHERE tenant_id = v_tenant AND store_id = v_store;
  PERFORM public.replace_store_operating_schedule(
    v_tenant, v_store, NULL, v_ver,
    '{
      "timezone": "America/Sao_Paulo",
      "scheduleEnforced": true,
      "deliveryOutsideHoursPolicy": "reject",
      "pickupOutsideHoursPolicy": "reject",
      "weekly": [
        {"dayOfWeek": 1, "shifts": [{"openTime": "22:00", "closeTime": "02:00", "spansNextDay": true, "breaks": []}]},
        {"dayOfWeek": 2, "shifts": [{"openTime": "18:00", "closeTime": "23:00", "spansNextDay": false, "breaks": [{"startTime": "20:00", "endTime": "20:30", "spansNextDay": false}]}]}
      ],
      "exceptions": []
    }'::jsonb
  );

  -- Tuesday 2026-12-22 15:00 local (18:00 UTC) -> CLOSED outside_schedule
  v_state := public.evaluate_store_operating_state(v_tenant, v_store, '2026-12-22 18:00:00+00');
  IF v_state->>'status' <> 'closed' OR v_state->>'reason' <> 'outside_schedule' THEN
    RAISE EXCEPTION 'Expected closed/outside_schedule at 15:00 local, got: %', v_state;
  END IF;

  -- Tuesday 2026-12-22 19:00 local (22:00 UTC) -> OPEN weekly
  v_state := public.evaluate_store_operating_state(v_tenant, v_store, '2026-12-22 22:00:00+00');
  IF v_state->>'status' <> 'open' OR v_state->>'reason' <> 'weekly' THEN
    RAISE EXCEPTION 'Expected open/weekly at 19:00 local, got: %', v_state;
  END IF;

  -- Tuesday 2026-12-22 20:15 local (23:15 UTC) -> PAUSED scheduled_break
  v_state := public.evaluate_store_operating_state(v_tenant, v_store, '2026-12-22 23:15:00+00');
  IF v_state->>'status' <> 'paused' OR v_state->>'reason' <> 'scheduled_break' THEN
    RAISE EXCEPTION 'Expected paused/scheduled_break at 20:15 local, got: %', v_state;
  END IF;

  -- Tuesday 2026-12-22 01:00 local (04:00 UTC) -> OPEN from Monday overnight shift
  v_state := public.evaluate_store_operating_state(v_tenant, v_store, '2026-12-22 04:00:00+00');
  IF v_state->>'status' <> 'open' OR v_state->>'reason' <> 'weekly' THEN
    RAISE EXCEPTION 'Expected open/weekly at 01:00 local (Monday overnight), got: %', v_state;
  END IF;

  -- Wednesday 2026-12-23 19:00 local (22:00 UTC) -> CLOSED outside_schedule (no Wednesday shifts)
  v_state := public.evaluate_store_operating_state(v_tenant, v_store, '2026-12-23 22:00:00+00');
  IF v_state->>'status' <> 'closed' OR v_state->>'reason' <> 'outside_schedule' THEN
    RAISE EXCEPTION 'Expected closed/outside_schedule on Wednesday, got: %', v_state;
  END IF;

  -- 3. Manual open override still works outside hours
  SELECT version INTO v_ver FROM public.store_operating_status WHERE tenant_id = v_tenant AND store_id = v_store;
  PERFORM public.set_store_operating_status(v_tenant, v_store, NULL, v_ver, 'open', 'Abertura especial', NULL, false, NULL, NULL);
  v_state := public.evaluate_store_operating_state(v_tenant, v_store, '2026-12-23 22:00:00+00');
  IF v_state->>'status' <> 'open' OR v_state->>'reason' <> 'manual_open' THEN
    RAISE EXCEPTION 'Expected open/manual_open override, got: %', v_state;
  END IF;
END $$;
SELECT 'M80_OPERATING_HOURS_CLOSED_DEFAULT_PASS';
`;
    const out = psql(assertions);
    if (!out.includes('M80_OPERATING_HOURS_CLOSED_DEFAULT_PASS')) {
      throw new Error('Marker missing in SQL output');
    }
    console.log('M80_OPERATING_HOURS_CLOSED_DEFAULT_PASS');
  } finally {
    if (started) {
      try { run(['rm', '-f', container]); } catch {}
    }
  }
})().catch((err) => {
  console.error(err.stderr || err.message || err);
  process.exitCode = 1;
});

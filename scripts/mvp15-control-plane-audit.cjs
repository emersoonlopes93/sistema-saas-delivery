// Disposable PostgreSQL 17.11 migration, RLS, concurrency and billing idempotency audit for MVP-15.
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');

const execAsync = promisify(execFile);
const root = path.resolve(__dirname, '..');
const name = 'saas-mvp15-audit';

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

    // 1. RLS, table privileges & RPC security audit
    const sec = sqlScalar(`
      DO $$
      DECLARE t text;
      BEGIN
        FOREACH t IN ARRAY ARRAY[
          'platform_users','platform_user_invitations','platform_settings','plan_versions',
          'subscription_addons','subscription_events','saas_revenue_statements','saas_invoices',
          'saas_invoice_lines','support_tickets','support_ticket_messages','support_ticket_attachments',
          'support_access_grants','platform_audit_logs'
        ] LOOP
          IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
            RAISE EXCEPTION 'RLS missing on %', t;
          END IF;
          IF has_table_privilege('anon', 'public.' || t, 'SELECT')
             OR has_table_privilege('authenticated', 'public.' || t, 'SELECT')
             OR has_table_privilege('authenticated', 'public.' || t, 'INSERT')
             OR has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
             OR has_table_privilege('authenticated', 'public.' || t, 'DELETE') THEN
            RAISE EXCEPTION 'Unsafe table grants on %', t;
          END IF;
        END LOOP;

        IF has_function_privilege('anon', 'public.approve_support_access_grant_atomic(uuid,uuid,integer)', 'EXECUTE')
           OR has_function_privilege('authenticated', 'public.approve_support_access_grant_atomic(uuid,uuid,integer)', 'EXECUTE') THEN
          RAISE EXCEPTION 'Unsafe RPC grant on approve_support_access_grant_atomic';
        END IF;

        IF (SELECT count(*) FROM public.plan_versions WHERE status = 'active') < 3 THEN
          RAISE EXCEPTION 'Expected starter/pro/enterprise plan_versions backfill';
        END IF;
      END $$;
      SELECT 'MVP15_SCHEMA_SECURITY_PASS';
    `);
    if (sec !== 'MVP15_SCHEMA_SECURITY_PASS') throw new Error(`Security check failed: ${sec}`);
    console.log('MVP15_SCHEMA_SECURITY_PASS');

    // 2. Fixture setup: users, platform staff, onboarding subscription trigger, orders & support grant
    sql(`
      INSERT INTO auth.users(id, email) VALUES
        ('10000000-0000-4000-8000-000000000001', 'owner@pedehub.com'),
        ('10000000-0000-4000-8000-000000000002', 'support@pedehub.com'),
        ('10000000-0000-4000-8000-000000000003', 'tenant@restaurante.com');

      INSERT INTO public.platform_users(id, user_id, email, full_name, role, status) VALUES
        ('aaaa0000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'owner@pedehub.com', 'Owner Platform', 'platform_owner', 'active'),
        ('aaaa0000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'support@pedehub.com', 'Support Agent', 'support', 'active');

      INSERT INTO public.tenants(id, name, slug) VALUES
        ('11111111-1111-4111-8111-111111111111', 'Restaurante Teste', 'rest-teste');

      INSERT INTO public.stores(id, tenant_id, name, slug) VALUES
        ('11111111-aaaa-4111-8111-000000000001', '11111111-1111-4111-8111-111111111111', 'Loja 1', 'loja-1');

      -- Onboarding subscription insert without plan_version_id must auto-bind active version
      INSERT INTO public.subscriptions(id, tenant_id, plan_id, status)
      SELECT '22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', id, 'active'
      FROM public.plans WHERE code = 'starter';
    `);

    const boundVersion = sqlScalar(`SELECT plan_version_id IS NOT NULL FROM public.subscriptions WHERE id = '22222222-2222-4222-8222-222222222222';`);
    if (boundVersion !== 't') throw new Error('Trigger did not auto-bind plan_version_id');

    // 3. Support access grant segregation & atomic approval
    const grantId = sqlScalar(`
      INSERT INTO public.support_access_grants(tenant_id, requested_by_platform_user_id, reason, duration_minutes)
      VALUES('11111111-1111-4111-8111-111111111111', 'aaaa0000-0000-4000-8000-000000000002', 'Investigar falha de checkout em loja 1', 30)
      RETURNING id;
    `);

    // Self-approval must fail
    let selfRejected = false;
    try {
      sql(`SELECT public.approve_support_access_grant_atomic('${grantId}'::uuid, 'aaaa0000-0000-4000-8000-000000000002'::uuid, 30);`);
    } catch {
      selfRejected = true;
    }
    if (!selfRejected) throw new Error('Self-approval should have failed');

    // Owner approval succeeds
    const approveOut = sqlScalar(`SELECT public.approve_support_access_grant_atomic('${grantId}'::uuid, 'aaaa0000-0000-4000-8000-000000000001'::uuid, 45)::text;`);
    if (!approveOut.includes('"status": "approved"')) throw new Error(`Grant approval failed: ${approveOut}`);
    console.log('MVP15_SUPPORT_GRANT_SEGREGATION_PASS');

    // 4. Concurrency & Idempotency on generate_saas_invoice_atomic
    const pvId = sqlScalar(`SELECT plan_version_id FROM public.subscriptions WHERE id = '22222222-2222-4222-8222-222222222222';`);
    const callSql = `
      SELECT (public.generate_saas_invoice_atomic(
        '11111111-1111-4111-8111-111111111111'::uuid,
        '22222222-2222-4222-8222-222222222222'::uuid,
        '${pvId}'::uuid,
        '2026-11',
        'America/Sao_Paulo',
        '2026-11-01T03:00:00Z'::timestamptz,
        '2026-12-01T03:00:00Z'::timestamptz,
        '{}'::jsonb,
        50000, 500, 0, 0, 0, 50000, 0, 10, 0, 0,
        '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb,
        '[{"revenueKind":"subscription_fee","lineCategory":"base_fee","code":"starter","description":"Starter","quantity":1,"unitAmountCents":9900,"amountCents":9900}]'::jsonb,
        9900, 0, 0, 9900, '2026-12-05'::date, 'issued', false, 'Apuração concorrente', 'aaaa0000-0000-4000-8000-000000000001'::uuid
      )) ->> 'idempotentReplay';
    `;

    const [r1, r2] = await Promise.all([
      execAsync('docker', ['exec', name, 'psql', '-X', '-tA', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit', '-c', callSql]),
      execAsync('docker', ['exec', name, 'psql', '-X', '-tA', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'audit', '-c', callSql]),
    ]);
    const replays = [r1.stdout.trim(), r2.stdout.trim()].sort();
    if (replays[0] !== 'false' || replays[1] !== 'true') {
      throw new Error(`Expected one creation and one idempotentReplay under concurrency, got ${JSON.stringify(replays)}`);
    }

    const invCount = sqlScalar(`SELECT count(*) FROM public.saas_invoices WHERE tenant_id = '11111111-1111-4111-8111-111111111111' AND competence = '2026-11';`);
    if (invCount !== '1') throw new Error(`Expected 1 invoice row, got ${invCount}`);

    // 5. Recalculation creates revision 2 and preserves revision 1 as superseded
    const recalcOut = sqlScalar(`
      SELECT (public.generate_saas_invoice_atomic(
        '11111111-1111-4111-8111-111111111111'::uuid,
        '22222222-2222-4222-8222-222222222222'::uuid,
        '${pvId}'::uuid,
        '2026-11',
        'America/Sao_Paulo',
        '2026-11-01T03:00:00Z'::timestamptz,
        '2026-12-01T03:00:00Z'::timestamptz,
        '{}'::jsonb,
        60000, 500, 0, 0, 0, 60000, 0, 12, 0, 0,
        '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb,
        '[{"revenueKind":"subscription_fee","lineCategory":"base_fee","code":"starter","description":"Starter","quantity":1,"unitAmountCents":9900,"amountCents":9900}]'::jsonb,
        9900, 0, 0, 9900, '2026-12-05'::date, 'issued', true, 'Recálculo após ajuste de pedido', 'aaaa0000-0000-4000-8000-000000000001'::uuid
      )) ->> 'revision';
    `);
    if (recalcOut !== '2') throw new Error(`Expected revision 2, got ${recalcOut}`);

    const rev1Status = sqlScalar(`SELECT status FROM public.saas_invoices WHERE competence = '2026-11' AND revision = 1;`);
    if (rev1Status !== 'superseded') throw new Error(`Expected revision 1 status=superseded, got ${rev1Status}`);

    console.log('MVP15_BILLING_CONCURRENCY_AND_REVISIONS_PASS');
    console.log('MVP15_38_MIGRATIONS_EXIT_CODE=0');
  } catch (err) {
    console.error(err?.stderr?.toString() || err?.message || err);
    process.exitCode = 1;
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

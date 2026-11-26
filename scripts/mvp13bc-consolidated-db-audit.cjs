// Disposable PostgreSQL 17.11 full audit for MVP-13B/C (46 migrations from zero)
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
        IF has_function_privilege('anon','public.get_store_pix_reconciliation_summary_filtered(uuid,uuid,text,timestamptz,timestamptz)','EXECUTE')
           OR has_function_privilege('authenticated','public.get_store_pix_reconciliation_summary_filtered(uuid,uuid,text,timestamptz,timestamptz)','EXECUTE') THEN
          RAISE EXCEPTION 'Unsafe RPC grants on get_store_pix_reconciliation_summary_filtered';
        END IF;
      END $$;

      INSERT INTO public.tenants(id,name,slug) VALUES
        ('11111111-1111-4111-8111-111111111111','T1','t1');
      INSERT INTO public.stores(id,tenant_id,name,slug) VALUES
        ('11111111-aaaa-4111-8111-000000000001','11111111-1111-4111-8111-111111111111','S1','s1');
      INSERT INTO public.payment_provider_accounts(id,tenant_id,store_id,provider_code,environment,auth_status,provider_enabled,tenant_enabled,pix_enabled)
      VALUES ('99990001-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','11111111-aaaa-4111-8111-000000000001','mercado_pago','sandbox','authorized',true,true,true);

      SELECT public.admin_set_payment_provider_emergency_block('99990001-0000-4000-8000-000000000001', true, 'Auditoria emergencial', NULL);

      DO $$
      DECLARE
        v_blocked boolean;
        v_pix boolean;
      BEGIN
        SELECT emergency_blocked, pix_enabled INTO v_blocked, v_pix
        FROM public.payment_provider_accounts
        WHERE id = '99990001-0000-4000-8000-000000000001';
        IF NOT v_blocked OR v_pix THEN
          RAISE EXCEPTION 'Emergency block did not disable pix_enabled';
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

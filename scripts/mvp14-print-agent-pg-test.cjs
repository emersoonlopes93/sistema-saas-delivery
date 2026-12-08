'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const container = `pedehub-print-agent-pg-${process.pid}`;
const run = (args, input) =>
  execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
const sql = (input) =>
  run(['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], input);

function fails(statement, message) {
  assert.throws(
    () => sql(statement),
    (err) => String(err.stderr || err).includes(message),
    `Expected SQL failure containing: ${message}`,
  );
}

async function main() {
  try {
    run(['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=postgres', 'supabase/postgres:17.11.0.011']);
    let ready = false;
    let stable = 0;
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        run(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', 'postgres']);
        sql('SELECT 1');
        if (++stable >= 3) {
          ready = true;
          break;
        }
      } catch {
        stable = 0;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    assert.ok(ready, 'Disposable PostgreSQL 17.11 did not start');

    sql(
      'CREATE SCHEMA IF NOT EXISTS storage; ' +
        'CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); ' +
        'CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,metadata jsonb);',
    );

    const migrationsDir = path.join(root, 'supabase/migrations');
    const allFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const printMigration = '20261206180000_mvp14_print_agent_api_base_url.sql';
    assert.ok(allFiles.includes(printMigration), `Missing migration ${printMigration}`);

    // Simula cenário real DEV/PROD: MVP-17.2 (pizzas) já aplicada antes da migration do Print Agent
    const orderedOutOfChrono = [
      ...allFiles.filter((f) => f !== printMigration),
      printMigration,
    ];
    for (const file of orderedOutOfChrono) {
      sql(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    }

    // Reaplicação idempotente
    sql(fs.readFileSync(path.join(migrationsDir, printMigration), 'utf8'));

    const defaultUrl = sql("SELECT print_agent_api_base_url FROM public.platform_settings WHERE id = 'default'");
    assert.equal(defaultUrl, 'https://api2.kigula.dpdns.org');

    const colMeta = sql(
      "SELECT is_nullable || ':' || column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'platform_settings' AND column_name = 'print_agent_api_base_url'",
    );
    assert.ok(colMeta.startsWith('NO:'), `Expected NOT NULL column, got: ${colMeta}`);

    // Valida CHECK constraint
    for (const badUrl of [
      'http://api2.kigula.dpdns.org',
      'https://user:pass@api2.kigula.dpdns.org',
      'https://api2.kigula.dpdns.org?foo=bar',
      'https://api2.kigula.dpdns.org#frag',
      'https://api2.kigula.dpdns.org/path with space',
    ]) {
      fails(
        `UPDATE public.platform_settings SET print_agent_api_base_url = '${badUrl}' WHERE id = 'default'`,
        'platform_settings_print_agent_api_base_url_check',
      );
    }

    sql("UPDATE public.platform_settings SET print_agent_api_base_url = 'https://api.pedehub.com.br' WHERE id = 'default'");
    assert.equal(
      sql("SELECT print_agent_api_base_url FROM public.platform_settings WHERE id = 'default'"),
      'https://api.pedehub.com.br',
    );

    // Isolamento / grants: anon e authenticated não podem alterar nem ler diretamente platform_settings
    const rlsEnabled = sql(
      "SELECT relrowsecurity FROM pg_class WHERE oid = 'public.platform_settings'::regclass",
    );
    assert.equal(rlsEnabled, 't');

    const anonPrivileges = sql(
      "SELECT COALESCE(string_agg(privilege_type, ',' ORDER BY privilege_type), '') FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'platform_settings' AND grantee IN ('anon', 'authenticated')",
    );
    assert.equal(anonPrivileges, '', `Unexpected grants on platform_settings: ${anonPrivileges}`);

    console.log('MVP-14 Print Agent PostgreSQL 17.11 validation passed (out-of-order after MVP-17.2, idempotent, CHECK & grants verified).');
  } finally {
    try {
      run(['rm', '-f', container]);
    } catch {
      // ignore cleanup error
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

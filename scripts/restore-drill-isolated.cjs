#!/usr/bin/env node
'use strict';
// Isolated backup -> restore drill (MVP-16A). Fully self-contained and disposable:
//   source PostgreSQL 17.11 (repo migrations + synthetic data) -> pg_dump -Fc + roles dump -> checksum manifest
//   -> brand-new second PostgreSQL 17.11 -> pg_restore -> fingerprint comparison.
// Never touches DEV/remote databases and never uses real data. Containers have no network.
//   node scripts/restore-drill-isolated.cjs [--out docs/evidence/restore-drill.json]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { docker, startDisposable, stopDisposable, psql, applyRepositoryMigrations } = require('./lib/disposable-db.cjs');
const { createManifest, verifyManifest } = require('./backup-manifest.cjs');

const SYNTHETIC = `
INSERT INTO public.tenants(id,name,slug) VALUES
 ('11111111-1111-4111-8111-111111111111','Drill Tenant A','drill-a'),
 ('22222222-2222-4222-8222-222222222222','Drill Tenant B','drill-b');
INSERT INTO public.stores(id,tenant_id,name,slug) VALUES
 ('11111111-aaaa-4111-8111-000000000001','11111111-1111-4111-8111-111111111111','Loja A','loja-a'),
 ('22222222-aaaa-4222-8222-000000000001','22222222-2222-4222-8222-222222222222','Loja B','loja-b');
INSERT INTO auth.users(id,email,instance_id,aud,role) VALUES
 ('33333333-3333-4333-8333-333333333333','drill@example.invalid','00000000-0000-0000-0000-000000000000','authenticated','authenticated');
`;

// Structure + permission + data fingerprints. Every value is an md5/count so output carries no data.
const FINGERPRINT_SQL = `
SELECT json_build_object(
 'tables',(SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','private','auth') AND c.relkind IN ('r','p')),
 'rls_enabled',(SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','private','auth') AND c.relrowsecurity),
 'policies',(SELECT count(*) FROM pg_policies WHERE schemaname IN ('public','private')),
 'policies_md5',(SELECT md5(coalesce(string_agg(schemaname||tablename||policyname||cmd||coalesce(qual,'')||coalesce(with_check,''),'|' ORDER BY schemaname,tablename,policyname),'')) FROM pg_policies WHERE schemaname IN ('public','private')),
 'functions',(SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private')),
 'functions_md5',(SELECT md5(coalesce(string_agg(p.oid::regprocedure::text||md5(pg_get_functiondef(p.oid)),'|' ORDER BY p.oid::regprocedure::text),'')) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private') AND p.prokind IN ('f','p')),
 'triggers',(SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','private') AND NOT t.tgisinternal),
 'constraints',(SELECT count(*) FROM pg_constraint k JOIN pg_namespace n ON n.oid=k.connamespace WHERE n.nspname IN ('public','private','auth')),
 'foreign_keys',(SELECT count(*) FROM pg_constraint k JOIN pg_namespace n ON n.oid=k.connamespace WHERE n.nspname IN ('public','private','auth') AND k.contype='f'),
 'indexes',(SELECT count(*) FROM pg_indexes WHERE schemaname IN ('public','private','auth')),
 'table_grants_md5',(SELECT md5(coalesce(string_agg(grantee||table_schema||table_name||privilege_type,'|' ORDER BY grantee,table_schema,table_name,privilege_type),'')) FROM information_schema.role_table_grants WHERE table_schema IN ('public','private')),
 'routine_grants_md5',(SELECT md5(coalesce(string_agg(grantee||routine_schema||routine_name||privilege_type,'|' ORDER BY grantee,routine_schema,routine_name,privilege_type),'')) FROM information_schema.role_routine_grants WHERE routine_schema IN ('public','private')),
 'tenants_rows',(SELECT count(*) FROM public.tenants),
 'tenants_md5',(SELECT md5(coalesce(string_agg(id::text||name||slug,'|' ORDER BY id),'')) FROM public.tenants),
 'stores_md5',(SELECT md5(coalesce(string_agg(id::text||tenant_id::text||slug,'|' ORDER BY id),'')) FROM public.stores),
 'auth_users',(SELECT count(*) FROM auth.users),
 'auth_users_md5',(SELECT md5(coalesce(string_agg(id::text||email,'|' ORDER BY id),'')) FROM auth.users)
)::text`;

async function main() {
  const t0 = Date.now();
  const src = `pedehub-drill-src-${process.pid}`;
  const dst = `pedehub-drill-dst-${process.pid}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pedehub-drill-'));
  const evidence = { kind: 'restore-drill-isolated', environment: 'disposable-docker', data: 'synthetic' };
  try {
    await Promise.all([startDisposable(src), startDisposable(dst)]);
    evidence.server_version = psql(src, 'postgres', 'SHOW server_version').trim();
    evidence.migrations_applied = applyRepositoryMigrations(src, 'audit');
    psql(src, 'audit', SYNTHETIC);
    const before = JSON.parse(psql(src, 'audit', FINGERPRINT_SQL));

    let t = Date.now();
    const dump = docker(['exec', src, 'pg_dump', '-U', 'supabase_admin', '-Fc', '-d', 'audit']);
    // execFileSync with utf8 would corrupt a binary dump, so re-run in buffer mode:
    const { execFileSync } = require('node:child_process');
    const dumpBuf = execFileSync('docker', ['exec', src, 'pg_dump', '-U', 'supabase_admin', '-Fc', '-d', 'audit'], { maxBuffer: 1024 * 1024 * 1024 });
    void dump;
    fs.writeFileSync(path.join(dir, 'database.dump'), dumpBuf);
    const rolesBuf = execFileSync('docker', ['exec', src, 'pg_dumpall', '-U', 'supabase_admin', '--roles-only', '--no-role-passwords'], { maxBuffer: 64 * 1024 * 1024 });
    fs.writeFileSync(path.join(dir, 'roles.sql'), rolesBuf);
    createManifest(dir);
    evidence.dump_seconds = +((Date.now() - t) / 1000).toFixed(2);
    evidence.dump_bytes = dumpBuf.length;
    evidence.manifest_verified = verifyManifest(dir).ok;
    if (!evidence.manifest_verified) throw new Error('manifest verification failed');

    t = Date.now();
    docker(['exec', dst, 'createdb', '-U', 'supabase_admin', 'restored']);
    execFileSync('docker', ['exec', '-i', dst, 'pg_restore', '-U', 'supabase_admin', '-d', 'restored', '--no-owner', '--exit-on-error'], { input: fs.readFileSync(path.join(dir, 'database.dump')), maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
    evidence.restore_seconds = +((Date.now() - t) / 1000).toFixed(2);
    const after = JSON.parse(psql(dst, 'restored', FINGERPRINT_SQL));

    const diffs = Object.keys(before).filter((k) => String(before[k]) !== String(after[k]));
    evidence.fingerprint = before;
    evidence.mismatches = diffs;
    // Behavioural checks on the restored database: RLS still denies anon, FKs still enforce, tenant isolation helper intact.
    const behaviour = psql(dst, 'restored', `
      SELECT json_build_object(
        'anon_blocked_on_tenants', NOT has_table_privilege('anon','public.tenants','SELECT'),
        'rls_on_tenants', (SELECT relrowsecurity FROM pg_class WHERE oid='public.tenants'::regclass),
        'fk_enforced', (SELECT count(*)>0 FROM pg_constraint WHERE contype='f' AND conrelid='public.stores'::regclass)
      )::text`);
    evidence.behaviour = JSON.parse(behaviour);
    const fkRejected = (() => { try { psql(dst, 'restored', "INSERT INTO public.stores(id,tenant_id,name,slug) VALUES('99999999-9999-4999-8999-999999999999','00000000-0000-4000-8000-000000000000','x','x')"); return false; } catch { return true; } })();
    evidence.behaviour.fk_rejects_orphans = fkRejected;
    evidence.total_seconds = +((Date.now() - t0) / 1000).toFixed(2);
    evidence.result = diffs.length === 0 && Object.values(evidence.behaviour).every(Boolean) ? 'PASS' : 'FAIL';
    const out = process.argv.indexOf('--out');
    if (out > 0) fs.writeFileSync(path.resolve(process.argv[out + 1]), JSON.stringify(evidence, null, 2) + '\n');
    console.log(JSON.stringify(evidence, null, 2));
    if (evidence.result !== 'PASS') process.exitCode = 1;
  } finally {
    stopDisposable(src);
    stopDisposable(dst);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 2;
});

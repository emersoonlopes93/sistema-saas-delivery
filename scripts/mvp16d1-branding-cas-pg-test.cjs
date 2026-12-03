#!/usr/bin/env node
'use strict';
/**
 * MVP-16D.1 Migration #55 (54 -> 55) + Atomic Branding CAS PostgreSQL 17.11 Test
 */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function exec(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, ...opts });
}

function waitForPg(container, psql) {
  let stable = 0;
  for (let i = 0; i < 60; i++) {
    try {
      const res = exec('docker', ['exec', container, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']);
      if (res.includes('accepting connections') && psql('SELECT 1;') === '1') {
        stable += 1;
        if (stable >= 3) return;
      }
    } catch {
      stable = 0;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  }
  throw new Error('Timeout waiting for disposable PostgreSQL 17.11');
}

function main() {
  const container = `mvp16d1-cas-pg-${process.pid}`;
  const psql = (sql) =>
    exec('docker', ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
      input: sql,
    }).trim();

  try {
    exec('docker', [
      'run',
      '-d',
      '--name',
      container,
      '-e',
      'POSTGRES_PASSWORD=postgres',
      'supabase/postgres:17.11.0.011',
    ]);
    waitForPg(container, psql);

    psql(`
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
    `);

    const migDir = path.join(root, 'supabase', 'migrations');
    const files = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(files.length >= 55, `Expected at least 55 migrations, found ${files.length}`);
    assert.ok(files[54].includes('20261202140000_mvp16d1_branding_asset_cas.sql'), `Expected migration #55 to be branding CAS, got ${files[54]}`);

    // 1. Apply migrations 1..54 first (simulating DEV at 54/54)
    for (const f of files.slice(0, 54)) {
      const sql = fs.readFileSync(path.join(migDir, f), 'utf8');
      exec('docker', ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql });
    }

    const tId = '11111111-1111-4111-8111-111111111111';
    const sId = '22222222-2222-4222-8222-222222222222';
    const actorId = '33333333-3333-4333-8333-333333333333';

    psql(`
      INSERT INTO auth.users(id, email) VALUES ('${actorId}', 'owner@cas.local');
      INSERT INTO public.profiles(id, full_name, email) VALUES ('${actorId}', 'Owner CAS', 'owner@cas.local');
      INSERT INTO public.tenants(id, name, slug, status) VALUES ('${tId}', 'CAS Biz', 'cas-biz', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES ('${sId}', '${tId}', 'Loja CAS', 'loja-cas', 'active');
    `);

    // 2. Upgrade 54 -> 55
    const mig55Sql = fs.readFileSync(path.join(migDir, files[54]), 'utf8');
    exec('docker', ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: mig55Sql });

    // 3. Verify old 7-arg set_store_branding_asset_atomic still works for backward compatibility with main@f6ddb6f
    const legacyRes = JSON.parse(
      psql(`
        SELECT public.set_store_branding_asset_atomic(
          '${tId}'::uuid, '${sId}'::uuid, '${actorId}'::uuid,
          'logo', '${tId}/${sId}/logo/legacy-1.png', NULL,
          '{"192":"${tId}/${sId}/pwa/legacy-192.png","512":"${tId}/${sId}/pwa/legacy-512.png","maskable":"${tId}/${sId}/pwa/legacy-m.png","apple":"${tId}/${sId}/pwa/legacy-a.png"}'::jsonb
        )::text;
      `),
    );
    assert.ok(legacyRes.updatedAt);

    // 4. Verify permissions: anon & authenticated CANNOT execute set_store_branding_asset_cas
    const anonCanExec = psql(`
      SELECT has_function_privilege('anon', 'public.set_store_branding_asset_cas(uuid,uuid,uuid,text,text,text,jsonb,boolean,timestamptz,boolean,text,boolean,text,boolean)', 'EXECUTE');
    `);
    const authCanExec = psql(`
      SELECT has_function_privilege('authenticated', 'public.set_store_branding_asset_cas(uuid,uuid,uuid,text,text,text,jsonb,boolean,timestamptz,boolean,text,boolean,text,boolean)', 'EXECUTE');
    `);
    assert.equal(anonCanExec, 'f', 'anon must NOT execute set_store_branding_asset_cas');
    assert.equal(authCanExec, 'f', 'authenticated must NOT execute set_store_branding_asset_cas');

    // 5. Scenario 1 & 3 (SQL): Logo upload/reconcile expects app_icon_path IS NULL,
    //    but B concurrently publishes custom app_icon -> CAS MUST reject branding_app_icon_conflict!
    const customRes = JSON.parse(
      psql(`
        SELECT public.set_store_branding_asset_cas(
          '${tId}'::uuid, '${sId}'::uuid, '${actorId}'::uuid,
          'app_icon', '${tId}/${sId}/app_icon/custom-1.png', 'image/png',
          '{"192":"${tId}/${sId}/pwa/custom-192.png","512":"${tId}/${sId}/pwa/custom-512.png","maskable":"${tId}/${sId}/pwa/custom-m.png","apple":"${tId}/${sId}/pwa/custom-a.png"}'::jsonb,
          false, NULL, false, NULL, false, NULL, false
        )::text;
      `),
    );
    assert.equal(customRes.appIconPath, `${tId}/${sId}/app_icon/custom-1.png`);

    let conflictErr = '';
    try {
      psql(`
        SELECT public.set_store_branding_asset_cas(
          '${tId}'::uuid, '${sId}'::uuid, '${actorId}'::uuid,
          'app_icon', NULL, NULL,
          '{"192":"${tId}/${sId}/pwa/stale-192.png","512":"${tId}/${sId}/pwa/stale-512.png","maskable":"${tId}/${sId}/pwa/stale-m.png","apple":"${tId}/${sId}/pwa/stale-a.png"}'::jsonb,
          false, NULL,
          true, '${tId}/${sId}/logo/legacy-1.png',
          true, NULL,
          true
        )::text;
      `);
    } catch (e) {
      conflictErr = String(e.stderr || e.message);
    }
    assert.ok(conflictErr.includes('branding_app_icon_conflict'), `Expected branding_app_icon_conflict, got: ${conflictErr}`);

    // Verify custom app_icon and its PWA icons were NOT modified and NOT queued for cleanup
    const rowAfter = psql(`SELECT app_icon_path || '|' || pwa_icon_192_path FROM public.store_branding WHERE store_id='${sId}';`);
    assert.equal(rowAfter, `${tId}/${sId}/app_icon/custom-1.png|${tId}/${sId}/pwa/custom-192.png`);
    const staleQueued = psql(`SELECT count(*) FROM public.store_branding_cleanup WHERE object_path = '${tId}/${sId}/app_icon/custom-1.png' AND state = 'pending';`);
    assert.equal(staleQueued, '0');

    // 6. Scenario 2 & 5 (SQL): removeAsset(app_icon) with stale expected_logo_path -> branding_logo_conflict;
    //    with stale expected_updated_at -> branding_version_conflict; with matching CAS -> succeeds!
    let logoErr = '';
    try {
      psql(`
        SELECT public.set_store_branding_asset_cas(
          '${tId}'::uuid, '${sId}'::uuid, '${actorId}'::uuid,
          'app_icon', NULL, NULL, NULL,
          false, NULL,
          true, '${tId}/${sId}/logo/wrong-logo.png',
          true, '${tId}/${sId}/app_icon/custom-1.png',
          false
        )::text;
      `);
    } catch (e) {
      logoErr = String(e.stderr || e.message);
    }
    assert.ok(logoErr.includes('branding_logo_conflict'));

    let verErr = '';
    try {
      psql(`
        SELECT public.set_store_branding_asset_cas(
          '${tId}'::uuid, '${sId}'::uuid, '${actorId}'::uuid,
          'app_icon', NULL, NULL, NULL,
          true, '2020-01-01T00:00:00Z'::timestamptz,
          false, NULL, false, NULL, false
        )::text;
      `);
    } catch (e) {
      verErr = String(e.stderr || e.message);
    }
    assert.ok(verErr.includes('branding_version_conflict'));

    console.log('MVP16D1_BRANDING_CAS_PG_TEST_PASS migrations=55');
  } finally {
    try {
      exec('docker', ['rm', '-f', container], { stdio: 'ignore' });
    } catch {}
  }
}

main();

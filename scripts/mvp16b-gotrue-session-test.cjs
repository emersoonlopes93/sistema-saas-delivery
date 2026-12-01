#!/usr/bin/env node
'use strict';
// Real disposable Supabase Auth (GoTrue v2.197.0) + PostgreSQL 17.11 integration test for MVP-16B session binding & revocation:
// Verifies login -> refresh -> local logout -> global logout -> admin ban -> admin delete against public.is_web_push_session_active.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { applyRepositoryMigrations, psql } = require('./lib/disposable-db.cjs');

const PG_IMAGE = 'supabase/postgres:17.11.0.011';
const GOTRUE_IMAGE = 'supabase/gotrue:v2.197.0';
const JWT_SECRET = 'disposable-gotrue-jwt-secret-0123456789abcdef';

function docker(args, input) {
  return execFileSync('docker', args, { input, encoding: 'utf8' }).trim();
}

function decodeJwtSessionId(accessToken) {
  const payload = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8'));
  return payload.session_id;
}

async function waitForGoTrue(baseUrl) {
  for (let i = 0; i < 45; i += 1) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch {
      // wait
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('GoTrue failed to become healthy within 45s');
}

async function main() {
  const pid = process.pid;
  const network = `pedehub-gotrue-net-${pid}`;
  const pgName = `pedehub-gotrue-pg-${pid}`;
  const gotrueName = `pedehub-gotrue-auth-${pid}`;
  const port = 39990 + (pid % 100);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    docker(['network', 'create', network]);
    docker([
      'run', '-d',
      '--name', pgName,
      '--network', network,
      '-e', 'POSTGRES_PASSWORD=gotrue-pg-pass',
      '--mount', 'type=tmpfs,destination=/var/lib/postgresql/data',
      PG_IMAGE,
    ]);

    let ready = 0;
    for (let i = 0; i < 60 && ready < 3; i += 1) {
      const r = spawnSync('docker', ['exec', pgName, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin'], { encoding: 'utf8' });
      ready = (r.stdout || '').includes('accepting connections') ? ready + 1 : 0;
      if (ready < 3) await new Promise((r2) => setTimeout(r2, 500));
    }
    if (ready < 3) throw new Error('Disposable PG did not stabilize');

    // Create DB and set supabase_auth_admin password for GoTrue
    applyRepositoryMigrations(pgName, 'gotrue_audit');
    psql(pgName, 'gotrue_audit', "ALTER ROLE supabase_auth_admin WITH PASSWORD 'gotrue-pg-pass' SUPERUSER;");

    docker([
      'run', '-d',
      '--name', gotrueName,
      '--network', network,
      '-p', `127.0.0.1:${port}:9999`,
      '-e', 'GOTRUE_API_HOST=0.0.0.0',
      '-e', 'GOTRUE_API_PORT=9999',
      '-e', `API_EXTERNAL_URL=${baseUrl}`,
      '-e', 'GOTRUE_DB_DRIVER=postgres',
      '-e', `GOTRUE_DB_DATABASE_URL=postgresql://supabase_auth_admin:gotrue-pg-pass@${pgName}:5432/gotrue_audit?sslmode=disable&search_path=auth`,
      '-e', `GOTRUE_SITE_URL=${baseUrl}`,
      '-e', `GOTRUE_JWT_SECRET=${JWT_SECRET}`,
      '-e', 'GOTRUE_JWT_EXP=3600',
      '-e', 'GOTRUE_DISABLE_SIGNUP=false',
      '-e', 'GOTRUE_MAILER_AUTOCONFIRM=true',
      GOTRUE_IMAGE,
    ]);

    await waitForGoTrue(baseUrl);

    const headers = { 'Content-Type': 'application/json', apikey: 'anon-key' };

    // 1. Real signup + login device 1
    const sign1 = await fetch(`${baseUrl}/signup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email: 'gotrue-test@pedehub.local', password: 'StrongPassword#2026' }),
    }).then((r) => r.json());
    assert.ok(sign1.access_token && sign1.user?.id, `Signup failed: ${JSON.stringify(sign1)}`);
    const userId = sign1.user.id;
    const sess1 = decodeJwtSessionId(sign1.access_token);
    assert.ok(sess1, 'JWT must carry session_id');

    const checkSession = (uid, sid) =>
      psql(pgName, 'gotrue_audit', `SELECT public.is_web_push_session_active('${uid}'::uuid, '${sid}'::uuid);`).trim() === 't';

    assert.equal(checkSession(userId, sess1), true, 'New GoTrue session must be active');

    // 2. Refresh token keeps same session active
    const ref1 = await fetch(`${baseUrl}/token?grant_type=refresh_token`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ refresh_token: sign1.refresh_token }),
    }).then((r) => r.json());
    assert.ok(ref1.access_token);
    assert.equal(decodeJwtSessionId(ref1.access_token), sess1, 'Refresh preserves session_id');
    assert.equal(checkSession(userId, sess1), true, 'Session remains active after token refresh');

    // 3. Second device login creates distinct session 2
    const sign2 = await fetch(`${baseUrl}/token?grant_type=password`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email: 'gotrue-test@pedehub.local', password: 'StrongPassword#2026' }),
    }).then((r) => r.json());
    const sess2 = decodeJwtSessionId(sign2.access_token);
    assert.notEqual(sess2, sess1);
    assert.equal(checkSession(userId, sess2), true);

    // 4. Local logout on device 1 revokes ONLY session 1; session 2 stays active
    const logoutLocal = await fetch(`${baseUrl}/logout?scope=local`, {
      method: 'POST',
      headers: { ...headers, Authorization: `Bearer ${ref1.access_token}` },
    });
    assert.equal(logoutLocal.status, 204);
    assert.equal(checkSession(userId, sess1), false, 'Local logout must revoke device 1 session');
    assert.equal(checkSession(userId, sess2), true, 'Local logout on device 1 must NOT revoke device 2');

    // 5. Global logout revokes device 2 as well
    const logoutGlobal = await fetch(`${baseUrl}/logout?scope=global`, {
      method: 'POST',
      headers: { ...headers, Authorization: `Bearer ${sign2.access_token}` },
    });
    assert.equal(logoutGlobal.status, 204);
    assert.equal(checkSession(userId, sess2), false, 'Global logout must revoke remaining sessions');

    // 6. Login device 3 -> Admin ban revokes -> Delete user revokes
    const sign3 = await fetch(`${baseUrl}/token?grant_type=password`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email: 'gotrue-test@pedehub.local', password: 'StrongPassword#2026' }),
    }).then((r) => r.json());
    const sess3 = decodeJwtSessionId(sign3.access_token);
    assert.equal(checkSession(userId, sess3), true);

    // Admin ban via SQL/GoTrue banned_until
    psql(pgName, 'gotrue_audit', `UPDATE auth.users SET banned_until = now() + interval '24 hours' WHERE id = '${userId}';`);
    assert.equal(checkSession(userId, sess3), false, 'Banned user must fail is_web_push_session_active');

    psql(pgName, 'gotrue_audit', `UPDATE auth.users SET banned_until = NULL, deleted_at = now() WHERE id = '${userId}';`);
    assert.equal(checkSession(userId, sess3), false, 'Deleted user must fail is_web_push_session_active');

    console.log('MVP16B_GOTRUE_SESSION_PASS login=ok refresh=ok local_logout=ok global_logout=ok ban=ok delete=ok');
  } finally {
    try { execFileSync('docker', ['rm', '-f', gotrueName, pgName], { stdio: 'ignore' }); } catch {}
    try { execFileSync('docker', ['network', 'rm', network], { stdio: 'ignore' }); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

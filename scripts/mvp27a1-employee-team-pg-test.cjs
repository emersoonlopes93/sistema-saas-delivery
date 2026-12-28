'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { readdirSync } = require('node:fs');
const { resolve } = require('node:path');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations } = require('./lib/disposable-db.cjs');

const CONTAINER = `pedehub-mvp27a1-${process.pid}`;
const DB = 'mvp27a1';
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

function psqlRawAsync(container, db, sqlText) {
  return new Promise((res) => {
    const child = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', db]);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => res({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
    child.stdin.end(sqlText);
  });
}

async function expectError(sql, pattern, label) {
  const res = await psqlRawAsync(CONTAINER, DB, sql);
  assert.notEqual(res.code, 0, `${label}: expected SQL error matching ${pattern}`);
  assert.match(`${res.stderr}\n${res.stdout}`, pattern, `${label}: unexpected error: ${res.stderr}`);
}

async function main() {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const migration95 = '20261231120000_mvp27a1_employee_team_access_integration.sql';
  const idx = files.indexOf(migration95);
  assert.ok(idx === 94, `Expected 94 prior migrations before #95, found ${idx}`);

  try {
    console.log(`[mvp27a1-pg] Starting disposable postgres:17.11 (${CONTAINER})...`);
    await startDisposable(CONTAINER);

    // 1. Apply 94 prior migrations (upgrade path 94 -> 95)
    applyRepositoryMigrations(CONTAINER, DB, { files: files.slice(0, idx), bootstrapSql: BOOTSTRAP_SQL });
    const sql = (q) => psql(CONTAINER, DB, q).trim();

    const ownerA = randomUUID();
    const adminA = randomUUID();
    const memberA = randomUUID();
    const inviteeExplicit = randomUUID();
    const inviteeUnlinked = randomUUID();
    const ownerB = randomUUID();
    const consumerUser = randomUUID();
    const platformUser = randomUUID();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const storeA1 = randomUUID();
    const storeB1 = randomUUID();

    // Seed tenants, users and roles at 94/94
    sql(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ownerA}', 'owner-a@mvp27a1.local'),
        ('${adminA}', 'admin-a@mvp27a1.local'),
        ('${memberA}', 'member-a@mvp27a1.local'),
        ('${inviteeExplicit}', 'explicit@mvp27a1.local'),
        ('${inviteeUnlinked}', 'sameemail@mvp27a1.local'),
        ('${ownerB}', 'owner-b@mvp27a1.local'),
        ('${consumerUser}', 'consumer@mvp27a1.local'),
        ('${platformUser}', 'platform@mvp27a1.local');

      INSERT INTO public.profiles (id, email, full_name) VALUES
        ('${ownerA}', 'owner-a@mvp27a1.local', 'Owner A'),
        ('${adminA}', 'admin-a@mvp27a1.local', 'Admin A'),
        ('${memberA}', 'member-a@mvp27a1.local', 'Member A'),
        ('${ownerB}', 'owner-b@mvp27a1.local', 'Owner B')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.tenants (id, name, slug, status) VALUES
        ('${tenantA}', 'Restaurante A', 'rest-a-27a1', 'active'),
        ('${tenantB}', 'Restaurante B', 'rest-b-27a1', 'active');

      INSERT INTO public.stores (id, tenant_id, name, slug, status) VALUES
        ('${storeA1}', '${tenantA}', 'Matriz A', 'matriz-a-27a1', 'active'),
        ('${storeB1}', '${tenantB}', 'Matriz B', 'matriz-b-27a1', 'active');

      INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status) VALUES
        ('${tenantA}', '${ownerA}', (SELECT id FROM public.roles WHERE code = 'owner' LIMIT 1), 'active'),
        ('${tenantA}', '${adminA}', (SELECT id FROM public.roles WHERE code = 'admin' LIMIT 1), 'active'),
        ('${tenantA}', '${memberA}', (SELECT id FROM public.roles WHERE code = 'attendant' LIMIT 1), 'active'),
        ('${tenantB}', '${ownerB}', (SELECT id FROM public.roles WHERE code = 'owner' LIMIT 1), 'active');

      INSERT INTO public.store_memberships (store_id, user_id, role_id, status) VALUES
        ('${storeA1}', '${memberA}', (SELECT id FROM public.roles WHERE code = 'attendant' LIMIT 1), 'active');

      INSERT INTO public.identity_classifications (auth_user_id, identity_kind, status) VALUES
        ('${consumerUser}', 'consumer', 'active'),
        ('${platformUser}', 'platform', 'active')
      ON CONFLICT (auth_user_id) DO NOTHING;
    `);

    // 2. Test duplicate audit gate BEFORE applying #95
    const dupEmp1 = randomUUID();
    const dupEmp2 = randomUUID();
    sql(`
      INSERT INTO public.employees (id, tenant_id, full_name, role_title, hired_at, linked_user_id) VALUES
        ('${dupEmp1}', '${tenantA}', 'Dup One', 'Atendente', '2026-12-01', '${memberA}'),
        ('${dupEmp2}', '${tenantA}', 'Dup Two', 'Atendente', '2026-12-01', '${memberA}');
    `);
    const migrationSqlPath = resolve(MIGRATIONS_DIR, migration95);
    const migrationSql = require('node:fs').readFileSync(migrationSqlPath, 'utf8');
    await expectError(migrationSql, /mvp27a1_duplicate_employee_linked_user_detected/, 'duplicate audit blocks migration #95');

    // Verify duplicates were NOT deleted/merged automatically
    assert.equal(sql(`SELECT COUNT(*) FROM public.employees WHERE id IN ('${dupEmp1}', '${dupEmp2}');`), '2');

    // Clean up synthetic test duplicate before applying migration #95
    sql(`DELETE FROM public.employees WHERE id IN ('${dupEmp1}', '${dupEmp2}');`);

    // 3. Apply migration #95 cleanly on upgrade path 94 -> 95
    sql(migrationSql);
    console.log('[mvp27a1-pg] Migration #95 applied (upgrade 94 -> 95) OK.');

    // 4. Verify ACLs: anon and authenticated cannot execute new RPCs or touch employees
    await expectError(
      `SET ROLE authenticated; SELECT public.link_employee_access_atomic('${tenantA}', '${storeA1}', '${randomUUID()}', 'unlink_user', NULL, '${ownerA}');`,
      /permission denied/,
      'authenticated denied link_employee_access_atomic',
    );
    await expectError(
      `SET ROLE anon; SELECT public.offboard_employee_atomic('${tenantA}', '${storeA1}', '${randomUUID()}', '2026-12-28', NULL, false, false, '${ownerA}');`,
      /permission denied/,
      'anon denied offboard_employee_atomic',
    );

    // 5. Create employee WITHOUT access
    const empNoAccess = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Sem Acesso', 'Cozinheira', 'daily',
        NULL, NULL, NULL, '2026-12-01', NULL, ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
      )::text;
    `)).employee.id;
    assert.ok(empNoAccess);

    // 6. Create employee linked to existing tenant member (memberA)
    const empLinked = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Com Acesso', 'Atendente', 'monthly',
        NULL, 'member-a@mvp27a1.local', NULL, '2026-12-01', '${memberA}', ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
      )::text;
    `)).employee.id;

    // 7. Prevent duplicate linked_user_id in same tenant
    await expectError(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Duplicado', 'Caixa', 'monthly',
        NULL, NULL, NULL, '2026-12-01', '${memberA}', ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
      );
    `, /employee_linked_user_already_assigned/, 'reject duplicate linked_user_id');

    // 8. Prevent cross-tenant link (ownerB from tenantB)
    await expectError(`
      SET ROLE service_role;
      SELECT public.link_employee_access_atomic(
        '${tenantA}', '${storeA1}', '${empNoAccess}', 'user', '${ownerB}', '${ownerA}'
      );
    `, /linked_user_not_tenant_member/, 'reject cross-tenant user link');

    // 9. Prevent consumer / platform identity link via integrity guard even on direct INSERT
    await expectError(`
      INSERT INTO public.employees (tenant_id, full_name, role_title, hired_at, linked_user_id)
      VALUES ('${tenantA}', 'Consumer Hack', 'Teste', '2026-12-01', '${consumerUser}');
    `, /linked_user_identity_isolated/, 'trigger blocks consumer identity');
    await expectError(`
      INSERT INTO public.employees (tenant_id, full_name, role_title, hired_at, linked_user_id)
      VALUES ('${tenantA}', 'Platform Hack', 'Teste', '2026-12-01', '${platformUser}');
    `, /linked_user_identity_isolated/, 'trigger blocks platform identity');

    // 10. Link employee to explicit invitation & test accept_team_invitation
    const empForExplicitInv = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Convite Explícito', 'Caixa', 'monthly',
        NULL, 'explicit@mvp27a1.local', NULL, '2026-12-01', NULL, ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
      )::text;
    `)).employee.id;
    const empUnlinkedSameEmail = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Mesmo Email Sem Vínculo', 'Auxiliar', 'daily',
        NULL, 'sameemail@mvp27a1.local', NULL, '2026-12-01', NULL, ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
      )::text;
    `)).employee.id;

    const invExplicitId = randomUUID();
    const invUnlinkedId = randomUUID();
    const invTenantBId = randomUUID();
    const tokExplicit = hash({ t: 'explicit' });
    const tokUnlinked = hash({ t: 'unlinked' });
    const tokB = hash({ t: 'tenantB' });

    sql(`
      INSERT INTO public.team_invitations (id, tenant_id, email, role_id, store_ids, token_hash, status, invited_by, expires_at) VALUES
        ('${invExplicitId}', '${tenantA}', 'explicit@mvp27a1.local', (SELECT id FROM public.roles WHERE code = 'attendant'), ARRAY['${storeA1}'::uuid], '${tokExplicit}', 'pending', '${ownerA}', now() + interval '7 days'),
        ('${invUnlinkedId}', '${tenantA}', 'sameemail@mvp27a1.local', (SELECT id FROM public.roles WHERE code = 'attendant'), ARRAY['${storeA1}'::uuid], '${tokUnlinked}', 'pending', '${ownerA}', now() + interval '7 days'),
        ('${invTenantBId}', '${tenantB}', 'b@mvp27a1.local', (SELECT id FROM public.roles WHERE code = 'attendant'), ARRAY['${storeB1}'::uuid], '${tokB}', 'pending', '${ownerB}', now() + interval '7 days');
    `);

    // Cross-tenant invitation link MUST fail
    await expectError(`
      SET ROLE service_role;
      SELECT public.link_employee_access_atomic(
        '${tenantA}', '${storeA1}', '${empForExplicitInv}', 'invitation', '${invTenantBId}', '${ownerA}'
      );
    `, /invitation_not_found/, 'reject cross-tenant invitation link');

    // Explicit invitation link + idempotency
    const linkRes1 = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.link_employee_access_atomic(
        '${tenantA}', '${storeA1}', '${empForExplicitInv}', 'invitation', '${invExplicitId}', '${ownerA}'
      )::text;
    `));
    assert.equal(linkRes1.replayed, false);
    const linkRes2 = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.link_employee_access_atomic(
        '${tenantA}', '${storeA1}', '${empForExplicitInv}', 'invitation', '${invExplicitId}', '${ownerA}'
      )::text;
    `));
    assert.equal(linkRes2.replayed, true);

    // Accept explicit invitation -> MUST promote linked_user_id automatically
    const accExplicit = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.accept_team_invitation('${tokExplicit}', '${inviteeExplicit}', 'explicit@mvp27a1.local', 'Explícito')::text;
    `));
    assert.equal(accExplicit.accepted, true);
    assert.equal(accExplicit.linkedEmployeeId, empForExplicitInv);
    assert.equal(sql(`SELECT linked_user_id FROM public.employees WHERE id = '${empForExplicitInv}';`), inviteeExplicit);
    assert.equal(sql(`SELECT COALESCE(linked_invitation_id::text, '') FROM public.employees WHERE id = '${empForExplicitInv}';`), '');

    // Accept unlinked invitation with SAME EMAIL -> MUST NOT auto-link employee
    const accUnlinked = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.accept_team_invitation('${tokUnlinked}', '${inviteeUnlinked}', 'sameemail@mvp27a1.local', 'Mesmo Email')::text;
    `));
    assert.equal(accUnlinked.accepted, true);
    assert.equal(accUnlinked.linkedEmployeeId, null);
    assert.equal(sql(`SELECT COALESCE(linked_user_id::text, '') FROM public.employees WHERE id = '${empUnlinkedSameEmail}';`), '');

    // 11. Concurrency test: two parallel links for same user to two different employees
    const concEmp1 = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Conc 1', 'Caixa', 'monthly',
        NULL, NULL, NULL, '2026-12-01', NULL, ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
      )::text;
    `)).employee.id;
    const concEmp2 = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Conc 2', 'Caixa', 'monthly',
        NULL, NULL, NULL, '2026-12-01', NULL, ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
      )::text;
    `)).employee.id;

    const [r1, r2] = await Promise.all([
      psqlRawAsync(CONTAINER, DB, `SET ROLE service_role; SELECT public.link_employee_access_atomic('${tenantA}', '${storeA1}', '${concEmp1}', 'user', '${inviteeUnlinked}', '${ownerA}');`),
      psqlRawAsync(CONTAINER, DB, `SET ROLE service_role; SELECT public.link_employee_access_atomic('${tenantA}', '${storeA1}', '${concEmp2}', 'user', '${inviteeUnlinked}', '${ownerA}');`),
    ]);
    assert.equal([r1, r2].filter((r) => r.code === 0).length, 1, 'exactly one concurrent link must succeed');
    assert.equal([r1, r2].filter((r) => r.code !== 0).length, 1, 'exactly one concurrent link must fail');

    // 12. Offboard preserves financial history (entry + advance + settlement)
    sql(`
      INSERT INTO public.employee_entries (
        tenant_id, store_id, employee_id, entry_type, direction, competence_date,
        quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
      ) VALUES (
        '${tenantA}', '${storeA1}', '${empLinked}', 'daily_work', 'credit', '2026-12-10',
        1, 15000, 15000, 'approved', 'Diária pré-desligamento', '${randomUUID()}', '${hash({ e: 1 })}'
      );
    `);

    const revokeMember = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.update_team_member_access(
        '${tenantA}', '${ownerA}', 'owner', '${memberA}', 'attendant', ARRAY[]::uuid[], 'revoked'
      )::text;
    `));
    assert.equal(revokeMember.updated, true);

    const offRes = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.offboard_employee_atomic(
        '${tenantA}', '${storeA1}', '${empLinked}', '2026-12-28', 'Fim de contrato', true, false, '${ownerA}'
      )::text;
    `));
    assert.equal(offRes.status, 'inactive');
    assert.equal(sql(`SELECT COUNT(*) FROM public.employee_entries WHERE employee_id = '${empLinked}';`), '1');
    assert.equal(sql(`SELECT status FROM public.tenant_memberships WHERE tenant_id = '${tenantA}' AND user_id = '${memberA}';`), 'revoked');
    // Employee record still points to memberA so UI shows "Acesso bloqueado"
    assert.equal(sql(`SELECT linked_user_id FROM public.employees WHERE id = '${empLinked}';`), memberA);

    // 13. Last owner protection & admin cannot revoke owner
    const adminTriesOwner = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.update_team_member_access(
        '${tenantA}', '${adminA}', 'admin', '${ownerA}', 'admin', ARRAY[]::uuid[], 'revoked'
      )::text;
    `));
    assert.equal(adminTriesOwner.reason, 'forbidden_owner');

    const lastOwner = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.update_team_member_access(
        '${tenantA}', '${ownerA}', 'owner', '${ownerA}', 'owner', ARRAY[]::uuid[], 'revoked'
      )::text;
    `));
    assert.equal(lastOwner.reason, 'last_owner');

    console.log('[mvp27a1-pg] ALL CHECKS PASSED (upgrade 94->95, dup audit, uniqueness, concurrency, cross-tenant, identity isolation, explicit vs email-only invite accept, offboard+history, last-owner, ACL).');
  } finally {
    await stopDisposable(CONTAINER);
  }
}

main().catch((err) => {
  console.error('[mvp27a1-pg] FAILED:', err);
  process.exit(1);
});

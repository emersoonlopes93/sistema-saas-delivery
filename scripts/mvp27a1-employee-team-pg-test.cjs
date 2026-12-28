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
    const child = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', db]);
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
      `SET ROLE anon; SELECT public.offboard_employee_atomic('${tenantA}', '${storeA1}', '${randomUUID()}', '2026-12-28', NULL, false, '${ownerA}', 'owner');`,
      /permission denied/,
      'anon denied offboard_employee_atomic',
    );
    await expectError(
      `SET ROLE authenticated; SELECT public.revoke_employee_access_atomic('${tenantA}', '${storeA1}', '${randomUUID()}', '${ownerA}', 'owner');`,
      /permission denied/,
      'authenticated denied revoke_employee_access_atomic',
    );
    await expectError(
      `SET ROLE authenticated; SELECT public.list_employee_ids_filtered('${tenantA}', '${storeA1}', 'all', 'all', 'active', NULL, 10, 0);`,
      /permission denied/,
      'authenticated denied list_employee_ids_filtered',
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

    // 12. P0 offboard consistency: invalid date does NOT revoke access, last-owner rollback, idempotency, history preserved
    sql(`
      INSERT INTO public.employee_entries (
        tenant_id, store_id, employee_id, entry_type, direction, competence_date,
        quantity, unit_amount_cents, total_amount_cents, status, description, idempotency_key, request_hash
      ) VALUES (
        '${tenantA}', '${storeA1}', '${empLinked}', 'daily_work', 'credit', '2026-12-10',
        1, 15000, 15000, 'approved', 'Diária pré-desligamento', '${randomUUID()}', '${hash({ e: 1 })}'
      );
    `);

    // 12a. terminated_before_hired MUST fail WITHOUT revoking memberA access!
    await expectError(`
      SET ROLE service_role;
      SELECT public.offboard_employee_atomic(
        '${tenantA}', '${storeA1}', '${empLinked}', '2020-01-01', 'Inválido', true, '${ownerA}', 'owner'
      );
    `, /terminated_before_hired/, 'invalid date must abort before revoking access');
    assert.equal(sql(`SELECT status FROM public.tenant_memberships WHERE tenant_id = '${tenantA}' AND user_id = '${memberA}';`), 'active');

    // 12b. Single atomic offboard revokes access + marks inactive + preserves history
    const offRes = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.offboard_employee_atomic(
        '${tenantA}', '${storeA1}', '${empLinked}', '2026-12-28', 'Fim de contrato', true, '${ownerA}', 'owner'
      )::text;
    `));
    assert.equal(offRes.status, 'inactive');
    assert.equal(offRes.accessRevoked, true);
    assert.equal(offRes.replayed, false);
    assert.equal(sql(`SELECT COUNT(*) FROM public.employee_entries WHERE employee_id = '${empLinked}';`), '1');
    assert.equal(sql(`SELECT status FROM public.tenant_memberships WHERE tenant_id = '${tenantA}' AND user_id = '${memberA}';`), 'revoked');
    assert.equal(sql(`SELECT linked_user_id FROM public.employees WHERE id = '${empLinked}';`), memberA);

    // 12c. Idempotent retry: MUST NOT duplicate notes or offboard audit logs!
    const offRetry = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.offboard_employee_atomic(
        '${tenantA}', '${storeA1}', '${empLinked}', '2026-12-28', 'Fim de contrato', true, '${ownerA}', 'owner'
      )::text;
    `));
    assert.equal(offRetry.replayed, true);
    assert.equal(sql(`SELECT COUNT(*) FROM public.employee_audit_logs WHERE entity_id = '${empLinked}' AND action = 'offboard';`), '1');
    assert.equal(sql(`SELECT notes FROM public.employees WHERE id = '${empLinked}';`), 'Fim de contrato');

    // 12d. Last owner offboard with revokeAccess=true MUST roll back cleanly (employee stays active!)
    const empOwner = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Owner Emp', 'Proprietário', 'monthly',
        NULL, 'owner-a@mvp27a1.local', NULL, '2026-01-01', '${ownerA}', ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
      )::text;
    `)).employee.id;
    await expectError(`
      SET ROLE service_role;
      SELECT public.offboard_employee_atomic(
        '${tenantA}', '${storeA1}', '${empOwner}', '2026-12-28', 'Teste último owner', true, '${ownerA}', 'owner'
      );
    `, /last_owner/, 'offboard last owner must rollback');
    assert.equal(sql(`SELECT status FROM public.employees WHERE id = '${empOwner}';`), 'active');
    assert.equal(sql(`SELECT status FROM public.tenant_memberships WHERE tenant_id = '${tenantA}' AND user_id = '${ownerA}';`), 'active');

    // 13. P1 no silent overwrite of pending invitation + conditional unlink
    const pendingEmp = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Com Convite Pendente', 'Atendente', 'monthly',
        NULL, 'pend@mvp27a1.local', NULL, '2026-12-01', NULL, ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
      )::text;
    `)).employee.id;
    const invP1 = randomUUID();
    const invP2 = randomUUID();
    const tokP1 = hash({ t: 'p1' });
    const tokP2 = hash({ t: 'p2' });
    sql(`
      INSERT INTO public.team_invitations (id, tenant_id, email, role_id, store_ids, token_hash, status, invited_by, expires_at) VALUES
        ('${invP1}', '${tenantA}', 'p1@mvp27a1.local', (SELECT id FROM public.roles WHERE code = 'attendant'), ARRAY['${storeA1}'::uuid], '${tokP1}', 'pending', '${ownerA}', now() + interval '7 days'),
        ('${invP2}', '${tenantA}', 'p2@mvp27a1.local', (SELECT id FROM public.roles WHERE code = 'attendant'), ARRAY['${storeA1}'::uuid], '${tokP2}', 'pending', '${ownerA}', now() + interval '7 days');
    `);
    sql(`
      SET ROLE service_role;
      SELECT public.link_employee_access_atomic('${tenantA}', '${storeA1}', '${pendingEmp}', 'invitation', '${invP1}', '${ownerA}');
    `);
    await expectError(`
      SET ROLE service_role;
      SELECT public.link_employee_access_atomic('${tenantA}', '${storeA1}', '${pendingEmp}', 'invitation', '${invP2}', '${ownerA}');
    `, /employee_has_pending_invitation/, 'reject silent overwrite of pending invitation');
    await expectError(`
      SET ROLE service_role;
      SELECT public.link_employee_access_atomic('${tenantA}', '${storeA1}', '${pendingEmp}', 'user', '${inviteeExplicit}', '${ownerA}');
    `, /employee_has_pending_invitation/, 'reject linking user while valid pending invitation exists');
    // Conditional unlink with wrong target_id keeps invP1 intact
    const skipUnlink = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.link_employee_access_atomic('${tenantA}', '${storeA1}', '${pendingEmp}', 'unlink_invitation', '${invP2}', '${ownerA}')::text;
    `));
    assert.equal(skipUnlink.skipped_mismatch, true);
    assert.equal(sql(`SELECT linked_invitation_id FROM public.employees WHERE id = '${pendingEmp}';`), invP1);

    // 14. P0 races: accept_team_invitation vs revoke / offboard (new user AND previously revoked member)
    //     Reproducible multi-iteration check proving zero deadlock (40P01) and consistent final state.
    const runAcceptRace = async ({ label, mode, preRevoked, iter }) => {
      const uEmail = `race-${mode}-${preRevoked ? 'prevrev' : 'new'}-${iter}@mvp27a1.local`;
      const uId = randomUUID();
      const invId = randomUUID();
      const tok = hash({ label, mode, preRevoked, iter });
      sql(`INSERT INTO auth.users (id, email) VALUES ('${uId}', '${uEmail}');`);
      if (preRevoked) {
        sql(`
          INSERT INTO public.profiles (id, email, full_name) VALUES ('${uId}', '${uEmail}', 'Prev Revoked')
          ON CONFLICT (id) DO NOTHING;
          INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status)
          VALUES ('${tenantA}', '${uId}', (SELECT id FROM public.roles WHERE code = 'attendant'), 'revoked');
        `);
      }
      const empId = JSON.parse(sql(`
        SET ROLE service_role;
        SELECT public.create_employee_atomic(
          '${tenantA}', '${storeA1}', 'Race ${iter}', 'Atendente', 'monthly',
          NULL, '${uEmail}', NULL, '2026-12-01', NULL, ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
        )::text;
      `)).employee.id;
      sql(`
        INSERT INTO public.team_invitations (id, tenant_id, email, role_id, store_ids, token_hash, status, invited_by, expires_at)
        VALUES ('${invId}', '${tenantA}', '${uEmail}', (SELECT id FROM public.roles WHERE code = 'attendant'), ARRAY['${storeA1}'::uuid], '${tok}', 'pending', '${ownerA}', now() + interval '7 days');
      `);
      sql(`SET ROLE service_role; SELECT public.link_employee_access_atomic('${tenantA}', '${storeA1}', '${empId}', 'invitation', '${invId}', '${ownerA}');`);

      const competingSql =
        mode === 'revoke'
          ? `SET ROLE service_role; SELECT public.revoke_employee_access_atomic('${tenantA}', '${storeA1}', '${empId}', '${ownerA}', 'owner');`
          : `SET ROLE service_role; SELECT public.offboard_employee_atomic('${tenantA}', '${storeA1}', '${empId}', '2026-12-28', 'Race offboard', true, '${ownerA}', 'owner');`;

      const [accRes, compRes] = await Promise.all([
        psqlRawAsync(CONTAINER, DB, `SET ROLE service_role; SELECT public.accept_team_invitation('${tok}', '${uId}', '${uEmail}', 'Race User');`),
        psqlRawAsync(CONTAINER, DB, competingSql),
      ]);

      assert.doesNotMatch(`${accRes.stderr}\n${compRes.stderr}`, /deadlock detected|40P01/i, `${label}: deadlock detected!`);
      assert.equal(accRes.code, 0, `${label}: accept failed unexpectedly: ${accRes.stderr}`);
      assert.equal(compRes.code, 0, `${label}: ${mode} failed unexpectedly: ${compRes.stderr}`);

      const accJson = JSON.parse(accRes.stdout);
      const finalInvStatus = sql(`SELECT status FROM public.team_invitations WHERE id = '${invId}';`);
      if (accJson.accepted) {
        assert.equal(finalInvStatus, 'accepted', `${label}: accepted invitation must NEVER be overwritten as revoked`);
        // Como o accept venceu primeiro, o revoke/offboard subsequente DEVE ter revogado o membership real!
        assert.equal(
          sql(`SELECT status FROM public.tenant_memberships WHERE tenant_id = '${tenantA}' AND user_id = '${uId}';`),
          'revoked',
          `${label}: accepted user must end revoked after concurrent ${mode}`,
        );
      } else {
        assert.equal(finalInvStatus, 'revoked', `${label}: unaccepted invitation must be revoked`);
      }
      if (mode === 'offboard') {
        assert.equal(sql(`SELECT status FROM public.employees WHERE id = '${empId}';`), 'inactive', `${label}: employee must end inactive`);
      }
    };

    // Original race scenario on pendingEmp (new user + revoke)
    const raceUser = randomUUID();
    sql(`INSERT INTO auth.users (id, email) VALUES ('${raceUser}', 'p1@mvp27a1.local');`);
    const [acceptRace, revokeRace] = await Promise.all([
      psqlRawAsync(CONTAINER, DB, `SET ROLE service_role; SELECT public.accept_team_invitation('${tokP1}', '${raceUser}', 'p1@mvp27a1.local', 'Race User');`),
      psqlRawAsync(CONTAINER, DB, `SET ROLE service_role; SELECT public.revoke_employee_access_atomic('${tenantA}', '${storeA1}', '${pendingEmp}', '${ownerA}', 'owner');`),
    ]);
    assert.doesNotMatch(`${acceptRace.stderr}\n${revokeRace.stderr}`, /deadlock detected|40P01/i, 'pendingEmp race deadlock!');
    assert.equal(acceptRace.code, 0, `accept race should not fail: ${acceptRace.stderr}`);
    assert.equal(revokeRace.code, 0, `revoke race should not fail: ${revokeRace.stderr}`);
    const finalInvStatus = sql(`SELECT status FROM public.team_invitations WHERE id = '${invP1}';`);
    const finalMemStatus = sql(`SELECT COALESCE((SELECT status FROM public.tenant_memberships WHERE tenant_id = '${tenantA}' AND user_id = '${raceUser}'), 'none');`);
    if (finalMemStatus !== 'none') {
      assert.equal(finalInvStatus, 'accepted', 'accepted invitation must NEVER be overwritten as revoked');
    } else {
      assert.equal(finalInvStatus, 'revoked');
    }

    // Multi-iteration reproducible matrix covering all 4 requested concurrency scenarios
    for (let iter = 1; iter <= 5; iter++) {
      await runAcceptRace({ label: `new+revoke#${iter}`, mode: 'revoke', preRevoked: false, iter });
      await runAcceptRace({ label: `prevRevoked+revoke#${iter}`, mode: 'revoke', preRevoked: true, iter });
      await runAcceptRace({ label: `new+offboard#${iter}`, mode: 'offboard', preRevoked: false, iter });
      await runAcceptRace({ label: `prevRevoked+offboard#${iter}`, mode: 'offboard', preRevoked: true, iter });
    }
    console.log('[mvp27a1-pg] 20/20 concurrency races (new & prev-revoked x revoke & offboard) passed with zero deadlocks!');

    // 15. P0 conflict on accept keeps linked_invitation_id AND P1 update_employee_atomic refuses silent discard
    const conflictEmp = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.create_employee_atomic(
        '${tenantA}', '${storeA1}', 'Conflito Aceite', 'Caixa', 'monthly',
        NULL, 'conf@mvp27a1.local', NULL, '2026-12-01', NULL, ARRAY['${storeA1}'::uuid], '${storeA1}', NULL, NULL, '${ownerA}'
      )::text;
    `)).employee.id;
    const invConf = randomUUID();
    const tokConf = hash({ t: 'conflict' });
    sql(`
      INSERT INTO public.team_invitations (id, tenant_id, email, role_id, store_ids, token_hash, status, invited_by, expires_at)
      VALUES ('${invConf}', '${tenantA}', 'explicit@mvp27a1.local', (SELECT id FROM public.roles WHERE code = 'cashier'), ARRAY['${storeA1}'::uuid], '${tokConf}', 'pending', '${ownerA}', now() + interval '7 days');
    `);
    sql(`SET ROLE service_role; SELECT public.link_employee_access_atomic('${tenantA}', '${storeA1}', '${conflictEmp}', 'invitation', '${invConf}', '${ownerA}');`);
    // inviteeExplicit is ALREADY linked to empForExplicitInv -> triggers linkConflict!
    const accConflict = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.accept_team_invitation('${tokConf}', '${inviteeExplicit}', 'explicit@mvp27a1.local', 'Explícito')::text;
    `));
    assert.equal(accConflict.accepted, true);
    assert.equal(accConflict.linkConflict, true);
    assert.equal(sql(`SELECT linked_invitation_id FROM public.employees WHERE id = '${conflictEmp}';`), invConf);

    // P1 regression: legacy update_employee_atomic linkedUserId MUST NOT silently discard accepted-with-conflict invitation!
    const otherActiveMember = randomUUID();
    sql(`
      INSERT INTO auth.users (id, email) VALUES ('${otherActiveMember}', 'other-active@mvp27a1.local');
      INSERT INTO public.profiles (id, email, full_name) VALUES ('${otherActiveMember}', 'other-active@mvp27a1.local', 'Other Active')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status)
      VALUES ('${tenantA}', '${otherActiveMember}', (SELECT id FROM public.roles WHERE code = 'attendant'), 'active');
    `);
    await expectError(`
      SET ROLE service_role;
      SELECT public.update_employee_atomic(
        '${tenantA}', '${storeA1}', '${conflictEmp}',
        '{"linkedUserId":"${otherActiveMember}"}'::jsonb,
        NULL, NULL, '${ownerA}'
      );
    `, /employee_has_accepted_invitation/, 'update_employee_atomic must reject replacing accepted-with-conflict invitation');
    assert.equal(sql(`SELECT linked_invitation_id FROM public.employees WHERE id = '${conflictEmp}';`), invConf);
    assert.equal(sql(`SELECT COALESCE(linked_user_id::text, '') FROM public.employees WHERE id = '${conflictEmp}';`), '');

    // Also confirm link_employee_access_atomic rejects the same operation
    await expectError(`
      SET ROLE service_role;
      SELECT public.link_employee_access_atomic(
        '${tenantA}', '${storeA1}', '${conflictEmp}', 'user', '${otherActiveMember}', '${ownerA}'
      );
    `, /employee_has_accepted_invitation/, 'link_employee_access_atomic must reject replacing accepted-with-conflict invitation');

    // 16. P1 server-side pagination + total for accessStatus filter
    const allActiveTotal = Number(JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.list_employee_ids_filtered('${tenantA}', '${storeA1}', 'all', 'all', 'active', NULL, 2, 0)::text;
    `)).total);
    assert.ok(allActiveTotal >= 3, `Expected at least 3 active-access employees, got ${allActiveTotal}`);
    const page1 = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.list_employee_ids_filtered('${tenantA}', '${storeA1}', 'all', 'all', 'active', NULL, 2, 0)::text;
    `));
    const page2 = JSON.parse(sql(`
      SET ROLE service_role;
      SELECT public.list_employee_ids_filtered('${tenantA}', '${storeA1}', 'all', 'all', 'active', NULL, 2, 2)::text;
    `));
    assert.equal(page1.total, page2.total);
    assert.equal(page1.ids.length, 2);
    assert.ok(page2.ids.length >= 1);
    const overlap = page1.ids.filter((id) => page2.ids.includes(id));
    assert.equal(overlap.length, 0, 'paginated pages must not overlap');

    // 17. Last owner protection & admin cannot revoke owner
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

    console.log('[mvp27a1-pg] ALL CHECKS PASSED (upgrade 94->95, dup audit, uniqueness, concurrency, cross-tenant, identity isolation, explicit vs email-only invite accept, offboard atomic+idempotent+last-owner rollback, pending invite overwrite guard, accept-vs-revoke race, link conflict, server-side pagination, ACL).');
  } finally {
    await stopDisposable(CONTAINER);
  }
}

main().catch((err) => {
  console.error('[mvp27a1-pg] FAILED:', err);
  process.exit(1);
});

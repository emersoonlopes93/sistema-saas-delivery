import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import * as crypto from 'node:crypto';
import { Test } from '@nestjs/testing';
import { TeamController } from './modules/team/team.controller.js';
import { TeamService, type TeamMailerPort } from './modules/team/team.service.js';
import { TeamMailerService } from './modules/team/team-mailer.js';
import { SupabaseService } from './core/supabase/supabase.service.js';
import { AuthGuard } from './core/guards/auth.guard.js';
import { TenantGuard } from './core/guards/tenant.guard.js';
import { PermissionsGuard } from './core/guards/permissions.guard.js';

const TENANT_A = '20000000-0000-4000-8000-000000000001';
const TENANT_B = '20000000-0000-4000-8000-000000000002';
const STORE_A1 = '30000000-0000-4000-8000-000000000001';
const STORE_A2 = '30000000-0000-4000-8000-000000000002';
const STORE_B1 = '30000000-0000-4000-8000-000000000003';

const USERS: Record<string, { id: string; email: string; user_metadata?: Record<string, unknown> }> = {
  ownerA: { id: '10000000-0000-4000-8000-000000000001', email: 'owner-a@saas.local', user_metadata: { full_name: 'Owner A' } },
  adminA: { id: '10000000-0000-4000-8000-000000000002', email: 'admin-a@saas.local', user_metadata: { full_name: 'Admin A' } },
  managerA: { id: '10000000-0000-4000-8000-000000000003', email: 'manager-a@saas.local', user_metadata: { full_name: 'Manager A' } },
  kitchenA: { id: '10000000-0000-4000-8000-000000000004', email: 'kitchen-a@saas.local', user_metadata: { full_name: 'Kitchen A' } },
  invitee1: { id: '10000000-0000-4000-8000-000000000005', email: 'invitee1@saas.local', user_metadata: { full_name: 'Invitee One' } },
  invitee2: { id: '10000000-0000-4000-8000-000000000006', email: 'invitee2@saas.local', user_metadata: { full_name: 'Invitee Two' } },
  ownerB: { id: '10000000-0000-4000-8000-000000000007', email: 'owner-b@saas.local', user_metadata: { full_name: 'Owner B' } },
};

const ROLES = [
  { id: '90000000-0000-4000-8000-000000000001', code: 'owner', name: 'Proprietário' },
  { id: '90000000-0000-4000-8000-000000000002', code: 'admin', name: 'Administrador' },
  { id: '90000000-0000-4000-8000-000000000003', code: 'manager', name: 'Gerente de Loja' },
  { id: '90000000-0000-4000-8000-000000000004', code: 'attendant', name: 'Atendente' },
  { id: '90000000-0000-4000-8000-000000000005', code: 'kitchen', name: 'Cozinha' },
  { id: '90000000-0000-4000-8000-000000000006', code: 'driver', name: 'Entregador' },
  { id: '90000000-0000-4000-8000-000000000007', code: 'super_admin', name: 'Super Admin' },
];

function createFakeTeamDatabase() {
  const tenants = [
    { id: TENANT_A, name: 'Empresa A', slug: 'empresa-a', status: 'active' },
    { id: TENANT_B, name: 'Empresa B', slug: 'empresa-b', status: 'active' },
  ];
  const stores = [
    { id: STORE_A1, tenant_id: TENANT_A, name: 'Loja A1', slug: 'loja-a1', status: 'active' },
    { id: STORE_A2, tenant_id: TENANT_A, name: 'Loja A2', slug: 'loja-a2', status: 'active' },
    { id: STORE_B1, tenant_id: TENANT_B, name: 'Loja B1', slug: 'loja-b1', status: 'active' },
  ];
  const profiles = Object.values(USERS).map((u) => ({
    id: u.id,
    email: u.email,
    full_name: String(u.user_metadata?.full_name || ''),
  }));
  const tenantMemberships: Array<{
    id: string;
    tenant_id: string;
    user_id: string;
    role_id: string;
    status: string;
    created_at: string;
  }> = [
      {
        id: '50000000-0000-4000-8000-000000000001',
        tenant_id: TENANT_A,
        user_id: USERS.ownerA.id,
        role_id: ROLES[0].id,
        status: 'active',
        created_at: '2026-11-01T10:00:00.000Z',
      },
      {
        id: '50000000-0000-4000-8000-000000000002',
        tenant_id: TENANT_A,
        user_id: USERS.adminA.id,
        role_id: ROLES[1].id,
        status: 'active',
        created_at: '2026-11-01T10:01:00.000Z',
      },
      {
        id: '50000000-0000-4000-8000-000000000003',
        tenant_id: TENANT_A,
        user_id: USERS.managerA.id,
        role_id: ROLES[2].id,
        status: 'active',
        created_at: '2026-11-01T10:02:00.000Z',
      },
      {
        id: '50000000-0000-4000-8000-000000000004',
        tenant_id: TENANT_A,
        user_id: USERS.kitchenA.id,
        role_id: ROLES[4].id,
        status: 'active',
        created_at: '2026-11-01T10:03:00.000Z',
      },
      {
        id: '50000000-0000-4000-8000-000000000005',
        tenant_id: TENANT_B,
        user_id: USERS.ownerB.id,
        role_id: ROLES[0].id,
        status: 'active',
        created_at: '2026-11-01T10:04:00.000Z',
      },
    ];
  const storeMemberships: Array<{ store_id: string; user_id: string; status: string }> = [
    { store_id: STORE_A1, user_id: USERS.managerA.id, status: 'active' },
    { store_id: STORE_A1, user_id: USERS.kitchenA.id, status: 'active' },
  ];
  const teamInvitations: Array<Record<string, any>> = [];
  const auditLogs: Array<Record<string, any>> = [];

  const hydrateRow = (table: string, row: Record<string, any>): Record<string, any> => {
    if (table === 'tenant_memberships') {
      return {
        ...row,
        tenants: tenants.find((t) => t.id === row.tenant_id) ?? null,
        roles: ROLES.find((r) => r.id === row.role_id) ?? null,
        profiles: profiles.find((p) => p.id === row.user_id) ?? null,
      };
    }
    if (table === 'team_invitations') {
      return {
        ...row,
        tenants: tenants.find((t) => t.id === row.tenant_id) ?? null,
        roles: ROLES.find((r) => r.id === row.role_id) ?? null,
      };
    }
    return { ...row };
  };

  const getTableRef = (table: string): Array<Record<string, any>> => {
    if (table === 'tenants') return tenants;
    if (table === 'stores') return stores;
    if (table === 'roles') return ROLES;
    if (table === 'profiles') return profiles;
    if (table === 'tenant_memberships') return tenantMemberships;
    if (table === 'store_memberships') return storeMemberships;
    if (table === 'team_invitations') return teamInvitations;
    if (table === 'audit_logs') return auditLogs;
    return [];
  };

  const client = {
    teamInvitations,
    storeMemberships,
    tenantMemberships,
    auditLogs,
    from(table: string) {
      const filters: Array<(row: Record<string, any>) => boolean> = [];
      let orderSpec: { column: string; ascending: boolean } | null = null;
      let pendingOp: { type: 'insert' | 'update' | 'delete'; payload?: any } | null = null;

      const execute = () => {
        const ref = getTableRef(table);
        if (pendingOp?.type === 'insert') {
          const item = {
            id: pendingOp.payload.id || crypto.randomUUID(),
            created_at: new Date().toISOString(),
            ...pendingOp.payload,
          };
          if (table === 'team_invitations') {
            const duplicate = ref.some(
              (r) => r.tenant_id === item.tenant_id && r.email === item.email && r.status === 'pending',
            );
            if (duplicate) {
              return { data: null, error: { code: '23505', message: 'duplicate_pending_invite' } };
            }
          }
          ref.push(item);
          return { data: [hydrateRow(table, item)], error: null };
        }

        if (pendingOp?.type === 'update') {
          const updated: Array<Record<string, any>> = [];
          for (const row of ref) {
            if (filters.every((fn) => fn(row))) {
              Object.assign(row, pendingOp.payload);
              updated.push(hydrateRow(table, row));
            }
          }
          return { data: updated, error: null };
        }

        if (pendingOp?.type === 'delete') {
          const kept: Array<Record<string, any>> = [];
          const removed: Array<Record<string, any>> = [];
          for (const row of ref) {
            if (filters.every((fn) => fn(row))) {
              removed.push(row);
            } else {
              kept.push(row);
            }
          }
          ref.splice(0, ref.length, ...kept);
          return { data: removed, error: null };
        }

        let rows = ref.map((r) => hydrateRow(table, r)).filter((r) => filters.every((fn) => fn(r)));
        if (orderSpec) {
          const { column, ascending } = orderSpec;
          rows = [...rows].sort((a, b) =>
            ascending
              ? String(a[column] ?? '').localeCompare(String(b[column] ?? ''))
              : String(b[column] ?? '').localeCompare(String(a[column] ?? '')),
          );
        }
        return { data: rows, error: null };
      };

      const builder: any = {
        select() {
          return builder;
        },
        insert(payload: Record<string, any>) {
          pendingOp = { type: 'insert', payload };
          return builder;
        },
        update(payload: Record<string, any>) {
          pendingOp = { type: 'update', payload };
          return builder;
        },
        delete() {
          pendingOp = { type: 'delete' };
          return builder;
        },
        eq(column: string, value: unknown) {
          filters.push((row) => row[column] === value);
          return builder;
        },
        in(column: string, values: unknown[]) {
          filters.push((row) => values.includes(row[column]));
          return builder;
        },
        order(column: string, opts?: { ascending?: boolean }) {
          orderSpec = { column, ascending: opts?.ascending !== false };
          return builder;
        },
        single() {
          const res = execute();
          if (res.error) return Promise.resolve({ data: null, error: res.error });
          const rows = res.data || [];
          if (rows.length === 0) return Promise.resolve({ data: null, error: { message: 'Not found' } });
          return Promise.resolve({ data: rows[0], error: null });
        },
        maybeSingle() {
          const res = execute();
          if (res.error) return Promise.resolve({ data: null, error: res.error });
          const rows = res.data || [];
          return Promise.resolve({ data: rows[0] ?? null, error: null });
        },
        then(onFulfilled: any, onRejected: any) {
          return Promise.resolve(execute()).then(onFulfilled, onRejected);
        },
      };
      return builder;
    },

    async rpc(fnName: string, args: Record<string, any>) {
      if (fnName === 'accept_team_invitation') {
        const inv = teamInvitations.find((i) => i.token_hash === args.p_token_hash);
        if (!inv) return { data: { accepted: false, reason: 'not_found' }, error: null };
        if (inv.status === 'accepted') return { data: { accepted: false, reason: 'already_used' }, error: null };
        if (inv.status === 'revoked') return { data: { accepted: false, reason: 'revoked' }, error: null };
        if (inv.status === 'expired' || new Date(inv.expires_at).getTime() <= Date.now()) {
          inv.status = 'expired';
          return { data: { accepted: false, reason: 'expired' }, error: null };
        }
        if (String(inv.email).toLowerCase() !== String(args.p_user_email || '').trim().toLowerCase()) {
          return { data: { accepted: false, reason: 'email_mismatch' }, error: null };
        }
        const role = ROLES.find((r) => r.id === inv.role_id)!;
        const validStores = (inv.store_ids as string[]).filter((id) =>
          stores.some((s) => s.id === id && s.tenant_id === inv.tenant_id && s.status === 'active'),
        );
        if (!['owner', 'admin'].includes(role.code) && validStores.length === 0) {
          return { data: { accepted: false, reason: 'stores_required' }, error: null };
        }

        const existingMem = tenantMemberships.find(
          (m) => m.tenant_id === inv.tenant_id && m.user_id === args.p_user_id,
        );
        if (existingMem) {
          existingMem.role_id = role.id;
          existingMem.status = 'active';
        } else {
          tenantMemberships.push({
            id: crypto.randomUUID(),
            tenant_id: inv.tenant_id,
            user_id: args.p_user_id,
            role_id: role.id,
            status: 'active',
            created_at: new Date().toISOString(),
          });
        }

        for (const s of stores.filter((st) => st.tenant_id === inv.tenant_id)) {
          const existingSm = storeMemberships.find((sm) => sm.store_id === s.id && sm.user_id === args.p_user_id);
          if (validStores.includes(s.id)) {
            if (existingSm) existingSm.status = 'active';
            else storeMemberships.push({ store_id: s.id, user_id: args.p_user_id, status: 'active' });
          } else if (existingSm) {
            existingSm.status = 'revoked';
          }
        }

        inv.status = 'accepted';
        inv.accepted_at = new Date().toISOString();
        inv.accepted_by = args.p_user_id;

        return {
          data: {
            accepted: true,
            invitationId: inv.id,
            tenantId: inv.tenant_id,
            roleCode: role.code,
            storeIds: validStores,
          },
          error: null,
        };
      }

      if (fnName === 'update_team_member_access') {
        const mem = tenantMemberships.find(
          (m) => m.tenant_id === args.p_tenant_id && m.user_id === args.p_target_user_id,
        );
        if (!mem) return { data: { updated: false, reason: 'not_found' }, error: null };

        const currentRole = ROLES.find((r) => r.id === mem.role_id)!;
        const newRole = ROLES.find((r) => r.code === args.p_new_role_code);
        if (!newRole) return { data: { updated: false, reason: 'invalid_role' }, error: null };

        if (args.p_actor_role_code !== 'owner' && (currentRole.code === 'owner' || newRole.code === 'owner')) {
          return { data: { updated: false, reason: 'forbidden_owner' }, error: null };
        }

        const activeOwners = tenantMemberships.filter(
          (m) => m.tenant_id === args.p_tenant_id && m.status === 'active' && m.role_id === ROLES[0].id,
        ).length;
        if (
          currentRole.code === 'owner' &&
          mem.status === 'active' &&
          (newRole.code !== 'owner' || args.p_new_status !== 'active') &&
          activeOwners <= 1
        ) {
          return { data: { updated: false, reason: 'last_owner' }, error: null };
        }

        const uniqueStores: string[] = Array.from(new Set(args.p_store_ids || []));
        const tenantStores = stores.filter((s) => s.tenant_id === args.p_tenant_id && s.status === 'active');
        if (uniqueStores.some((id) => !tenantStores.some((s) => s.id === id))) {
          return { data: { updated: false, reason: 'invalid_store' }, error: null };
        }
        if (args.p_new_status === 'active' && !['owner', 'admin'].includes(newRole.code) && uniqueStores.length === 0) {
          return { data: { updated: false, reason: 'stores_required' }, error: null };
        }

        const prevRoleCode = currentRole.code;
        const prevStatus = mem.status;
        mem.role_id = newRole.id;
        mem.status = args.p_new_status;

        const appliedStores = args.p_new_status === 'active' ? uniqueStores : [];
        for (const st of stores.filter((s) => s.tenant_id === args.p_tenant_id)) {
          const sm = storeMemberships.find((row) => row.store_id === st.id && row.user_id === args.p_target_user_id);
          if (appliedStores.includes(st.id)) {
            if (sm) sm.status = 'active';
            else storeMemberships.push({ store_id: st.id, user_id: args.p_target_user_id, status: 'active' });
          } else if (sm) {
            sm.status = 'revoked';
          }
        }

        return {
          data: {
            updated: true,
            membershipId: mem.id,
            userId: args.p_target_user_id,
            previousRoleCode: prevRoleCode,
            previousStatus: prevStatus,
            roleCode: newRole.code,
            status: mem.status,
            storeIds: appliedStores,
          },
          error: null,
        };
      }

      return { data: null, error: { message: `unknown_rpc:${fnName}` } };
    },
  };

  return { client };
}

async function setupTeamHttpApp() {
  const db = createFakeTeamDatabase();
  const sentEmails: Array<{ to: string; acceptUrl: string }> = [];
  const fakeMailer: TeamMailerPort = {
    buildAcceptUrl: (rawToken: string) => `http://127.0.0.1:3000/invite?token=${encodeURIComponent(rawToken)}`,
    async sendInvitationEmail(payload) {
      sentEmails.push({ to: payload.to, acceptUrl: payload.acceptUrl });
    },
  };
  const mockSupabase = {
    getAdminClient: () => db.client,
    validateUserToken: async (token: string) => USERS[token] ?? null,
  };

  const moduleRef = await Test.createTestingModule({
    controllers: [TeamController],
    providers: [
      TeamService,
      { provide: TeamMailerService, useValue: fakeMailer },
      AuthGuard,
      TenantGuard,
      PermissionsGuard,
      { provide: SupabaseService, useValue: mockSupabase },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();

  const call = (
    path: string,
    options: RequestInit = {},
    {
      token = 'ownerA',
      tenantId = TENANT_A,
    }: { token?: string; tenantId?: string } = {},
  ) =>
    fetch(`${baseUrl}/team${path}`, {
      ...options,
      headers: {
        'content-type': 'application/json',
        ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    });

  return { app, db, sentEmails, call };
}

test('Team HTTP: enforces RBAC, multi-tenant bounds, store validation, invite lifecycle and last-owner guard', async () => {
  const { app, db, sentEmails, call } = await setupTeamHttpApp();
  try {
    // 1. Unauthenticated / non-privileged / cross-tenant callers are blocked
    assert.equal((await call('', {}, { token: '' })).status, 401);
    assert.equal((await call('', {}, { token: 'managerA' })).status, 403);
    assert.equal((await call('', {}, { token: 'kitchenA' })).status, 403);
    assert.equal((await call('', {}, { token: 'ownerB', tenantId: TENANT_A })).status, 403);

    // 2. Owner A sees members & invitations; privilege escalation & cross-tenant stores blocked
    const listRes = await call('', {}, { token: 'ownerA' });
    assert.equal(listRes.status, 200);
    const listJson: any = await listRes.json();
    assert.equal(listJson.members.length, 4);
    assert.equal(listJson.stores.length, 2);

    const superAdminInvite = await call(
      '/invitations',
      {
        method: 'POST',
        body: JSON.stringify({ email: 'escalate@saas.local', roleCode: 'super_admin', storeIds: [STORE_A1] }),
      },
      { token: 'ownerA' },
    );
    assert.equal(superAdminInvite.status, 400);

    const adminInvitesOwner = await call(
      '/invitations',
      {
        method: 'POST',
        body: JSON.stringify({ email: 'newowner@saas.local', roleCode: 'owner', storeIds: [] }),
      },
      { token: 'adminA' },
    );
    assert.equal(adminInvitesOwner.status, 403);

    const foreignStoreInvite = await call(
      '/invitations',
      {
        method: 'POST',
        body: JSON.stringify({ email: 'cross@saas.local', roleCode: 'attendant', storeIds: [STORE_B1] }),
      },
      { token: 'ownerA' },
    );
    assert.equal(foreignStoreInvite.status, 400);

    // 3. Valid invitation stores hashed token only, sends mail URL, blocks unauthenticated accept
    const createRes = await call(
      '/invitations',
      {
        method: 'POST',
        body: JSON.stringify({
          email: 'Invitee1@saas.local',
          roleCode: 'attendant',
          storeIds: [STORE_A1],
        }),
      },
      { token: 'ownerA' },
    );
    assert.equal(createRes.status, 201);
    const createdJson: any = await createRes.json();
    assert.equal(createdJson.invitation.email, 'invitee1@saas.local');
    assert.equal(createdJson.invitation.token, undefined);
    assert.equal(createdJson.invitation.tokenHash, undefined);
    assert.equal(sentEmails.length, 1);

    const rawToken = new URL(sentEmails[0].acceptUrl).searchParams.get('token')!;
    assert.ok(rawToken.length >= 20);
    assert.notEqual(db.client.teamInvitations[0].token_hash, rawToken);

    // Public preview hides email PII
    const previewRes = await call(`/invitations/preview?token=${encodeURIComponent(rawToken)}`, {}, { token: '', tenantId: '' });
    assert.equal(previewRes.status, 200);
    const previewJson: any = await previewRes.json();
    assert.equal(previewJson.valid, true);
    assert.equal(previewJson.tenantName, 'Empresa A');
    assert.equal(previewJson.email, undefined);

    // Email mismatch cannot accept; single-use enforced
    const mismatchRes = await call(
      '/invitations/accept',
      { method: 'POST', body: JSON.stringify({ token: rawToken }) },
      { token: 'invitee2', tenantId: '' },
    );
    assert.equal(mismatchRes.status, 403);

    const acceptRes = await call(
      '/invitations/accept',
      { method: 'POST', body: JSON.stringify({ token: rawToken }) },
      { token: 'invitee1', tenantId: '' },
    );
    assert.equal(acceptRes.status, 201);
    const acceptJson: any = await acceptRes.json();
    assert.equal(acceptJson.tenantId, TENANT_A);
    assert.equal(acceptJson.roleCode, 'attendant');
    assert.deepEqual(acceptJson.storeIds, [STORE_A1]);

    // Replay of same token -> 409
    const replayRes = await call(
      '/invitations/accept',
      { method: 'POST', body: JSON.stringify({ token: rawToken }) },
      { token: 'invitee1', tenantId: '' },
    );
    assert.equal(replayRes.status, 409);

    // 4. Update member role & store links, then revoke and verify live access loss
    const updateRes = await call(
      `/members/${USERS.invitee1.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ roleCode: 'manager', storeIds: [STORE_A1, STORE_A2], status: 'active' }),
      },
      { token: 'ownerA' },
    );
    assert.equal(updateRes.status, 200);
    const updateJson: any = await updateRes.json();
    assert.deepEqual(updateJson.storeIds.sort(), [STORE_A1, STORE_A2].sort());

    const revokeRes = await call(
      `/members/${USERS.adminA.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ roleCode: 'admin', storeIds: [], status: 'revoked' }),
      },
      { token: 'ownerA' },
    );
    assert.equal(revokeRes.status, 200);

    // Revoked admin loses immediate TenantGuard access even with same token
    assert.equal((await call('', {}, { token: 'adminA' })).status, 403);

    // 5. Last active owner cannot be demoted or revoked
    const demoteLastOwner = await call(
      `/members/${USERS.ownerA.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ roleCode: 'admin', storeIds: [], status: 'active' }),
      },
      { token: 'ownerA' },
    );
    assert.equal(demoteLastOwner.status, 400);

    const revokeLastOwner = await call(
      `/members/${USERS.ownerA.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ roleCode: 'owner', storeIds: [], status: 'revoked' }),
      },
      { token: 'ownerA' },
    );
    assert.equal(revokeLastOwner.status, 400);

    // 6. Expired or revoked invite cannot be accepted
    const secondCreate = await call(
      '/invitations',
      {
        method: 'POST',
        body: JSON.stringify({ email: 'invitee2@saas.local', roleCode: 'kitchen', storeIds: [STORE_A2] }),
      },
      { token: 'ownerA' },
    );
    assert.equal(secondCreate.status, 201);
    const secondId = ((await secondCreate.json()) as any).invitation.id;
    const secondToken = new URL(sentEmails[1].acceptUrl).searchParams.get('token')!;

    const revokeInviteRes = await call(`/invitations/${secondId}`, { method: 'DELETE' }, { token: 'ownerA' });
    assert.equal(revokeInviteRes.status, 200);

    const acceptRevoked = await call(
      '/invitations/accept',
      { method: 'POST', body: JSON.stringify({ token: secondToken }) },
      { token: 'invitee2', tenantId: '' },
    );
    assert.equal(acceptRevoked.status, 409);
  } finally {
    await app.close();
  }
});

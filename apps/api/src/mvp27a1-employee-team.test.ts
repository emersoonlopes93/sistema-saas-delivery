import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { EmployeesService } from './modules/employees/employees.service.js';
import { TeamService } from './modules/team/team.service.js';

const TENANT_A = '10000000-0000-4000-8000-000000000001';
const STORE_A1 = '20000000-0000-4000-8000-000000000001';
const ACTOR_OWNER = '30000000-0000-4000-8000-000000000001';
const ACTOR_ADMIN = '30000000-0000-4000-8000-000000000002';
const USER_1 = '30000000-0000-4000-8000-000000000003';
const EMP_1 = '40000000-0000-4000-8000-000000000001';
const INV_1 = '50000000-0000-4000-8000-000000000001';

function createChainMock(handlers: Record<string, (state: any) => any>) {
  return {
    from(table: string) {
      const state: any = { table, filters: [] };
      const chain: any = {
        select: () => chain,
        insert: (p: any) => { state.op = 'insert'; state.payload = p; return chain; },
        update: (p: any) => { state.op = 'update'; state.payload = p; return chain; },
        delete: () => { state.op = 'delete'; return chain; },
        eq: (c: string, v: any) => { state.filters.push(['eq', c, v]); return chain; },
        neq: (c: string, v: any) => { state.filters.push(['neq', c, v]); return chain; },
        in: (c: string, v: any) => { state.filters.push(['in', c, v]); return chain; },
        order: () => chain,
        single: async () => handlers[table]?.({ ...state, mode: 'single' }) ?? { data: null, error: null },
        maybeSingle: async () => handlers[table]?.({ ...state, mode: 'maybeSingle' }) ?? { data: null, error: null },
        then: (res: any, rej: any) =>
          Promise.resolve(handlers[table]?.({ ...state, mode: 'list' }) ?? { data: [], error: null }).then(res, rej),
      };
      return chain;
    },
    rpc: async (name: string, args: any) => handlers[`rpc:${name}`]?.(args) ?? { data: null, error: null },
  };
}

test('MVP-27A.1: createEmployee blocks non-managers from granting access or linking user', async () => {
  const db = createChainMock({});
  const svc = new EmployeesService({ getAdminClient: () => db } as any);

  await assert.rejects(
    () =>
      svc.createEmployee(
        TENANT_A,
        STORE_A1,
        ACTOR_ADMIN,
        {
          fullName: 'Maria Souza',
          roleTitle: 'Atendente',
          employmentType: 'daily',
          hiredAt: '2026-12-28',
          storeIds: [STORE_A1],
          access: {
            mode: 'invite',
            email: 'maria@exemplo.com',
            roleCode: 'attendant',
            storeIds: [STORE_A1],
          },
        },
        false,
        'manager',
      ),
    ForbiddenException,
  );
});

test('MVP-27A.1: createEmployee handles partial failure cleanly when invite SMTP fails after employee creation', async () => {
  const db = createChainMock({
    tenant_memberships: () => ({ data: [], error: null }),
    team_invitations: () => ({ data: [], error: null }),
    stores: () => ({ data: [{ id: STORE_A1, name: 'Loja Matriz' }], error: null }),
    'rpc:create_employee_atomic': () => ({
      data: {
        employee: {
          id: EMP_1,
          full_name: 'Ana Costa',
          role_title: 'Cozinheira',
          employment_type: 'monthly',
          status: 'active',
          phone: null,
          email: 'ana@exemplo.com',
          cpf_last4: null,
          hired_at: '2026-12-28',
          terminated_at: null,
          linked_user_id: null,
          notes: null,
          created_at: '2026-12-28T10:00:00Z',
          updated_at: '2026-12-28T10:00:00Z',
        },
        store_ids: [STORE_A1],
        primary_store_id: STORE_A1,
        initial_rule: null,
      },
      error: null,
    }),
  });

  const failingTeam = {
    createInvitation: async () => {
      throw new Error('Falha temporária no servidor de e-mail SMTP.');
    },
  };
  const ent = { assertWithinLimit: async () => undefined };

  const svc = new EmployeesService(
    { getAdminClient: () => db } as any,
    failingTeam as any,
    ent as any,
  );

  const created = await svc.createEmployee(
    TENANT_A,
    STORE_A1,
    ACTOR_OWNER,
    {
      fullName: 'Ana Costa',
      roleTitle: 'Cozinheira',
      employmentType: 'monthly',
      email: 'ana@exemplo.com',
      hiredAt: '2026-12-28',
      storeIds: [STORE_A1],
      access: {
        mode: 'invite',
        email: 'ana@exemplo.com',
        roleCode: 'kitchen',
        storeIds: [STORE_A1],
      },
    },
    true,
    'owner',
  );

  assert.equal(created.id, EMP_1);
  assert.equal(created.accessResult.status, 'invite_failed');
  assert.match(created.accessResult.message ?? '', /SMTP/);
});

test('MVP-27A.1: createEmployee blocks duplicate active email before creating employee record', async () => {
  let createRpcCalled = false;
  const db = createChainMock({
    tenant_memberships: () => ({
      data: [{ id: 'm1', status: 'active', profiles: { email: 'duplicado@exemplo.com' } }],
      error: null,
    }),
    team_invitations: () => ({ data: [], error: null }),
    'rpc:create_employee_atomic': () => {
      createRpcCalled = true;
      return { data: null, error: null };
    },
  });

  const svc = new EmployeesService({ getAdminClient: () => db } as any);

  await assert.rejects(
    () =>
      svc.createEmployee(
        TENANT_A,
        STORE_A1,
        ACTOR_OWNER,
        {
          fullName: 'Duplicado',
          roleTitle: 'Atendente',
          employmentType: 'monthly',
          hiredAt: '2026-12-28',
          storeIds: [STORE_A1],
          access: {
            mode: 'invite',
            email: 'duplicado@exemplo.com',
            roleCode: 'attendant',
            storeIds: [STORE_A1],
          },
        },
        true,
        'owner',
      ),
    ConflictException,
  );
  assert.equal(createRpcCalled, false);
});

test('MVP-27A.1: offboardEmployee aborts before deactivating when owner revocation is rejected', async () => {
  let offboardRpcCalled = false;
  const db = createChainMock({
    employees: () => ({
      data: {
        id: EMP_1,
        full_name: 'Proprietário Único',
        role_title: 'Dono',
        employment_type: 'monthly',
        status: 'active',
        phone: null,
        email: 'owner@exemplo.com',
        cpf_last4: null,
        hired_at: '2026-01-01',
        terminated_at: null,
        linked_user_id: ACTOR_OWNER,
        linked_invitation_id: null,
        notes: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
      error: null,
    }),
    employee_stores: () => ({ data: { store_id: STORE_A1 }, error: null }),
    stores: () => ({ data: [{ id: STORE_A1, name: 'Matriz' }], error: null }),
    tenant_memberships: () => ({
      data: [{
        user_id: ACTOR_OWNER,
        status: 'active',
        profiles: { full_name: 'Dono', email: 'owner@exemplo.com' },
        roles: { code: 'owner', name: 'Proprietário' },
      }],
      error: null,
    }),
    store_memberships: () => ({ data: [], error: null }),
    'rpc:offboard_employee_atomic': () => {
      offboardRpcCalled = true;
      return { data: { ok: true }, error: null };
    },
  });

  const teamMock = {
    updateMember: async () => {
      throw new Error('Não é possível rebaixar ou revogar o último proprietário ativo da empresa.');
    },
  };

  const svc = new EmployeesService({ getAdminClient: () => db } as any, teamMock as any);
  await assert.rejects(
    () =>
      svc.offboardEmployee(TENANT_A, STORE_A1, EMP_1, ACTOR_OWNER, 'owner', {
        terminatedAt: '2026-12-28',
        revokeAccess: true,
      }),
    /último proprietário/,
  );
  assert.equal(offboardRpcCalled, false);
});

test('MVP-27A.1: TeamService preserves current behavior when employees module is disabled', async () => {
  let queriedEmployees = false;
  const db = createChainMock({
    tenant_memberships: () => ({
      data: [{
        id: 'tm1',
        user_id: USER_1,
        status: 'active',
        created_at: '2026-11-01T00:00:00Z',
        profiles: { id: USER_1, full_name: 'João', email: 'joao@exemplo.com' },
        roles: { id: 'r1', code: 'attendant', name: 'Atendente' },
      }],
      error: null,
    }),
    stores: () => ({ data: [{ id: STORE_A1, name: 'Matriz', slug: 'matriz', status: 'active' }], error: null }),
    roles: () => ({ data: [{ id: 'r1', code: 'attendant', name: 'Atendente' }], error: null }),
    team_invitations: () => ({ data: [], error: null }),
    store_memberships: () => ({ data: [{ store_id: STORE_A1, user_id: USER_1, status: 'active' }], error: null }),
    employees: () => {
      queriedEmployees = true;
      return { data: [], error: null };
    },
  });

  const entitlements = {
    getEntitlements: async () => ({ activeModules: ['core_saas'] }),
  };

  const svc = new TeamService({ getAdminClient: () => db } as any, undefined, entitlements as any);
  const res = await svc.listTeam(TENANT_A);

  assert.equal(res.employeesModuleEnabled, false);
  assert.equal(queriedEmployees, false);
  assert.equal(res.members[0].linkedEmployee, undefined);

  await assert.rejects(
    () => svc.linkMemberToEmployee(TENANT_A, ACTOR_OWNER, USER_1, { employeeId: EMP_1 }),
    ForbiddenException,
  );
});

test('MVP-27A.1: TeamService suggests email match without auto-linking when employees module is enabled', async () => {
  const db = createChainMock({
    tenant_memberships: () => ({
      data: [{
        id: 'tm1',
        user_id: USER_1,
        status: 'active',
        created_at: '2026-11-01T00:00:00Z',
        profiles: { id: USER_1, full_name: 'Carlos', email: 'carlos@exemplo.com' },
        roles: { id: 'r1', code: 'attendant', name: 'Atendente' },
      }],
      error: null,
    }),
    stores: () => ({ data: [{ id: STORE_A1, name: 'Matriz', slug: 'matriz', status: 'active' }], error: null }),
    roles: () => ({ data: [{ id: 'r1', code: 'attendant', name: 'Atendente' }], error: null }),
    team_invitations: () => ({
      data: [{
        id: INV_1,
        email: 'carlos@exemplo.com',
        store_ids: [STORE_A1],
        status: 'pending',
        expires_at: '2099-01-01T00:00:00Z',
        accepted_at: null,
        revoked_at: null,
        created_at: '2026-12-01T00:00:00Z',
        roles: { code: 'attendant', name: 'Atendente' },
      }],
      error: null,
    }),
    store_memberships: () => ({ data: [{ store_id: STORE_A1, user_id: USER_1, status: 'active' }], error: null }),
    employees: () => ({
      data: [{
        id: EMP_1,
        full_name: 'Carlos Administrativo',
        role_title: 'Atendente',
        status: 'active',
        email: 'carlos@exemplo.com',
        linked_user_id: null,
        linked_invitation_id: null,
      }],
      error: null,
    }),
    employee_stores: () => ({
      data: [{ employee_id: EMP_1, store_id: STORE_A1, is_primary: true, active: true }],
      error: null,
    }),
  });

  const entitlements = {
    getEntitlements: async () => ({ activeModules: ['core_saas', 'employees'] }),
  };

  const svc = new TeamService({ getAdminClient: () => db } as any, undefined, entitlements as any);
  const res = await svc.listTeam(TENANT_A);

  assert.equal(res.employeesModuleEnabled, true);
  assert.equal(res.members[0].linkedEmployee, null);
  assert.equal(res.members[0].suggestedEmployees?.length, 1);
  assert.equal(res.members[0].suggestedEmployees?.[0].id, EMP_1);
  assert.equal(res.invitations[0].linkedEmployee, null);
  assert.equal(res.invitations[0].suggestedEmployees?.length, 1);
  assert.equal((res as any).unlinkedEmployees?.length, 1);
});

test('MVP-27A.1: TeamService.createEmployeeFromMember blocks admin without EMPLOYEES_MANAGE', async () => {
  const db = createChainMock({});
  const entitlements = { getEntitlements: async () => ({ activeModules: ['core_saas', 'employees'] }) };
  const svc = new TeamService({ getAdminClient: () => db } as any, undefined, entitlements as any);

  await assert.rejects(
    () =>
      svc.createEmployeeFromMember(TENANT_A, ACTOR_ADMIN, 'admin', USER_1, {
        roleTitle: 'Atendente',
        employmentType: 'monthly',
        hiredAt: '2026-12-28',
      }),
    ForbiddenException,
  );
});

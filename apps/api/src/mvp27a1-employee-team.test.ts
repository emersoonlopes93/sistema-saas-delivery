import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictException, ForbiddenException, InternalServerErrorException } from '@nestjs/common';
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

test('MVP-27A.1: offboardEmployee delegates atomically to offboard_employee_atomic without pre-revoking', async () => {
  let teamUpdateCalled = false;
  let offboardArgs: any = null;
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
    'rpc:offboard_employee_atomic': (args) => {
      offboardArgs = args;
      return { data: null, error: { message: 'last_owner' } };
    },
  });

  const teamMock = {
    updateMember: async () => {
      teamUpdateCalled = true;
      return { updated: true };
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
  assert.equal(teamUpdateCalled, false);
  assert.equal(offboardArgs.p_revoke_access, true);
  assert.equal(offboardArgs.p_actor_role_code, 'owner');
});

test('MVP-27A.1 P0: TeamService.createInvitation runs beforeSend BEFORE SMTP and rolls back on failure', async () => {
  const events: string[] = [];
  let deletedPending = false;
  const db = createChainMock({
    stores: () => ({ data: [{ id: STORE_A1 }], error: null }),
    roles: () => ({ data: { id: 'r1', code: 'attendant', name: 'Atendente' }, error: null }),
    tenant_memberships: () => ({ data: [], error: null }),
    team_invitations: (state) => {
      if (state.op === 'insert') {
        events.push('insert_invite');
        return {
          data: {
            id: INV_1,
            email: 'novo@exemplo.com',
            store_ids: [STORE_A1],
            status: 'pending',
            expires_at: '2099-01-01T00:00:00Z',
            created_at: '2026-12-28T00:00:00Z',
          },
          error: null,
        };
      }
      if (state.op === 'delete') {
        events.push('delete_invite');
        assert.ok(state.filters.some(([op, c, v]: any) => op === 'eq' && c === 'status' && v === 'pending'));
        deletedPending = true;
        return { data: [{ id: INV_1 }], error: null };
      }
      return { data: [], error: null };
    },
    tenants: () => ({ data: { name: 'Restaurante' }, error: null }),
    audit_logs: () => ({ data: null, error: null }),
  });

  const mailer = {
    buildAcceptUrl: (t: string) => `https://app.local/invite?token=${t}`,
    sendInvitationEmail: async () => {
      events.push('send_smtp');
    },
  };

  const teamSvc = new TeamService({ getAdminClient: () => db } as any, mailer);

  // Caso 1: beforeSend falha -> SMTP nunca é chamado e convite é deletado
  await assert.rejects(
    () =>
      teamSvc.createInvitation(
        TENANT_A,
        ACTOR_OWNER,
        'owner',
        { email: 'novo@exemplo.com', roleCode: 'attendant', storeIds: [STORE_A1] },
        {
          beforeSend: async () => {
            events.push('before_send_fail');
            throw new ConflictException('Falha de vínculo');
          },
        },
      ),
    ConflictException,
  );
  assert.deepEqual(events, ['insert_invite', 'before_send_fail', 'delete_invite']);
  assert.equal(deletedPending, true);

  // Caso 2: beforeSend passa -> SMTP é chamado SOMENTE depois de beforeSend
  events.length = 0;
  await teamSvc.createInvitation(
    TENANT_A,
    ACTOR_OWNER,
    'owner',
    { email: 'novo@exemplo.com', roleCode: 'attendant', storeIds: [STORE_A1] },
    {
      beforeSend: async () => {
        events.push('before_send_ok');
      },
    },
  );
  assert.deepEqual(events, ['insert_invite', 'before_send_ok', 'send_smtp']);
});

test('MVP-27A.1 P0: TeamService.revokeInvitation refuses to overwrite a concurrently accepted invitation', async () => {
  const db = createChainMock({
    team_invitations: (state) => {
      if (state.op === 'update') {
        // Simula corrida: UPDATE ... WHERE status='pending' não afeta linhas pois foi aceito
        return { data: [], error: null };
      }
      if (state.mode === 'maybeSingle') {
        const hasIdFilter = state.filters.some(([op, c]: any) => op === 'eq' && c === 'id');
        if (!hasIdFilter) return { data: null, error: null };
        // Primeira leitura vê 'pending'; segunda leitura (pós-update 0 linhas) vê 'accepted'
        if ((globalThis as any).__invCheckCount === 0) {
          (globalThis as any).__invCheckCount = 1;
          return {
            data: { id: INV_1, status: 'pending', expires_at: '2099-01-01T00:00:00Z', roles: { code: 'attendant' } },
            error: null,
          };
        }
        return { data: { status: 'accepted' }, error: null };
      }
      return { data: [], error: null };
    },
  });
  (globalThis as any).__invCheckCount = 0;
  const teamSvc = new TeamService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => teamSvc.revokeInvitation(TENANT_A, ACTOR_OWNER, 'owner', INV_1),
    /acabou de ser aceito/,
  );
  delete (globalThis as any).__invCheckCount;
});

test('MVP-27A.1 P0: fail-closed when access lookup fails and reflects conflict on accepted invitation', async () => {
  // Fail-closed quando tenant_memberships falha
  const failDb = createChainMock({
    employees: () => ({
      data: {
        id: EMP_1,
        full_name: 'Maria',
        role_title: 'Caixa',
        employment_type: 'monthly',
        status: 'active',
        phone: null,
        email: 'maria@exemplo.com',
        cpf_last4: null,
        hired_at: '2026-12-01',
        terminated_at: null,
        linked_user_id: USER_1,
        linked_invitation_id: null,
        notes: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      error: null,
    }),
    employee_stores: () => ({ data: [{ store_id: STORE_A1, is_primary: true, stores: { name: 'Matriz' } }], error: null }),
    stores: () => ({ data: [{ id: STORE_A1, name: 'Matriz' }], error: null }),
    tenant_memberships: () => ({ data: null, error: { message: 'db timeout' } }),
    store_memberships: () => ({ data: [], error: null }),
  });
  const failSvc = new EmployeesService({ getAdminClient: () => failDb } as any);
  await assert.rejects(
    () => failSvc.getEmployeeDetail(TENANT_A, STORE_A1, EMP_1, false),
    InternalServerErrorException,
  );

  // Conflito no aceite: convite accepted com accepted_by ativo -> nunca exibe 'none'
  const conflictDb = createChainMock({
    employees: () => ({
      data: {
        id: EMP_1,
        full_name: 'Conflito',
        role_title: 'Caixa',
        employment_type: 'monthly',
        status: 'active',
        phone: null,
        email: 'conflito@exemplo.com',
        cpf_last4: null,
        hired_at: '2026-12-01',
        terminated_at: null,
        linked_user_id: null,
        linked_invitation_id: INV_1,
        notes: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      error: null,
    }),
    employee_stores: () => ({ data: [{ store_id: STORE_A1, is_primary: true, stores: { name: 'Matriz' } }], error: null }),
    stores: () => ({ data: [{ id: STORE_A1, name: 'Matriz' }], error: null }),
    team_invitations: () => ({
      data: [{
        id: INV_1,
        email: 'conflito@exemplo.com',
        store_ids: [STORE_A1],
        status: 'accepted',
        expires_at: '2099-01-01T00:00:00Z',
        accepted_by: USER_1,
        roles: { code: 'cashier', name: 'Operador de Caixa' },
      }],
      error: null,
    }),
    tenant_memberships: () => ({
      data: [{
        user_id: USER_1,
        status: 'active',
        profiles: { full_name: 'Usuário Aceito', email: 'conflito@exemplo.com' },
        roles: { code: 'cashier', name: 'Operador de Caixa' },
      }],
      error: null,
    }),
    store_memberships: () => ({ data: [{ user_id: USER_1, store_id: STORE_A1, status: 'active' }], error: null }),
  });
  const conflictSvc = new EmployeesService({ getAdminClient: () => conflictDb } as any);
  const detail = await conflictSvc.getEmployeeDetail(TENANT_A, STORE_A1, EMP_1, false);
  assert.equal(detail.employee.access?.status, 'active');
  assert.equal(detail.employee.access?.hasLinkConflict, true);
});

test('MVP-27A.1 P1: inviteEmployeeAccess refuses silent replacement of a valid pending invitation', async () => {
  const db = createChainMock({
    employees: () => ({
      data: {
        id: EMP_1,
        full_name: 'Joana',
        role_title: 'Atendente',
        employment_type: 'monthly',
        status: 'active',
        linked_user_id: null,
        linked_invitation_id: INV_1,
      },
      error: null,
    }),
    employee_stores: () => ({ data: { store_id: STORE_A1 }, error: null }),
    team_invitations: () => ({
      data: { id: INV_1, status: 'pending', expires_at: '2099-01-01T00:00:00Z' },
      error: null,
    }),
  });
  const svc = new EmployeesService({ getAdminClient: () => db } as any, {} as any);
  await assert.rejects(
    () =>
      svc.inviteEmployeeAccess(TENANT_A, STORE_A1, EMP_1, ACTOR_OWNER, 'owner', {
        email: 'outra@exemplo.com',
        roleCode: 'attendant',
        storeIds: [STORE_A1],
      }),
    ConflictException,
  );
});

test('MVP-27A.1 P1: listEmployees uses list_employee_ids_filtered RPC when accessStatus filter is active', async () => {
  let rpcArgs: any = null;
  const db = createChainMock({
    'rpc:list_employee_ids_filtered': (args) => {
      rpcArgs = args;
      return { data: { total: 5, ids: [EMP_1] }, error: null };
    },
    employees: () => ({
      data: [{
        id: EMP_1,
        full_name: 'Paginado 1',
        role_title: 'Caixa',
        employment_type: 'monthly',
        status: 'active',
        phone: null,
        email: null,
        cpf_last4: null,
        hired_at: '2026-12-01',
        terminated_at: null,
        linked_user_id: null,
        linked_invitation_id: null,
        notes: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      }],
      error: null,
    }),
    employee_stores: () => ({ data: [], error: null }),
    tenant_memberships: () => ({ data: [], error: null }),
  });
  const svc = new EmployeesService({ getAdminClient: () => db } as any);
  const res = await svc.listEmployees(
    TENANT_A,
    STORE_A1,
    { status: 'active', employmentType: 'all', accessStatus: 'active', limit: 1, offset: 2 },
    false,
  );
  assert.equal(rpcArgs.p_access_status, 'active');
  assert.equal(rpcArgs.p_limit, 1);
  assert.equal(rpcArgs.p_offset, 2);
  assert.equal(res.total, 5);
  assert.equal(res.items.length, 1);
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

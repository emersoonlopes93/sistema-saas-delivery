import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptTeamInvitationSchema,
  createEmployeeFromTeamMemberSchema,
  createTeamInvitationSchema,
  linkTeamEmployeeSchema,
  updateTeamMemberSchema,
} from './index.js';

const STORE_ID = '30000000-0000-4000-8000-000000000001';

test('team contracts reject super_admin elevation and require stores for operational roles', () => {
  const superAdminInvite = createTeamInvitationSchema.safeParse({
    email: 'staff@example.invalid',
    roleCode: 'super_admin',
    storeIds: [STORE_ID],
  });
  assert.equal(superAdminInvite.success, false);

  const missingStoreKitchen = createTeamInvitationSchema.safeParse({
    email: 'kitchen@example.invalid',
    roleCode: 'kitchen',
    storeIds: [],
  });
  assert.equal(missingStoreKitchen.success, false);

  const validAdmin = createTeamInvitationSchema.safeParse({
    email: 'admin@example.invalid',
    roleCode: 'admin',
    storeIds: [],
  });
  assert.equal(validAdmin.success, true);

  const validDriver = createTeamInvitationSchema.safeParse({
    email: 'driver@example.invalid',
    roleCode: 'driver',
    storeIds: [STORE_ID],
  });
  assert.equal(validDriver.success, true);
});

test('team update and accept schemas enforce strict shapes and token format', () => {
  assert.equal(
    updateTeamMemberSchema.safeParse({
      roleCode: 'kitchen',
      storeIds: [],
      status: 'active',
    }).success,
    false,
  );

  assert.equal(
    updateTeamMemberSchema.safeParse({
      roleCode: 'kitchen',
      storeIds: [],
      status: 'revoked',
    }).success,
    true,
  );

  assert.equal(
    acceptTeamInvitationSchema.safeParse({ token: 'bad space token!' }).success,
    false,
  );
  assert.equal(
    acceptTeamInvitationSchema.safeParse({ token: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345' }).success,
    true,
  );
});

test('MVP-27A.1 team linking and create-employee schemas enforce strict validation', () => {
  assert.equal(
    linkTeamEmployeeSchema.safeParse({ employeeId: STORE_ID }).success,
    true,
  );
  assert.equal(
    linkTeamEmployeeSchema.safeParse({ employeeId: 'not-a-uuid' }).success,
    false,
  );
  assert.equal(
    createEmployeeFromTeamMemberSchema.safeParse({
      roleTitle: 'Atendente',
      employmentType: 'monthly',
      hiredAt: '2026-12-28',
      storeIds: [STORE_ID],
    }).success,
    true,
  );
  assert.equal(
    createEmployeeFromTeamMemberSchema.safeParse({
      roleTitle: 'A',
      employmentType: 'monthly',
      hiredAt: '2026-12-28',
    }).success,
    false,
  );
});


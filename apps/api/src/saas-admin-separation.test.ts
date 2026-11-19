import test from 'node:test';
import assert from 'node:assert/strict';
import { PlatformPermissions, PLATFORM_ROLE_PERMISSIONS, roleCodeEnum } from '@saas/contracts';
import { Permissions, ROLE_PERMISSIONS } from '@saas/permissions';

test('MVP-13A: tenant RBAC and platform (Control Plane) RBAC never overlap', () => {
  const tenantValues = new Set<string>(Object.values(Permissions));
  for (const permission of Object.values(PlatformPermissions)) {
    assert.equal(tenantValues.has(permission), false, `colisão de permissão: ${permission}`);
    assert.ok(permission.startsWith('platform:'));
  }
  for (const permission of tenantValues) assert.equal(permission.startsWith('platform:'), false, permission);
});

test('MVP-13A: legacy tenant super_admin carries no Control Plane permission', () => {
  assert.ok(roleCodeEnum.options.includes('super_admin'));
  const platformValues = new Set<string>(Object.values(PlatformPermissions));
  for (const role of roleCodeEnum.options) {
    for (const permission of ROLE_PERMISSIONS[role]) assert.equal(platformValues.has(permission), false, `${role}:${permission}`);
  }
  for (const [role, permissions] of Object.entries(PLATFORM_ROLE_PERMISSIONS)) {
    assert.equal(roleCodeEnum.safeParse(role).success, false, role);
    for (const permission of permissions) assert.equal(tenantValuesHas(permission), false);
  }
});

function tenantValuesHas(permission: string): boolean {
  return (Object.values(Permissions) as string[]).includes(permission);
}

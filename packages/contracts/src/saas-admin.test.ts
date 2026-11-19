import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLATFORM_ROLE_PERMISSIONS,
  PROPOSED_MAX_SUPPORT_GRANT_MINUTES,
  PlatformPermissions,
  canApproveSupportAccess,
  canManageCommissionRules,
  createSupportTicketInputSchema,
  hasPlatformPermission,
  isPlatformPermission,
  isPlatformRole,
  isSupportGrantActive,
  platformRoleEnum,
  supportAccessGrantSchema,
  type SupportAccessGrant,
} from './saas-admin.js';
import { roleCodeEnum } from './memberships.js';

const P = PlatformPermissions;
const grant = (over: Partial<SupportAccessGrant> = {}): SupportAccessGrant => supportAccessGrantSchema.parse({
  id: 'g1', tenantId: '11111111-1111-4111-8111-111111111111', storeId: null,
  requestedByPlatformUserId: 'u-support', approvedByPlatformUserId: 'u-owner', scope: 'read_only',
  reason: 'Investigar falha de checkout (ticket 123)', ticketId: 'T-123',
  approvedAt: '2026-11-19T12:00:00Z', expiresAt: '2026-11-19T13:00:00Z', revokedAt: null, ...over,
});

test('MVP-13A SaaS Admin: roles and permissions are namespaced and disjoint from tenant roles', () => {
  assert.deepEqual([...platformRoleEnum.options].sort(), ['auditor', 'finance', 'operations', 'platform_owner', 'saas_admin', 'support']);
  for (const permission of Object.values(P)) assert.ok(permission.startsWith('platform:'));
  for (const role of platformRoleEnum.options) assert.equal(roleCodeEnum.safeParse(role).success, false);
  assert.equal(isPlatformRole('super_admin'), false);
  assert.equal(isPlatformRole('support'), true);
  assert.equal(isPlatformPermission('store:settings_manage'), false);
  assert.equal(isPlatformPermission(P.AUDIT_VIEW), true);
});

test('MVP-13A SaaS Admin: least privilege per platform role', () => {
  assert.equal(PLATFORM_ROLE_PERMISSIONS.platform_owner.length, Object.values(P).length);
  // auditor: somente leitura
  for (const permission of PLATFORM_ROLE_PERMISSIONS.auditor) assert.ok(permission.endsWith(':view'), permission);
  assert.equal(hasPlatformPermission('auditor', P.SUPPORT_ACCESS_REQUEST), false);
  // suporte não enxerga financeiro nem comissões e não aprova o próprio acesso
  for (const denied of [P.BILLING_VIEW, P.REVENUE_VIEW, P.COMMISSIONS_VIEW, P.SUPPORT_ACCESS_APPROVE, P.PLATFORM_USERS_MANAGE]) {
    assert.equal(hasPlatformPermission('support', denied), false, denied);
  }
  assert.equal(hasPlatformPermission('support', P.SUPPORT_ACCESS_REQUEST), true);
  // financeiro gerencia cobrança mas não planos nem acesso a tenants
  assert.equal(hasPlatformPermission('finance', P.BILLING_MANAGE), true);
  assert.equal(hasPlatformPermission('finance', P.PLANS_MANAGE), false);
  assert.equal(hasPlatformPermission('finance', P.SUPPORT_ACCESS_REQUEST), false);
  // administração de usuários da plataforma é exclusiva do proprietário
  for (const role of platformRoleEnum.options) {
    assert.equal(hasPlatformPermission(role, P.PLATFORM_USERS_MANAGE), role === 'platform_owner', role);
    assert.equal(hasPlatformPermission(role, P.SUPPORT_ACCESS_APPROVE), role === 'platform_owner', role);
    assert.equal(canManageCommissionRules(role), role === 'platform_owner' || role === 'finance', role);
  }
});

test('MVP-13A support access: time-boxed, approved, segregated and read-only', () => {
  const now = new Date('2026-11-19T12:30:00Z');
  assert.equal(isSupportGrantActive(grant(), now), true);
  assert.equal(isSupportGrantActive(grant(), new Date('2026-11-19T13:00:00Z')), false);
  assert.equal(isSupportGrantActive(grant(), new Date('2026-11-19T11:59:59Z')), false);
  assert.equal(isSupportGrantActive(grant({ approvedAt: null, approvedByPlatformUserId: null }), now), false);
  assert.equal(isSupportGrantActive(grant({ revokedAt: '2026-11-19T12:10:00Z' }), now), false);
  assert.equal(isSupportGrantActive(grant({ approvedByPlatformUserId: 'u-support' }), now), false);
  const tooLong = new Date(Date.parse('2026-11-19T12:00:00Z') + (PROPOSED_MAX_SUPPORT_GRANT_MINUTES + 1) * 60_000).toISOString();
  assert.equal(isSupportGrantActive(grant({ expiresAt: tooLong }), now), false);
  assert.equal(supportAccessGrantSchema.safeParse({ ...grant(), scope: 'read_write' }).success, false);
  assert.equal(supportAccessGrantSchema.safeParse({ ...grant(), reason: 'curto' }).success, false);

  assert.equal(canApproveSupportAccess({ approverRole: 'platform_owner', approverUserId: 'a', requesterUserId: 'b' }), true);
  assert.equal(canApproveSupportAccess({ approverRole: 'platform_owner', approverUserId: 'a', requesterUserId: 'a' }), false);
  assert.equal(canApproveSupportAccess({ approverRole: 'support', approverUserId: 'a', requesterUserId: 'b' }), false);
});

test('MVP-13A support tickets: tenant context never comes from the request body', () => {
  const ok = createSupportTicketInputSchema.parse({ subject: 'Pix não gera QR', description: 'Detalhes do problema observado', category: 'payments' });
  assert.equal(ok.priority, 'normal');
  assert.equal(createSupportTicketInputSchema.safeParse({ ...ok, tenantId: '11111111-1111-4111-8111-111111111111' }).success, false);
  assert.equal(createSupportTicketInputSchema.safeParse({ ...ok, storeId: 'x' }).success, false);
});

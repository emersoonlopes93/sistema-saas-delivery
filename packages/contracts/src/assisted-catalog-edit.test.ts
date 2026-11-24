import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ASSISTED_CATALOG_EDIT_MINUTES,
  ASSISTED_CATALOG_EDIT_ACTIONS,
  requestAssistedCatalogEditSchema,
  decideAssistedCatalogEditSchema,
  assistedCatalogEditGrantSchema,
  assistedCatalogEditSessionSchema,
  assessAssistedCatalogEditDecision,
  assessAssistedCatalogEditAccess,
  type AssistedCatalogEditAction,
} from './assisted-catalog-edit.js';

const assessApprovalUntrusted = (value: unknown) =>
  assessAssistedCatalogEditDecision(value as Parameters<typeof assessAssistedCatalogEditDecision>[0]);
const assessAccessUntrusted = (value: unknown) =>
  assessAssistedCatalogEditAccess(value as Parameters<typeof assessAssistedCatalogEditAccess>[0]);

const T = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const OTHER_T = '33333333-3333-4333-8333-333333333333';
const OTHER_S = '44444444-4444-4444-8444-444444444444';
const PLATFORM = '55555555-5555-4555-8555-555555555555';
const OWNER = '66666666-6666-4666-8666-666666666666';
const GRANT = '77777777-7777-4777-8777-777777777777';
const REQUEST = '88888888-8888-4888-8888-888888888888';
const SESSION = '99999999-9999-4999-8999-999999999999';

const scopes: AssistedCatalogEditAction[] = [
  'catalog.category.create', 'catalog.product.update',
];

const request = () => requestAssistedCatalogEditSchema.parse({
  tenantId: T, storeId: S, impactScope: 'tenant_shared_catalog',
  ticketId: null, reason: 'Ajustar cardápio compartilhado com autorização explícita.',
  actions: scopes, durationMinutes: 15,
});
const approve = () => decideAssistedCatalogEditSchema.parse({
  decision: 'approve', approvedActions: ['catalog.category.create'],
  tenantSharedCatalogImpactAcknowledged: true,
  durationMinutes: 10,
});
const approvalContext = () => ({
  approverUserId: OWNER,
  approverTenantId: T,
  approverStoreIds: [S],
  approverRole: 'owner',
  approverMembershipActive: true,
  tenantActive: true,
  storeActive: true,
  request: { ...request(), status: 'pending' as const, requestedByPlatformUserId: PLATFORM },
  decision: approve(),
});

const grant = () => assistedCatalogEditGrantSchema.parse({
  id: GRANT, requestId: REQUEST, tenantId: T, storeId: S,
  impactScope: 'tenant_shared_catalog',
  tenantSharedCatalogImpactAcknowledged: true,
  requestedByPlatformUserId: PLATFORM,
  approvedByTenantUserId: OWNER, approverTenantRole: 'owner',
  requestedActions: scopes, approvedActions: ['catalog.category.create'],
  requestedDurationMinutes: 15,
  approvedAt: '2026-11-24T09:00:00Z',
  expiresAt: '2026-11-24T09:10:00Z',
  revokedAt: null, requestStatus: 'approved',
});
const session = () => assistedCatalogEditSessionSchema.parse({
  id: SESSION, requestId: REQUEST, grantId: GRANT, tenantId: T, storeId: S,
  actorPlatformUserId: PLATFORM, impactScope: 'tenant_shared_catalog',
  scope: 'catalog_edit', status: 'active',
  actions: ['catalog.category.create'],
  createdAt: '2026-11-24T09:01:00Z',
  expiresAt: '2026-11-24T09:09:00Z',
  revokedAt: null,
});
const access = () => ({
  platformActorId: PLATFORM,
  platformRole: 'platform_owner' as const,
  platformAal: 'aal2',
  platformActorActive: true,
  tenantActive: true,
  storeActive: true,
  catalogEntitled: true,
  tenantApproverStillAuthorized: true,
  consentAuditConfirmed: true,
  operation: {
    tenantId: T, storeId: S,
    resourceTenantId: T, resourceStoreId: null,
    impactScope: 'tenant_shared_catalog' as const,
    action: 'catalog.category.create' as const,
  },
  grant: grant(), session: session(),
  now: new Date('2026-11-24T09:05:00Z'),
});

test('15B.3-A: explicit catalogue allowlist excludes payments, orders, membership and wildcard operations', () => {
  assert.equal(MAX_ASSISTED_CATALOG_EDIT_MINUTES, 30);
  assert.equal(ASSISTED_CATALOG_EDIT_ACTIONS.length, 12);
  for (const forbidden of ['*', 'catalog.*', 'orders.update', 'payments.refund', 'team.invite', 'catalog.product.publish', 'catalog.variant.availability']) {
    assert.equal(requestAssistedCatalogEditSchema.safeParse({
      ...request(), actions: [forbidden],
    }).success, false, forbidden);
  }
});

test('15B.3-A: request schema is strict, bounded, nonduplicated and has explicit tenant-wide impact', () => {
  assert.equal(requestAssistedCatalogEditSchema.safeParse(request()).success, true);
  assert.equal(requestAssistedCatalogEditSchema.safeParse({ ...request(), actions: scopes.concat(scopes[0]!) }).success, false);
  assert.equal(requestAssistedCatalogEditSchema.safeParse({ ...request(), durationMinutes: 31 }).success, false);
  assert.equal(requestAssistedCatalogEditSchema.safeParse({ ...request(), durationMinutes: 4 }).success, false);
  assert.equal(requestAssistedCatalogEditSchema.safeParse({ ...request(), impactScope: undefined }).success, false);
  assert.equal(requestAssistedCatalogEditSchema.safeParse({ ...request(), actorPlatformUserId: PLATFORM }).success, false);
  assert.equal(requestAssistedCatalogEditSchema.safeParse({ ...request(), reason: '' }).success, false);
});

test('15B.3-A: approving tenant must acknowledge shared catalogue impact, never widen requested scopes', () => {
  assert.equal(decideAssistedCatalogEditSchema.safeParse(approve()).success, true);
  assert.equal(decideAssistedCatalogEditSchema.safeParse({ ...approve(), tenantSharedCatalogImpactAcknowledged: undefined }).success, false);
  assert.deepEqual(assessApprovalUntrusted(approvalContext()), { allowed: true });
  assert.deepEqual(assessApprovalUntrusted({
    ...approvalContext(), decision: { ...approve(), approvedActions: ['catalog.variant.update'] },
  }), { allowed: false, reason: 'action_not_granted' });
  assert.deepEqual(assessApprovalUntrusted({
    ...approvalContext(), decision: { ...approve(), durationMinutes: 20 },
  }), { allowed: false, reason: 'action_not_granted' });
});

test('15B.3-A: tenant owner/admin may approve only their own active authorized store', () => {
  const ok = approvalContext();
  assert.deepEqual(assessApprovalUntrusted({ ...ok, approverRole: 'admin' }), { allowed: true });
  for (const change of [
    { approverTenantId: OTHER_T },
    { approverStoreIds: [OTHER_S] },
  ]) {
    assert.deepEqual(assessApprovalUntrusted({ ...ok, ...change }), { allowed: false, reason: 'scope_mismatch' });
  }
  for (const change of [
    { approverRole: 'manager' },
    { approverRole: 'cashier' },
    { approverMembershipActive: false },
    { tenantActive: false },
    { storeActive: false },
    { approverUserId: PLATFORM },
  ]) {
    assert.deepEqual(assessApprovalUntrusted({ ...ok, ...change }), { allowed: false, reason: 'invalid_consent' });
  }
});

test('15B.3-A: rejection requires a reason and never contains privileges', () => {
  assert.equal(decideAssistedCatalogEditSchema.safeParse({ decision: 'reject', reason: 'Não autorizado' }).success, true);
  assert.equal(decideAssistedCatalogEditSchema.safeParse({ decision: 'reject' }).success, false);
  assert.equal(decideAssistedCatalogEditSchema.safeParse({ decision: 'reject', reason: 'Negado', approvedActions: scopes }).success, false);
  assert.equal(decideAssistedCatalogEditSchema.safeParse({ decision: 'reject', reason: 'Negado', tenantSharedCatalogImpactAcknowledged: true }).success, false);
});

test('15B.3-A: only an active platform_owner AAL2 with live consent and entitlements can write', () => {
  assert.deepEqual(assessAccessUntrusted(access()), { allowed: true });
  const ok = access();
  for (const change of [
    { platformRole: 'support' as const },
    { platformRole: 'saas_admin' as const },
    { platformAal: 'aal1' },
    { platformAal: null },
    { platformActorActive: false },
  ]) {
    assert.deepEqual(assessAccessUntrusted({ ...ok, ...change }), { allowed: false, reason: 'platform_actor_not_authorized' });
  }
  for (const change of [
    { tenantActive: false },
    { storeActive: false },
    { catalogEntitled: false },
  ]) {
    assert.deepEqual(assessAccessUntrusted({ ...ok, ...change }), { allowed: false, reason: 'entitlement_or_establishment_inactive' });
  }
});

test('15B.3-A: withdrawn approver membership or failed durable consent audit blocks every write', () => {
  const ok = access();
  for (const change of [{ tenantApproverStillAuthorized: false }, { consentAuditConfirmed: false }]) {
    assert.deepEqual(assessAccessUntrusted({ ...ok, ...change }), { allowed: false, reason: 'invalid_consent' });
  }
});

test('15B.3-A: changing any tenant/store, resource or platform actor is denied', () => {
  const ok = access();
  const mismatches = [
    { operation: { ...ok.operation, tenantId: OTHER_T } },
    { operation: { ...ok.operation, storeId: OTHER_S } },
    { operation: { ...ok.operation, resourceTenantId: OTHER_T } },
    { session: { ...ok.session, tenantId: OTHER_T } },
    { grant: { ...ok.grant, storeId: OTHER_S } },
    { platformActorId: OWNER },
  ];
  for (const change of mismatches) {
    assert.deepEqual(assessAccessUntrusted({ ...ok, ...change }), { allowed: false, reason: 'scope_mismatch' });
  }
});

test('15B.3-A: resourceStoreId must be null because categories and products are tenant-shared, never store-local', () => {
  const ok = access();
  assert.deepEqual(assessAccessUntrusted({
    ...ok, operation: { ...ok.operation, resourceStoreId: S },
  }), { allowed: false, reason: 'invalid_context' });
  assert.deepEqual(assessAccessUntrusted({
    ...ok, operation: { ...ok.operation, impactScope: 'store_only' },
  }), { allowed: false, reason: 'invalid_context' });
});

test('15B.3-A: read-only session and unapproved actions never escalate', () => {
  const ok = access();
  assert.deepEqual(assessAccessUntrusted({
    ...ok, session: { ...ok.session, scope: 'read_only' },
  }), { allowed: false, reason: 'invalid_context' });
  assert.deepEqual(assessAccessUntrusted({
    ...ok, operation: { ...ok.operation, action: 'catalog.product.update' },
  }), { allowed: false, reason: 'action_not_granted' });
  assert.deepEqual(assessAccessUntrusted({
    ...ok, operation: { ...ok.operation, action: 'payments.refund' },
  }), { allowed: false, reason: 'invalid_context' });
});

test('15B.3-A: grant, request, session and actions must remain linked and immutable', () => {
  const ok = access();
  for (const change of [
    { session: { ...ok.session, grantId: REQUEST } },
    { session: { ...ok.session, requestId: GRANT } },
    { grant: { ...ok.grant, requestedByPlatformUserId: OWNER } },
    { grant: { ...ok.grant, approvedByTenantUserId: PLATFORM } },
    { session: { ...ok.session, actorPlatformUserId: OWNER } },
    { grant: { ...ok.grant, approvedActions: ['catalog.modifier_option.update'] } },
    { session: { ...ok.session, actions: ['catalog.product.update'] } },
    { grant: { ...ok.grant, requestStatus: 'revoked' } },
    { grant: { ...ok.grant, tenantSharedCatalogImpactAcknowledged: false } },
  ]) {
    assert.equal(assessAccessUntrusted({ ...ok, ...change }).allowed, false);
  }
});

test('15B.3-A: revoke/expire is fail-closed even across tabs and at exact TTL boundary', () => {
  const ok = access();
  const changes = [
    { grant: { ...ok.grant, revokedAt: '2026-11-24T09:04:00Z' } },
    { session: { ...ok.session, revokedAt: '2026-11-24T09:04:00Z' } },
    { now: new Date('2026-11-24T09:09:00Z') },
    { now: new Date('2026-11-24T09:10:00Z') },
    { now: new Date('2026-11-24T08:59:59Z') },
  ];
  for (const change of changes) {
    assert.equal(assessAccessUntrusted({ ...ok, ...change }).allowed, false);
  }
});

test('15B.3-A: time validation rejects invalid dates, future approval and overlong grants', () => {
  const ok = access();
  for (const change of [
    { now: new Date(NaN) },
    { grant: { ...ok.grant, expiresAt: '2026-11-24T09:40:00Z' } },
    { session: { ...ok.session, expiresAt: '2026-11-24T09:15:00Z' } },
    { session: { ...ok.session, createdAt: '2026-11-24T08:00:00Z' } },
  ]) {
    assert.equal(assessAccessUntrusted({ ...ok, ...change }).allowed, false);
  }
});

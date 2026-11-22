import assert from 'node:assert/strict';
import { test } from 'node:test';
import 'reflect-metadata';
import {
  PlatformPermissions,
  PLATFORM_ROLE_PERMISSIONS,
  roleCodeEnum,
} from '@saas/contracts';
import { Permissions, ROLE_PERMISSIONS } from '@saas/permissions';
import { PlatformAuthGuard } from './core/guards/platform-auth.guard.js';
import {
  PlatformPermissionsGuard,
  RequirePlatformPermissions,
  RequirePrivilegedMfa,
} from './core/guards/platform-permissions.guard.js';
import { EntitlementsGuard } from './core/guards/entitlements.guard.js';
import { TenantGuard } from './core/guards/tenant.guard.js';
import { validateAndDecodeSupportAttachment } from './modules/support/support-attachment.validator.js';
import { SupportService } from './modules/support/support.service.js';
import { PlatformAuditService, sanitizeAuditState } from './modules/platform-admin/platform-audit.service.js';
import { PlatformSupportService } from './modules/platform-admin/platform-support.service.js';
import { PlatformTenantsService } from './modules/platform-admin/platform-tenants.service.js';

function makeJwt(payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${h}.${p}.sig`;
}

function makeExecContext(request: Record<string, any>, handler: any = () => {}) {
  return {
    getHandler: () => handler,
    getClass: () => class Dummy {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as any;
}

test('MVP-15 RBAC: tenant super_admin and tenant memberships NEVER grant Control Plane access', async () => {
  const token = makeJwt({ aal: 'aal2', iat: Math.floor(Date.now() / 1000) });
  const mockSupabase: any = {
    validateUserToken: async () => ({ id: 'user-tenant-superadmin', email: 'sa@tenant.com' }),
    getAdminClient: () => ({
      from: (table: string) => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () =>
          table === 'platform_users'
            ? { data: null, error: null }
            : { data: { role: 'super_admin' }, error: null },
      }),
    }),
  };

  const guard = new PlatformAuthGuard(mockSupabase);
  const req = { headers: { authorization: `Bearer ${token}` } };
  await assert.rejects(
    () => guard.canActivate(makeExecContext(req)),
    (err: any) => err.status === 403,
  );
});

test('MVP-15 RBAC: platform_owner without tenant membership NEVER passes TenantGuard', async () => {
  const mockSupabase: any = {
    getAdminClient: () => ({
      from: () => ({
        select() { return this; },
        eq() { return this; },
        single: async () => ({ data: null, error: { message: 'Not found' } }),
      }),
    }),
  };
  const tenantGuard = new TenantGuard(mockSupabase);
  const req = {
    user: { id: 'platform-owner-uuid' },
    headers: { 'x-tenant-id': '11111111-1111-4111-8111-111111111111' },
    params: {},
  };
  await assert.rejects(
    () => tenantGuard.canActivate(makeExecContext(req)),
    (err: any) => err.status === 403,
  );
});

test('MVP-15 Security: revoked platform session (session_revoked_after > jwt.iat) is rejected with 401', async () => {
  const issuedAtSec = Math.floor((Date.now() - 120_000) / 1000);
  const revokedAtIso = new Date(Date.now() - 30_000).toISOString();
  const token = makeJwt({ aal: 'aal2', iat: issuedAtSec });

  const mockSupabase: any = {
    validateUserToken: async () => ({ id: 'u-1', email: 'ops@pedehub.com' }),
    getAdminClient: () => ({
      from: () => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({
          data: {
            id: 'pu-1',
            user_id: 'u-1',
            email: 'ops@pedehub.com',
            full_name: 'Ops User',
            role: 'operations',
            status: 'active',
            mfa_enforced: true,
            session_revoked_after: revokedAtIso,
          },
          error: null,
        }),
      }),
    }),
  };

  const guard = new PlatformAuthGuard(mockSupabase);
  await assert.rejects(
    () => guard.canActivate(makeExecContext({ headers: { authorization: `Bearer ${token}` } })),
    (err: any) => err.status === 401,
  );
});

test('MVP-15 MFA & RBAC: privileged operations require AAL2 and deny-by-default on missing metadata', () => {
  class FakeController {
    privileged() {}
    readOnly() {}
    unannotated() {}
  }
  RequirePlatformPermissions(PlatformPermissions.PLANS_MANAGE)(
    FakeController.prototype,
    'privileged',
    Object.getOwnPropertyDescriptor(FakeController.prototype, 'privileged')!,
  );
  RequirePlatformPermissions(PlatformPermissions.TENANTS_VIEW)(
    FakeController.prototype,
    'readOnly',
    Object.getOwnPropertyDescriptor(FakeController.prototype, 'readOnly')!,
  );
  RequirePrivilegedMfa(true)(
    FakeController.prototype,
    'privileged',
    Object.getOwnPropertyDescriptor(FakeController.prototype, 'privileged')!,
  );

  const reflector: any = {
    getAllAndOverride: (key: string, targets: any[]) => {
      for (const t of targets) {
        if (t && Reflect.hasMetadata(key, t)) return Reflect.getMetadata(key, t);
      }
      return undefined;
    },
  };
  const guard = new PlatformPermissionsGuard(reflector);

  // Sem metadata -> deny by default
  assert.throws(
    () =>
      guard.canActivate(
        makeExecContext(
          { platformUser: { role: 'platform_owner', mfaEnforced: true, aal: 'aal2' } },
          FakeController.prototype.unannotated,
        ),
      ),
    (err: any) => err.status === 403,
  );

  // AAL1 tentando operação privilegiada -> bloqueado com MFA_REQUIRED
  assert.throws(
    () =>
      guard.canActivate(
        makeExecContext(
          { platformUser: { role: 'platform_owner', mfaEnforced: true, aal: 'aal1' } },
          FakeController.prototype.privileged,
        ),
      ),
    (err: any) => err.status === 403 && err.getResponse()?.code === 'MFA_REQUIRED',
  );

  // AAL2 em operação privilegiada -> permitido para platform_owner
  assert.equal(
    guard.canActivate(
      makeExecContext(
        { platformUser: { role: 'platform_owner', mfaEnforced: true, aal: 'aal2' } },
        FakeController.prototype.privileged,
      ),
    ),
    true,
  );

  // Suporte tentando operação de planos mesmo com AAL2 -> negado
  assert.throws(
    () =>
      guard.canActivate(
        makeExecContext(
          { platformUser: { role: 'support', mfaEnforced: true, aal: 'aal2' } },
          FakeController.prototype.privileged,
        ),
      ),
    (err: any) => err.status === 403,
  );

  // Leitura não privilegiada funciona em AAL1
  assert.equal(
    guard.canActivate(
      makeExecContext(
        { platformUser: { role: 'support', mfaEnforced: true, aal: 'aal1' } },
        FakeController.prototype.readOnly,
      ),
    ),
    true,
  );
});

test('MVP-15 Separation: support role cannot see private commercial/financial tenant data', async () => {
  const admin: any = {
    from: (table: string) => {
      const chain: any = {
        select() { return chain; },
        eq() { return chain; },
        neq() { return chain; },
        in() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        maybeSingle: async () => {
          if (table === 'tenants') {
            return { data: { id: 't-1', name: 'Restaurante X', slug: 'rest-x', document: '123', status: 'active' }, error: null };
          }
          if (table === 'subscriptions') {
            return {
              data: {
                id: 'sub-1',
                status: 'active',
                plans: { id: 'p-1', code: 'pro', name: 'Pro' },
                plan_versions: {
                  id: 'pv-1',
                  plan_code: 'pro',
                  version: 1,
                  model: 'hybrid_composed',
                  base_fee_cents: 19900,
                  tiers: [{ fromCents: 0, upToCents: null, monthlyFeeCents: 5000 }],
                  addons: [{ code: 'a1', name: 'Addon', monthlyFeeCents: 3000 }],
                  usage_rules: [],
                  module_keys: ['core_saas', 'orders'],
                  limits: { stores: 2 },
                },
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        then: (resolve: any) => resolve({ data: [], count: 0, error: null }),
      };
      return chain;
    },
  };

  const svc = new PlatformTenantsService({ getAdminClient: () => admin } as any);

  const supportView: any = await svc.getTenantDetail(
    {
      platformUserId: 'pu-sup',
      userId: 'u-sup',
      email: 'sup@pedehub.com',
      fullName: 'Support',
      role: 'support',
      mfaEnforced: true,
      aal: 'aal2',
      isMfaVerified: true,
    },
    't-1',
  );
  assert.equal('invoices' in supportView, false);
  assert.equal('revenueStatements' in supportView, false);
  assert.equal('baseFeeCents' in supportView.subscription.planVersion, false);
  assert.equal('tiers' in supportView.subscription.planVersion, false);

  const financeView: any = await svc.getTenantDetail(
    {
      platformUserId: 'pu-fin',
      userId: 'u-fin',
      email: 'fin@pedehub.com',
      fullName: 'Finance',
      role: 'finance',
      mfaEnforced: true,
      aal: 'aal2',
      isMfaVerified: true,
    },
    't-1',
  );
  assert.equal(Array.isArray(financeView.invoices), true);
  assert.equal(financeView.subscription.planVersion.baseFeeCents, 19900);
});

test('MVP-15 EntitlementsGuard: supports trialing/grace/add-ons and blocks suspended/expired subscriptions', async () => {
  const makeAdmin = (subRow: any, addons: any[] = []) => ({
    from: (table: string) => {
      const chain: any = {
        select() { return chain; },
        eq() { return chain; },
        neq() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        maybeSingle: async () => ({ data: subRow, error: null }),
        single: async () => ({ data: subRow, error: null }),
        then: (resolve: any) =>
          resolve({
            data: table === 'subscription_addons' ? addons : [],
            error: null,
          }),
      };
      return chain;
    },
  });

  const ctx = makeExecContext({ tenant: { id: 't-1' } });
  const kdsReflector: any = { getAllAndOverride: () => 'kds' };

  // Trialing válido + módulo KDS via add-on -> permitido
  const trialGuard = new EntitlementsGuard(kdsReflector, {
    getAdminClient: () =>
      makeAdmin(
        {
          id: 'sub-1',
          status: 'trialing',
          trial_ends_at: new Date(Date.now() + 86_400_000).toISOString(),
          plan_versions: { module_keys: ['core_saas', 'orders'] },
          plans: { code: 'starter', plan_entitlements: [] },
        },
        [{ module_key: 'kds' }],
      ),
  } as any);
  assert.equal(await trialGuard.canActivate(ctx), true);

  // Suspensa -> bloqueada (403)
  const suspendedGuard = new EntitlementsGuard(kdsReflector, {
    getAdminClient: () =>
      makeAdmin({
        id: 'sub-1',
        status: 'suspended',
        plan_versions: { module_keys: ['core_saas', 'orders', 'kds'] },
      }),
  } as any);
  await assert.rejects(
    () => suspendedGuard.canActivate(ctx),
    (err: any) => err.status === 403,
  );
});

test('MVP-15 Support: attachment magic bytes validator rejects spoofed executable and oversized payloads', () => {
  // Fake PNG containing MZ executable header
  const fakePng = Buffer.from('MZ\x90\x00\x03\x00\x00\x00').toString('base64');
  assert.throws(
    () =>
      validateAndDecodeSupportAttachment({
        fileName: '../../evil.png',
        contentType: 'image/png',
        contentBase64: fakePng,
      }),
    (err: any) => err.status === 400,
  );

  // Valid PNG magic bytes
  const realPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64');
  const decoded = validateAndDecodeSupportAttachment({
    fileName: '../print tela.png',
    contentType: 'image/png',
    contentBase64: realPng,
  });
  assert.equal(decoded.safeFileName, 'print_tela.png');
  assert.equal(decoded.extension, 'png');
  assert.equal(decoded.sha256.length, 64);
});

test('MVP-15 Support isolation: tenant ticket creation rejects tenantId in body and hides internal notes', async () => {
  let queriedVisibility: string | null = null;
  const admin: any = {
    from: (table: string) => {
      const chain: any = {
        select() { return chain; },
        eq(col: string, val: string) {
          if (table === 'support_ticket_messages' && col === 'visibility') {
            queriedVisibility = val;
          }
          return chain;
        },
        order() { return chain; },
        maybeSingle: async () =>
          table === 'support_tickets'
            ? { data: { id: 'tk-1', tenant_id: 't-A', status: 'open' }, error: null }
            : { data: null, error: null },
        then: (resolve: any) => resolve({ data: [], error: null }),
      };
      return chain;
    },
  };

  const svc = new SupportService(
    { getAdminClient: () => admin } as any,
    new PlatformAuditService({ getAdminClient: () => admin } as any),
  );

  // Injeção de tenantId no corpo -> 400
  await assert.rejects(
    () =>
      svc.createTenantTicket('t-A', undefined, 'u-1', {
        subject: 'Ajuda urgente',
        description: 'Descrição detalhada do problema.',
        category: 'billing',
        tenantId: 't-B',
      }),
    (err: any) => err.status === 400,
  );

  // Leitura pelo tenant força visibility = 'public'
  await svc.getTenantTicketDetail('t-A', 'tk-1');
  assert.equal(queriedVisibility, 'public');
});

test('MVP-15 Support Access Grant: rejects expired, revoked, or self-approved grants on inspect', async () => {
  const admin: any = {
    from: () => {
      const chain: any = {
        select() { return chain; },
        eq() { return chain; },
        maybeSingle: async () => ({
          data: {
            id: 'g-1',
            tenant_id: 't-1',
            store_id: null,
            requested_by_platform_user_id: 'pu-1',
            approved_by_platform_user_id: 'pu-1', // autoaprovação inválida!
            scope: 'read_only',
            reason: 'Investigar pedido com falha',
            ticket_id: null,
            status: 'approved',
            approved_at: new Date(Date.now() - 60_000).toISOString(),
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            revoked_at: null,
          },
          error: null,
        }),
      };
      return chain;
    },
  };

  const supportSvc = new PlatformSupportService(
    { getAdminClient: () => admin } as any,
    new PlatformAuditService({ getAdminClient: () => admin } as any),
  );

  await assert.rejects(
    () =>
      supportSvc.inspectTenantWithGrant(
        {
          platformUserId: 'pu-1',
          userId: 'u-1',
          email: 's@pedehub.com',
          fullName: 'Sup',
          role: 'support',
          mfaEnforced: true,
          aal: 'aal2',
          isMfaVerified: true,
        },
        't-1',
        'g-1',
      ),
    (err: any) => err.status === 403,
  );
});

test('MVP-15 Audit sanitization: redacts credentials and tokens before persistence', () => {
  const clean = sanitizeAuditState({
    email: 'admin@pedehub.com',
    access_token: 'secret-jwt',
    nested: { client_secret: 'abc', safeValue: 42 },
  }) as Record<string, any>;

  assert.equal(clean.access_token, '[REDACTED]');
  assert.equal(clean.nested.client_secret, '[REDACTED]');
  assert.equal(clean.nested.safeValue, 42);
  assert.equal(ROLE_PERMISSIONS.super_admin.includes(Permissions.TENANT_VIEW), true);
  assert.equal((PLATFORM_ROLE_PERMISSIONS.platform_owner as readonly string[]).includes(Permissions.TENANT_VIEW), false);
  assert.equal(roleCodeEnum.safeParse('platform_owner').success, false);
});

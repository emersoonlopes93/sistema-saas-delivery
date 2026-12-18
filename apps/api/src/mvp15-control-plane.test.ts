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
  isNonPrivilegedMfaBypassAllowedLocalOnly,
  PlatformPermissionsGuard,
  RequirePlatformPermissions,
  RequirePrivilegedMfa,
} from './core/guards/platform-permissions.guard.js';
import { EntitlementsGuard } from './core/guards/entitlements.guard.js';
import { TenantGuard } from './core/guards/tenant.guard.js';
import { validateAndDecodeSupportAttachment } from './modules/support/support-attachment.validator.js';
import { SupportService } from './modules/support/support.service.js';
import { PlatformAuditService, sanitizeAuditState } from './modules/platform-admin/platform-audit.service.js';
import {
  fetchAllPaginated,
  loadCompetenceOrdersAndRefunds,
} from './modules/platform-admin/platform-billing.helpers.js';
import { PlatformBillingService } from './modules/platform-admin/platform-billing.service.js';
import { PlatformStaffService } from './modules/platform-admin/platform-staff.service.js';
import { PlatformSupportService } from './modules/platform-admin/platform-support.service.js';
import { PlatformTenantsService } from './modules/platform-admin/platform-tenants.service.js';
import { PlatformSubscriptionsService } from './modules/platform-admin/platform-subscriptions.service.js';

function makeJwt(payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${h}.${p}.sig`;
}

function makeExecContext(request: Record<string, any>, handler: any = () => { }) {
  return {
    getHandler: () => handler,
    getClass: () => class Dummy { },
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
    privileged() { }
    readOnly() { }
    unannotated() { }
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

  // Operação privilegiada SEMPRE exige AAL2, mesmo se mfaEnforced = false!
  assert.throws(
    () =>
      guard.canActivate(
        makeExecContext(
          { platformUser: { role: 'platform_owner', mfaEnforced: false, aal: 'aal1' } },
          FakeController.prototype.privileged,
        ),
      ),
    (err: any) => err.status === 403 && err.getResponse()?.code === 'MFA_REQUIRED',
  );

  // Nem @RequirePrivilegedMfa(false) pode dispensar AAL2 quando a permissão for privilegiada!
  class BypassAttemptController {
    manageUsers() { }
    meBootstrap() { }
  }
  RequirePlatformPermissions(PlatformPermissions.PLATFORM_USERS_MANAGE)(
    BypassAttemptController.prototype,
    'manageUsers',
    Object.getOwnPropertyDescriptor(BypassAttemptController.prototype, 'manageUsers')!,
  );
  RequirePrivilegedMfa(false)(
    BypassAttemptController.prototype,
    'manageUsers',
    Object.getOwnPropertyDescriptor(BypassAttemptController.prototype, 'manageUsers')!,
  );
  RequirePlatformPermissions(PlatformPermissions.TENANTS_VIEW)(
    BypassAttemptController.prototype,
    'meBootstrap',
    Object.getOwnPropertyDescriptor(BypassAttemptController.prototype, 'meBootstrap')!,
  );
  RequirePrivilegedMfa(false)(
    BypassAttemptController.prototype,
    'meBootstrap',
    Object.getOwnPropertyDescriptor(BypassAttemptController.prototype, 'meBootstrap')!,
  );

  assert.throws(
    () =>
      guard.canActivate(
        makeExecContext(
          { platformUser: { role: 'platform_owner', mfaEnforced: false, aal: 'aal1' } },
          BypassAttemptController.prototype.manageUsers,
        ),
      ),
    (err: any) => err.status === 403 && err.getResponse()?.code === 'MFA_REQUIRED',
  );

  // mfaEnforced = true exige AAL2 adicionalmente até em ações não privilegiadas (ex.: readOnly),
  // mas @RequirePrivilegedMfa(false) em endpoint de bootstrap não privilegiado (ex.: /platform/me) permite AAL1.
  assert.throws(
    () =>
      guard.canActivate(
        makeExecContext(
          { platformUser: { role: 'support', mfaEnforced: true, aal: 'aal1' } },
          FakeController.prototype.readOnly,
        ),
      ),
    (err: any) => err.status === 403 && err.getResponse()?.code === 'MFA_REQUIRED',
  );
  assert.equal(
    guard.canActivate(
      makeExecContext(
        { platformUser: { role: 'support', mfaEnforced: true, aal: 'aal1' } },
        BypassAttemptController.prototype.meBootstrap,
      ),
    ),
    true,
  );

  // Com mfaEnforced = false, leitura não privilegiada funciona em AAL1
  assert.equal(
    guard.canActivate(
      makeExecContext(
        { platformUser: { role: 'support', mfaEnforced: false, aal: 'aal1' } },
        FakeController.prototype.readOnly,
      ),
    ),
    true,
  );
});

test('MVP-15 PostgREST: distinguish current and scheduled plan FKs in all subscription embeds', async () => {
  const selections: Array<{ table: string; columns: string }> = [];
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const db: any = {
    async rpc(name: string, args: Record<string, unknown>) {
      assert.equal(name, 'saas_reconcile_competence');
      assert.equal(args.p_tenant, tenantId);
      assert.equal(args.p_action, 'block');
      return { data: { id: 'pending-history' }, error: null };
    },
    from(table: string) {
      const chain: any = {
        select(columns: string) {
          selections.push({ table, columns });
          return chain;
        },
        eq() { return chain; },
        neq() { return chain; },
        lt() { return chain; },
        in() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        range() { return chain; },
        maybeSingle: async () => ({
          data: table === 'tenants'
            ? { id: tenantId, name: 'Tenant teste', slug: 'tenant-teste', status: 'active' }
            : null,
          error: null,
        }),
        then(resolve: any, reject?: any) {
          return Promise.resolve({ data: [], error: null, count: 0 }).then(resolve, reject);
        },
      };
      return chain;
    },
  };
  const admin: any = { getAdminClient: () => db };
  const owner: any = {
    platformUserId: 'pu-owner', userId: 'u-owner', role: 'platform_owner',
    email: 'owner@pedehub.com', fullName: 'Owner', mfaEnforced: true,
    aal: 'aal2', isMfaVerified: true,
  };
  const tenants = new PlatformTenantsService(admin);
  await tenants.listTenants(owner, { limit: 20 });
  await tenants.getTenantDetail(owner, tenantId);

  const audit = new PlatformAuditService(admin);
  await assert.rejects(
    () => new PlatformBillingService(admin, audit).generateOrRecalculateInvoice(owner, {
      tenantId, competence: '2026-11',
    }),
    (err: any) => err.status === 409 && err.getResponse().reconciliationId === 'pending-history',
  );
  await assert.rejects(
    () => new PlatformSubscriptionsService(admin, audit).manageSubscription(owner, tenantId, {
      action: 'cancel', reason: 'Validacao relacional',
    }),
    (err: any) => err.status === 404,
  );

  const listSelection = selections.find((item) =>
    item.table === 'tenants' && item.columns.includes('subscriptions('))?.columns;
  assert.ok(listSelection, 'The tenant listing must embed subscriptions');
  assert.ok(listSelection.includes('plans:plans!subscriptions_plan_id_fkey('));
  assert.ok(listSelection.includes('plan_versions:plan_versions!subscriptions_plan_version_id_fkey('));

  const subscriptionSelections = selections
    .filter((item) => item.table === 'subscriptions')
    .map((item) => item.columns);
  assert.equal(subscriptionSelections.length, 3);
  for (const select of subscriptionSelections) {
    assert.ok(select.includes('plan_versions:plan_versions!subscriptions_plan_version_id_fkey('));
    if (select.includes('plans:')) {
      assert.ok(select.includes('plans:plans!subscriptions_plan_id_fkey('));
    }
  }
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

/* -------------------------------------------------------------------------- */
/* Helpers para simulação in-memory com paginação, count:exact e filtros     */
/* -------------------------------------------------------------------------- */

function makeInMemoryDb(
  tables: Record<string, any[]>,
  options?: {
    onRpc?: (name: string, params: Record<string, any>) => any;
    onUpdate?: (table: string, patch: Record<string, any>) => void;
    truncateAfterRow?: Record<string, number>;
  },
) {
  return {
    from: (table: string) => {
      const filters: Array<(row: any) => boolean> = [];
      let orderCols: Array<{ col: string; asc: boolean }> = [];
      let rangeSlice: [number, number] | null = null;
      let limitNum: number | null = null;
      let wantCount = false;
      let headOnly = false;
      let pendingUpdate: Record<string, any> | null = null;
      let selectSpec = '*';

      const applyFiltersAndSort = () => {
        let rows = [...(tables[table] ?? [])].filter((r) => filters.every((fn) => fn(r)));
        if (orderCols.length > 0) {
          rows.sort((a, b) => {
            for (const { col, asc } of orderCols) {
              const av = a[col] ?? '';
              const bv = b[col] ?? '';
              if (av < bv) return asc ? -1 : 1;
              if (av > bv) return asc ? 1 : -1;
            }
            return 0;
          });
        }
        return rows;
      };

      const execute = async () => {
        if (pendingUpdate) {
          const matched = applyFiltersAndSort();
          for (const row of matched) {
            Object.assign(row, pendingUpdate);
          }
          options?.onUpdate?.(table, pendingUpdate);
          return { data: limitNum === 1 ? matched[0] : matched, count: matched.length, error: null };
        }

        const matched = applyFiltersAndSort();
        const total = matched.length;
        let out = matched;
        if (rangeSlice) {
          const [from, to] = rangeSlice;
          const cap = options?.truncateAfterRow?.[table];
          const sliced = out.slice(from, to + 1);
          out = cap !== undefined && to >= cap ? sliced.slice(0, Math.max(0, cap - from)) : sliced;
        } else if (limitNum !== null) {
          out = out.slice(0, limitNum);
        }

        if (selectSpec.includes('saas_invoice_lines') && table === 'saas_invoices') {
          out = out.map((inv) => ({
            ...inv,
            saas_invoice_lines: (tables.saas_invoice_lines ?? []).filter(
              (l) => l.invoice_id === inv.id,
            ),
          }));
        }

        return {
          data: headOnly ? null : out,
          count: wantCount ? total : null,
          error: null,
        };
      };

      const chain: any = {
        select(cols: string, opts?: { count?: string; head?: boolean }) {
          selectSpec = cols;
          if (opts?.count === 'exact') wantCount = true;
          if (opts?.head) headOnly = true;
          return chain;
        },
        eq(col: string, val: any) {
          filters.push((r) => r[col] === val);
          return chain;
        },
        neq(col: string, val: any) {
          filters.push((r) => r[col] !== val);
          return chain;
        },
        in(col: string, vals: any[]) {
          const set = new Set(vals);
          filters.push((r) => set.has(r[col]));
          return chain;
        },
        not(col: string, op: string, val: any) {
          if (op === 'is' && val === null) {
            filters.push((r) => r[col] !== null && r[col] !== undefined);
          }
          return chain;
        },
        gte(col: string, val: any) {
          filters.push((r) => String(r[col] ?? '') >= String(val));
          return chain;
        },
        lt(col: string, val: any) {
          filters.push((r) => String(r[col] ?? '') < String(val));
          return chain;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderCols.push({ col, asc: opts?.ascending !== false });
          return chain;
        },
        range(from: number, to: number) {
          rangeSlice = [from, to];
          return chain;
        },
        limit(n: number) {
          limitNum = n;
          return chain;
        },
        insert: async () => ({ data: null, error: null }),
        update(patch: Record<string, any>) {
          pendingUpdate = patch;
          return chain;
        },
        maybeSingle: async () => {
          const res = await execute();
          const row = Array.isArray(res.data) ? (res.data[0] ?? null) : (res.data ?? null);
          return { data: row, error: null };
        },
        single: async () => {
          const res = await execute();
          const row = Array.isArray(res.data) ? res.data[0] : res.data;
          return { data: row ?? null, error: row ? null : { message: 'Not found' } };
        },
        then: (resolve: any, reject?: any) => execute().then(resolve, reject),
      };
      return chain;
    },
    rpc: async (name: string, params: Record<string, any>) => {
      if (options?.onRpc) return options.onRpc(name, params);
      return { data: null, error: null };
    },
  };
}

const ownerActor = {
  platformUserId: 'pu-owner',
  userId: 'u-owner',
  email: 'owner@pedehub.com',
  fullName: 'Owner',
  role: 'platform_owner' as const,
  mfaEnforced: true,
  aal: 'aal2' as const,
  isMfaVerified: true,
};

test('MVP-15 owner direct inspection: AAL2, tenant scoping, reason and durable audit', async () => {
  const selected: Array<{ table: string; columns: string }> = [];
  const predicates: Array<{ table: string; field: string; value: string }> = [];
  const audits: any[] = [];
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const db: any = {
    from(table: string) {
      if (table === 'support_access_grants') throw new Error('Owner must not create/read support grants');
      const chain: any = {
        select(columns: string) { selected.push({ table, columns }); return chain; },
        eq(field: string, value: string) { predicates.push({ table, field, value }); return chain; },
        order() { return chain; },
        limit() { return chain; },
        maybeSingle: async () => ({
          data: table === 'tenants' ? { id: tenantId } : null, error: null,
        }),
        then(resolve: any, reject?: any) {
          const data = table === 'stores'
            ? [{ id: 's-1', name: 'Loja', status: 'active' }]
            : table === 'orders'
              ? [{ id: 'o-1', order_number: 21, operational_status: 'ready' }]
              : [];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  };
  const audit: any = { record: async (record: any) => {
    audits.push(record);
    return { recorded: true, correlationId: 'inspection-test' };
  } };
  const svc = new PlatformSupportService({ getAdminClient: () => db } as any, audit);
  const result = await svc.inspectTenantAsOwner(
    ownerActor, tenantId, { reason: 'Analisar falha de pedido no tenant' }, 'test-owner-inspection',
  );
  assert.equal(result.mode, 'owner_direct');
  assert.equal(result.scope, 'read_only');
  assert.equal(result.tenantId, tenantId);
  assert.equal(result.stores.length, 1);
  assert.equal(result.recentOrders.length, 1);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'PLATFORM_OWNER_TENANT_READ_INSPECTED');
  assert.equal(audits[0].reason, 'Analisar falha de pedido no tenant');
  assert.equal(audits[0].correlationId, 'test-owner-inspection');
  for (const table of ['tenants', 'stores', 'orders']) {
    assert.ok(predicates.some(p => p.table === table && p.field === (table === 'tenants' ? 'id' : 'tenant_id') && p.value === tenantId));
  }
  assert.ok(selected.some(x => x.table === 'orders' && !x.columns.includes('customer_phone')));

  const beforeRejected = selected.length;
  await assert.rejects(
    () => svc.inspectTenantAsOwner(
      { ...ownerActor, role: 'support' as const }, tenantId, { reason: 'Tentativa de leitura direta' },
    ),
    (err: any) => err.status === 403,
  );
  await assert.rejects(
    () => svc.inspectTenantAsOwner(
      { ...ownerActor, aal: 'aal1' as const }, tenantId, { reason: 'Tentativa sem segundo fator' },
    ),
    (err: any) => err.status === 403,
  );
  await assert.rejects(
    () => svc.inspectTenantAsOwner(ownerActor, tenantId, { reason: 'curto' }),
    (err: any) => err.status === 400,
  );
  assert.equal(selected.length, beforeRejected, 'Unauthorized inspection must not query tenant data');

  const auditFailureSvc = new PlatformSupportService(
    { getAdminClient: () => db } as any,
    { record: async () => ({ recorded: false, correlationId: 'failed' }) } as any,
  );
  await assert.rejects(
    () => auditFailureSvc.inspectTenantAsOwner(
      ownerActor, tenantId, { reason: 'Testar falha obrigatoria de auditoria' },
    ),
    (err: any) => err.status === 500,
  );
});

test('MVP-15 billing tenant lookup: bounded search without embeds or bulk preload', async () => {
  const seen: Array<{ action: string; value: any }> = [];
  const db: any = {
    from(table: string) {
      assert.equal(table, 'tenants');
      const chain: any = {
        select(columns: string) { seen.push({ action: 'select', value: columns }); return chain; },
        order() { return chain; },
        limit(n: number) { seen.push({ action: 'limit', value: n }); return chain; },
        or(filter: string) { seen.push({ action: 'or', value: filter }); return chain; },
        eq(field: string, value: string) { seen.push({ action: 'eq', value: { field, value } }); return chain; },
        then(resolve: any, reject?: any) {
          return Promise.resolve({
            data: [{ id: 't-1', name: 'Kigula', slug: 'kigula', document: null, status: 'active' }],
            error: null,
          }).then(resolve, reject);
        },
      };
      return chain;
    },
  };
  const svc = new PlatformTenantsService({ getAdminClient: () => db } as any);
  assert.deepEqual(await svc.findBillingTenantOptions('a'), { items: [] });
  assert.equal(seen.length, 0, 'One character must not query the database');

  const result = await svc.findBillingTenantOptions('Kigula', 99999);
  assert.equal(result.items.length, 1);
  assert.deepEqual(seen.find(x => x.action === 'select')?.value, 'id, name, slug, document, status');
  assert.equal(seen.find(x => x.action === 'limit')?.value, 20);
  assert.ok(String(seen.find(x => x.action === 'or')?.value).includes('name.ilike.%Kigula%'));
  assert.ok(!String(seen.find(x => x.action === 'select')?.value).includes('subscriptions('));

  seen.length = 0;
  const uuid = '11111111-1111-4111-8111-111111111111';
  await svc.findBillingTenantOptions(uuid, 5);
  assert.deepEqual(seen.find(x => x.action === 'eq')?.value, { field: 'id', value: uuid });
  assert.equal(seen.find(x => x.action === 'limit')?.value, 5);
  assert.equal(seen.filter(x => x.action === 'or').length, 0);
});

test('MVP-15 MFA: platform API checks the validated bearer JWT explicitly and preserves verified AAL2', async () => {
  // A stateless Supabase server client has no stored session; omitting the JWT
  // from getAuthenticatorAssuranceLevel() would return an auth-session-missing error.
  const token = makeJwt({ aal: 'aal2', iat: Math.floor(Date.now() / 1000) });
  const checkedTokens: string[] = [];
  const mockSupabase: any = {
    validateUserToken: async () => ({ id: 'u-1', email: 'owner@pedehub.com' }),
    getClientForUser: () => ({
      auth: {
        mfa: {
          getAuthenticatorAssuranceLevel: async (jwt?: string) => {
            if (!jwt) return { data: null, error: { message: 'Auth session missing!' } };
            checkedTokens.push(jwt);
            return { data: { currentLevel: 'aal2' }, error: null };
          },
        },
      },
    }),
    getAdminClient: () => ({
      from: () => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({
          data: {
            id: 'pu-1',
            user_id: 'u-1',
            email: 'owner@pedehub.com',
            full_name: 'Owner',
            role: 'platform_owner',
            status: 'active',
            mfa_enforced: true,
            session_revoked_after: null,
          },
          error: null,
        }),
      }),
    }),
  };
  const request: any = { headers: { authorization: `Bearer ${token}` } };
  await new PlatformAuthGuard(mockSupabase).canActivate(makeExecContext(request));
  assert.deepEqual(checkedTokens, [token]);
  assert.equal(request.platformUser.aal, 'aal2');
  assert.equal(request.platformUser.isMfaVerified, true);
});

test('MVP-15 Auth & Staff negative scenarios: unreliable AAL, missing iat after revocation, and MFA/role change revocation', async () => {
  // 1) AAL error from getAuthenticatorAssuranceLevel() downgrades session to 'unknown' -> blocked at privileged guard
  const tokenWithClaim = makeJwt({ aal: 'aal2', iat: Math.floor(Date.now() / 1000) });
  const unreliableSupabase: any = {
    validateUserToken: async () => ({ id: 'u-1', email: 'owner@pedehub.com' }),
    getClientForUser: () => ({
      auth: {
        mfa: {
          getAuthenticatorAssuranceLevel: async () => ({
            data: null,
            error: { message: 'auth_mfa_unavailable' },
          }),
        },
      },
    }),
    getAdminClient: () => ({
      from: () => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({
          data: {
            id: 'pu-1',
            user_id: 'u-1',
            email: 'owner@pedehub.com',
            full_name: 'Owner',
            role: 'platform_owner',
            status: 'active',
            mfa_enforced: false,
            session_revoked_after: null,
          },
          error: null,
        }),
      }),
    }),
  };

  const authGuard = new PlatformAuthGuard(unreliableSupabase);
  const req1: any = { headers: { authorization: `Bearer ${tokenWithClaim}` } };
  await authGuard.canActivate(makeExecContext(req1));
  assert.equal(req1.platformUser.aal, 'unknown');
  assert.equal(req1.platformUser.isMfaVerified, false);

  // 2) Session revoked + JWT missing `iat` -> rejected with 401!
  const tokenNoIat = makeJwt({ aal: 'aal2' });
  const revokedNoIatSupabase: any = {
    validateUserToken: async () => ({ id: 'u-1', email: 'owner@pedehub.com' }),
    getClientForUser: () => ({}),
    getAdminClient: () => ({
      from: () => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({
          data: {
            id: 'pu-1',
            user_id: 'u-1',
            email: 'owner@pedehub.com',
            full_name: 'Owner',
            role: 'platform_owner',
            status: 'active',
            mfa_enforced: true,
            session_revoked_after: new Date().toISOString(),
          },
          error: null,
        }),
      }),
    }),
  };
  await assert.rejects(
    () => new PlatformAuthGuard(revokedNoIatSupabase).canActivate(
      makeExecContext({ headers: { authorization: `Bearer ${tokenNoIat}` } }),
    ),
    (err: any) => err.status === 401,
  );

  // 3) PlatformStaffService.updateStaff forces session_revoked_after when mfaEnforced changes even with revokeSessions=false
  const recordedUpdates: Array<{ table: string; patch: Record<string, any> }> = [];
  const staffDb = makeInMemoryDb(
    {
      platform_users: [
        {
          id: 'pu-target',
          user_id: 'u-target',
          email: 'staff@pedehub.com',
          full_name: 'Staff',
          role: 'support',
          status: 'active',
          mfa_enforced: true,
          session_revoked_after: null,
        },
        {
          id: 'pu-owner',
          user_id: 'u-owner',
          email: 'owner@pedehub.com',
          full_name: 'Owner',
          role: 'platform_owner',
          status: 'active',
          mfa_enforced: true,
          session_revoked_after: null,
        },
      ],
    },
    { onUpdate: (table, patch) => recordedUpdates.push({ table, patch }) },
  );

  const staffSvc = new PlatformStaffService(
    { getAdminClient: () => staffDb } as any,
    new PlatformAuditService({ getAdminClient: () => staffDb } as any),
  );

  await staffSvc.updateStaff(ownerActor, 'pu-target', {
    mfaEnforced: false,
    revokeSessions: false,
    reason: 'Teste de revogação obrigatória ao alterar MFA',
  });
  assert.ok(recordedUpdates.some((u) => typeof u.patch.session_revoked_after === 'string'));
});

test('MVP-15 Billing exhaustiveness: paginates >2,500 multi-store orders & >1,000 commission entries cleanly and rejects truncated queries', async () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const storeIds = [
    '11111111-aaaa-4111-8111-000000000001',
    '11111111-aaaa-4111-8111-000000000002',
    '11111111-aaaa-4111-8111-000000000003',
  ];

  // 2,505 orders across 3 stores (exceeding default 1,000 limit by >2.5x)
  const orders = Array.from({ length: 2505 }, (_, i) => ({
    id: `ord-${String(i).padStart(4, '0')}`,
    tenant_id: tenantId,
    store_id: storeIds[i % 3]!,
    source: 'storefront',
    operational_status: 'delivered',
    payment_status: 'paid',
    subtotal_cents: 1234,
    delivery_fee_cents: 100,
    discount_cents: 0,
    service_fee_cents: 0,
    payment_processing_fee_cents: 0,
    total_cents: 1334,
    created_at: `2026-11-10T${String(10 + (i % 10)).padStart(2, '0')}:00:00.000Z`,
    updated_at: '2026-11-10T10:00:00.000Z',
  }));

  // 1,250 accrued pix commission entries -> 25,000 cents
  const commissionEntries = Array.from({ length: 1250 }, (_, i) => ({
    id: `ce-${String(i).padStart(4, '0')}`,
    tenant_id: tenantId,
    entry_type: 'accrued',
    amount_cents: 20,
    provider_code: 'mercado_pago',
    created_at: '2026-11-10T12:00:00.000Z',
  }));

  const subscriptionRow = {
    id: 'sub-1',
    tenant_id: tenantId,
    status: 'active',
    created_at: '2026-01-01T00:00:00Z',
    plan_versions: {
      id: 'pv-1',
      plan_code: 'hybrid_pro',
      version: 1,
      model: 'hybrid_composed',
      currency: 'BRL',
      billing_cycle: 'monthly',
      base_fee_cents: 10000,
      tiers: [
        { fromCents: 0, upToCents: 1_000_000, monthlyFeeCents: 5000 },
        { fromCents: 1_000_000, upToCents: null, monthlyFeeCents: 15000 },
      ],
      addons: [],
      usage_rules: [],
      module_keys: ['core_saas', 'orders'],
      limits: {},
      eligible_revenue_rule: {
        ruleVersion: 1,
        competenceEvent: 'order_created',
        includedOrigins: ['storefront', 'pos'],
        includedStatuses: ['delivered'],
        refundPolicy: 'subtract_refunds',
        subtractRefunds: true,
        includeDeliveryFee: true,
        subtractDiscounts: true,
        includeServiceFee: false,
        deductPaymentFees: false,
        calculationMode: 'net_eligible',
        timezone: 'America/Sao_Paulo',
      },
      effective_from: '2026-01-01T00:00:00Z',
    },
    plans: { id: 'p-1', code: 'hybrid_pro' },
  };

  const rpcCalls: Array<Record<string, any>> = [];
  const db = makeInMemoryDb(
    {
      subscriptions: [subscriptionRow],
      subscription_addons: [],
      stores: storeIds.map((id) => ({ id, tenant_id: tenantId, status: 'active' })),
      tenant_memberships: [{ id: 'tm-1', tenant_id: tenantId, status: 'active' }],
      orders,
      payment_events: [],
      payment_charges: [],
      payment_records: [],
      platform_commission_entries: commissionEntries,
      saas_invoices: Array.from({ length: 1050 }, (_, i) => ({
        id: `inv-${String(i).padStart(4, '0')}`,
        competence: '2026-11',
        status: 'paid',
        total_cents: 1000,
        subtotal_cents: 1000,
        is_current: true,
        created_at: '2026-11-15T10:00:00.000Z',
      })),
      saas_invoice_lines: [],
      platform_commission_rules: [],
      platform_settings: [{ id: 'default', external_billing_enabled: false, auto_charge_enabled: false, pix_split_enabled: false }],
    },
    {
      onRpc: (_name, params) => {
        rpcCalls.push(params);
        return { data: { invoiceId: 'inv-generated', invoiceNumber: 'PEDE-202611-R1', totalCents: params.p_total_cents }, error: null };
      },
    },
  );

  const billingSvc = new PlatformBillingService(
    { getAdminClient: () => db } as any,
    new PlatformAuditService({ getAdminClient: () => db } as any),
  );

  await billingSvc.generateOrRecalculateInvoice(ownerActor, {
    tenantId,
    competence: '2026-11',
  });

  const rpcParams = rpcCalls[0];
  assert.ok(rpcParams);
  assert.equal(rpcParams.p_included_order_count, 2505);
  assert.equal(rpcParams.p_eligible_revenue_cents, 2505 * 1334); // 3,341,670 cents (>1M tier)
  assert.equal(rpcParams.p_by_store[storeIds[0]!], 835 * 1334);
  assert.equal(rpcParams.p_by_store[storeIds[1]!], 835 * 1334);
  assert.equal(rpcParams.p_by_store[storeIds[2]!], 835 * 1334);
  assert.equal(rpcParams.p_subtotal_cents, 10000 + 15000);
  assert.ok(rpcParams.p_lines.every((line: { lineCategory: string }) => line.lineCategory !== 'pix_commission'));
  assert.equal(rpcParams.p_statement_memo.completeness.totalFetchedOrders, 2505);
  assert.equal(rpcParams.p_statement_memo.completeness.pagesFetched, 45); // 6 páginas de pedidos + 13 chunks x 3 tabelas de pagamento/reembolso

  // Finance overview must also sum ALL 1,050 invoices and ALL 1,250 commission entries (>1,000 rows)
  const overview = await billingSvc.getPlatformFinanceOverview('2026-11');
  assert.equal(overview.platformRevenue.totalPaidCents, 1_050_000);
  assert.equal(overview.platformRevenue.competenceTotalCents, 1_050_000);
  assert.equal(overview.pixCommissionLedger.accruedCents, 25_000);

  // Truncated DB result MUST fail closed instead of issuing partial invoice!
  const truncatedDb = makeInMemoryDb(
    {
      subscriptions: [subscriptionRow],
      subscription_addons: [],
      stores: storeIds.map((id) => ({ id, tenant_id: tenantId, status: 'active' })),
      tenant_memberships: [{ id: 'tm-1', tenant_id: tenantId, status: 'active' }],
      orders,
      payment_events: [],
      payment_charges: [],
      payment_records: [],
      platform_commission_entries: [],
    },
    { truncateAfterRow: { orders: 1200 } },
  );
  const brokenBillingSvc = new PlatformBillingService(
    { getAdminClient: () => truncatedDb } as any,
    new PlatformAuditService({ getAdminClient: () => truncatedDb } as any),
  );
  await assert.rejects(
    () => brokenBillingSvc.generateOrRecalculateInvoice(ownerActor, { tenantId, competence: '2026-11' }),
    (err: any) => err.status === 500,
  );
});

test('MVP-15 Billing refunds & competenceEvent: partial/post-sale refunds without double counting, unpaid cancel non-invention, timezones & marketplaces', async () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const storeId = '11111111-aaaa-4111-8111-000000000001';

  const makeSub = (competenceEvent: 'order_created' | 'payment_confirmed', timezone: string) => ({
    id: 'sub-1',
    tenant_id: tenantId,
    status: 'active',
    created_at: '2026-01-01T00:00:00Z',
    plan_versions: {
      id: 'pv-1',
      plan_code: 'pro',
      version: 1,
      model: 'fixed',
      currency: 'BRL',
      billing_cycle: 'monthly',
      base_fee_cents: 0,
      tiers: [{ fromCents: 0, upToCents: null, monthlyFeeCents: 10000 }],
      addons: [],
      usage_rules: [],
      module_keys: ['core_saas'],
      limits: {},
      eligible_revenue_rule: {
        ruleVersion: 2,
        competenceEvent,
        includedOrigins: ['storefront', 'pos', 'marketplace'],
        includedStatuses: ['delivered'],
        refundPolicy: 'subtract_refunds',
        subtractRefunds: true,
        includeDeliveryFee: true,
        subtractDiscounts: true,
        includeServiceFee: false,
        deductPaymentFees: false,
        calculationMode: 'net_eligible',
        timezone,
      },
      effective_from: '2026-01-01T00:00:00Z',
    },
    plans: { id: 'p-1', code: 'pro' },
  });

  const orders = [
    // o-unpaid-cancel: canceled operationally without payment -> refundedCents MUST stay 0 (never invent refund!)
    {
      id: 'o-unpaid-cancel',
      tenant_id: tenantId,
      store_id: storeId,
      source: 'storefront',
      operational_status: 'canceled',
      payment_status: 'pending',
      subtotal_cents: 9000,
      delivery_fee_cents: 500,
      discount_cents: 0,
      total_cents: 9500,
      created_at: '2026-11-05T14:00:00Z',
    },
    // o-partial-pix: delivered 10000c, partial Pix refund 3500c in payment_charges (even post-sale) -> eligible 6500c
    {
      id: 'o-partial-pix',
      tenant_id: tenantId,
      store_id: storeId,
      source: 'storefront',
      operational_status: 'delivered',
      payment_status: 'paid',
      subtotal_cents: 10000,
      delivery_fee_cents: 0,
      discount_cents: 0,
      total_cents: 10000,
      created_at: '2026-11-05T15:00:00Z',
    },
    // o-full-mirrored: full Pix refund recorded in BOTH payment_charges (8000c) AND payment_events (8000c) -> NO double counting (8000c!)
    {
      id: 'o-full-mirrored',
      tenant_id: tenantId,
      store_id: storeId,
      source: 'storefront',
      operational_status: 'delivered',
      payment_status: 'refunded',
      subtotal_cents: 8000,
      delivery_fee_cents: 0,
      discount_cents: 0,
      total_cents: 8000,
      created_at: '2026-11-06T12:00:00Z',
    },
    // o-post-sale-manual: delivered 5000c with post-sale manual refund 2000c in payment_events -> eligible 3000c
    {
      id: 'o-post-sale-manual',
      tenant_id: tenantId,
      store_id: storeId,
      source: '99food',
      operational_status: 'delivered',
      payment_status: 'paid',
      subtotal_cents: 5000,
      delivery_fee_cents: 0,
      discount_cents: 0,
      total_cents: 5000,
      created_at: '2026-11-07T12:00:00Z',
    },
    // o-cross-month-boundary: created Oct 31 23:30 -03:00 (Nov 01 02:30Z), payment confirmed Nov 01 03:30Z (Nov 01 00:30 -03:00)
    // - In America/Sao_Paulo under 'order_created': Oct (`2026-10`), NOT Nov
    // - In America/Sao_Paulo under 'payment_confirmed': Nov (`2026-11`), total 4000c!
    {
      id: 'o-cross-month-boundary',
      tenant_id: tenantId,
      store_id: storeId,
      source: 'storefront',
      operational_status: 'delivered',
      payment_status: 'paid',
      subtotal_cents: 4000,
      delivery_fee_cents: 0,
      discount_cents: 0,
      total_cents: 4000,
      created_at: '2026-11-01T02:30:00.000Z',
    },
  ];

  const paymentEvents = [
    { id: 'pe-confirm-1', tenant_id: tenantId, order_id: 'o-partial-pix', action: 'confirm', amount_cents: 10000, created_at: '2026-11-05T15:01:00Z' },
    { id: 'pe-confirm-2', tenant_id: tenantId, order_id: 'o-full-mirrored', action: 'confirm', amount_cents: 8000, created_at: '2026-11-06T12:01:00Z' },
    { id: 'pe-confirm-3', tenant_id: tenantId, order_id: 'o-post-sale-manual', action: 'confirm', amount_cents: 5000, created_at: '2026-11-07T12:01:00Z' },
    { id: 'pe-confirm-4', tenant_id: tenantId, order_id: 'o-cross-month-boundary', action: 'confirm', amount_cents: 4000, created_at: '2026-11-01T03:30:00Z' },
    // Mirrored refund for o-full-mirrored (must not double count with payment_charges.refunded_cents=8000!)
    { id: 'pe-ref-mirrored', tenant_id: tenantId, order_id: 'o-full-mirrored', action: 'refund', amount_cents: 8000, created_at: '2026-11-08T10:00:00Z' },
    // Post-sale refund in Dec for Nov order (recalculated competence still captures it!)
    { id: 'pe-ref-manual', tenant_id: tenantId, order_id: 'o-post-sale-manual', action: 'refund', amount_cents: 2000, created_at: '2026-12-02T10:00:00Z' },
  ];

  const paymentCharges = [
    { id: 'pc-1', tenant_id: tenantId, order_id: 'o-partial-pix', status: 'partially_refunded', refunded_cents: 3500, confirmed_at: '2026-11-05T15:01:00Z', created_at: '2026-11-05T15:00:00Z' },
    { id: 'pc-2', tenant_id: tenantId, order_id: 'o-full-mirrored', status: 'refunded', refunded_cents: 8000, confirmed_at: '2026-11-06T12:01:00Z', created_at: '2026-11-06T12:00:00Z' },
  ];

  let lastRpc: Record<string, any> | null = null;
  const runCase = async (competenceEvent: 'order_created' | 'payment_confirmed') => {
    const db = makeInMemoryDb(
      {
        subscriptions: [makeSub(competenceEvent, 'America/Sao_Paulo')],
        subscription_addons: [],
        stores: [{ id: storeId, tenant_id: tenantId, status: 'active' }],
        tenant_memberships: [{ id: 'tm-1', tenant_id: tenantId, status: 'active' }],
        orders,
        payment_events: paymentEvents,
        payment_charges: paymentCharges,
        payment_records: [],
        platform_commission_entries: [],
      },
      {
        onRpc: (_name, params) => {
          lastRpc = params;
          return { data: { invoiceId: 'inv-1' }, error: null };
        },
      },
    );
    const svc = new PlatformBillingService(
      { getAdminClient: () => db } as any,
      new PlatformAuditService({ getAdminClient: () => db } as any),
    );
    await svc.generateOrRecalculateInvoice(ownerActor, { tenantId, competence: '2026-11' });
    return lastRpc!;
  };

  // order_created (Sao Paulo): o-cross-month-boundary fell in Oct (`02:30Z` = `23:30 -03:00` Oct 31)
  // Included orders: o-partial-pix (10000-3500=6500) + o-full-mirrored (8000-8000=0) + o-post-sale-manual (5000-2000=3000) = 9500
  // Refunds total = 3500 + 8000 + 2000 = 13500 (o-unpaid-cancel contributed 0!)
  const createdRes = await runCase('order_created');
  assert.equal(createdRes.p_refunds_cents, 13500);
  assert.equal(createdRes.p_eligible_revenue_cents, 9500);

  // payment_confirmed (Sao Paulo): o-cross-month-boundary was confirmed at `03:30Z` (`00:30 -03:00` Nov 01), so +4000 = 13500!
  const confirmedRes = await runCase('payment_confirmed');
  assert.equal(confirmedRes.p_eligible_revenue_cents, 13500);
  assert.equal(confirmedRes.p_statement_memo.competenceEvent, 'payment_confirmed');
});

test('MVP-15 Support & Manual mark_paid hardening: grant store scoping, x-store-id membership check, internal attachment block, and manual payment metadata', async () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const store1 = '11111111-aaaa-4111-8111-000000000001';
  const store2 = '11111111-aaaa-4111-8111-000000000002';

  // 1) Support grant with store_id must filter BOTH stores AND orders
  const supportDb = makeInMemoryDb({
    support_access_grants: [
      {
        id: 'g-store1',
        tenant_id: tenantId,
        store_id: store1,
        requested_by_platform_user_id: 'pu-sup',
        approved_by_platform_user_id: 'pu-owner',
        scope: 'read_only',
        reason: 'Diagnóstico restrito à loja 1',
        ticket_id: null,
        status: 'approved',
        approved_at: new Date(Date.now() - 60_000).toISOString(),
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        revoked_at: null,
      },
    ],
    stores: [
      { id: store1, tenant_id: tenantId, name: 'Loja 1', slug: 'loja-1', status: 'active', created_at: '2026-01-01T00:00:00Z' },
      { id: store2, tenant_id: tenantId, name: 'Loja 2 Privada', slug: 'loja-2', status: 'active', created_at: '2026-01-02T00:00:00Z' },
    ],
    orders: [
      { id: 'o-s1', tenant_id: tenantId, store_id: store1, order_number: 1, source: 'storefront', operational_status: 'delivered', payment_status: 'paid', created_at: '2026-11-10T00:00:00Z' },
      { id: 'o-s2', tenant_id: tenantId, store_id: store2, order_number: 2, source: 'storefront', operational_status: 'delivered', payment_status: 'paid', created_at: '2026-11-10T00:00:00Z' },
    ],
  });

  const pSupportSvc = new PlatformSupportService(
    { getAdminClient: () => supportDb } as any,
    new PlatformAuditService({ getAdminClient: () => supportDb } as any),
  );
  const inspected = await pSupportSvc.inspectTenantWithGrant(
    { ...ownerActor, platformUserId: 'pu-sup', role: 'support' },
    tenantId,
    'g-store1',
  );
  assert.deepEqual(inspected.stores.map((s: any) => s.id), [store1]);
  assert.deepEqual(inspected.recentOrders.map((o: any) => o.id), ['o-s1']);

  // 2) SupportController/SupportService: x-store-id enforces store_memberships for non-owner/admin and hides internal note attachments
  const tenantSupportDb = makeInMemoryDb({
    stores: [
      { id: store1, tenant_id: tenantId, status: 'active' },
      { id: store2, tenant_id: tenantId, status: 'active' },
    ],
    store_memberships: [{ id: 'sm-1', store_id: store1, user_id: 'u-staff', status: 'active' }],
    support_tickets: [{ id: 'tk-1', tenant_id: tenantId, status: 'open' }],
    support_ticket_messages: [
      { id: 'msg-pub', ticket_id: 'tk-1', tenant_id: tenantId, visibility: 'public', body: 'Resposta pública', created_at: '2026-11-10T01:00:00Z' },
      { id: 'msg-int', ticket_id: 'tk-1', tenant_id: tenantId, visibility: 'internal_note', body: 'Nota interna', created_at: '2026-11-10T02:00:00Z' },
    ],
    support_ticket_attachments: [
      { id: 'att-pub', ticket_id: 'tk-1', tenant_id: tenantId, message_id: 'msg-pub', uploaded_by_type: 'platform_user', file_name: 'pub.txt', content_type: 'text/plain', size_bytes: 10, storage_path: 't/pub.txt', created_at: '2026-11-10T01:00:00Z' },
      { id: 'att-int', ticket_id: 'tk-1', tenant_id: tenantId, message_id: 'msg-int', uploaded_by_type: 'platform_user', file_name: 'interno.txt', content_type: 'text/plain', size_bytes: 10, storage_path: 't/int.txt', created_at: '2026-11-10T02:00:00Z' },
    ],
  });

  const tenantSupportSvc = new SupportService(
    { getAdminClient: () => tenantSupportDb } as any,
    new PlatformAuditService({ getAdminClient: () => tenantSupportDb } as any),
  );

  // User without store_memberships on store2 -> 403
  await assert.rejects(
    () =>
      tenantSupportSvc.createTenantTicket(
        tenantId,
        store2,
        'u-staff',
        { subject: 'Erro na loja 2', description: 'Tentativa sem vínculo nesta loja.', category: 'other', priority: 'normal' },
        'staff',
      ),
    (err: any) => err.status === 403,
  );

  // Tenant ticket detail MUST NOT leak internal_note attachment!
  const tkDetail = await tenantSupportSvc.getTenantTicketDetail(tenantId, 'tk-1');
  assert.deepEqual(tkDetail.attachments.map((a: any) => a.id), ['att-pub']);
  await assert.rejects(
    () => tenantSupportSvc.getTenantAttachmentDownloadUrl(tenantId, 'tk-1', 'att-int'),
    (err: any) => err.status === 404,
  );

  // 3) Manual mark_paid requires evidence and explicitly marks bankSettlementVerified = false
  const invoiceDb = makeInMemoryDb({
    saas_invoices: [
      {
        id: 'inv-manual',
        tenant_id: tenantId,
        status: 'issued',
        calculation_memo: { formulaVersion: '1' },
      },
    ],
  }, {
    onRpc: (name, args) => {
      assert.equal(name, 'review_saas_invoice_controlled');
      assert.equal(args.p_received_cents, 9900);
      return { data: {
        status: 'paid',
        calculation_memo: { manualPaymentConfirmation: {
          confirmationType: 'manual_platform_review', bankSettlementVerified: false, evidenceRef: args.p_evidence,
        } },
      }, error: null };
    },
  });
  const billingSvc = new PlatformBillingService(
    { getAdminClient: () => invoiceDb } as any,
    new PlatformAuditService({ getAdminClient: () => invoiceDb } as any),
  );

  await assert.rejects(
    () =>
      billingSvc.reviewInvoice(ownerActor, 'inv-manual', {
        action: 'mark_paid',
        reason: 'Tentativa sem protocolo',
      }),
    (err: any) => err.status === 400,
  );

  const paidManual: any = await billingSvc.reviewInvoice(ownerActor, 'inv-manual', {
    action: 'mark_paid',
    reason: 'Recebimento conferido em extrato avulso',
    manualEvidenceRef: 'PROTOCOLO-EXT-20261122',
    manualReceivedCents: 9900,
  });
  assert.equal(paidManual.status, 'paid');
  assert.equal(paidManual.calculation_memo.manualPaymentConfirmation.confirmationType, 'manual_platform_review');
  assert.equal(paidManual.calculation_memo.manualPaymentConfirmation.bankSettlementVerified, false);
  assert.equal(paidManual.calculation_memo.manualPaymentConfirmation.evidenceRef, 'PROTOCOLO-EXT-20261122');
});

test('MVP-15 MFA hard enforcement: privileged operations ALWAYS require AAL2 even when PLATFORM_MFA_REQUIRED=false', () => {
  class SecureController {
    privileged() {}
    nonPrivileged() {}
  }
  RequirePlatformPermissions(PlatformPermissions.BILLING_MANAGE)(
    SecureController.prototype,
    'privileged',
    Object.getOwnPropertyDescriptor(SecureController.prototype, 'privileged')!,
  );
  RequirePlatformPermissions(PlatformPermissions.TENANTS_VIEW)(
    SecureController.prototype,
    'nonPrivileged',
    Object.getOwnPropertyDescriptor(SecureController.prototype, 'nonPrivileged')!,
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

  const prevMfa = process.env.PLATFORM_MFA_REQUIRED;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAppEnv = process.env.APP_ENV;
  try {
    // Even with PLATFORM_MFA_REQUIRED=false in development/test, privileged op MUST fail without AAL2
    process.env.PLATFORM_MFA_REQUIRED = 'false';
    process.env.NODE_ENV = 'development';
    delete process.env.APP_ENV;
    assert.equal(isNonPrivilegedMfaBypassAllowedLocalOnly(process.env), true);

    assert.throws(
      () =>
        guard.canActivate(
          makeExecContext(
            { platformUser: { role: 'finance', mfaEnforced: false, aal: 'aal1' } },
            SecureController.prototype.privileged,
          ),
        ),
      (err: any) => err.status === 403 && err.getResponse()?.code === 'MFA_REQUIRED',
    );

    // Non-privileged mfaEnforced route can only be relaxed in local dev/test
    assert.equal(
      guard.canActivate(
        makeExecContext(
          { platformUser: { role: 'support', mfaEnforced: true, aal: 'aal1' } },
          SecureController.prototype.nonPrivileged,
        ),
      ),
      true,
    );

    // In production (NODE_ENV=production or APP_ENV=production), PLATFORM_MFA_REQUIRED=false is IMPOSSIBLE everywhere!
    process.env.NODE_ENV = 'production';
    assert.equal(isNonPrivilegedMfaBypassAllowedLocalOnly(process.env), false);
    assert.throws(
      () =>
        guard.canActivate(
          makeExecContext(
            { platformUser: { role: 'support', mfaEnforced: true, aal: 'aal1' } },
            SecureController.prototype.nonPrivileged,
          ),
        ),
      (err: any) => err.status === 403 && err.getResponse()?.code === 'MFA_REQUIRED',
    );
    assert.throws(
      () =>
        guard.canActivate(
          makeExecContext(
            { platformUser: { role: 'platform_owner', mfaEnforced: false, aal: 'aal1' } },
            SecureController.prototype.privileged,
          ),
        ),
      (err: any) => err.status === 403 && err.getResponse()?.code === 'MFA_REQUIRED',
    );

    // Even if NODE_ENV=test, APP_ENV=production or APP_ENV=staging blocks bypass
    process.env.NODE_ENV = 'test';
    process.env.APP_ENV = 'production';
    assert.equal(isNonPrivilegedMfaBypassAllowedLocalOnly(process.env), false);
    assert.equal(
      isNonPrivilegedMfaBypassAllowedLocalOnly({
        PLATFORM_MFA_REQUIRED: 'false',
        NODE_ENV: 'test',
        APP_ENV: 'staging',
      }),
      false,
    );
  } finally {
    if (prevMfa === undefined) delete process.env.PLATFORM_MFA_REQUIRED;
    else process.env.PLATFORM_MFA_REQUIRED = prevMfa;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prevAppEnv;
  }
});

test('MVP-15 fetchAllPaginated completeness guard: rejects missing count, page-limit truncation and count divergence', async () => {
  // 1) Missing exact count -> fails closed instead of terminating silently!
  await assert.rejects(
    () =>
      fetchAllPaginated(async () => ({ data: [{ id: '1' }], count: null, error: null }), {
        pageSize: 500,
        label: 'orders_no_count',
      }),
    (err: any) => err.status === 500 && /Contagem exata indisponível/i.test(err.message),
  );

  await assert.rejects(
    () =>
      fetchAllPaginated(async () => ({ data: [], count: undefined, error: null }), {
        pageSize: 500,
        label: 'orders_undefined_count',
      }),
    (err: any) => err.status === 500,
  );

  // 2) Truncation below pageSize (e.g. server max-rows cap=200 when pageSize=500 and count=600)
  await assert.rejects(
    () =>
      fetchAllPaginated(
        async (from) => ({
          data: from === 0 ? Array.from({ length: 200 }, (_, i) => ({ id: i })) : [],
          count: 600,
          error: null,
        }),
        { pageSize: 500, label: 'orders_truncated_cap' },
      ),
    (err: any) => err.status === 500 && /truncada/i.test(err.message),
  );

  // 3) Divergence between expected count across pages (600 on page 1, 603 on page 2)
  await assert.rejects(
    () =>
      fetchAllPaginated(
        async (from) => ({
          data: Array.from({ length: 500 }, (_, i) => ({ id: from + i })),
          count: from === 0 ? 600 : 603,
          error: null,
        }),
        { pageSize: 500, label: 'orders_count_drift' },
      ),
    (err: any) => err.status === 500 && /inconsistente/i.test(err.message),
  );

  // 4) Returned rows exceed expectedCount -> fails closed
  await assert.rejects(
    () =>
      fetchAllPaginated(
        async () => ({
          data: [{ id: 1 }, { id: 2 }, { id: 3 }],
          count: 2,
          error: null,
        }),
        { pageSize: 500, label: 'orders_overflow' },
      ),
    (err: any) => err.status === 500 && /Divergência/i.test(err.message),
  );
});

test('MVP-15 payment_confirmed competence: never treats created_at as authoritative confirmation and handles monthly boundaries + legacy reconciliation policy', async () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const storeId = '11111111-aaaa-4111-8111-000000000001';
  const { eligibleRevenueRuleV2Schema, getCompetenceBoundsUtc, computeDetailedEligibleRevenue } =
    await import('@saas/contracts');

  const orders = [
    // o-legacy-oct: created Oct 31 23:30 -03:00 (`2026-11-01T02:30Z`), marked paid in DB, NO confirm event/charge -> MUST NOT pretend created_at is payment_confirmed!
    {
      id: 'o-legacy-oct',
      tenant_id: tenantId,
      store_id: storeId,
      source: 'storefront',
      operational_status: 'delivered',
      payment_status: 'paid',
      subtotal_cents: 7000,
      delivery_fee_cents: 0,
      discount_cents: 0,
      total_cents: 7000,
      created_at: '2026-11-01T02:30:00.000Z',
    },
    // o-oct-created-nov-confirmed: created Oct 31 23:45 -03:00 (`2026-11-01T02:45Z`), confirmed Nov 01 00:05 -03:00 (`2026-11-01T03:05Z`) -> belongs ONLY to Nov!
    {
      id: 'o-oct-created-nov-confirmed',
      tenant_id: tenantId,
      store_id: storeId,
      source: 'storefront',
      operational_status: 'delivered',
      payment_status: 'paid',
      subtotal_cents: 4500,
      delivery_fee_cents: 0,
      discount_cents: 0,
      total_cents: 4500,
      created_at: '2026-11-01T02:45:00.000Z',
    },
    // o-nov-confirmed-dec-refunded: created Nov 30 23:50 -03:00 (`2026-12-01T02:50Z`), confirmed Nov 30 23:55 -03:00 (`2026-12-01T02:55Z`), refunded Dec 02 -> belongs ONLY to Nov!
    {
      id: 'o-nov-confirmed-dec-refunded',
      tenant_id: tenantId,
      store_id: storeId,
      source: 'storefront',
      operational_status: 'delivered',
      payment_status: 'refunded',
      subtotal_cents: 6000,
      delivery_fee_cents: 0,
      discount_cents: 0,
      total_cents: 6000,
      created_at: '2026-12-01T02:50:00.000Z',
    },
  ];

  const paymentEvents = [
    {
      id: 'pe-c1',
      tenant_id: tenantId,
      order_id: 'o-oct-created-nov-confirmed',
      action: 'confirm',
      amount_cents: 4500,
      created_at: '2026-11-01T03:05:00.000Z',
    },
    {
      id: 'pe-c2',
      tenant_id: tenantId,
      order_id: 'o-nov-confirmed-dec-refunded',
      action: 'confirm',
      amount_cents: 6000,
      created_at: '2026-12-01T02:55:00.000Z',
    },
    {
      id: 'pe-r2',
      tenant_id: tenantId,
      order_id: 'o-nov-confirmed-dec-refunded',
      action: 'refund',
      amount_cents: 1500,
      created_at: '2026-12-02T14:00:00.000Z',
    },
  ];

  const db = makeInMemoryDb({
    orders,
    payment_events: paymentEvents,
    payment_charges: [],
    payment_records: [],
  });

  // 1) Default policy ('exclude_for_reconciliation'): October excludes legacy paid order without confirm timestamp and exposes reconciliation alert
  const strictRule = eligibleRevenueRuleV2Schema.parse({
    ruleVersion: 3,
    competenceEvent: 'payment_confirmed',
    timezone: 'America/Sao_Paulo',
  });
  const octRes = await loadCompetenceOrdersAndRefunds(
    db,
    tenantId,
    getCompetenceBoundsUtc('2026-10', 'America/Sao_Paulo'),
    strictRule,
  );
  const octRev = computeDetailedEligibleRevenue(octRes.rows, strictRule);
  assert.equal(octRev.eligibleCents, 0);
  assert.equal(octRev.excludedOrderCount, 1);
  assert.equal(octRev.exclusionsSummary.missing_payment_confirmation_timestamp?.count, 1);
  assert.equal(octRev.exclusionsSummary.missing_payment_confirmation_timestamp?.amountCents, 7000);
  assert.equal(octRes.auditMeta.reconciliation.missingPaymentTimestampCount, 1);
  assert.equal(octRes.auditMeta.reconciliation.actionRequired, 'reconcile_payment_confirmation_timestamps');

  // 2) November includes BOTH boundary-confirmed orders (4500 + (6000 - 1500) = 9000) and zero in December!
  const novRes = await loadCompetenceOrdersAndRefunds(
    db,
    tenantId,
    getCompetenceBoundsUtc('2026-11', 'America/Sao_Paulo'),
    strictRule,
  );
  const novRev = computeDetailedEligibleRevenue(novRes.rows, strictRule);
  assert.equal(novRev.eligibleCents, 9000);
  assert.equal(novRev.refundsCents, 1500);
  assert.equal(novRes.auditMeta.reconciliation.missingPaymentTimestampCount, 0);

  const decRes = await loadCompetenceOrdersAndRefunds(
    db,
    tenantId,
    getCompetenceBoundsUtc('2026-12', 'America/Sao_Paulo'),
    strictRule,
  );
  const decRev = computeDetailedEligibleRevenue(decRes.rows, strictRule);
  assert.equal(decRev.eligibleCents, 0);

  // 3) Explicit legacy opt-in versioned policy ('include_by_order_created_at_legacy') includes legacy order only when explicitly configured and audited
  const legacyRule = eligibleRevenueRuleV2Schema.parse({
    ruleVersion: 4,
    competenceEvent: 'payment_confirmed',
    unconfirmedPaymentTimestampPolicy: 'include_by_order_created_at_legacy',
    timezone: 'America/Sao_Paulo',
  });
  const octLegacyRes = await loadCompetenceOrdersAndRefunds(
    db,
    tenantId,
    getCompetenceBoundsUtc('2026-10', 'America/Sao_Paulo'),
    legacyRule,
  );
  const octLegacyRev = computeDetailedEligibleRevenue(octLegacyRes.rows, legacyRule);
  assert.equal(octLegacyRev.eligibleCents, 7000);
  assert.equal(octLegacyRes.auditMeta.reconciliation.includedLegacyByCreatedAtCount, 1);
  assert.equal(octLegacyRev.memo.unconfirmedPaymentTimestampPolicy, 'include_by_order_created_at_legacy');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { collectRouteGuards } from './route-guard-inventory.js';

/**
 * Authorization regression net (MVP-16A). Every HTTP route must be guarded, except an explicit allowlist of
 * routes whose authentication is NOT a bearer session. Adding a new public route fails this test until it is
 * reviewed and listed here with its alternative control.
 */
const PUBLIC_BY_DESIGN: Record<string, string> = {
  'GET /public/commercial/plans': 'read-only explicit projection of public active monthly effective plan terms; no tenant data; IP rate limit',
  'POST /public/integrations/99food/webhook': 'provider signature (didi-header-sign) + idempotency',
  'POST /public/integrations/99food/webhook/:connectionId': 'provider signature + connection secret + idempotency',
  'POST /public/payments/webhooks/mercado-pago': 'x-signature HMAC + replay window + idempotency',
  'POST /public/saas-billing/webhooks/mercado-pago': 'x-signature HMAC + authenticated provider lookup + invoice identity reconciliation + atomic idempotency',
  'GET /platform/assistance/gateway/read': 'assisted-session token validated by SECURITY DEFINER RPC (MVP-15B.2)',
  'POST /platform/assistance/gateway/exchange': 'one-time handoff token validated by RPC',
  'POST /platform/assistance/gateway/context': 'assisted-session token validated by RPC',
  'POST /platform/assistance/gateway/exit': 'assisted-session token validated by RPC',
  'POST /platform/assistance/edit-gateway/exchange': 'one-time handoff token + consent validated by RPC (MVP-15B.3)',
  'POST /platform/assistance/edit-gateway/context': 'edit-session token validated by RPC',
  'POST /platform/assistance/edit-gateway/exit': 'edit-session token validated by RPC',
  'GET /platform/assistance/edit-gateway/read': 'edit-session token validated by RPC',
  'POST /platform/assistance/edit-gateway/mutate': 'edit-session token + consent scope validated by RPC',
  'POST /platform/assistance/edit-gateway/image/:productId': 'edit-session token + consent scope validated by RPC',
  'DELETE /platform/assistance/edit-gateway/image/:productId': 'edit-session token + consent scope validated by RPC',
  'GET /platform/assistance/edit-gateway/import-template': 'direct edit-session token validated by RPC + gateway secret',
  'POST /platform/assistance/edit-gateway/import-preview': 'direct edit-session token validated by RPC + gateway secret',
  'POST /platform/assistance/edit-gateway/import-preview-media': 'direct edit-session token validated by RPC + gateway secret',
  'GET /team/invitations/preview': 'single-use invitation token; returns minimal preview',
  'POST /notifications/native/devices/revoke-capability': '256-bit installation capability + exact-generation RPC; revoke only, boolean response, IP rate limit; no identity or commercial access',
  'GET /print-agent/config': 'public bootstrap returns only the non-secret API base URL; no agent token or tenant data',
  'POST /print-agent/pairing/exchange': 'single-use cryptographic pairingCode (SHA-256) with 5-min TTL; validates active membership and PRINTING_MANAGE before issuing Android agent credential',
};

const key = (r: { method: string; basePath: string; path: string }) => `${r.method} /${r.basePath}/${r.path}`.replace(/\/+/g, '/').replace(/\/$/, '');

test('every route is guarded or is in the reviewed allowlist', () => {
  const routes = collectRouteGuards();
  assert.ok(routes.length > 200, 'route discovery must find the whole API surface');
  const unguarded = routes.filter((r) => r.guards.length === 0).map(key).sort();
  assert.deepEqual(unguarded, Object.keys(PUBLIC_BY_DESIGN).sort());
});

const USER_ONLY_AUTH_ALLOWLIST = new Set([
  'POST /onboarding',
  'GET /onboarding/user-tenants',
  'GET /onboarding/draft',
  'PUT /onboarding/draft',
  'GET /onboarding/public-link/availability', // read-only slug availability check during onboarding before tenant exists; requires AuthGuard + operational eligibility + OnboardingPublicLinkRateGuard; never reserves/mutates or leaks tenant data
  'GET /onboarding/cep/:cep',
  'GET /onboarding/address-autocomplete',
  'POST /onboarding/address-geocode',
  'POST /payments/online/providers/mercado_pago/oauth/complete',
  'POST /platform/invites/accept',
  'POST /team/invitations/accept',
]);

test('platform routes require platform auth; tenant routes require tenant context; neither crosses over', () => {
  const routes = collectRouteGuards();
  const problems: string[] = [];
  for (const r of routes) {
    if (r.guards.length === 0) continue;
    const id = key(r);
    const isPlatform = r.basePath.startsWith('platform');
    if (isPlatform && !r.guards.includes('PlatformAuthGuard') && id !== 'POST /platform/invites/accept') {
      problems.push(`platform route without PlatformAuthGuard: ${id}`);
    }
    if (!isPlatform && r.guards.includes('PlatformAuthGuard')) {
      problems.push(`platform guard on tenant route: ${id}`);
    }
    if (r.guards.includes('AuthGuard') && !r.guards.includes('TenantGuard') && !USER_ONLY_AUTH_ALLOWLIST.has(id)) {
      problems.push(`AuthGuard without TenantGuard: ${id}`);
    }
    if (r.guards.includes('StoreGuard') && !r.guards.includes('TenantGuard')) {
      problems.push(`StoreGuard without TenantGuard: ${id}`);
    }
    if (r.guards.includes('PermissionsGuard') && !r.guards.includes('TenantGuard')) {
      problems.push(`PermissionsGuard without TenantGuard: ${id}`);
    }
    if (r.guards.includes('ConsumerAuthGuard')) {
      if (isPlatform || r.guards.includes('TenantGuard') || r.guards.includes('StoreGuard') || r.guards.includes('AuthGuard')) {
        problems.push(`ConsumerAuthGuard mixed with operational/platform guard: ${id}`);
      }
      if (!r.basePath.startsWith('customer-portal') && !r.basePath.startsWith('public/customer-auth')) {
        problems.push(`ConsumerAuthGuard outside consumer portal/auth: ${id}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

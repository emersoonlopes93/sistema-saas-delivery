const ALLOWED_STATIC_PATHS = ['/dashboard', '/onboarding', '/reset-password'] as const;
const SAFE_INVITE_NEXT_PATTERN = /^\/invite(?:\?token=[A-Za-z0-9_-]+)?$/;
const ALLOWED_WEB_CONTEXT_PATHS = new Set([
  '/pos',
  '/cash',
  '/kds',
  '/settings/team',
  '/integrations',
  '/support',
]);
const WEB_CONTEXT_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSafeInviteNextPath(nextParam: string | null | undefined): nextParam is string {
  return typeof nextParam === 'string' && SAFE_INVITE_NEXT_PATTERN.test(nextParam);
}

export function isSafeWebContextNextPath(nextParam: string | null | undefined): nextParam is string {
  if (typeof nextParam !== 'string' || !nextParam.startsWith('/') || nextParam.startsWith('//')) {
    return false;
  }
  const qIndex = nextParam.indexOf('?');
  const pathOnly = qIndex === -1 ? nextParam : nextParam.slice(0, qIndex);
  if (!ALLOWED_WEB_CONTEXT_PATHS.has(pathOnly)) {
    return false;
  }
  if (qIndex === -1) return true;
  const search = nextParam.slice(qIndex + 1);
  const params = new URLSearchParams(search);
  const allowedKeys = new Set(['expectedTenantId', 'expectedStoreId', 'expectedUserId']);
  for (const [k, v] of params.entries()) {
    if (!allowedKeys.has(k) || !WEB_CONTEXT_UUID_PATTERN.test(v)) {
      return false;
    }
  }
  const tenantId = params.get('expectedTenantId');
  const storeId = params.get('expectedStoreId');
  return Boolean(tenantId && storeId);
}

export function resolveSafeNextPath(nextParam: string | null): string {
  if (!nextParam) return '/dashboard';
  if ((ALLOWED_STATIC_PATHS as readonly string[]).includes(nextParam)) {
    return nextParam;
  }
  if (isSafeInviteNextPath(nextParam) || isSafeWebContextNextPath(nextParam)) {
    return nextParam;
  }
  return '/dashboard';
}

export function resolveCallbackSuccessPath(nextParam: string | null): string {
  const safeNext = resolveSafeNextPath(nextParam);
  if (safeNext === '/reset-password') {
    return '/reset-password?recovery=1';
  }
  return safeNext;
}

export function resolveCallbackErrorPath(nextParam: string | null): string {
  const safeNext = resolveSafeNextPath(nextParam);
  if (safeNext === '/reset-password') {
    return '/reset-password?auth_error=link';
  }
  return '/login?auth_error=link';
}

const ALLOWED_STATIC_PATHS = ['/dashboard', '/onboarding', '/reset-password'] as const;
const SAFE_INVITE_NEXT_PATTERN = /^\/invite(?:\?token=[A-Za-z0-9_-]+)?$/;

export function isSafeInviteNextPath(nextParam: string | null | undefined): nextParam is string {
  return typeof nextParam === 'string' && SAFE_INVITE_NEXT_PATTERN.test(nextParam);
}

export function resolveSafeNextPath(nextParam: string | null): string {
  if (!nextParam) return '/dashboard';
  if ((ALLOWED_STATIC_PATHS as readonly string[]).includes(nextParam)) {
    return nextParam;
  }
  if (isSafeInviteNextPath(nextParam)) {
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

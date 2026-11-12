const ALLOWED_NEXT_PATHS = ['/dashboard', '/onboarding', '/reset-password'] as const;

export function resolveSafeNextPath(nextParam: string | null): string {
  if (!nextParam) return '/dashboard';
  return (ALLOWED_NEXT_PATHS as readonly string[]).includes(nextParam) ? nextParam : '/dashboard';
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

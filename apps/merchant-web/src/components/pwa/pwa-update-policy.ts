const SENSITIVE_UPDATE_ROUTES = ['/login', '/pos', '/cash', '/orders', '/checkout', '/payments'];

export function isSensitiveRouteForAutoReload(pathname: string | null, hasDirtyForm = false): boolean {
  if (!pathname) return false;
  return (
    SENSITIVE_UPDATE_ROUTES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)) ||
    hasDirtyForm
  );
}

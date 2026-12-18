import type { RoleCode } from '@saas/contracts';

const DRIVER_ALLOWED_PREFIXES = ['/deliveries'];

/**
 * Restrição autoritativa de rotas no shell administrativo do Merchant Web.
 * Usuários com papel `driver` só podem acessar `/deliveries` (suas próprias corridas).
 */
export function isRouteAllowedForRole(pathname: string, role: RoleCode | null): boolean {
  if (!role) return false;
  if (role === 'driver') {
    return DRIVER_ALLOWED_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
  }
  return true;
}

export function getDefaultHomeForRole(role: RoleCode | null): string {
  return role === 'driver' ? '/deliveries' : '/dashboard';
}

import type { RoleCode } from '@saas/contracts';

const DRIVER_ALLOWED_EXACT_ROUTES = ['/deliveries'];

/**
 * Restrição autoritativa de rotas no shell administrativo do Merchant Web.
 * Usuários com papel `driver` só podem acessar `/deliveries` (nunca `/deliveries/drivers` nem `/deliveries/remuneration`).
 */
export function isRouteAllowedForRole(
  pathname: string,
  role: RoleCode | null,
  options?: { assisted?: boolean },
): boolean {
  if (options?.assisted) return true;
  if (!role) return false;
  if (role === 'driver') {
    return DRIVER_ALLOWED_EXACT_ROUTES.includes(pathname);
  }
  return true;
}

export function getDefaultHomeForRole(role: RoleCode | null): string {
  return role === 'driver' ? '/deliveries' : '/dashboard';
}

/**
 * Conta exclusivamente de entregador: possui ao menos um vínculo ativo e todos os vínculos ativos
 * são `driver`. Quem tiver qualquer vínculo administrativo legítimo (em qualquer empresa) NÃO é
 * driver-only e continua usando o Merchant Web normalmente.
 */
export function isDriverOnlyAccount(
  memberships: ReadonlyArray<{ role: RoleCode | string; tenantStatus: string }>,
): boolean {
  const active = memberships.filter((m) => m.tenantStatus === 'active');
  return active.length > 0 && active.every((m) => m.role === 'driver');
}

/**
 * Valida a URL pública oficial do aplicativo do entregador (somente origem HTTPS, sem credenciais,
 * caminho ou parâmetros). Retorna a origem normalizada ou null quando ausente/inválida.
 * Nunca anexa tokens, sessão ou parâmetros à URL.
 */
export function resolveDriverAppUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

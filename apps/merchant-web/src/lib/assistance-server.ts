import 'server-only';

export const ASSISTANCE_COOKIE = process.env.NODE_ENV === 'production'
  ? '__Host-pedehub_assisted'
  : 'pedehub_assisted_dev';

export const ASSISTANCE_EDIT_COOKIE = process.env.NODE_ENV === 'production'
  ? '__Host-pedehub_assisted_edit'
  : 'pedehub_assisted_edit_dev';

export const ASSISTANCE_COOKIE_OPTIONS = {
  httpOnly: true as const,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/' as const,
};

/** This URL and the secret must only be read from server-side code. */
export function gatewayConfig(): { url: string; secret: string } {
  const secret = process.env.ASSISTANCE_GATEWAY_SECRET;
  const rawUrl = process.env.ASSISTANCE_API_URL || process.env.NEXT_PUBLIC_API_URL;
  if (!secret || secret.length < 32 || !rawUrl) {
    throw new Error('Gateway assistido não configurado.');
  }
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' &&
      !(process.env.NODE_ENV !== 'production' && url.hostname === 'localhost')) {
    throw new Error('Origem insegura da API de assistência.');
  }
  return { url: url.href.replace(/\/$/, ''), secret };
}

export function platformOrigin(): string {
  const raw = process.env.ASSISTANCE_PLATFORM_ORIGIN;
  if (!raw) throw new Error('Origem do Super Admin não configurada.');
  const url = new URL(raw);
  if (url.pathname !== '/' || url.search || url.hash ||
      (url.protocol !== 'https:' &&
        !(process.env.NODE_ENV !== 'production' && url.hostname === 'localhost'))) {
    throw new Error('Origem do Super Admin inválida.');
  }
  return url.origin;
}

export function noStoreHeaders(): HeadersInit {
  return { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
}

export async function assistanceGatewayRequest(
  route: 'exchange' | 'context' | 'read' | 'exit',
  tokenOrHandoff: string,
  endpoint?: string,
): Promise<Response> {
  const { url, secret } = gatewayConfig();
  const isExchange = route === 'exchange';
  return fetch(
    `${url}/platform/assistance/gateway/${route}${route === 'read' ? `?endpoint=${encodeURIComponent(endpoint || '')}` : ''}`,
    {
      method: route === 'read' ? 'GET' : 'POST',
      headers: {
        'x-assistance-gateway-secret': secret,
        ...(isExchange
          ? { 'Content-Type': 'application/json' }
          : { Authorization: `Bearer ${tokenOrHandoff}` }),
      },
      body: isExchange ? JSON.stringify({ handoffCode: tokenOrHandoff }) : undefined,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    },
  );
}

export async function assistanceEditGatewayRequest(
  route: 'exchange' | 'context' | 'read' | 'mutate' | 'exit',
  tokenOrHandoff: string,
  options?: { endpoint?: string; body?: unknown; idempotencyKey?: string },
): Promise<Response> {
  const { url, secret } = gatewayConfig();
  const isExchange = route === 'exchange';
  const isRead = route === 'read';
  const isMutate = route === 'mutate';
  const qs = isRead ? `?endpoint=${encodeURIComponent(options?.endpoint || '')}` : '';
  return fetch(`${url}/platform/assistance/edit-gateway/${route}${qs}`, {
    method: isRead ? 'GET' : 'POST',
    headers: {
      'x-assistance-gateway-secret': secret,
      ...(isExchange || isMutate ? { 'Content-Type': 'application/json' } : {}),
      ...(options?.idempotencyKey ? { 'x-idempotency-key': options.idempotencyKey } : {}),
      ...(!isExchange ? { Authorization: `Bearer ${tokenOrHandoff}` } : {}),
    },
    body: isExchange
      ? JSON.stringify({ handoffCode: tokenOrHandoff })
      : isMutate
        ? JSON.stringify(options?.body ?? {})
        : undefined,
    cache: 'no-store',
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  });
}

import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { randomBytes, timingSafeEqual } from 'node:crypto';

export const CONSUMER_ACCESS_COOKIE = 'pedehub_consumer_at';
export const CONSUMER_REFRESH_COOKIE = 'pedehub_consumer_rt';
export const CONSUMER_CSRF_COOKIE = 'pedehub_consumer_csrf';
export const CONSUMER_ID_COOKIE = 'pedehub_consumer_cid';
export const CONSUMER_JAR_COOKIE = 'pedehub_consumer_jar';

const JAR_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ConsumerJarCookie {
  jarId: string;
  jarGen: number;
}

export function parseJarCookie(
  cookieMap: { get(name: string): { value: string } | undefined },
): ConsumerJarCookie | null {
  const raw = cookieMap.get(CONSUMER_JAR_COOKIE)?.value?.trim();
  if (!raw) return null;
  const parts = raw.split(':');
  if (parts.length !== 2) return null;
  const [jarId, genRaw] = parts;
  const jarGen = Number(genRaw);
  if (!jarId || !JAR_UUID_RE.test(jarId) || !Number.isInteger(jarGen) || jarGen < 1) {
    return null;
  }
  return { jarId, jarGen };
}

export function resolveBffApiBase(): string {
  const raw = (
    process.env.STOREFRONT_INTERNAL_API_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    'http://localhost:3001/api'
  )
    .trim()
    .replace(/\/$/, '');
  return raw.endsWith('/api') ? raw : `${raw}/api`;
}

export function isHttpsRequest(req: Request): boolean {
  const fwdProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (fwdProto === 'https') return true;
  if (fwdProto === 'http') return false;
  try {
    return new URL(req.url).protocol === 'https:';
  } catch {
    return process.env.NODE_ENV === 'production';
  }
}

export function resolveRequestOrigin(req: Request): string {
  const fwdHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = fwdHost || req.headers.get('host')?.trim();
  const proto = isHttpsRequest(req) ? 'https' : 'http';
  if (host) return `${proto}://${host}`;
  return new URL(req.url).origin;
}

export function verifySameOriginAndCsrf(
  req: Request,
  cookieMap: { get(name: string): { value: string } | undefined },
): { ok: true } | { ok: false; message: string } {
  const expectedOrigin = resolveRequestOrigin(req);
  const originHeader = req.headers.get('origin');
  const refererHeader = req.headers.get('referer');

  if (originHeader) {
    if (originHeader !== expectedOrigin) {
      return { ok: false, message: 'Origem da requisição não autorizada.' };
    }
  } else if (refererHeader) {
    try {
      if (new URL(refererHeader).origin !== expectedOrigin) {
        return { ok: false, message: 'Referer da requisição não autorizado.' };
      }
    } catch {
      return { ok: false, message: 'Referer inválido.' };
    }
  } else {
    return { ok: false, message: 'Cabeçalho de origem ausente para operação protegida.' };
  }

  const cookieCsrf = cookieMap.get(CONSUMER_CSRF_COOKIE)?.value || '';
  const headerCsrf = req.headers.get('x-consumer-csrf') || '';
  if (!cookieCsrf || !headerCsrf) {
    return { ok: false, message: 'Token CSRF ausente.' };
  }

  const a = Buffer.from(cookieCsrf, 'utf8');
  const b = Buffer.from(headerCsrf, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, message: 'Token CSRF inválido.' };
  }

  return { ok: true };
}

export function ensureCsrfTokenValue(
  cookieMap: { get(name: string): { value: string } | undefined },
): string {
  const existing = cookieMap.get(CONSUMER_CSRF_COOKIE)?.value;
  if (existing && /^[a-f0-9]{32,128}$/i.test(existing)) {
    return existing;
  }
  return randomBytes(24).toString('hex');
}

export function attachJarCookie(
  res: NextResponse,
  req: Request,
  jar?: ConsumerJarCookie | null,
): void {
  if (!jar || !JAR_UUID_RE.test(jar.jarId) || !Number.isInteger(jar.jarGen) || jar.jarGen < 1) {
    return;
  }
  res.cookies.set(CONSUMER_JAR_COOKIE, `${jar.jarId}:${jar.jarGen}`, {
    httpOnly: true,
    secure: isHttpsRequest(req),
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
}

export function attachConsumerCookies(
  res: NextResponse,
  req: Request,
  tokens: {
    accessToken: string;
    refreshToken?: string | null;
    consumerId?: string | null;
    csrfToken?: string;
    jar?: ConsumerJarCookie | null;
  },
): void {
  const secure = isHttpsRequest(req);
  const csrf = tokens.csrfToken || randomBytes(24).toString('hex');

  res.cookies.set(CONSUMER_ACCESS_COOKIE, tokens.accessToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60,
  });

  if (tokens.refreshToken) {
    res.cookies.set(CONSUMER_REFRESH_COOKIE, tokens.refreshToken, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/api/consumer',
      maxAge: 60 * 60 * 24 * 30,
    });
  } else {
    // Nunca preservar refresh token antigo caso uma sessão seja renovada/autenticada sem refreshToken novo.
    res.cookies.set(CONSUMER_REFRESH_COOKIE, '', {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/api/consumer',
      maxAge: 0,
    });
  }

  if (tokens.consumerId) {
    res.cookies.set(CONSUMER_ID_COOKIE, tokens.consumerId, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/api/consumer',
      maxAge: 60 * 60 * 24 * 30,
    });
  }

  res.cookies.set(CONSUMER_CSRF_COOKIE, csrf, {
    httpOnly: false,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });

  if (tokens.jar) {
    attachJarCookie(res, req, tokens.jar);
  }
}

export function clearConsumerCookies(res: NextResponse, req: Request): void {
  const secure = isHttpsRequest(req);
  res.cookies.set(CONSUMER_ACCESS_COOKIE, '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  res.cookies.set(CONSUMER_REFRESH_COOKIE, '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/api/consumer',
    maxAge: 0,
  });
  res.cookies.set(CONSUMER_ID_COOKIE, '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/api/consumer',
    maxAge: 0,
  });
}

export function attachCsrfCookieIfMissing(
  res: NextResponse,
  req: Request,
  csrfToken: string,
): void {
  const secure = isHttpsRequest(req);
  res.cookies.set(CONSUMER_CSRF_COOKIE, csrfToken, {
    httpOnly: false,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
}

export function bffJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store, max-age=0',
      Vary: 'Cookie, Origin',
    },
  });
}

export function bffStaleConflict(): NextResponse {
  return bffJson(
    {
      ok: false,
      staleSession: true,
      message: 'Sessão alterada ou encerrada em outra guia. Atualize antes de continuar.',
    },
    409,
  );
}

export function bffReauthRequired(
  req: Request,
  message = 'Sessão expirada ou inconsistente. Faça login novamente.',
): NextResponse {
  const res = bffJson(
    {
      ok: false,
      authenticated: false,
      consumer: null,
      reauthRequired: true,
      message,
    },
    401,
  );
  clearConsumerCookies(res, req);
  return res;
}

export async function verifyJarFenceRemote(
  jar: ConsumerJarCookie | null,
  accessToken?: string | null,
): Promise<{ valid: boolean; consumerId?: string; reason?: string }> {
  if (!jar || !accessToken) {
    return { valid: false, reason: 'missing_jar_or_token' };
  }
  try {
    const apiBase = resolveBffApiBase();
    const res = await fetch(`${apiBase}/public/customer-auth/jar-check`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...jar, accessToken }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { valid: false, reason: 'jar_check_failed' };
    const data = (await res.json().catch(() => null)) as {
      valid?: boolean;
      consumerId?: string;
      reason?: string;
    } | null;
    return {
      valid: data?.valid === true,
      ...(typeof data?.consumerId === 'string' ? { consumerId: data.consumerId } : {}),
      ...(typeof data?.reason === 'string' ? { reason: data.reason } : {}),
    };
  } catch {
    return { valid: false, reason: 'jar_check_error' };
  }
}

export type CoordinatedRefreshResult =
  | {
      ok: true;
      accessToken: string;
      refreshToken: string | null;
      consumerId: string | null;
      consumer: Record<string, unknown>;
    }
  | { ok: false; stale?: boolean };

/**
 * Delega a coordenação concorrente ao endpoint único do backend (`claim_consumer_refresh_slot` no PostgreSQL),
 * garantindo segurança distribuída entre múltiplas abas e múltiplas instâncias serverless da Vercel.
 */
export async function refreshWithCoordination(
  refreshToken: string,
  jar?: ConsumerJarCookie | null,
): Promise<CoordinatedRefreshResult> {
  if (!jar) {
    return { ok: false };
  }
  try {
    const apiBase = resolveBffApiBase();
    const res = await fetch(`${apiBase}/public/customer-auth/refresh`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        refreshToken,
        jarId: jar.jarId,
        jarGen: jar.jarGen,
      }),
      signal: AbortSignal.timeout(7000),
    });
    if (res.status === 409) return { ok: false, stale: true };
    if (!res.ok) return { ok: false };
    const data = (await res.json().catch(() => null)) as {
      accessToken?: string;
      refreshToken?: string | null;
      consumer?: Record<string, unknown>;
    } | null;
    if (!data?.accessToken || !data?.consumer) return { ok: false };
    const consumerId = typeof data.consumer.id === 'string' ? data.consumer.id : null;
    return {
      ok: true,
      accessToken: data.accessToken,
      refreshToken: data.refreshToken ?? null,
      consumerId,
      consumer: data.consumer,
    };
  } catch {
    return { ok: false };
  }
}

export function decodeJwtSub(token?: string | null): string | null {
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { sub?: unknown };
    return typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}

export async function readCookieStore() {
  return cookies();
}

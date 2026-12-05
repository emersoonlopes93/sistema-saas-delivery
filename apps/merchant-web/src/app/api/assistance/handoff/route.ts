import { NextRequest, NextResponse } from 'next/server';
import {
  ASSISTANCE_COOKIE, ASSISTANCE_COOKIE_OPTIONS,
  assistanceGatewayRequest, noStoreHeaders, platformOrigin,
} from '@/lib/assistance-server';

export const dynamic = 'force-dynamic';
const codeFormat = /^[A-Za-z0-9_-]{43}$/;

export async function POST(request: NextRequest) {
  try {
    // Cross-domain HTML form POST is deliberate. Origin must match the
    // separately configured Super Admin; an absent Origin is rejected.
    if (request.headers.get('origin') !== platformOrigin()) {
      return NextResponse.json({ message: 'Origem não autorizada.' }, { status: 403, headers: noStoreHeaders() });
    }
    const type = request.headers.get('content-type') ?? '';
    if (!type.startsWith('application/x-www-form-urlencoded') ||
        Number(request.headers.get('content-length') || '0') > 2048) {
      return NextResponse.json({ message: 'Formato de handoff inválido.' }, { status: 400, headers: noStoreHeaders() });
    }
    const form = await request.formData();
    const handoffCode = form.get('handoffCode');
    if (typeof handoffCode !== 'string' || !codeFormat.test(handoffCode) ||
        [...form.keys()].some(key => key !== 'handoffCode')) {
      return NextResponse.json({ message: 'Código inválido.' }, { status: 400, headers: noStoreHeaders() });
    }
    const upstream = await assistanceGatewayRequest('exchange', handoffCode);
    if (!upstream.ok) {
      return NextResponse.json(
        { message: 'O acesso assistido expirou ou não pôde ser ativado.' },
        { status: upstream.status === 403 ? 403 : 502, headers: noStoreHeaders() },
      );
    }
    const payload = await upstream.json() as { sessionToken?: string; expiresAt?: string; storeId?: string | null };
    if (!payload.sessionToken || !codeFormat.test(payload.sessionToken) || !payload.storeId ||
        !payload.expiresAt || !Number.isFinite(Date.parse(payload.expiresAt))) {
      return NextResponse.json({ message: 'Resposta de ativação inválida.' }, { status: 502, headers: noStoreHeaders() });
    }
    const response = NextResponse.redirect(new URL('/dashboard', request.url), {
      status: 303,
      headers: noStoreHeaders(),
    });
    response.cookies.set(ASSISTANCE_COOKIE, payload.sessionToken, {
      ...ASSISTANCE_COOKIE_OPTIONS,
      expires: new Date(payload.expiresAt),
    });
    // Public nonce invalidates in-memory routing/cache in every tab; never authorizes access.
    response.cookies.set('pedehub_context_epoch', 'read:' + crypto.randomUUID(), { path: '/', sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
    return response;
  } catch {
    return NextResponse.json({ message: 'Gateway assistido indisponível.' }, { status: 503, headers: noStoreHeaders() });
  }
}

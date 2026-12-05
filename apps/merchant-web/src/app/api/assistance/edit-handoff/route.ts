import { NextRequest, NextResponse } from 'next/server';
import {
  ASSISTANCE_COOKIE_OPTIONS, ASSISTANCE_EDIT_COOKIE,
  assistanceEditGatewayRequest, noStoreHeaders, platformOrigin,
} from '@/lib/assistance-server';

export const dynamic = 'force-dynamic';
const codeFormat = /^[A-Za-z0-9_-]{43}$/;

export async function POST(request: NextRequest) {
  try {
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
    const upstream = await assistanceEditGatewayRequest('exchange', handoffCode);
    if (!upstream.ok) {
      return NextResponse.json(
        { message: 'O acesso de edição assistida expirou ou não pôde ser ativado.' },
        { status: upstream.status === 403 ? 403 : 502, headers: noStoreHeaders() },
      );
    }
    const payload = await upstream.json() as { sessionToken?: string; expiresAt?: string; storeId?: string | null };
    if (!payload.sessionToken || !codeFormat.test(payload.sessionToken) || !payload.storeId ||
        !payload.expiresAt || !Number.isFinite(Date.parse(payload.expiresAt))) {
      return NextResponse.json({ message: 'Resposta de ativação inválida.' }, { status: 502, headers: noStoreHeaders() });
    }
    const response = NextResponse.redirect(new URL('/catalog/products', request.url), {
      status: 303,
      headers: noStoreHeaders(),
    });
    response.cookies.set(ASSISTANCE_EDIT_COOKIE, payload.sessionToken, {
      ...ASSISTANCE_COOKIE_OPTIONS,
      expires: new Date(payload.expiresAt),
    });
    // Public nonce invalidates in-memory routing/cache in every tab; never authorizes access.
    response.cookies.set('pedehub_context_epoch', 'edit:' + crypto.randomUUID(), { path: '/', sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
    return response;
  } catch {
    return NextResponse.json({ message: 'Gateway de edição assistida indisponível.' }, { status: 503, headers: noStoreHeaders() });
  }
}

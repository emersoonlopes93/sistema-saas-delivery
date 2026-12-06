import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import {
  ASSISTANCE_COOKIE_OPTIONS, ASSISTANCE_EDIT_COOKIE,
  assistanceEditGatewayRequest, noStoreHeaders, platformOrigin,
} from '@/lib/assistance-server';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== new URL(request.url).origin) {
    return NextResponse.json({ message: 'CSRF: origem inválida.' }, { status: 403, headers: noStoreHeaders() });
  }
  const token = (await cookies()).get(ASSISTANCE_EDIT_COOKIE)?.value;
  try {
    const origin = platformOrigin();
    let tenantId: string | null = null;
    if (token) {
      const context = await assistanceEditGatewayRequest('context', token);
      if (context.ok) {
        const body = await context.json() as { tenantId?: string };
        if (body.tenantId && /^[0-9a-f-]{36}$/i.test(body.tenantId)) tenantId = body.tenantId;
      }
      const revoke = await assistanceEditGatewayRequest('exit', token);
      if (!revoke.ok && revoke.status !== 401) {
        return NextResponse.json({ message: 'Falha ao encerrar sessão de edição.' }, { status: 503, headers: noStoreHeaders() });
      }
    }
    const destination = new URL(tenantId ? `/tenants/${tenantId}` : '/tenants', origin);
    const response = NextResponse.redirect(destination, { status: 303, headers: noStoreHeaders() });
    response.cookies.set(ASSISTANCE_EDIT_COOKIE, '', { ...ASSISTANCE_COOKIE_OPTIONS, maxAge: 0 });
    // Public nonce invalidates in-memory routing/cache in every tab; never authorizes access.
    response.cookies.set('pedehub_context_epoch', 'normal:' + crypto.randomUUID(), { path: '/', sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
    return response;
  } catch {
    return NextResponse.json({ message: 'Não foi possível encerrar a edição assistida.' }, { status: 503, headers: noStoreHeaders() });
  }
}

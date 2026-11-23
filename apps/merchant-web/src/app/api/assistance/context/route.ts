import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ASSISTANCE_COOKIE, assistanceGatewayRequest, noStoreHeaders } from '@/lib/assistance-server';

export const dynamic = 'force-dynamic';

export async function GET() {
  const token = (await cookies()).get(ASSISTANCE_COOKIE)?.value;
  if (!token) return new NextResponse(null, { status: 204, headers: noStoreHeaders() });
  try {
    const response = await assistanceGatewayRequest('context', token);
    if (!response.ok) {
      const result = NextResponse.json(
        { message: 'Sessão assistida expirada, revogada ou indisponível.' },
        { status: response.status === 401 ? 401 : 503, headers: noStoreHeaders() },
      );
      if (response.status === 401) result.cookies.set(ASSISTANCE_COOKIE, '', { path: '/', maxAge: 0 });
      return result;
    }
    const context = await response.json();
    return NextResponse.json({ ...context, identity: 'assisted_platform_actor' }, { headers: noStoreHeaders() });
  } catch {
    return NextResponse.json({ message: 'Sessão assistida indisponível.' }, { status: 503, headers: noStoreHeaders() });
  }
}

import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { ASSISTANCE_EDIT_COOKIE, assistanceEditGatewayRequest, noStoreHeaders } from '@/lib/assistance-server';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== new URL(request.url).origin) {
    return NextResponse.json({ message: 'CSRF: origem inválida.' }, { status: 403, headers: noStoreHeaders() });
  }
  const token = (await cookies()).get(ASSISTANCE_EDIT_COOKIE)?.value;
  if (!token) return NextResponse.json({ message: 'Sessão de edição assistida ausente.' }, { status: 401, headers: noStoreHeaders() });
  try {
    const body = await request.json();
    const upstream = await assistanceEditGatewayRequest('mutate', token, { body });
    const payload = await upstream.json().catch(() => ({ message: 'Falha na mutação assistida.' }));
    return NextResponse.json(payload, {
      status: [200,201,400,401,403,404,409,429].includes(upstream.status) ? upstream.status : 502,
      headers: noStoreHeaders(),
    });
  } catch {
    return NextResponse.json({ message: 'Não foi possível executar a edição assistida.' }, { status: 503, headers: noStoreHeaders() });
  }
}

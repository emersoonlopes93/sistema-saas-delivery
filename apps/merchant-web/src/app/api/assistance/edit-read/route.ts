import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { ASSISTANCE_EDIT_COOKIE, assistanceEditGatewayRequest, noStoreHeaders } from '@/lib/assistance-server';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const token = (await cookies()).get(ASSISTANCE_EDIT_COOKIE)?.value;
  if (!token) return NextResponse.json({ message: 'Sessão de edição assistida ausente.' }, { status: 401, headers: noStoreHeaders() });
  const endpoint = request.nextUrl.searchParams.get('endpoint');
  if (!endpoint || endpoint.length > 1000 || request.nextUrl.searchParams.size !== 1) {
    return NextResponse.json({ message: 'Consulta inválida.' }, { status: 400, headers: noStoreHeaders() });
  }
  try {
    const upstream = await assistanceEditGatewayRequest('read', token, { endpoint });
    const payload = await upstream.json().catch(() => ({ message: 'Consulta indisponível.' }));
    return NextResponse.json(payload, {
      status: [200,400,401,403,404,409,429].includes(upstream.status) ? upstream.status : 502,
      headers: noStoreHeaders(),
    });
  } catch {
    return NextResponse.json({ message: 'Não foi possível consultar o catálogo assistido.' }, { status: 503, headers: noStoreHeaders() });
  }
}

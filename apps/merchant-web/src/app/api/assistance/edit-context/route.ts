import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ASSISTANCE_EDIT_COOKIE, assistanceEditGatewayRequest, noStoreHeaders } from '@/lib/assistance-server';

export const dynamic = 'force-dynamic';

export async function GET() {
  const token = (await cookies()).get(ASSISTANCE_EDIT_COOKIE)?.value;
  if (!token) return new NextResponse(null, { status: 204, headers: noStoreHeaders() });
  try {
    const response = await assistanceEditGatewayRequest('context', token);
    if (!response.ok) {
      return NextResponse.json(
        { message: 'Sessão de edição assistida expirada, revogada ou indisponível.' },
        { status: response.status === 401 || response.status === 403 ? 401 : 503, headers: noStoreHeaders() },
      );
    }
    const context = await response.json();
    return NextResponse.json({ ...context, identity: 'assisted_catalog_editor' }, { headers: noStoreHeaders() });
  } catch {
    return NextResponse.json({ message: 'Sessão de edição assistida indisponível.' }, { status: 503, headers: noStoreHeaders() });
  }
}

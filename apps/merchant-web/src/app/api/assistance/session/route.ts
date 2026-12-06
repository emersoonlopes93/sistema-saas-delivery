import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ASSISTANCE_COOKIE, ASSISTANCE_EDIT_COOKIE, noStoreHeaders } from '@/lib/assistance-server';
import { GET as readContext } from '../context/route';
import { GET as editContext } from '../edit-context/route';

export const dynamic = 'force-dynamic';

/** Routing hint only. Each gateway operation still authorizes against the backend. */
export async function GET() {
  const jar = await cookies();
  if (jar.has(ASSISTANCE_COOKIE) && jar.has(ASSISTANCE_EDIT_COOKIE)) {
    return NextResponse.json({ message: 'Contextos assistidos conflitantes. Encerre o acesso.' }, { status: 401, headers: noStoreHeaders() });
  }
  if (jar.has(ASSISTANCE_COOKIE)) return readContext();
  if (jar.has(ASSISTANCE_EDIT_COOKIE)) return editContext();
  const epoch = jar.get('pedehub_context_epoch')?.value ?? '';
  if (epoch.startsWith('read:') || epoch.startsWith('edit:')) {
    return NextResponse.json({ message: 'Sessão assistida expirada. Encerre o acesso.' }, { status: 401, headers: noStoreHeaders() });
  }
  return new NextResponse(null, { status: 204, headers: noStoreHeaders() });
}

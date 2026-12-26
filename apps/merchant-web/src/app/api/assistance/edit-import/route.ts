import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { ASSISTANCE_EDIT_COOKIE, gatewayConfig, noStoreHeaders } from '@/lib/assistance-server';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const token = (await cookies()).get(ASSISTANCE_EDIT_COOKIE)?.value;
  if (!token) {
    return NextResponse.json({ message: 'Sessão de edição assistida ausente.' }, { status: 401, headers: noStoreHeaders() });
  }
  const action = request.nextUrl.searchParams.get('action');
  if (action !== 'template') {
    return NextResponse.json({ message: 'Ação de importação inválida.' }, { status: 400, headers: noStoreHeaders() });
  }
  const format = request.nextUrl.searchParams.get('format') || '';
  const kind = request.nextUrl.searchParams.get('kind') || '';
  const qs = new URLSearchParams();
  if (format) qs.set('format', format);
  if (kind) qs.set('kind', kind);

  try {
    const { url, secret } = gatewayConfig();
    const upstream = await fetch(
      `${url}/platform/assistance/edit-gateway/import-template${qs.toString() ? `?${qs.toString()}` : ''}`,
      {
        method: 'GET',
        headers: {
          'x-assistance-gateway-secret': secret,
          Authorization: `Bearer ${token}`,
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!upstream.ok) {
      const payload = await upstream.json().catch(() => ({ message: 'Não foi possível baixar o modelo.' }));
      return NextResponse.json(payload, { status: upstream.status, headers: noStoreHeaders() });
    }
    const buffer = await upstream.arrayBuffer();
    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const contentDisposition = upstream.headers.get('content-disposition') || 'attachment; filename="modelo-cardapio-pedehub.xlsx"';
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        ...noStoreHeaders(),
        'Content-Type': contentType,
        'Content-Disposition': contentDisposition,
      },
    });
  } catch {
    return NextResponse.json({ message: 'Gateway de importação indisponível.' }, { status: 503, headers: noStoreHeaders() });
  }
}

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== new URL(request.url).origin) {
    return NextResponse.json({ message: 'CSRF: origem inválida.' }, { status: 403, headers: noStoreHeaders() });
  }
  const token = (await cookies()).get(ASSISTANCE_EDIT_COOKIE)?.value;
  if (!token) {
    return NextResponse.json({ message: 'Sessão de edição assistida ausente.' }, { status: 401, headers: noStoreHeaders() });
  }
  const action = request.nextUrl.searchParams.get('action');
  if (action !== 'preview' && action !== 'preview-media') {
    return NextResponse.json({ message: 'Ação de importação inválida.' }, { status: 400, headers: noStoreHeaders() });
  }
  const route = action === 'preview-media' ? 'import-preview-media' : 'import-preview';

  try {
    const { url, secret } = gatewayConfig();
    const form = await request.formData();
    const upstream = await fetch(`${url}/platform/assistance/edit-gateway/${route}`, {
      method: 'POST',
      headers: {
        'x-assistance-gateway-secret': secret,
        Authorization: `Bearer ${token}`,
      },
      body: form,
      cache: 'no-store',
      signal: AbortSignal.timeout(action === 'preview-media' ? 90000 : 30000),
    });
    const payload = await upstream.json().catch(() => ({ message: 'Falha ao processar arquivo de importação.' }));
    return NextResponse.json(payload, { status: upstream.status, headers: noStoreHeaders() });
  } catch {
    return NextResponse.json({ message: 'Gateway de importação indisponível.' }, { status: 503, headers: noStoreHeaders() });
  }
}

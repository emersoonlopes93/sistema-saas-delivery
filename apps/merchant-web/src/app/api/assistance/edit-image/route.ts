import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { ASSISTANCE_EDIT_COOKIE, gatewayConfig, noStoreHeaders } from '@/lib/assistance-server';

export const dynamic = 'force-dynamic';
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== new URL(request.url).origin) {
    return NextResponse.json({ message: 'CSRF: origem inválida.' }, { status: 403, headers: noStoreHeaders() });
  }
  const token = (await cookies()).get(ASSISTANCE_EDIT_COOKIE)?.value;
  if (!token) return NextResponse.json({ message: 'Sessão de edição ausente.' }, { status: 401, headers: noStoreHeaders() });
  const idempotencyKey = request.headers.get('x-idempotency-key')?.trim() || '';
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    return NextResponse.json({ message: 'Cabeçalho x-idempotency-key obrigatório.' }, { status: 400, headers: noStoreHeaders() });
  }
  const productId = request.nextUrl.searchParams.get('productId') || '';
  if (!uuidRe.test(productId)) return NextResponse.json({ message: 'Produto inválido.' }, { status: 400, headers: noStoreHeaders() });
  const rawKind = request.nextUrl.searchParams.get('kind');
  const kindQs = rawKind === 'pizza' || rawKind === 'combo' ? `?kind=${rawKind}` : '';
  try {
    const { url, secret } = gatewayConfig();
    const form = await request.formData();
    const expectedUpdatedAt = request.headers.get('x-expected-updated-at')?.trim();
    const upstream = await fetch(`${url}/platform/assistance/edit-gateway/image/${productId}${kindQs}`, {
      method: 'POST',
      headers: {
        'x-assistance-gateway-secret': secret,
        'x-idempotency-key': idempotencyKey,
        ...(expectedUpdatedAt ? { 'x-expected-updated-at': expectedUpdatedAt } : {}),
        Authorization: `Bearer ${token}`,
      },
      body: form,
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    const payload = await upstream.json().catch(() => ({ message: 'Falha no upload assistido.' }));
    return NextResponse.json(payload, { status: upstream.status, headers: noStoreHeaders() });
  } catch {
    return NextResponse.json({ message: 'Gateway de imagem indisponível.' }, { status: 503, headers: noStoreHeaders() });
  }
}

export async function DELETE(request: NextRequest) {
  if (request.headers.get('origin') !== new URL(request.url).origin) {
    return NextResponse.json({ message: 'CSRF: origem inválida.' }, { status: 403, headers: noStoreHeaders() });
  }
  const token = (await cookies()).get(ASSISTANCE_EDIT_COOKIE)?.value;
  if (!token) return NextResponse.json({ message: 'Sessão de edição ausente.' }, { status: 401, headers: noStoreHeaders() });
  const idempotencyKey = request.headers.get('x-idempotency-key')?.trim() || '';
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    return NextResponse.json({ message: 'Cabeçalho x-idempotency-key obrigatório.' }, { status: 400, headers: noStoreHeaders() });
  }
  const productId = request.nextUrl.searchParams.get('productId') || '';
  if (!uuidRe.test(productId)) return NextResponse.json({ message: 'Produto inválido.' }, { status: 400, headers: noStoreHeaders() });
  const rawKind = request.nextUrl.searchParams.get('kind');
  const kindQs = rawKind === 'pizza' || rawKind === 'combo' ? `?kind=${rawKind}` : '';
  try {
    const { url, secret } = gatewayConfig();
    const expectedUpdatedAt = request.headers.get('x-expected-updated-at')?.trim();
    const upstream = await fetch(`${url}/platform/assistance/edit-gateway/image/${productId}${kindQs}`, {
      method: 'DELETE',
      headers: {
        'x-assistance-gateway-secret': secret,
        'x-idempotency-key': idempotencyKey,
        ...(expectedUpdatedAt ? { 'x-expected-updated-at': expectedUpdatedAt } : {}),
        Authorization: `Bearer ${token}`,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    const payload = await upstream.json().catch(() => ({ message: 'Falha ao remover imagem.' }));
    return NextResponse.json(payload, { status: upstream.status, headers: noStoreHeaders() });
  } catch {
    return NextResponse.json({ message: 'Gateway de imagem indisponível.' }, { status: 503, headers: noStoreHeaders() });
  }
}

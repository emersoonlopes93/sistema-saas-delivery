const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');

const api = 'http://127.0.0.1:3001/api';
const authProxy = 'http://127.0.0.1:55443/auth/v1';

const localOnly = (route) =>
  ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
    ? route.continue()
    : route.abort('blockedbyclient');

const unique = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex')}`;

const authHeaders = (token, tenant, store) => ({
  authorization: `Bearer ${token}`,
  'x-tenant-id': tenant,
  ...(store ? { 'x-store-id': store } : {}),
});

async function passwordLogin(request, email, password) {
  const res = await request.post(`${authProxy}/token?grant_type=password`, {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email, password },
    timeout: 60000,
  });
  expect(res.status()).toBe(200);
  return (await res.json()).access_token;
}

async function setupStoreCatalog(request, token, tenantId, storeId, storeSlug) {
  const headers = authHeaders(token, tenantId, storeId);
  const s = await request.put(`${api}/orders/settings`, {
    headers,
    data: {
      deliveryEnabled: true,
      pickupEnabled: true,
      cashEnabled: true,
      cardEnabled: true,
      pixEnabled: true,
    },
  });
  expect(s.status()).toBe(200);

  const zoneRes = await request.post(`${api}/orders/delivery-zones`, {
    headers,
    data: { name: `Zona ${storeSlug}`, feeCents: 500, position: 0 },
  });
  expect(zoneRes.status()).toBe(201);
  const zone = await zoneRes.json();

  const cat = await (
    await request.post(`${api}/catalog/categories`, {
      headers,
      data: { name: `Cat ${storeSlug}`, slug: unique('cat'), position: 0, active: true },
    })
  ).json();

  const prod = await (
    await request.post(`${api}/catalog/products`, {
      headers,
      data: {
        name: `Pizza Teste Financeiro ${storeSlug}`,
        category_id: cat.id,
        description: 'Item teste MVP-05',
        status: 'draft',
        position: 0,
      },
    })
  ).json();

  const variant = await (
    await request.post(`${api}/catalog/products/${prod.id}/variants`, {
      headers,
      data: { name: 'Padrão', sku: null, price_cents: 3500, active: true, position: 0 },
    })
  ).json();

  const pub = await request.post(`${api}/catalog/products/${prod.id}/publish`, { headers });
  expect(pub.status()).toBe(201);

  return { zone, product: prod, variant };
}

async function createPublicOrder(request, tenantSlug, storeSlug, setup, opts) {
  const res = await request.post(`${api}/public/menu/${tenantSlug}/${storeSlug}/orders`, {
    data: {
      idempotencyKey: crypto.randomUUID(),
      fulfillmentType: 'pickup',
      paymentMethod: opts.paymentMethod || 'cash',
      customer: {
        name: opts.customerName || 'Cliente MVP-05',
        phone: opts.customerPhone || '11999998888',
      },
      changeForCents: opts.changeForCents || undefined,
      expectedSubtotalCents: 3500,
      items: [
        {
          productId: setup.product.id,
          variantId: setup.variant.id,
          quantity: 1,
          selections: [],
        },
      ],
    },
  });
  expect(res.status()).toBe(201);
  return await res.json();
}

async function uiLogin(page, email, password) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('http://127.0.0.1:3000/login', { waitUntil: 'networkidle' });
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.getByRole('button', { name: /entrar/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 30000 });
}

test('MVP-05: Fluxo Integrado Completo de Pagamentos, Caixa, Concorrência e Estorno Cross-Session', async ({
  page,
  request,
}) => {
  await page.route('**/*', localOnly);

  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];
  const token = await passwordLogin(request, owner.email, owner.password);

  // 1. Criar tenant e loja principal via /onboarding
  const tenantSlug = unique('fin-tenant');
  const storeSlug = unique('fin-store');
  const onbRes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${token}` },
    data: {
      tenant: { name: `Tenant ${tenantSlug}`, slug: tenantSlug },
      store: {
        name: `Loja Centro ${storeSlug}`,
        slug: storeSlug,
        phone: '11999990001',
        address: { city: 'São Paulo', state: 'SP' },
      },
    },
  });
  expect(onbRes.status()).toBe(201);
  const onb = await onbRes.json();
  const tenantId = onb.tenant.id;
  const storeId = onb.store.id;

  // Criar segunda loja para testar isolamento
  const store2Slug = unique('fin-store2');
  const store2Res = await request.post(`${api}/stores`, {
    headers: authHeaders(token, tenantId),
    data: { name: `Loja Bairro 2 ${store2Slug}`, slug: store2Slug, phone: '11999990002' },
  });
  expect(store2Res.status()).toBe(201);
  const store2 = await store2Res.json();
  const store2Id = store2.id;

  const setup1 = await setupStoreCatalog(request, token, tenantId, storeId, storeSlug);
  const headers = authHeaders(token, tenantId, storeId);
  const headersStore2 = authHeaders(token, tenantId, store2Id);

  // 1.5. Testar confirmação de PIX ANTES de qualquer sessão de caixa aberta:
  // Deve funcionar perfeitamente sem exigir caixa aberto, com cashSessionId = null.
  const orderPixBefore = await createPublicOrder(request, tenantSlug, storeSlug, setup1, {
    paymentMethod: 'pix',
  });
  const confirmPixBeforeRes = await request.post(`${api}/payments/${orderPixBefore.id}/confirm`, {
    headers,
    data: { proofReference: 'PIX-ANTES-DO-CAIXA' },
  });
  expect(confirmPixBeforeRes.status()).toBe(201);
  const pixBeforeData = await confirmPixBeforeRes.json();
  expect(pixBeforeData.paymentStatus).toBe('paid');
  expect(pixBeforeData.cashSessionId).toBe(null);

  // 1.6. Testar cancelamento de pedido não pago e bloqueio de confirmação de pedido cancelado:
  const orderToCancel = await createPublicOrder(request, tenantSlug, storeSlug, setup1, {
    paymentMethod: 'cash',
  });
  const cancelOrderRes = await request.patch(`${api}/orders/${orderToCancel.id}/cancel`, {
    headers,
    data: { expectedStatus: 'pending', nextStatus: 'canceled', reason: 'Cliente desistiu do pedido' },
  });
  expect(cancelOrderRes.status()).toBe(200);

  // Tentativa de pagar pedido cancelado -> deve falhar com 409
  const payCanceledRes = await request.post(`${api}/payments/${orderToCancel.id}/confirm`, {
    headers,
    data: {},
  });
  expect(payCanceledRes.status()).toBe(409);

  // 2. Criar pedido com pagamento em dinheiro pendente (troco para 50, pedido de 35)
  const order1 = await createPublicOrder(request, tenantSlug, storeSlug, setup1, {
    paymentMethod: 'cash',
    changeForCents: 5000,
    customerName: 'Carlos Dinheiro',
    customerPhone: '11988881111',
  });
  expect(order1.paymentStatus).toBe('pending');
  expect(order1.totalCents).toBe(3500);

  // 3. Tentar confirmar pagamento em dinheiro com caixa FECHADO -> deve falhar (400)
  const confirmClosedRes = await request.post(`${api}/payments/${order1.id}/confirm`, {
    headers,
    data: {},
  });
  expect(confirmClosedRes.status()).toBe(400);

  // 4. Abrir sessão de caixa 1 com fundo de R$ 100,00 (10000 cents) e chave de idempotência
  const openIdemKey = '11111111-1111-4111-8111-111111111111';
  const openRes = await request.post(`${api}/cash/open`, {
    headers,
    data: { openingBalanceCents: 10000, notes: 'Fundo turno manhã', idempotencyKey: openIdemKey },
  });
  expect(openRes.status()).toBe(201);
  const session1 = await openRes.json();
  expect(session1.status).toBe('open');

  // 4.1. Replay idempotente da abertura com a mesma chave -> 200/201 replayed: true
  const openReplayRes = await request.post(`${api}/cash/open`, {
    headers,
    data: { openingBalanceCents: 10000, notes: 'Fundo turno manhã', idempotencyKey: openIdemKey },
  });
  expect(openReplayRes.status()).toBe(201);
  const openReplay = await openReplayRes.json();
  expect(openReplay.id).toBe(session1.id);
  expect(openReplay.replayed).toBe(true);

  // 4.2. Reutilização de chave de abertura com valor diferente -> deve falhar com 400 (idempotency_key_mismatch)
  const openMismatchRes = await request.post(`${api}/cash/open`, {
    headers,
    data: { openingBalanceCents: 99999, idempotencyKey: openIdemKey },
  });
  expect(openMismatchRes.status()).toBe(400);

  // 5. Tentativa de abrir SEGUNDO caixa simultâneo na mesma loja -> deve falhar com 409
  const doubleOpenRes = await request.post(`${api}/cash/open`, {
    headers,
    data: { openingBalanceCents: 5000 },
  });
  expect(doubleOpenRes.status()).toBe(409);

  // 6. Confirmar pagamento em dinheiro na sessão 1 com chave de idempotência
  const confirmIdemKey = '22222222-2222-4222-8222-222222222222';
  const confirmRes = await request.post(`${api}/payments/${order1.id}/confirm`, {
    headers,
    data: { proofReference: 'DINHEIRO-BALCAO', idempotencyKey: confirmIdemKey },
  });
  expect(confirmRes.status()).toBe(201);
  const confirmedData = await confirmRes.json();
  expect(confirmedData.paymentStatus).toBe('paid');
  expect(confirmedData.amountCents).toBe(3500);
  expect(confirmedData.changeCents).toBe(1500); // 5000 - 3500 = 1500
  expect(confirmedData.cashSessionId).toBe(session1.id);

  // 6.1. Replay idempotente da confirmação -> replayed: true
  const confirmReplayRes = await request.post(`${api}/payments/${order1.id}/confirm`, {
    headers,
    data: { proofReference: 'DINHEIRO-BALCAO', idempotencyKey: confirmIdemKey },
  });
  expect(confirmReplayRes.status()).toBe(201);
  const confirmReplay = await confirmReplayRes.json();
  expect(confirmReplay.replayed).toBe(true);

  // 6.2. Reutilização de chave com comprovante diferente -> deve falhar com 400 (idempotency_key_mismatch)
  const confirmMismatchRes = await request.post(`${api}/payments/${order1.id}/confirm`, {
    headers,
    data: { proofReference: 'PROVA-DIVERGENTE', idempotencyKey: confirmIdemKey },
  });
  expect(confirmMismatchRes.status()).toBe(400);

  // 6.3. Confirmar pedido PIX DURANTE o turno: deve associar à sessão aberta sem alterar o saldo em gaveta
  const orderPixDuring = await createPublicOrder(request, tenantSlug, storeSlug, setup1, {
    paymentMethod: 'pix',
  });
  const confirmPixDuringRes = await request.post(`${api}/payments/${orderPixDuring.id}/confirm`, {
    headers,
    data: { proofReference: 'PIX-TURNO-ABERTO' },
  });
  expect(confirmPixDuringRes.status()).toBe(201);
  const pixDuringData = await confirmPixDuringRes.json();
  expect(pixDuringData.cashSessionId).toBe(session1.id); // associado ao turno!

  // 7. Verificar saldo físico na sessão ativa: 10000 (abertura) + 3500 (dinheiro líquido) = 13500
  const currentRes1 = await request.get(`${api}/cash/current`, { headers });
  expect(currentRes1.status()).toBe(200);
  const current1 = await currentRes1.json();
  expect(current1.session.currentBalanceCents).toBe(13500);
  expect(current1.session.cashSalesCents).toBe(3500);

  // 8. Registrar suprimento (+ R$ 50,00) com idempotência, retry concorrente pós-lock e rejeição de divergência
  const supplyKey = crypto.randomUUID();
  const [supplyRes1, supplyRes2] = await Promise.all([
    request.post(`${api}/cash/movements`, {
      headers,
      data: { type: 'supply', amountCents: 5000, reason: 'Troco adicional moedas', idempotencyKey: supplyKey },
    }),
    request.post(`${api}/cash/movements`, {
      headers,
      data: { type: 'supply', amountCents: 5000, reason: 'Troco adicional moedas', idempotencyKey: supplyKey },
    }),
  ]);
  expect(supplyRes1.status()).toBe(201);
  expect(supplyRes2.status()).toBe(201);
  const sData1 = await supplyRes1.json();
  const sData2 = await supplyRes2.json();
  expect(sData1.replayed !== sData2.replayed).toBe(true);

  // 8.1. Reuso da mesma chave de suprimento com valor divergente deve falhar com 400 (idempotency_key_mismatch)
  const supplyMismatch = await request.post(`${api}/cash/movements`, {
    headers,
    data: { type: 'supply', amountCents: 9900, reason: 'Valor divergente', idempotencyKey: supplyKey },
  });
  expect(supplyMismatch.status()).toBe(400);

  const bleedRes = await request.post(`${api}/cash/movements`, {
    headers,
    data: { type: 'bleed', amountCents: 2000, reason: 'Pagamento gelo fornecedor' },
  });
  expect(bleedRes.status()).toBe(201);

  // Saldo atual esperado: 13500 + 5000 - 2000 = 16500
  const currentRes2 = await request.get(`${api}/cash/current`, { headers });
  const current2 = await currentRes2.json();
  expect(current2.session.currentBalanceCents).toBe(16500);

  // 9. Tentativa de sangria maior que o saldo disponível -> deve falhar
  const excessiveBleed = await request.post(`${api}/cash/movements`, {
    headers,
    data: { type: 'bleed', amountCents: 999999, reason: 'Sangria excessiva' },
  });
  expect(excessiveBleed.status()).toBe(400);

  // 10. Fechar caixa da Sessão 1 com conferência exata (16500)
  const closeRes = await request.post(`${api}/cash/close`, {
    headers,
    data: { closingBalanceCents: 16500, notes: 'Turno encerrado perfeito' },
  });
  expect(closeRes.status()).toBe(201);
  const closedSession1 = await closeRes.json();
  expect(closedSession1.status).toBe('closed');
  expect(closedSession1.differenceCents).toBe(0);

  // 11. Movimentação em sessão fechada -> deve falhar com 400 (nenhuma aberta)
  const movAfterClose = await request.post(`${api}/cash/movements`, {
    headers,
    data: { type: 'supply', amountCents: 1000, reason: 'Tentativa após fechar' },
  });
  expect(movAfterClose.status()).toBe(400);

  // 11.1. Confirmar pedido PIX DEPOIS do fechamento do caixa:
  // Deve funcionar perfeitamente sem exigir caixa aberto, com cashSessionId = null.
  const orderPixAfter = await createPublicOrder(request, tenantSlug, storeSlug, setup1, {
    paymentMethod: 'pix',
  });
  const confirmPixAfterRes = await request.post(`${api}/payments/${orderPixAfter.id}/confirm`, {
    headers,
    data: { proofReference: 'PIX-DEPOIS-DO-CAIXA' },
  });
  expect(confirmPixAfterRes.status()).toBe(201);
  const pixAfterData = await confirmPixAfterRes.json();
  expect(pixAfterData.paymentStatus).toBe('paid');
  expect(pixAfterData.cashSessionId).toBe(null);

  // 12. TENTATIVA DE ESTORNO DO PEDIDO 1 (DINHEIRO) COM CAIXA FECHADO:
  // Deve falhar com 400 porque devolução física em dinheiro exige caixa aberto!
  const refundWithClosedCash = await request.post(`${api}/payments/${order1.id}/refund`, {
    headers,
    data: { reason: 'Devolução do pedido com caixa fechado' },
  });
  expect(refundWithClosedCash.status()).toBe(400);

  // 13. Abrir SESSÃO DE CAIXA 2 (turno noite) com fundo de R$ 50,00 (5000 cents)
  const openRes2 = await request.post(`${api}/cash/open`, {
    headers,
    data: { openingBalanceCents: 5000, notes: 'Turno noite' },
  });
  expect(openRes2.status()).toBe(201);
  const session2 = await openRes2.json();

  // 14. ESTORNO CROSS-SESSION COM SUCESSO:
  // O pedido foi pago na Sessão 1, mas é estornado agora na Sessão 2 aberta.
  const refundRes = await request.post(`${api}/payments/${order1.id}/refund`, {
    headers,
    data: { reason: 'Cancelamento acordado com cliente, devolvido em dinheiro' },
  });
  expect(refundRes.status()).toBe(201);
  const refundData = await refundRes.json();
  expect(refundData.paymentStatus).toBe('refunded');
  expect(refundData.amountCents).toBe(3500);

  // Verificar que a Sessão 2 computou a saída de R$ 35,00:
  // Saldo Sessão 2: 5000 (abertura) - 3500 (estorno) = 1500
  const currentRes3 = await request.get(`${api}/cash/current`, { headers });
  const current3 = await currentRes3.json();
  expect(current3.session.cashRefundsCents).toBe(3500);
  expect(current3.session.currentBalanceCents).toBe(1500);

  // Verificar que a Sessão 1 fechada PERMANECE INTACTA:
  const session1DetailRes = await request.get(`${api}/cash/sessions/${session1.id}`, { headers });
  const session1Detail = await session1DetailRes.json();
  expect(session1Detail.status).toBe('closed');
  expect(session1Detail.closingBalanceCents).toBe(16500);
  expect(session1Detail.differenceCents).toBe(0);

  // 15. Tentar estornar novamente o mesmo pedido -> deve falhar com 409
  const doubleRefund = await request.post(`${api}/payments/${order1.id}/refund`, {
    headers,
    data: { reason: 'Tentativa de estorno duplo' },
  });
  expect(doubleRefund.status()).toBe(409);

  // 16. Isolamento entre lojas: Loja 2 tenta acessar pagamentos ou fechar caixa da Loja 1 -> rejeitado
  const crossStoreRefund = await request.post(`${api}/payments/${order1.id}/refund`, {
    headers: headersStore2,
    data: { reason: 'Tentativa por outra loja' },
  });
  expect(crossStoreRefund.status()).toBe(404);

  // 17. Validar interface administrativa no browser (/payments e /cash)
  await uiLogin(page, owner.email, owner.password);

  // Fixar tenant e loja criados no localStorage do merchant-shell
  await page.evaluate(({ tId, sId }) => {
    localStorage.setItem('saas_tenant_id', tId);
    localStorage.setItem('saas_store_id', sId);
  }, { tId: tenantId, sId: storeId });

  // Navegar para /payments
  await page.goto('http://127.0.0.1:3000/payments');
  await expect(page.locator('h1')).toContainText('Central de Pagamentos');
  await expect(page.locator('text=Total Confirmado')).toBeVisible();
  await expect(page.getByText('Carlos Dinheiro')).toBeVisible();

  // Navegar para /cash
  await page.goto('http://127.0.0.1:3000/cash');
  await expect(page.locator('h1')).toContainText('Operação de Caixa');
  await expect(page.locator('text=Caixa Aberto')).toBeVisible();
  await expect(page.locator('text=Saldo Físico em Dinheiro')).toBeVisible();
  // Validar formatação correta de R$ 15,00 (1500 cents) no saldo atual, e NÃO R$ 1.500,00
  await expect(page.locator('text=R$ 15,00').first()).toBeVisible();
  await expect(page.locator('text=Histórico de Caixas Anteriores')).toBeVisible();
});

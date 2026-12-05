import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PersistenceError,
  createProgress,
  persistProduct,
  type ApiFn,
  type PersistInput,
} from './product-persistence.ts';

type Variant = { id: string; name: string; sku: string | null; price_cents: number; active: boolean; position: number; updated_at: string; availability: { available: boolean; price_override_cents: number | null } | null };
type Product = { id: string; name: string; category_id: string; description: string | null; internal_code: string | null; status: 'draft' | 'active' | 'inactive'; sales_mode: 'single' | 'options'; image_path: string | null; updated_at: string };

/** Servidor em memória com a semântica dos contratos reais (CAS por updated_at, POST de variante sem id). */
function fakeServer() {
  let clock = 1;
  const stamp = () => `2026-12-05T00:00:${String(clock++).padStart(2, '0')}.000Z`;
  const products = new Map<string, Product>();
  const variants: (Variant & { product_id: string })[] = [];
  const groups = new Map<string, Set<string>>();
  const calls: string[] = [];
  const faults: { match: (call: string) => boolean; when: 'before' | 'after'; remaining: number }[] = [];
  const failWith = (match: (c: string) => boolean, when: 'before' | 'after', times = 1) => faults.push({ match, when, remaining: times });
  let ids = 0;
  const newId = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;

  const api: ApiFn = async <T,>(url: string, init: { method?: string; body?: string | FormData; headers?: Record<string, string> } = {}) => {
    const method = init.method ?? 'GET';
    const call = `${method} ${url.split('?')[0]}`;
    calls.push(call);
    const fault = faults.find(f => f.remaining > 0 && f.match(call));
    if (fault && fault.when === 'before') { fault.remaining--; throw new Error('rede indisponível (antes)'); }
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const result = (() => {
      let m: RegExpMatchArray | null;
      if (method === 'POST' && url === '/catalog/products') {
        const existing = products.get(body.id);
        if (existing) return existing;
        const p: Product = { id: body.id, name: body.name, category_id: body.category_id, description: body.description, internal_code: body.internal_code, status: 'draft', sales_mode: 'options', image_path: null, updated_at: stamp() };
        products.set(p.id, p);
        return p;
      }
      if ((m = url.match(/^\/catalog\/products\/([^/?]+)$/))) {
        const p = products.get(m[1]!)!;
        if (method === 'GET') return p;
        if (method === 'PUT') {
          if (body.expectedUpdatedAt && body.expectedUpdatedAt !== p.updated_at) throw new Error('409 conflito de revisão do produto');
          Object.assign(p, { name: body.name, category_id: body.category_id, description: body.description, internal_code: body.internal_code, ...(body.status ? { status: body.status } : {}), updated_at: stamp() });
          return p;
        }
      }
      if ((m = url.match(/^\/catalog\/products\/([^/?]+)\/image$/)) && method === 'POST') {
        const p = products.get(m[1]!)!;
        p.image_path = `t/${p.id}/img.png`;
        p.updated_at = stamp();
        return { url: p.image_path, updated_at: p.updated_at };
      }
      if ((m = url.match(/^\/catalog\/products\/([^/?]+)\/variants(\?.*)?$/))) {
        const pid = m[1]!;
        if (method === 'GET') return { items: variants.filter(v => v.product_id === pid) };
        if (method === 'POST') {
          const v = { id: newId(), product_id: pid, name: body.name, sku: body.sku, price_cents: body.price_cents, active: body.active, position: body.position, updated_at: stamp(), availability: null };
          variants.push(v);
          return v; // NÃO altera updated_at do produto
        }
      }
      if ((m = url.match(/^\/catalog\/variants\/([^/?]+)$/)) && method === 'PUT') {
        const v = variants.find(x => x.id === m![1])!;
        if (body.expectedUpdatedAt !== v.updated_at) throw new Error('409 conflito de revisão da variante');
        Object.assign(v, { name: body.name, sku: body.sku, price_cents: body.price_cents, active: body.active, position: body.position, updated_at: stamp() });
        return v;
      }
      if ((m = url.match(/^\/catalog\/products\/([^/?]+)\/sales-mode$/)) && method === 'PUT') {
        const p = products.get(m[1]!)!;
        if (body.expectedUpdatedAt !== p.updated_at) throw new Error('revision_conflict');
        const own = variants.filter(v => v.product_id === p.id);
        if (own.length > 1) throw new Error('requires_one_option');
        if (own.length === 0) variants.push({ id: newId(), product_id: p.id, name: 'Padrão', sku: null, price_cents: body.priceCents, active: true, position: 0, updated_at: stamp(), availability: null });
        else Object.assign(own[0]!, { price_cents: body.priceCents, updated_at: stamp() });
        p.sales_mode = body.mode;
        p.updated_at = stamp();
        return { updated_at: p.updated_at };
      }
      if ((m = url.match(/^\/catalog\/products\/([^/?]+)\/variants\/([^/?]+)\/availability$/)) && method === 'PUT') {
        const v = variants.find(x => x.id === m![2])!;
        v.availability = { available: body.available, price_override_cents: body.price_override_cents };
        return {};
      }
      if ((m = url.match(/^\/catalog\/products\/([^/?]+)\/modifier-groups(?:\/([^/?]+))?$/))) {
        const set = groups.get(m[1]!) ?? new Set<string>();
        groups.set(m[1]!, set);
        if (method === 'GET') return { items: [...set].map(group_id => ({ group_id })) };
        if (method === 'POST') { if (set.has(m[2]!)) throw new Error('duplicado'); set.add(m[2]!); return {}; }
        if (method === 'DELETE') { set.delete(m[2]!); return {}; }
      }
      if ((m = url.match(/^\/catalog\/products\/([^/?]+)\/publish$/)) && method === 'POST') {
        const p = products.get(m[1]!)!;
        if (body.expectedUpdatedAt && body.expectedUpdatedAt !== p.updated_at) throw new Error('409 conflito de revisão (publicação)');
        if (!variants.some(v => v.product_id === p.id && v.active)) throw new Error('400 produto sem opção ativa');
        p.status = 'active';
        p.updated_at = stamp();
        return { status: 'active', updated_at: p.updated_at };
      }
      throw new Error(`rota não simulada: ${call}`);
    })();
    if (fault && fault.when === 'after') { fault.remaining--; throw new Error('resposta perdida (depois da persistência)'); }
    return result as T;
  };
  return { api, products, variants, groups, calls, failWith };
}

const CATEGORY = '11111111-1111-4111-8111-111111111111';
const CLIENT_ID = '22222222-2222-4222-8222-222222222222';
const baseInput = (over: Partial<PersistInput> = {}): PersistInput => ({
  basics: { name: 'Pizza Casa', categoryId: CATEGORY, description: 'Descrição', internalCode: '' },
  salesMode: 'options',
  singlePriceCents: null,
  variants: [
    { id: 'temp-a', name: 'Pequena', sku: 'PQ', priceCents: 3000, active: true, position: 0 },
    { id: 'temp-b', name: 'Média', sku: null, priceCents: 4000, active: true, position: 1 },
    { id: 'temp-c', name: 'Grande', sku: null, priceCents: 5000, active: true, position: 2 },
  ],
  groupIds: ['g-1', 'g-2'],
  availability: { 'temp-a': { available: true, priceOverrideCents: 3200 }, 'temp-b': { available: false, priceOverrideCents: null } },
  imageBlob: null,
  desiredStatus: 'active',
  deferDependencies: true,
  ...over,
});

test('1. cria produto com múltiplas variantes, complementos e disponibilidade sem rascunho prévio', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  const result = await persistProduct(baseInput(), p, s.api);
  assert.equal(result.status, 'active');
  assert.equal(s.products.size, 1);
  assert.equal(s.variants.length, 3);
  assert.deepEqual([...s.groups.get(CLIENT_ID)!].sort(), ['g-1', 'g-2']);
  assert.equal(s.variants.find(v => v.name === 'Pequena')!.availability!.price_override_cents, 3200);
  assert.equal(s.variants.find(v => v.name === 'Média')!.availability!.available, false);
  assert.equal(s.products.get(CLIENT_ID)!.status, 'active');
});

test('2. falha na segunda criação de variante e retry sem duplicar', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  let posts = 0;
  s.failWith(c => c === `POST /catalog/products/${CLIENT_ID}/variants` && ++posts === 2, 'before');
  await assert.rejects(() => persistProduct(baseInput(), p, s.api), /antes/);
  assert.equal(s.variants.length, 1);
  assert.equal(s.products.get(CLIENT_ID)!.status, 'draft', 'publicação incompleta é impedida');
  const retryInput = baseInput();
  const v1ServerId = p.variantIdMap['temp-a']!;
  retryInput.variants[0] = { ...retryInput.variants[0]!, id: v1ServerId, isNew: false };
  await persistProduct(retryInput, p, s.api);
  assert.equal(s.variants.length, 3);
  assert.deepEqual(s.variants.map(v => v.name).sort(), ['Grande', 'Média', 'Pequena']);
  assert.equal(s.products.get(CLIENT_ID)!.status, 'active');
});

test('3. resposta perdida após persistência efetiva da variante é reconciliada sem duplicar', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  let posts = 0;
  s.failWith(c => c === `POST /catalog/products/${CLIENT_ID}/variants` && ++posts === 3, 'after');
  await persistProduct(baseInput(), p, s.api);
  assert.equal(s.variants.length, 3, 'a variante persistida cuja resposta se perdeu foi adotada, não recriada');
  assert.equal(Object.keys(p.variantIdMap).length, 3);
  assert.equal(p.inFlightVariant, null);
});

test('3b. resposta perdida + listagem indisponível: próxima execução reconcilia antes de criar', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  let posts = 0;
  s.failWith(c => c === `POST /catalog/products/${CLIENT_ID}/variants` && ++posts === 2, 'after');
  let listings = 0;
  // Após o POST perdido, a reconciliação imediata (3ª listagem: 1ª antes de A, 2ª antes de B... ) também falha.
  s.failWith(c => c === `GET /catalog/products/${CLIENT_ID}/variants` && ++listings === 3, 'before');
  await assert.rejects(() => persistProduct(baseInput(), p, s.api));
  assert.ok(p.inFlightVariant, 'marcador de operação em voo preservado');
  assert.equal(s.variants.length, 2);
  await persistProduct(baseInput(), p, s.api);
  assert.equal(s.variants.length, 3, 'sem duplicação da variante cuja resposta foi perdida');
});

test('3c. estado ambíguo falha fechado e bloqueia novas gravações', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  let posts = 0;
  s.failWith(c => c === `POST /catalog/products/${CLIENT_ID}/variants` && ++posts === 2, 'after');
  // Outro agente cria uma variante extra durante a janela ambígua.
  const original = s.api;
    const api: ApiFn = async (url, init) => {
    const injectIntruder = init?.method === 'POST' && url.endsWith('/variants') && posts === 1;
    try {
      return await original(url, init);
    } finally {
      if (injectIntruder) {
        s.variants.push({ id: 'intruder', product_id: CLIENT_ID, name: 'Intrusa', sku: null, price_cents: 1, active: true, position: 9, updated_at: 'x', availability: null });
      }
    }
  };
  await assert.rejects(() => persistProduct(baseInput(), p, api), PersistenceError);
  assert.ok(p.blocked);
  await assert.rejects(() => persistProduct(baseInput(), p, original), /rascunho/);
  assert.equal(s.products.get(CLIENT_ID)!.status, 'draft');
});

test('4. falha após criar o produto, antes das dependências, preserva progresso e conclui no retry', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  s.failWith(c => c === `GET /catalog/products/${CLIENT_ID}/variants`, 'before');
  await assert.rejects(() => persistProduct(baseInput(), p, s.api));
  assert.equal(p.productId, CLIENT_ID);
  assert.equal(s.products.size, 1);
  await persistProduct(baseInput(), p, s.api);
  assert.equal(s.products.size, 1, 'produto não duplicado');
  assert.equal(s.variants.length, 3);
});

test('4b. resposta perdida da criação do produto é reconciliada (identificador estável)', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  s.failWith(c => c === 'POST /catalog/products', 'after');
  await persistProduct(baseInput(), p, s.api);
  assert.equal(s.products.size, 1);
  assert.equal(s.variants.length, 3);
});

test('6. preço único: recuperação segura após resposta perdida do modo de venda', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  s.failWith(c => c === `PUT /catalog/products/${CLIENT_ID}/sales-mode`, 'after');
  const input = baseInput({ salesMode: 'single', singlePriceCents: 1250, variants: [], availability: {} });
  await persistProduct(input, p, s.api);
  assert.equal(s.variants.length, 1);
  assert.equal(s.variants[0]!.price_cents, 1250);
  assert.equal(p.variantIdMap['temp-single'], s.variants[0]!.id);
  assert.equal(s.products.get(CLIENT_ID)!.sales_mode, 'single');
});

test('6b. preço único: falha antes da confirmação repete a mesma gravação sem criar segunda opção', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  s.failWith(c => c === `PUT /catalog/products/${CLIENT_ID}/sales-mode`, 'before');
  const input = baseInput({ salesMode: 'single', singlePriceCents: 990, variants: [], availability: {} });
  await assert.rejects(() => persistProduct(input, p, s.api));
  await persistProduct(input, p, s.api);
  assert.equal(s.variants.length, 1);
  assert.equal(s.variants[0]!.price_cents, 990);
});

test('7. status ativo, rascunho e inativo respeitados; produto ativo não é desativado implicitamente', async () => {
  for (const desired of ['draft', 'inactive', 'active'] as const) {
    const s = fakeServer();
    const p = createProgress(CLIENT_ID);
    const res = await persistProduct(baseInput({ desiredStatus: desired }), p, s.api);
    assert.equal(res.status, desired);
    assert.equal(s.products.get(CLIENT_ID)!.status, desired);
  }
  // Produto existente ativo, edição sem pedido de mudança de status: permanece ativo e ninguém publica de novo.
  const s = fakeServer();
  const first = createProgress(CLIENT_ID);
  await persistProduct(baseInput(), first, s.api);
  const prod = s.products.get(CLIENT_ID)!;
  const existing = createProgress(CLIENT_ID, { productId: CLIENT_ID, revision: prod.updated_at, status: 'active', basics: baseInput().basics });
  s.calls.length = 0;
  await persistProduct(baseInput({ basics: { ...baseInput().basics, name: 'Pizza Casa 2' }, desiredStatus: 'active', deferDependencies: false }), existing, s.api);
  assert.equal(s.products.get(CLIENT_ID)!.status, 'active');
  assert.ok(!s.calls.some(c => c.endsWith('/publish')), 'sem republicação implícita');
  // Escolher rascunho em um produto ativo desativa explicitamente, com CAS.
  await persistProduct(baseInput({ basics: { ...baseInput().basics, name: 'Pizza Casa 2' }, desiredStatus: 'draft', deferDependencies: false }), existing, s.api);
  assert.equal(s.products.get(CLIENT_ID)!.status, 'draft');
  // Produto inativo preservado quando a edição não pede mudança.
  const inactive = createProgress(CLIENT_ID, { productId: CLIENT_ID, revision: s.products.get(CLIENT_ID)!.updated_at, status: 'inactive', basics: baseInput().basics });
  s.products.get(CLIENT_ID)!.status = 'inactive';
  await persistProduct(baseInput({ desiredStatus: 'inactive', deferDependencies: false }), inactive, s.api);
  assert.equal(s.products.get(CLIENT_ID)!.status, 'inactive');
});

test('8. revisões separadas por entidade: criar variante não altera nem substitui a revisão do produto', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  await persistProduct(baseInput({ desiredStatus: 'draft' }), p, s.api);
  const prod = s.products.get(CLIENT_ID)!;
  assert.equal(p.productRevision, prod.updated_at, 'revisão do produto rastreada = revisão do servidor');
  for (const variant of s.variants) {
    assert.equal(p.variantRevisions[variant.id], variant.updated_at);
    assert.notEqual(p.variantRevisions[variant.id], p.productRevision);
  }
  // Revisão de produto desatualizada é rejeitada (CAS preservado).
  p.productRevision = '2000-01-01T00:00:00.000Z';
  p.basicsFingerprint = null;
  await assert.rejects(() => persistProduct(baseInput({ desiredStatus: 'draft' }), p, s.api), /409/);
});

test('8b. variante já persistida editada localmente é atualizada com a revisão da variante', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  s.failWith(c => c === `GET /catalog/products/${CLIENT_ID}/modifier-groups`, 'before');
  await assert.rejects(() => persistProduct(baseInput(), p, s.api));
  const edited = baseInput();
  edited.variants[0] = { ...edited.variants[0]!, priceCents: 3300 };
  await persistProduct(edited, p, s.api);
  assert.equal(s.variants.length, 3);
  assert.equal(s.variants.find(v => v.name === 'Pequena')!.price_cents, 3300);
});

test('salvamentos concorrentes são bloqueados', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  const first = persistProduct(baseInput(), p, s.api);
  await assert.rejects(() => persistProduct(baseInput(), p, s.api), /em andamento/);
  await first;
  assert.equal(s.products.size, 1);
});

test('imagem: resposta perdida após upload é reconciliada pelo caminho persistido', async () => {
  const s = fakeServer();
  const p = createProgress(CLIENT_ID);
  const orig = s.api;
  const api: ApiFn = async (url, init) => {
    const r = await orig(url, init);
    if (init?.method === 'POST' && url.endsWith('/image')) {
      s.products.get(CLIENT_ID)!.image_path = `t/${CLIENT_ID}/x.png`;
      s.products.get(CLIENT_ID)!.updated_at = '2026-12-05T01:00:00.000Z';
      throw new Error('resposta perdida do upload');
    }
    return r;
  };
  const image = new Blob(['x'], { type: 'image/png' });
  await persistProduct(baseInput({ imageBlob: image, desiredStatus: 'draft' }), p, api);
  assert.equal(p.imageBlob, image);
  assert.equal(p.productRevision, s.products.get(CLIENT_ID)!.updated_at);
});

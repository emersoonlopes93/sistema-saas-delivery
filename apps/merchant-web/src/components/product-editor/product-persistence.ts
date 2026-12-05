/**
 * Orquestração de persistência do cadastro de produto (MVP-17.1.1).
 *
 * O formulário é preenchido integralmente em memória e gravado somente ao salvar. Como a API publicada
 * não oferece idempotência para todas as operações dependentes, esta camada:
 *  - registra o progresso CONFIRMADO de cada etapa em um objeto mutável mantido pelo chamador;
 *  - nunca recria o que já foi confirmado (identificadores locais -> definitivos);
 *  - reconcilia respostas ambíguas com o estado autoritativo do servidor (leitura), nunca por nome;
 *  - falha fechado quando o estado autoritativo não permite provar o resultado de uma gravação;
 *  - mantém revisões (updated_at) separadas por entidade: produto, variante.
 *
 * Idempotência disponível nos contratos: POST /catalog/products aceita `id` (retorna o existente);
 * PUT de disponibilidade, de modo de venda, de produto e de variante são definições de estado com CAS;
 * a associação de complementos é reconciliada por listagem. O POST de variantes NÃO aceita
 * identificador: a única prova segura de que uma resposta perdida criou a variante é a diferença entre
 * a listagem autoritativa anterior e posterior à chamada (exatamente uma variante nova com os mesmos
 * atributos). Qualquer outro resultado interrompe a operação sem novas tentativas automáticas.
 */

export type DesiredStatus = 'draft' | 'active' | 'inactive';
export type ServerStatus = DesiredStatus | 'archived';

export interface ApiInit {
  method?: string;
  body?: string | FormData;
  headers?: Record<string, string>;
}
export type ApiFn = <T = unknown>(url: string, init?: ApiInit) => Promise<T>;

export interface LocalVariant {
  id: string;
  name: string;
  sku?: string | null;
  priceCents: number;
  active: boolean;
  position: number;
}

export interface AvailabilityEntry {
  available: boolean;
  priceOverrideCents: number | null;
}

export interface PersistInput {
  basics: { name: string; categoryId: string; description: string; internalCode: string };
  salesMode: 'single' | 'options';
  singlePriceCents: number | null;
  variants: LocalVariant[];
  groupIds: string[];
  availability: Record<string, AvailabilityEntry>;
  imageBlob: Blob | null;
  desiredStatus: DesiredStatus;
  /** Sessões de criação gravam as dependências aqui; produtos existentes já as gravam imediatamente. */
  deferDependencies: boolean;
}

export interface PersistProgress {
  clientProductId: string;
  productId: string | null;
  productRevision: string | null;
  serverStatus: ServerStatus | null;
  basicsFingerprint: string | null;
  imageBlob: Blob | null;
  salesMode: 'single' | 'options' | null;
  singlePriceCents: number | null;
  variantIdMap: Record<string, string>;
  variantRevisions: Record<string, string>;
  variantFingerprints: Record<string, string>;
  inFlightVariant: { localId: string; beforeIds: string[] } | null;
  groupsAssociated: string[];
  availabilityApplied: Record<string, string>;
  blocked: string | null;
  running: boolean;
}

export interface PersistResult {
  productId: string;
  status: ServerStatus;
  revision: string | null;
}

export class PersistenceError extends Error {
  readonly step: string;
  readonly ambiguous: boolean;
  constructor(message: string, step: string, ambiguous = false) {
    super(message);
    this.name = 'PersistenceError';
    this.step = step;
    this.ambiguous = ambiguous;
  }
}

interface ServerProduct {
  id: string;
  name: string;
  category_id: string;
  description?: string | null;
  internal_code?: string | null;
  status: ServerStatus;
  sales_mode?: 'single' | 'options';
  image_path?: string | null;
  updated_at?: string;
}
interface ServerVariant {
  id: string;
  name: string;
  sku?: string | null;
  price_cents: number;
  active: boolean;
  position: number;
  updated_at?: string;
  availability?: { available: boolean; price_override_cents: number | null } | null;
}

export function basicsFingerprint(b: PersistInput['basics']): string {
  return JSON.stringify({
    n: b.name.trim(),
    c: b.categoryId,
    d: b.description.trim() || null,
    i: b.internalCode.trim() || null,
  });
}

export function createProgress(
  clientProductId: string,
  existing?: { productId: string; revision: string | null; status: ServerStatus; basics: PersistInput['basics'] },
): PersistProgress {
  return {
    clientProductId,
    productId: existing?.productId ?? null,
    productRevision: existing?.revision ?? null,
    serverStatus: existing?.status ?? null,
    basicsFingerprint: existing ? basicsFingerprint(existing.basics) : null,
    imageBlob: null,
    salesMode: null,
    singlePriceCents: null,
    variantIdMap: {},
    variantRevisions: {},
    variantFingerprints: {},
    inFlightVariant: null,
    groupsAssociated: [],
    availabilityApplied: {},
    blocked: null,
    running: false,
  };
}

const norm = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();

function variantFingerprint(v: LocalVariant): string {
  return JSON.stringify({ n: v.name.trim(), s: norm(v.sku), p: v.priceCents, a: v.active, o: v.position });
}
function serverMatchesLocal(s: ServerVariant, v: LocalVariant): boolean {
  return (
    s.name.trim() === v.name.trim() &&
    s.price_cents === v.priceCents &&
    s.active === v.active &&
    s.position === v.position &&
    norm(s.sku) === norm(v.sku)
  );
}

async function tryGetProduct(api: ApiFn, id: string): Promise<ServerProduct | null> {
  try {
    return await api<ServerProduct>(`/catalog/products/${id}`);
  } catch {
    return null;
  }
}
async function listVariants(api: ApiFn, productId: string): Promise<ServerVariant[]> {
  const res = await api<{ items?: ServerVariant[] }>(`/catalog/products/${productId}/variants?limit=100`);
  return res.items ?? [];
}
async function tryListVariants(api: ApiFn, productId: string): Promise<ServerVariant[] | null> {
  try {
    return await listVariants(api, productId);
  } catch {
    return null;
  }
}

function isDefinitiveRejection(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b(400|403|404|409|422)\b|revision_conflict|conflito/i.test(msg);
}

function requireProductId(p: PersistProgress): string {
  if (!p.productId) throw new PersistenceError('Produto ainda não persistido.', 'product');
  return p.productId;
}

function matchesBasics(found: ServerProduct, b: PersistInput['basics']): boolean {
  return (
    found.name.trim() === b.name.trim() &&
    found.category_id === b.categoryId &&
    (found.description ?? null) === (b.description.trim() || null)
  );
}

async function ensureProduct(input: PersistInput, p: PersistProgress, api: ApiFn): Promise<void> {
  const fp = basicsFingerprint(input.basics);
  const body = {
    name: input.basics.name.trim(),
    category_id: input.basics.categoryId,
    description: input.basics.description.trim() || null,
    internal_code: input.basics.internalCode.trim() || null,
  };
  if (!p.productId) {
    try {
      const created = await api<ServerProduct>('/catalog/products', {
        method: 'POST',
        body: JSON.stringify({ id: p.clientProductId, ...body, status: 'draft', position: 0 }),
      });
      p.productId = created.id;
      p.productRevision = created.updated_at ?? null;
      p.serverStatus = created.status ?? 'draft';
    } catch (err) {
      if (isDefinitiveRejection(err)) throw err;
      // Resposta ambígua: o identificador é estável e o servidor é idempotente por `id`.
      const found = await tryGetProduct(api, p.clientProductId);
      if (!found || !matchesBasics(found, input.basics)) throw err;
      p.productId = found.id;
      p.productRevision = found.updated_at ?? null;
      p.serverStatus = found.status;
    }
    p.basicsFingerprint = fp;
    return;
  }
  if (p.basicsFingerprint === fp) return;
  try {
    const updated = await api<ServerProduct>(`/catalog/products/${p.productId}`, {
      method: 'PUT',
      body: JSON.stringify({ ...body, expectedUpdatedAt: p.productRevision ?? undefined }),
    });
    p.productRevision = updated.updated_at ?? p.productRevision;
  } catch (err) {
    if (isDefinitiveRejection(err)) throw err;
    const found = await tryGetProduct(api, p.productId);
    if (!found || !matchesBasics(found, input.basics)) throw err;
    p.productRevision = found.updated_at ?? p.productRevision;
  }
  p.basicsFingerprint = fp;
}

async function syncImage(input: PersistInput, p: PersistProgress, api: ApiFn): Promise<void> {
  const productId = requireProductId(p);
  if (input.imageBlob === p.imageBlob) return;
  if (!input.imageBlob) {
    const removed = await api<{ updated_at?: string }>(`/catalog/products/${productId}/image`, {
      method: 'DELETE',
      headers: p.productRevision ? { 'x-expected-updated-at': p.productRevision } : undefined,
    });
    p.productRevision = removed.updated_at ?? p.productRevision;
    p.imageBlob = null;
    return;
  }
  const before = (await api<ServerProduct>(`/catalog/products/${productId}`)).image_path ?? null;
  const form = new FormData();
  form.append('image', input.imageBlob);
  try {
    const uploaded = await api<{ updated_at?: string }>(`/catalog/products/${productId}/image`, {
      method: 'POST',
      body: form,
      headers: p.productRevision ? { 'x-expected-updated-at': p.productRevision } : undefined,
    });
    p.productRevision = uploaded.updated_at ?? p.productRevision;
  } catch (err) {
    if (isDefinitiveRejection(err)) throw err;
    const after = await tryGetProduct(api, productId);
    if (!after || !after.image_path || after.image_path === before) throw err;
    p.productRevision = after.updated_at ?? p.productRevision;
  }
  p.imageBlob = input.imageBlob;
}

function adoptVariant(p: PersistProgress, localId: string, server: ServerVariant, local: LocalVariant) {
  p.variantIdMap[localId] = server.id;
  if (server.updated_at) p.variantRevisions[server.id] = server.updated_at;
  p.variantFingerprints[server.id] = variantFingerprint(local);
}

async function reconcileInFlightVariant(
  p: PersistProgress,
  api: ApiFn,
  locals: Map<string, LocalVariant>,
): Promise<void> {
  const flight = p.inFlightVariant;
  if (!flight) return;
  const productId = requireProductId(p);
  const now = await listVariants(api, productId);
  const created = now.filter(v => !flight.beforeIds.includes(v.id));
  if (created.length === 0) {
    p.inFlightVariant = null;
    return;
  }
  const local = locals.get(flight.localId);
  const only = created[0];
  if (created.length === 1 && only && local && serverMatchesLocal(only, local)) {
    adoptVariant(p, flight.localId, only, local);
    p.inFlightVariant = null;
    return;
  }
  p.blocked =
    'Não foi possível confirmar com segurança uma opção enviada ao servidor. O produto foi mantido como rascunho; ' +
    'feche este formulário e reabra o produto na lista para conferir as opções antes de continuar.';
  throw new PersistenceError(p.blocked, 'variants', true);
}

async function syncSingleMode(input: PersistInput, p: PersistProgress, api: ApiFn): Promise<void> {
  const productId = requireProductId(p);
  const price = input.singlePriceCents;
  if (price == null) throw new PersistenceError('Informe um preço válido para o produto.', 'variants');
  if (p.salesMode === 'single' && p.singlePriceCents === price) return;
  const knownId = p.variantIdMap['temp-single'];
  try {
    const result = await api<{ updated_at?: string }>(`/catalog/products/${productId}/sales-mode`, {
      method: 'PUT',
      body: JSON.stringify({
        mode: 'single',
        priceCents: price,
        expectedUpdatedAt: p.productRevision ?? '',
        expectedVariantUpdatedAt: knownId ? p.variantRevisions[knownId] ?? null : null,
      }),
    });
    p.productRevision = result.updated_at ?? p.productRevision;
  } catch (err) {
    const prod = await tryGetProduct(api, productId);
    const vars = await tryListVariants(api, productId);
    const only = vars && vars.length === 1 ? vars[0] : undefined;
    if (prod?.sales_mode === 'single' && only && only.price_cents === price) {
      p.productRevision = prod.updated_at ?? p.productRevision;
    } else {
      throw err;
    }
  }
  const vars = await listVariants(api, productId);
  const only = vars[0];
  if (vars.length !== 1 || !only) {
    p.blocked = 'O preço único não pôde ser confirmado no servidor. Reabra o produto na lista para conferir.';
    throw new PersistenceError(p.blocked, 'variants', true);
  }
  p.variantIdMap['temp-single'] = only.id;
  if (only.updated_at) p.variantRevisions[only.id] = only.updated_at;
  p.salesMode = 'single';
  p.singlePriceCents = price;
}

async function syncOptions(input: PersistInput, p: PersistProgress, api: ApiFn): Promise<void> {
  const productId = requireProductId(p);
  const locals = new Map(input.variants.map(v => [v.id, v] as const));
  await reconcileInFlightVariant(p, api, locals);
  const ordered = [...input.variants].sort((a, b) => a.position - b.position);
  for (const local of ordered) {
    const serverId =
      p.variantIdMap[local.id] ??
      (Object.values(p.variantIdMap).includes(local.id) ? local.id : undefined);
    const body = {
      name: local.name.trim(),
      sku: local.sku?.trim() || null,
      price_cents: local.priceCents,
      active: local.active,
      position: local.position,
    };
    if (!serverId) {
      const beforeIds = (await listVariants(api, productId)).map(v => v.id);
      p.inFlightVariant = { localId: local.id, beforeIds };
      try {
        const created = await api<ServerVariant>(`/catalog/products/${productId}/variants`, {
          method: 'POST',
          body: JSON.stringify(body),
        });
        adoptVariant(p, local.id, created, local);
        p.inFlightVariant = null;
      } catch (err) {
        if (isDefinitiveRejection(err)) throw err;
        // Reconciliação com a listagem autoritativa. Se a própria listagem falhar, o marcador permanece
        // e a próxima execução reconcilia antes de qualquer nova criação.
        try {
          await reconcileInFlightVariant(p, api, locals);
        } catch (reconcileErr) {
          if (reconcileErr instanceof PersistenceError) throw reconcileErr;
        }
        if (!p.variantIdMap[local.id]) throw err;
      }
      continue;
    }
    if (p.variantFingerprints[serverId] === variantFingerprint(local)) continue;
    try {
      const updated = await api<ServerVariant>(`/catalog/variants/${serverId}`, {
        method: 'PUT',
        body: JSON.stringify({ ...body, expectedUpdatedAt: p.variantRevisions[serverId] }),
      });
      if (updated.updated_at) p.variantRevisions[serverId] = updated.updated_at;
    } catch (err) {
      if (isDefinitiveRejection(err)) throw err;
      const current = (await tryListVariants(api, productId))?.find(v => v.id === serverId);
      if (!current || !serverMatchesLocal(current, local)) throw err;
      if (current.updated_at) p.variantRevisions[serverId] = current.updated_at;
    }
    p.variantFingerprints[serverId] = variantFingerprint(local);
  }
}

async function syncGroups(input: PersistInput, p: PersistProgress, api: ApiFn): Promise<void> {
  const productId = requireProductId(p);
  const listed = await api<{ items?: { group_id: string }[] }>(`/catalog/products/${productId}/modifier-groups`);
  const have = new Set((listed.items ?? []).map(i => i.group_id));
  for (const groupId of input.groupIds) {
    if (have.has(groupId)) continue;
    try {
      await api(`/catalog/products/${productId}/modifier-groups/${groupId}`, { method: 'POST' });
    } catch (err) {
      const relisted = await api<{ items?: { group_id: string }[] }>(
        `/catalog/products/${productId}/modifier-groups`,
      ).catch(() => null);
      if (!relisted || !(relisted.items ?? []).some(i => i.group_id === groupId)) throw err;
    }
    have.add(groupId);
    if (!p.groupsAssociated.includes(groupId)) p.groupsAssociated.push(groupId);
  }
  for (const groupId of [...p.groupsAssociated]) {
    if (input.groupIds.includes(groupId) || !have.has(groupId)) continue;
    await api(`/catalog/products/${productId}/modifier-groups/${groupId}`, { method: 'DELETE' });
    p.groupsAssociated = p.groupsAssociated.filter(g => g !== groupId);
  }
}

async function syncAvailability(input: PersistInput, p: PersistProgress, api: ApiFn): Promise<void> {
  const productId = requireProductId(p);
  for (const [localId, entry] of Object.entries(input.availability)) {
    const serverId =
      p.variantIdMap[localId] ??
      (Object.values(p.variantIdMap).includes(localId) ? localId : undefined);
    if (!serverId) continue;
    const fp = JSON.stringify(entry);
    if (p.availabilityApplied[serverId] === fp) continue;
    await api(`/catalog/products/${productId}/variants/${serverId}/availability`, {
      method: 'PUT',
      body: JSON.stringify({ available: entry.available, price_override_cents: entry.priceOverrideCents }),
    });
    p.availabilityApplied[serverId] = fp;
  }
}

async function applyStatus(input: PersistInput, p: PersistProgress, api: ApiFn): Promise<void> {
  const productId = requireProductId(p);
  const target = input.desiredStatus;
  if (p.serverStatus === target) return;
  if (p.serverStatus === 'archived') {
    throw new PersistenceError('Produtos arquivados não podem ser alterados.', 'status');
  }
  if (target === 'active') {
    // Ativação sempre pelo portão autoritativo de publicação, somente após todas as dependências.
    try {
      const published = await api<{ updated_at?: string }>(`/catalog/products/${productId}/publish`, {
        method: 'POST',
        body: JSON.stringify({ expectedUpdatedAt: p.productRevision ?? undefined }),
      });
      p.productRevision = published?.updated_at ?? p.productRevision;
    } catch (err) {
      if (isDefinitiveRejection(err)) throw err;
      const found = await tryGetProduct(api, productId);
      if (found?.status !== 'active') throw err;
      p.productRevision = found.updated_at ?? p.productRevision;
    }
    const confirmed = await tryGetProduct(api, productId);
    if (confirmed && confirmed.status !== 'active') {
      throw new PersistenceError('A publicação não foi confirmada pelo servidor.', 'status', true);
    }
    if (confirmed?.updated_at) p.productRevision = confirmed.updated_at;
    p.serverStatus = 'active';
    return;
  }
  const body = {
    name: input.basics.name.trim(),
    category_id: input.basics.categoryId,
    description: input.basics.description.trim() || null,
    internal_code: input.basics.internalCode.trim() || null,
    status: target,
    expectedUpdatedAt: p.productRevision ?? undefined,
  };
  try {
    const updated = await api<ServerProduct>(`/catalog/products/${productId}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
    p.productRevision = updated.updated_at ?? p.productRevision;
  } catch (err) {
    const found = await tryGetProduct(api, productId);
    if (found?.status !== target) throw err;
    p.productRevision = found.updated_at ?? p.productRevision;
  }
  p.serverStatus = target;
}

export async function persistProduct(input: PersistInput, p: PersistProgress, api: ApiFn): Promise<PersistResult> {
  if (p.blocked) throw new PersistenceError(p.blocked, 'blocked', true);
  if (p.running) throw new PersistenceError('Já existe um salvamento em andamento.', 'concurrency');
  p.running = true;
  try {
    await ensureProduct(input, p, api);
    if (input.deferDependencies) {
      await syncImage(input, p, api);
      if (input.salesMode === 'single') await syncSingleMode(input, p, api);
      else await syncOptions(input, p, api);
      await syncGroups(input, p, api);
      await syncAvailability(input, p, api);
    }
    await applyStatus(input, p, api);
    return {
      productId: requireProductId(p),
      status: p.serverStatus ?? 'draft',
      revision: p.productRevision,
    };
  } finally {
    p.running = false;
  }
}

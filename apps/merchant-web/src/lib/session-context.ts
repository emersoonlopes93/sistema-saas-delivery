/** In-memory routing context; never backend authorization or a token store. */
export type SessionContext =
  | { mode: 'normal' }
  | { mode: 'read' | 'edit'; context: Record<string, unknown> & { identity: string; sessionId: string; tenantId: string; storeId: string; expiresAt: string } };

export const SESSION_CONTEXT_EVENT = 'pedehub:session-context';
export const DATA_CHANGED_EVENT = 'pedehub:data-changed';
export const PERMISSION_DENIED_EVENT = 'pedehub:permission-denied';
export const CONTEXT_COOKIE = 'pedehub_context_epoch';
let generation = 0;
let credentialRevision = 0;
/** Fence expired-token failures without discarding same-identity forms/query caches. */
export function sessionCredentialVersion() { return credentialRevision; }
export function noteSessionCredentialsChanged() { credentialRevision++; }
let cached: { value: SessionContext; until: number; fingerprint: string } | undefined;
let pending: { promise: Promise<SessionContext>; generation: number; fingerprint: string } | undefined;

/** Renew the routing hint on revalidation without discarding a valid session. */
export function expireSessionContextHint() { cached = undefined; }

function fingerprint() {
  return document.cookie.split('; ').find(item => item.startsWith(`${CONTEXT_COOKIE}=`)) || '';
}

export function invalidateSessionContext(broadcast = true, reason: 'changed' | 'denied' = 'changed') {
  generation++;
  cached = undefined;
  pending = undefined;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SESSION_CONTEXT_EVENT));
    // Only a reason and nonce are stored. No identity, tenant, token or administrative data.
    if (broadcast) localStorage.setItem('pedehub_context_changed', JSON.stringify({ reason, nonce: crypto.randomUUID() }));
  }
}

export function sessionContextVersion() { return `${generation}:${typeof document === 'undefined' ? '' : fingerprint()}`; }

export async function getSessionContext(): Promise<SessionContext> {
  const current = fingerprint();
  if (cached && cached.fingerprint !== current) invalidateSessionContext(false);
  if (cached && cached.until > Date.now()) return cached.value;
  if (pending?.generation === generation && pending.fingerprint === current) return pending.promise;
  const epoch = generation;
  const promise = (async (): Promise<SessionContext> => {
    const response = await fetch('/api/assistance/session', { credentials: 'same-origin', cache: 'no-store' });
    let value: SessionContext;
    if (response.status === 204) value = { mode: 'normal' };
    else {
      if (!response.ok) throw Object.assign(new Error('Sessão assistida expirada, revogada ou indisponível. Encerre o acesso.'), { status: response.status });
      const context = await response.json();
      const mode = context.identity === 'assisted_platform_actor' && context.scope === 'read_only' ? 'read' : context.identity === 'assisted_catalog_editor' ? 'edit' : null;
      if (!mode || !context.sessionId || !context.tenantId || !context.storeId || !Number.isFinite(Date.parse(context.expiresAt)) || Date.parse(context.expiresAt) <= Date.now()) {
        throw Object.assign(new Error('Contexto assistido inválido ou expirado.'), { status: 401 });
      }
      value = { mode, context };
    }
    if (epoch !== generation || fingerprint() !== current) throw new DOMException('Contexto alterado', 'AbortError');
    cached = { value, fingerprint: current, until: value.mode === 'normal' ? Infinity : Math.min(Date.now() + 15000, Date.parse(value.context.expiresAt)) };
    return value;
  })();
  pending = { promise, generation: epoch, fingerprint: current };
  try { return await promise; }
  finally { if (pending?.promise === promise) pending = undefined; }
}

export function notifyDataChanged(endpoint: string) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DATA_CHANGED_EVENT, { detail: endpoint }));
}

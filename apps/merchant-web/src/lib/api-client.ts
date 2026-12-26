import { getAccessToken } from './auth';
import { getSessionContext, invalidateSessionContext, notifyDataChanged, sessionContextVersion, sessionCredentialVersion, expireSessionContextHint, PERMISSION_DENIED_EVENT } from './session-context';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';

export interface RequestOptions extends RequestInit {
  /** Explicit tokens are only for controlled integrations/tests. Browser calls use Supabase session cookies. */
  token?: string;
  tenantId?: string;
  storeId?: string;
}

export async function apiClient<T>(
  endpoint: string,
  options: RequestOptions = {}
): Promise<T> {
  const browser = typeof window !== 'undefined';
  const version = browser ? sessionContextVersion() : '';
  const tenantId = options.tenantId ?? (browser ? localStorage.getItem('saas_tenant_id') ?? undefined : undefined);
  const storeId = options.storeId ?? (browser ? localStorage.getItem('saas_store_id') ?? undefined : undefined);
  try {
    const result = await request<T>(endpoint, { ...options, tenantId, storeId });
    if ((options.method || 'GET').toUpperCase() !== 'GET') notifyDataChanged(endpoint);
    if (browser && version !== sessionContextVersion()) throw new DOMException('Contexto alterado', 'AbortError');
    return result;
  } catch (error) {
    if (browser && version !== sessionContextVersion()) throw new DOMException('Contexto alterado', 'AbortError');
    const status = (error as { status?: number }).status;
    const credentials = (error as { credentialRevision?: number }).credentialRevision;
    if (browser && status === 401 && credentials !== undefined && credentials !== sessionCredentialVersion()) {
      throw new DOMException('Credenciais renovadas durante a requisição', 'AbortError');
    }
    // A denial from a bootstrap endpoint means the administrative context itself
    // is unavailable. Other 403s remain local to the denied operation.
    const contextEndpoint = /^\/?(?:onboarding\/user-tenants|entitlements|assisted\/store)(?:\?|$)/.test(endpoint);
    if (browser && (status === 401 || (status === 403 && contextEndpoint))) {
      invalidateSessionContext(true, 'denied');
      window.dispatchEvent(new Event('pedehub:access-denied'));
    } else if (browser && status === 403) {
      expireSessionContextHint();
      window.dispatchEvent(new CustomEvent(PERMISSION_DENIED_EVENT, { detail: endpoint }));
    }
    throw error;
  }
}

async function request<T>(
  endpoint: string,
  options: RequestOptions = {}
): Promise<T> {
  const { token, tenantId, storeId, headers, ...rest } = options;

  const defaultHeaders: Record<string, string> = {};
  if (!(typeof FormData !== 'undefined' && rest.body instanceof FormData)) {
    defaultHeaders['Content-Type'] = 'application/json';
  }

  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;

  // Assisted access is independent of the merchant's Supabase Auth session.
  // Never forward a browser-supplied tenant id, store id or privileged token.
  if (typeof window !== 'undefined') {
    const session = await getSessionContext();
    if (session.mode === 'read') {
      if ((rest.method || 'GET').toUpperCase() !== 'GET') {
        const denied = new Error('Modo assistido: alterações são proibidas.') as Error & { status?: number };
        denied.status = 403;
        throw denied;
      }
      const response = await fetch(
        `/api/assistance/read?endpoint=${encodeURIComponent(cleanEndpoint)}`,
        { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: rest.signal },
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const message = data?.message || 'Consulta assistida não autorizada.';
        const error = new Error(Array.isArray(message) ? message.join(', ') : message) as Error & { status?: number; data?: unknown };
        error.status = response.status;
        error.data = data;
        throw error;
      }
      return data as T;
    }
    if (session.mode === 'edit') {
      const method = (rest.method || 'GET').toUpperCase();
      if (method === 'GET') {
        const response = await fetch(
          `/api/assistance/edit-read?endpoint=${encodeURIComponent(cleanEndpoint)}`,
          { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: rest.signal },
        );
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          const message = data?.message || 'Consulta assistida não autorizada.';
          const error = new Error(Array.isArray(message) ? message.join(', ') : message) as Error & { status?: number; data?: unknown };
          error.status = response.status;
          error.data = data;
          throw error;
        }
        return data as T;
      }
      const getHeader = (name: string): string | undefined => {
        if (!headers) return undefined;
        if (headers instanceof Headers) return headers.get(name) ?? undefined;
        if (Array.isArray(headers)) {
          const hit = headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
          return hit?.[1];
        }
        const obj = headers as Record<string, string>;
        return obj[name] ?? obj[name.toLowerCase()];
      };
      const idempotencyKey = getHeader('x-idempotency-key') || getHeader('idempotency-key') || (
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`
      );
      const expectedUpdatedAt = getHeader('x-expected-updated-at');
      const imgMatch = /^\/catalog\/(products|pizzas|combos)\/([0-9a-fA-F-]{36})\/image$/.exec(cleanEndpoint);
      if (imgMatch && (method === 'POST' || method === 'DELETE')) {
        const kindParam = imgMatch[1] === 'pizzas' ? '&kind=pizza' : imgMatch[1] === 'combos' ? '&kind=combo' : '';
        const response = await fetch(`/api/assistance/edit-image?productId=${imgMatch[2]}${kindParam}`, {
          method,
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            'x-idempotency-key': idempotencyKey,
            ...(expectedUpdatedAt ? { 'x-expected-updated-at': expectedUpdatedAt } : {}),
          },
          body: method === 'POST' ? rest.body : undefined,
          signal: rest.signal,
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          const message = data?.message || 'Operação de imagem não autorizada.';
          const error = new Error(Array.isArray(message) ? message.join(', ') : message) as Error & { status?: number; data?: unknown };
          error.status = response.status;
          error.data = data;
          throw error;
        }
        return data as T;
      }
      if (
        method === 'POST' &&
        (cleanEndpoint === '/catalog/import/preview' || cleanEndpoint === '/catalog/import/preview-media') &&
        typeof FormData !== 'undefined' &&
        rest.body instanceof FormData
      ) {
        const action = cleanEndpoint === '/catalog/import/preview-media' ? 'preview-media' : 'preview';
        const response = await fetch(`/api/assistance/edit-import?action=${action}`, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          body: rest.body,
          signal: rest.signal,
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          const message = data?.message || 'Falha ao processar importação assistida.';
          const error = new Error(Array.isArray(message) ? message.join(', ') : message) as Error & { status?: number; data?: unknown };
          error.status = response.status;
          error.data = data;
          throw error;
        }
        return data as T;
      }
      if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
        let payload: unknown = undefined;
        if (typeof rest.body === 'string' && rest.body.length > 0) {
          payload = JSON.parse(rest.body);
        }
        const response = await fetch('/api/assistance/edit-mutate', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            'x-idempotency-key': idempotencyKey,
          },
          body: JSON.stringify({ method, endpoint: cleanEndpoint, payload }),
          signal: rest.signal,
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          const message = data?.message || 'Edição assistida não autorizada.';
          const error = new Error(Array.isArray(message) ? message.join(', ') : message) as Error & { status?: number; data?: unknown };
          error.status = response.status;
          error.data = data;
          throw error;
        }
        return data as T;
      }
      const denied = new Error('Modo de edição assistida: operação fora do escopo autorizado.') as Error & { status?: number };
      denied.status = 403;
      throw denied;
    }
  }

  const sessionToken = token || (typeof window !== 'undefined' ? await getAccessToken() : null);
  const storedTenantId =
    tenantId || (typeof window !== 'undefined' ? localStorage.getItem('saas_tenant_id') : null);
  const storedStoreId =
    storeId || (typeof window !== 'undefined' ? localStorage.getItem('saas_store_id') : null);

  if (sessionToken) {
    defaultHeaders['Authorization'] = `Bearer ${sessionToken}`;
  }
  if (storedTenantId) {
    defaultHeaders['x-tenant-id'] = storedTenantId;
  }
  if (storedStoreId) {
    defaultHeaders['x-store-id'] = storedStoreId;
  }

  const credentialRevision = typeof window !== 'undefined' && !token ? sessionCredentialVersion() : undefined;
  const response = await fetch(`${API_URL}${cleanEndpoint}`, {
    headers: {
      ...defaultHeaders,
      ...(headers as Record<string, string>),
    },
    ...rest,
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const message = data?.message || 'Falha na requisição';
    const error = new Error(Array.isArray(message) ? message.join(', ') : message) as Error & {
      status?: number;
      data?: unknown;
      credentialRevision?: number;
    };
    error.status = response.status;
    error.data = data;
    error.credentialRevision = credentialRevision;
    throw error;
  }

  return data as T;
}

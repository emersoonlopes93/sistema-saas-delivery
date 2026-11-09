import { getAccessToken } from './auth';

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
  const { token, tenantId, storeId, headers, ...rest } = options;

  const defaultHeaders: Record<string, string> = {};
  if (!(typeof FormData !== 'undefined' && rest.body instanceof FormData)) {
    defaultHeaders['Content-Type'] = 'application/json';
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

  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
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
    };
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data as T;
}

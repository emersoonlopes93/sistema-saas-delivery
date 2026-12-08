import { QueryClient } from '@tanstack/react-query';
import { apiClient, type RequestOptions } from './api-client';
import { sessionContextVersion } from './session-context';

export type MerchantScope = {
  identity: string; tenantId: string; storeId: string;
  mode: 'normal' | 'read' | 'edit'; sessionId: string; permissions: string;
};
const environment = [process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api', process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'unconfigured'];
export function merchantKey(scope: MerchantScope, endpoint: string) {
  const [path = '', search = ''] = endpoint.split('?');
  const params = new URLSearchParams(search); params.sort();
  return ['merchant', ...environment, scope.identity, scope.tenantId, scope.storeId, scope.mode, scope.sessionId, scope.permissions, path, params.toString()] as const;
}
export function merchantStaleTime(endpoint: string) {
  const path = endpoint.split('?')[0] ?? '';
  if (
    path === '/catalog/categories' ||
    path === '/catalog/categories/overview' ||
    path === '/catalog/modifier-groups' ||
    path === '/catalog/modifier-groups/overview' ||
    path === '/catalog/showcases' ||
    /^\/stores\/[^/]+\/branding$/.test(path)
  ) {
    return 300000;
  }
  if (path.startsWith('/catalog/')) return 60000;
  if (path === '/orders/dashboard') return 30000;
  return 0;
}
export function createMerchantQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 10 * 60000, refetchOnWindowFocus: true }, mutations: { retry: false } } });
}
export function discardDeniedQueryData(client: QueryClient, path: string) {
  for (const query of client.getQueryCache().findAll({ predicate: entry => entry.queryKey.at(-2) === path })) {
    const status = (query.state.error as { status?: number } | null)?.status;
    if (status === 401 || status === 403) query.setState({ data: undefined, dataUpdatedAt: 0 });
    if (!query.isActive()) client.removeQueries({ queryKey: query.queryKey, exact: true });
  }
}
export function merchantQueryOptions<T>(scope: MerchantScope, endpoint: string) {
  return {
    queryKey: merchantKey(scope, endpoint),
    queryFn: ({ signal }: { signal: AbortSignal }) => apiClient<T>(endpoint, { tenantId: scope.tenantId, storeId: scope.storeId, signal }),
    staleTime: scope.mode === 'normal' ? merchantStaleTime(endpoint) : 0,
    gcTime: scope.mode === 'normal' ? 10 * 60000 : 0,
  };
}

/** Cancellation with revert can resolve cached data; fence the returned promise too. */
export async function fetchMerchantQuery<T>(client: QueryClient, scope: MerchantScope, endpoint: string, request: RequestOptions = {}): Promise<T> {
  const version = sessionContextVersion();
  const data = await client.fetchQuery<T>({ ...merchantQueryOptions<T>(scope, endpoint),
    queryFn: ({ signal }) => apiClient<T>(endpoint, {
      ...request, tenantId: scope.tenantId, storeId: scope.storeId,
      signal: request.signal ? AbortSignal.any([signal, request.signal]) : signal,
    }),
  });
  if (version !== sessionContextVersion() || request.signal?.aborted) throw new DOMException('Contexto alterado', 'AbortError');
  return data;
}

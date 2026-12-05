import { QueryClient } from '@tanstack/react-query';
import { apiClient } from './api-client';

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
  if (path === '/catalog/categories' || path === '/catalog/modifier-groups' || path === '/catalog/showcases' || /^\/stores\/[^/]+\/branding$/.test(path)) return 300000;
  if (path.startsWith('/catalog/')) return 60000;
  if (path === '/orders/dashboard') return 30000;
  return 0;
}
export function createMerchantQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 10 * 60000, refetchOnWindowFocus: true }, mutations: { retry: false } } });
}
export function merchantQueryOptions<T>(scope: MerchantScope, endpoint: string) {
  return {
    queryKey: merchantKey(scope, endpoint),
    queryFn: ({ signal }: { signal: AbortSignal }) => apiClient<T>(endpoint, { tenantId: scope.tenantId, storeId: scope.storeId, signal }),
    staleTime: scope.mode === 'normal' ? merchantStaleTime(endpoint) : 0,
    gcTime: scope.mode === 'normal' ? 10 * 60000 : 0,
  };
}

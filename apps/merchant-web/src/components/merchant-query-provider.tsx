'use client';

import * as React from 'react';
import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { createMerchantQueryClient, merchantQueryOptions, fetchMerchantQuery, discardDeniedQueryData, type MerchantScope } from '@/lib/merchant-query';
import { DATA_CHANGED_EVENT, SESSION_CONTEXT_EVENT, PERMISSION_DENIED_EVENT } from '@/lib/session-context';
import type { RequestOptions } from '@/lib/api-client';

const ScopeContext = React.createContext<MerchantScope | null>(null);

/** One client per mounted, authorized context. Nothing is serialized to browser storage. */
export function MerchantQueryProvider({ scope, epoch, children }: { scope: MerchantScope; epoch: number; children: React.ReactNode }) {
  const scopeKey = JSON.stringify(scope);
  // Swapping the client isolates remote data while preserving form guards on a
  // store change. Identity/tenant/assistance changes remount at the shell boundary.
  const client = React.useMemo(createMerchantQueryClient, [scopeKey, epoch]);
  const stableScope = React.useMemo(() => JSON.parse(scopeKey) as MerchantScope, [scopeKey]);
  React.useEffect(() => {
    const invalidate = () => { void client.invalidateQueries(); };
    const clear = () => { void client.cancelQueries(); client.clear(); };
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('pedehub-query-invalidation') : null;
    const changed = () => { invalidate(); channel?.postMessage('invalidate'); };
    const deniedTimers = new Set<number>();
    const permissionDenied = (event: Event) => {
      const path = (event as CustomEvent<string>).detail.split('?')[0];
      // Let the failed observer publish its error before discarding cached
      // resource. Do not refetch a forbidden query or clear unrelated pages.
      const timer = window.setTimeout(() => {
        deniedTimers.delete(timer);
        discardDeniedQueryData(client, path ?? '');
      }, 0);
      deniedTimers.add(timer);
    };
    const prefetch = (event: Event) => {
      if (stableScope.mode !== 'normal') return;
      const href = (event as CustomEvent<string>).detail;
      const endpoints: Record<string, string> = {
        '/catalog/products': '/catalog/products?limit=20&offset=0',
        '/catalog/categories': '/catalog/categories?limit=20&offset=0',
        '/catalog/modifiers': '/catalog/modifier-groups?limit=20&offset=0',
        '/catalog/combos': '/catalog/combos?limit=20&offset=0',
        '/catalog/showcases': '/catalog/showcases?',
      };
      const endpoint = endpoints[href];
      if (endpoint) void client.prefetchQuery(merchantQueryOptions(stableScope, endpoint));
    };
    if (channel) channel.onmessage = invalidate;
    window.addEventListener(DATA_CHANGED_EVENT, changed);
    window.addEventListener(SESSION_CONTEXT_EVENT, clear);
    window.addEventListener(PERMISSION_DENIED_EVENT, permissionDenied);
    window.addEventListener('pedehub:navigation-intent', prefetch);
    return () => {
      window.removeEventListener(DATA_CHANGED_EVENT, changed);
      window.removeEventListener(SESSION_CONTEXT_EVENT, clear);
      window.removeEventListener(PERMISSION_DENIED_EVENT, permissionDenied);
      deniedTimers.forEach(timer => window.clearTimeout(timer));
      window.removeEventListener('pedehub:navigation-intent', prefetch);
      channel?.close(); clear();
    };
  }, [client, stableScope]);
  return <ScopeContext.Provider value={stableScope}><QueryClientProvider client={client}>{children}</QueryClientProvider></ScopeContext.Provider>;
}

export function useMerchantScope() {
  const scope = React.useContext(ScopeContext);
  if (!scope) throw new Error('Cache administrativo fora do contexto autorizado.');
  return scope;
}

export function useMerchantQuery<T>(endpoint: string, enabled = true, refetchInterval: number | false = false) {
  const scope = useMerchantScope();
  const query = useQuery({ ...merchantQueryOptions<T>(scope, endpoint), enabled, refetchInterval });
  const status = (query.error as { status?: number } | null)?.status;
  return { ...query, data: status === 401 || status === 403 ? undefined : query.data };
}

/** Imperative bridge for existing event/poll loops; staleTime=0 always consults the API. */
export function useMerchantFetch() {
  const client = useQueryClient();
  const scope = useMerchantScope();
  return React.useCallback(<T,>(endpoint: string, request: RequestOptions = {}) => {
    return fetchMerchantQuery<T>(client, scope, endpoint, request);
  }, [client, scope]);
}

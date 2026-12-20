import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { nativeSecureGet, nativeSecureRemove, nativeSecureSet, isNativeAndroid, nativeAuthLock } from './native.ts';

const viteEnv = ((import.meta as any).env ?? {}) as Record<string, string | undefined>;
const RAW_API_URL =
  viteEnv.VITE_API_URL?.trim() ||
  viteEnv.VITE_API_BASE_URL?.trim() ||
  'https://api2.kigula.dpdns.org/api';
const API_URL = RAW_API_URL.replace(/\/+$/, '');
const SUPABASE_URL = viteEnv.VITE_SUPABASE_URL?.trim() || '';
const SUPABASE_KEY = viteEnv.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || '';

export function getNativeAuthConfiguration() {
  return {authBase:SUPABASE_URL.replace(/\/+$/,''), authPublishableKey:SUPABASE_KEY, authStorageKey:'sb_sb-'+new URL(SUPABASE_URL).hostname.split('.')[0]+'-auth-token'};
}
export const isConfigured = Boolean(SUPABASE_URL && SUPABASE_KEY);

const secureStorageAdapter = {
  getItem: (key: string) => nativeSecureGet(`sb_${key}`),
  setItem: (key: string, value: string) => nativeSecureSet(`sb_${key}`, value),
  removeItem: (key: string) => nativeSecureRemove(`sb_${key}`),
};

let supabaseInstance: SupabaseClient | null = null;
export function getSupabase(): SupabaseClient {
  if (!supabaseInstance) {
    supabaseInstance = createClient(
      SUPABASE_URL || 'https://invalid.local',
      SUPABASE_KEY || 'invalid',
      {
        auth: {
          lock: isNativeAndroid() ? nativeAuthLock : undefined,
          storage: isNativeAndroid() ? secureStorageAdapter : undefined,
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: false,
        },
      },
    );
  }
  return supabaseInstance;
}

export class ApiError extends Error {
  readonly status: number;
  readonly reason?: string;
  constructor(message: string, status: number, reason?: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & {
    token: string;
    tenantId?: string;
    storeId?: string;
    onUnauthorized?: () => void;
  },
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.token}`,
    'x-pedehub-client': 'driver-mobile',
    ...(options.tenantId ? { 'x-tenant-id': options.tenantId } : {}),
    ...(options.storeId ? { 'x-store-id': options.storeId } : {}),
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };

  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
    cache: 'no-store',
  });

  if (res.status === 401 || res.status === 403) {
    options.onUnauthorized?.();
  }

  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const rawMsg = typeof json?.message === 'string' ? json.message : '';
    const isRouteMissing = res.status === 404 && (!rawMsg || /^Cannot (GET|POST|PATCH|PUT|DELETE) \//i.test(rawMsg));
    const friendly = isRouteMissing
      ? 'Serviço do entregador indisponível nesta versão do servidor. Aguarde a atualização da API ou contate a loja.'
      : res.status >= 502
        ? 'Servidor temporariamente indisponível. Tente novamente em instantes.'
        : rawMsg || `Não foi possível concluir a solicitação (${res.status}).`;
    throw new ApiError(friendly, res.status, json?.reason);
  }

  return json as T;
}

export function getApiBaseUrl(): string {
  return API_URL;
}

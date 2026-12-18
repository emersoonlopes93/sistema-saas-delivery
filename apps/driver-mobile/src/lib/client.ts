import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { nativeSecureGet, nativeSecureRemove, nativeSecureSet, isNativeAndroid } from './native';

const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.trim() || 'https://api2.kigula.dpdns.org/api';
const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
const SUPABASE_KEY = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim() || '';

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
  constructor(
    message: string,
    public readonly status: number,
    public readonly reason?: string,
  ) {
    super(message);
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
    throw new ApiError(
      json?.message || `Erro HTTP ${res.status}`,
      res.status,
      json?.reason,
    );
  }

  return json as T;
}

export function getApiBaseUrl(): string {
  return API_URL;
}

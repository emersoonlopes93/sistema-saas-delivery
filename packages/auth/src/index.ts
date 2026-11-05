import { createClient, SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

export interface SupabaseAdminConfig extends SupabaseConfig {
  supabaseServiceRoleKey: string;
}

/**
 * Cria o cliente Supabase para o Frontend/Navegador (usando chave anônima pública)
 */
export function createBrowserSupabaseClient(config: SupabaseConfig): SupabaseClient {
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
    },
  });
}

/**
 * Cria o cliente Supabase administrativo com Service Role (exclusivo para Backend seguro)
 * NUNCA utilizar no frontend!
 */
export function createAdminSupabaseClient(config: SupabaseAdminConfig): SupabaseClient {
  return createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

export * from './session.js';

import { measuredSupabaseFetch } from '../observability/server-timing.js';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

@Injectable()
export class SupabaseService {
  private readonly logger = new Logger(SupabaseService.name);
  private adminClient: SupabaseClient | null = null;
  private anonClient: SupabaseClient | null = null;

  constructor(private readonly configService: ConfigService) {
    const supabaseUrl = this.configService.get<string>('SUPABASE_URL');
    const supabaseKey = this.configService.get<string>('SUPABASE_PUBLISHABLE_KEY') || this.configService.get<string>('SUPABASE_ANON_KEY');
    // SUPABASE_SERVICE_ROLE_KEY is retained only as a gradual migration fallback.
    const serviceRoleKey = this.configService.get<string>('SUPABASE_SECRET_KEY') || this.configService.get<string>('SUPABASE_SERVICE_ROLE_KEY');

    if (supabaseUrl && supabaseKey) {
      this.anonClient = createClient(supabaseUrl, supabaseKey, {
        global: { fetch: measuredSupabaseFetch },
        auth: { persistSession: false },
      });
    }

    if (supabaseUrl && serviceRoleKey) {
      this.adminClient = createClient(supabaseUrl, serviceRoleKey, {
        global: { fetch: measuredSupabaseFetch },
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }

    if (!supabaseUrl || !serviceRoleKey) {
      this.logger.warn(
        'Supabase backend credentials are not fully configured. Protected routes will reject requests.'
      );
    }
  }

  getAdminClient(): SupabaseClient {
    if (!this.adminClient) {
      throw new Error(
        'Supabase Service Role Client is not initialized. Please configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.'
      );
    }
    return this.adminClient;
  }

  getAnonClient(): SupabaseClient {
    if (!this.anonClient) {
      throw new Error(
        'Supabase Anon Client is not initialized. Please configure SUPABASE_URL and SUPABASE_ANON_KEY in .env.'
      );
    }
    return this.anonClient;
  }

  /**
   * Cria um cliente GoTrue/Anon isolado e sem estado compartilhado por operação,
   * evitando contaminação de sessão entre requisições concorrentes de consumidores.
   */
  createStatelessAnonClient(): SupabaseClient {
    const supabaseUrl = this.configService.get<string>('SUPABASE_URL') || '';
    const supabaseKey =
      this.configService.get<string>('SUPABASE_PUBLISHABLE_KEY') ||
      this.configService.get<string>('SUPABASE_ANON_KEY');

    if (!supabaseUrl || !supabaseKey) {
      throw new Error('Supabase public credentials are not configured.');
    }

    return createClient(supabaseUrl, supabaseKey, {
        global: { fetch: measuredSupabaseFetch },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }

  /**
   * Retorna um cliente Supabase autenticado no contexto do usuário (respeitando RLS)
   */
  getClientForUser(accessToken: string): SupabaseClient {
    const supabaseUrl = this.configService.get<string>('SUPABASE_URL') || '';
    const supabaseKey = this.configService.get<string>('SUPABASE_PUBLISHABLE_KEY') || this.configService.get<string>('SUPABASE_ANON_KEY');

    if (!supabaseUrl || !supabaseKey) {
      throw new Error('Supabase public credentials are not configured.');
    }

    return createClient(supabaseUrl, supabaseKey, {
      global: {
        fetch: measuredSupabaseFetch,
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      auth: { persistSession: false },
    });
  }

  /**
   * Valida o token JWT e retorna o usuário autenticado
   */
  async validateUserToken(accessToken: string) {
    const client = this.getClientForUser(accessToken);
    const { data, error } = await client.auth.getUser();

    if (error || !data.user) {
      return null;
    }

    return data.user;
  }
}

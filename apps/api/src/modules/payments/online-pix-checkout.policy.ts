import { PREFERRED_PAYMENT_PROVIDER_CODE } from '@saas/contracts';
import type { SupabaseClient } from '@supabase/supabase-js';

export type OnlinePixEnvironment = 'production' | 'sandbox';

export function resolveOnlinePixCheckoutEnvironment(): OnlinePixEnvironment | null {
  if (process.env.ONLINE_PIX_CHECKOUT_ENABLED !== 'true') return null;
  const environment = process.env.ONLINE_PIX_ENVIRONMENT?.trim().toLowerCase();
  return environment === 'production' || environment === 'sandbox' ? environment : null;
}

export function activeOnlinePixAccountQuery(
  db: SupabaseClient,
  tenantId: string,
  storeId: string,
  environment: OnlinePixEnvironment,
  columns: 'id' | '*',
) {
  return db.from('payment_provider_accounts').select(columns)
    .eq('tenant_id', tenantId)
    .eq('store_id', storeId)
    .eq('provider_code', PREFERRED_PAYMENT_PROVIDER_CODE)
    .eq('environment', environment)
    .eq('verified_live_mode', environment === 'production')
    .eq('auth_status', 'authorized')
    .eq('provider_enabled', true)
    .eq('tenant_enabled', true)
    .eq('pix_enabled', true)
    .eq('emergency_blocked', false)
    .neq('refresh_state', 'reauthorization_required')
    .not('oauth_access_token_enc', 'is', null)
    .not('external_account_id', 'is', null);
}

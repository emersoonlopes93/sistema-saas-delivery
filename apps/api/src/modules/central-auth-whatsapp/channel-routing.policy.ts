import type { WhatsappChannelRoutingMode } from '@saas/contracts';

export type WhatsappCommunicationPurpose =
  | 'consumer_auth_otp'
  | 'consumer_identity_proof'
  | 'store_order_transactional';

export type ResolvedWhatsappSender = 'central' | 'store' | 'none';

/**
 * Parses the routing mode from env or DB configuration.
 * Invalid/unknown values fail closed to `null`.
 */
export function parseWhatsappRoutingMode(
  raw?: string | null,
): WhatsappChannelRoutingMode | null {
  const normalized = (raw ?? 'automatic').trim();
  if (normalized === 'automatic' || normalized === 'store_only' || normalized === 'central_only') {
    return normalized;
  }
  return null;
}

/**
 * Hard security boundary for WhatsApp sender selection:
 *
 * - Authentication credentials (OTP, magic links, session tokens, recovery, phone-change
 *   verification, or any proof that grants account/private-data access) may NEVER be sent
 *   through a tenant/store-controlled WhatsApp instance under ANY routing mode, because the
 *   merchant controls their own linked devices and can read sent messages.
 * - Transactional order notices use the store's own WhatsApp instance in `automatic` and
 *   `store_only`, and are suppressed in `central_only`.
 */
export function resolveAllowedSenderForPurpose(
  mode: WhatsappChannelRoutingMode | null | undefined,
  purpose: WhatsappCommunicationPurpose,
): ResolvedWhatsappSender {
  if (!mode) return 'none';

  if (purpose === 'consumer_auth_otp' || purpose === 'consumer_identity_proof') {
    if (mode === 'automatic' || mode === 'central_only') {
      return 'central';
    }
    // `store_only` explicitly disables central OTP without EVER falling back to the store sender.
    return 'none';
  }

  if (purpose === 'store_order_transactional') {
    if (mode === 'automatic' || mode === 'store_only') {
      return 'store';
    }
    return 'none';
  }

  return 'none';
}

/**
 * Explicit runtime assertion forbidding any auth/OTP dispatch over a tenant/store instance.
 */
export function assertNeverStoreSenderForAuth(sender: ResolvedWhatsappSender): void {
  if (sender === 'store') {
    throw new Error('SECURITY_VIOLATION: tenant/store WhatsApp sender cannot dispatch authentication credentials');
  }
}

export interface RoutingConfigDbLike {
  from(table: string): any;
}

/**
 * Single authoritative precedence for effective WhatsApp channel routing mode:
 *  1. `CENTRAL_AUTH_WHATSAPP_ROUTING_MODE` (unset -> 'automatic'; invalid -> null fail-closed).
 *  2. If `db` is provided for APP_ENV in {'dev', 'production'}:
 *     - DB query error -> null (fail-closed)
 *     - DB row exists -> DB `routing_mode` (invalid -> null fail-closed)
 *     - No DB row -> env routing mode ('automatic' by default, preserving PR #133).
 */
export async function resolveEffectiveWhatsappRoutingMode(
  db?: RoutingConfigDbLike | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<WhatsappChannelRoutingMode | null> {
  const envMode = parseWhatsappRoutingMode(env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE);
  if (!envMode) return null;

  const appEnv = env.APP_ENV?.trim();
  if (!db || (appEnv !== 'dev' && appEnv !== 'production')) {
    return envMode;
  }

  try {
    const { data, error } = await db
      .from('platform_central_auth_whatsapp_config')
      .select('routing_mode')
      .eq('environment', appEnv)
      .maybeSingle();

    if (error) return null;
    if (!data) return envMode;
    return parseWhatsappRoutingMode(typeof data.routing_mode === 'string' ? data.routing_mode : 'automatic');
  } catch {
    return null;
  }
}

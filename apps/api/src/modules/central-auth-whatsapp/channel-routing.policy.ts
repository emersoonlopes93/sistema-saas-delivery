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

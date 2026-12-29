import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { normalizeBrazilianMobileDigits, type WhatsappChannelRoutingMode } from '@saas/contracts';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { decryptIntegrationSecret } from '../integrations/integration-secrets.crypto.js';
import { EvolutionGoAdapter } from '../transactional-whatsapp/evolution-go.adapter.js';
import type { TransportResult } from '../transactional-whatsapp/transport.js';
import {
  assertNeverStoreSenderForAuth,
  parseWhatsappRoutingMode,
  resolveAllowedSenderForPurpose,
} from './channel-routing.policy.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANCE_ID_RE = /^[a-zA-Z0-9_-]{1,100}$/;

export type CentralAuthUnavailableReason =
  | 'invalid_store'
  | 'unsupported_env'
  | 'maintenance_mode'
  | 'disabled'
  | 'store_not_in_pilot'
  | 'invalid_routing_mode'
  | 'routing_store_only'
  | 'db_error'
  | 'db_disabled'
  | 'invalid_credentials'
  | 'global_key_forbidden'
  | 'incomplete_config'
  | 'incomplete_identity'
  | 'identity_unverified'
  | 'store_instance_collision'
  | 'cross_env_collision'
  | 'invalid_provider_url';

export type CentralAuthResolution =
  | {
      available: true;
      environment: 'dev' | 'production';
      routingMode: WhatsappChannelRoutingMode;
      provider: 'evolution_go';
      senderPhone: string;
      senderLabel: string;
      baseUrl: string;
      instanceId: string;
      token: string;
      source: 'db' | 'env';
    }
  | {
      available: false;
      reason: CentralAuthUnavailableReason;
      routingMode: WhatsappChannelRoutingMode | null;
    };

/**
 * Resolves the environment-specific allowlist for central auth WhatsApp pilot stores.
 * DEV never reads PROD and PROD never reads DEV. Empty or unknown environment => [].
 */
export function centralPilotStoreIdsFor(
  getEnv: (key: string) => string | undefined,
): string[] {
  const appEnv = getEnv('APP_ENV')?.trim();
  const key =
    appEnv === 'dev'
      ? 'CENTRAL_AUTH_WHATSAPP_DEV_PILOT_STORE_IDS'
      : appEnv === 'production'
        ? 'CENTRAL_AUTH_WHATSAPP_PROD_PILOT_STORE_IDS'
        : null;
  if (!key) return [];
  const raw = getEnv(key) ?? '';
  return [
    ...new Set(
      raw
        .split(',')
        .map((x) => x.trim().toLowerCase())
        .filter((x) => UUID_RE.test(x)),
    ),
  ];
}

function validateStrictHttpsOrigin(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      parsed.pathname !== '/'
    ) {
      return null;
    }
    return parsed.origin + '/';
  } catch {
    return null;
  }
}

@Injectable()
export class CentralAuthWhatsappService {
  private readonly logger = new Logger(CentralAuthWhatsappService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly config: ConfigService,
  ) {}

  private getEnv = (key: string): string | undefined => {
    const fromConfig = this.config?.get<string>(key);
    return fromConfig !== undefined ? fromConfig : process.env[key];
  };

  /**
   * Resolves central auth configuration with strict fail-closed precedence:
   *  1. Global kill-switch (`CENTRAL_AUTH_WHATSAPP_ENABLED=true`), `APP_ENV` in {dev, production},
   *     and `MAINTENANCE_MODE !== 'true'`.
   *  2. Non-empty environment-specific pilot allowlist (`CENTRAL_AUTH_WHATSAPP_DEV_PILOT_STORE_IDS`
   *     or `CENTRAL_AUTH_WHATSAPP_PROD_PILOT_STORE_IDS`).
   *  3. Routing mode policy (`automatic`, `store_only`, `central_only`): OTP NEVER routes to a store.
   *  4. DB table `platform_central_auth_whatsapp_config` (for the active `environment`).
   *     - DB query error => FAIL CLOSED (never falls back to env).
   *     - Existing DB row explicitly disabled / invalid => FAIL CLOSED (never falls back to env).
   *     - Only when NO DB row exists (`data === null && error === null`) does it fall back to env.
   *  5. Never accepts `WHATSAPP_EVOLUTION_GO_GLOBAL_KEY` and never reads `store_whatsapp_connections`.
   */
  async resolveConfigForStore(storeId?: string | null): Promise<CentralAuthResolution> {
    const envRoutingMode = parseWhatsappRoutingMode(this.getEnv('CENTRAL_AUTH_WHATSAPP_ROUTING_MODE'));

    if (!storeId || !UUID_RE.test(storeId.trim())) {
      return { available: false, reason: 'invalid_store', routingMode: envRoutingMode };
    }
    const normalizedStoreId = storeId.trim().toLowerCase();

    const appEnv = this.getEnv('APP_ENV')?.trim();
    if (appEnv !== 'dev' && appEnv !== 'production') {
      return { available: false, reason: 'unsupported_env', routingMode: envRoutingMode };
    }

    if (this.getEnv('MAINTENANCE_MODE') === 'true') {
      return { available: false, reason: 'maintenance_mode', routingMode: envRoutingMode };
    }

    if (this.getEnv('CENTRAL_AUTH_WHATSAPP_ENABLED') !== 'true') {
      return { available: false, reason: 'disabled', routingMode: envRoutingMode };
    }

    if (!envRoutingMode) {
      return { available: false, reason: 'invalid_routing_mode', routingMode: null };
    }

    const envSender = resolveAllowedSenderForPurpose(envRoutingMode, 'consumer_auth_otp');
    assertNeverStoreSenderForAuth(envSender);
    if (envSender !== 'central') {
      return { available: false, reason: 'routing_store_only', routingMode: envRoutingMode };
    }

    const pilotIds = centralPilotStoreIdsFor(this.getEnv);
    if (pilotIds.length === 0 || !pilotIds.includes(normalizedStoreId)) {
      return { available: false, reason: 'store_not_in_pilot', routingMode: envRoutingMode };
    }

    const globalKey = this.getEnv('WHATSAPP_EVOLUTION_GO_GLOBAL_KEY')?.trim() || '';

    let dbRow: Record<string, any> | null = null;
    try {
      const db = this.supabase.getAdminClient();
      const { data, error } = await db
        .from('platform_central_auth_whatsapp_config')
        .select(
          'enabled, provider, routing_mode, sender_phone, sender_label, provider_base_url, instance_id, credentials_enc, identity_verified_at',
        )
        .eq('environment', appEnv)
        .maybeSingle();

      if (error) {
        this.logger.warn('Central auth WhatsApp DB config query failed; failing closed.');
        return { available: false, reason: 'db_error', routingMode: envRoutingMode };
      }
      dbRow = data ?? null;
    } catch {
      this.logger.warn('Central auth WhatsApp DB client unavailable; failing closed.');
      return { available: false, reason: 'db_error', routingMode: envRoutingMode };
    }

    let effectiveRoutingMode: WhatsappChannelRoutingMode = envRoutingMode;
    let baseUrl: string | null = null;
    let instanceId: string | null = null;
    let token: string | null = null;
    let senderPhone: string | null = null;
    let senderLabel = 'PedeHub';
    let source: 'db' | 'env' = 'env';
    let identityVerified = false;

    if (dbRow !== null) {
      source = 'db';
      const dbRoutingMode = parseWhatsappRoutingMode(
        typeof dbRow.routing_mode === 'string' ? dbRow.routing_mode : 'automatic',
      );
      if (!dbRoutingMode) {
        return { available: false, reason: 'invalid_routing_mode', routingMode: null };
      }
      effectiveRoutingMode = dbRoutingMode;
      const dbSender = resolveAllowedSenderForPurpose(dbRoutingMode, 'consumer_auth_otp');
      assertNeverStoreSenderForAuth(dbSender);
      if (dbSender !== 'central') {
        return { available: false, reason: 'routing_store_only', routingMode: dbRoutingMode };
      }

      if (dbRow.enabled !== true || dbRow.provider !== 'evolution_go') {
        return { available: false, reason: 'db_disabled', routingMode: dbRoutingMode };
      }

      baseUrl = validateStrictHttpsOrigin(
        typeof dbRow.provider_base_url === 'string' ? dbRow.provider_base_url : null,
      );
      instanceId = typeof dbRow.instance_id === 'string' && dbRow.instance_id.trim() ? dbRow.instance_id.trim() : null;
      senderPhone = typeof dbRow.sender_phone === 'string' && dbRow.sender_phone.trim() ? dbRow.sender_phone.trim() : null;
      senderLabel = typeof dbRow.sender_label === 'string' && dbRow.sender_label.trim() ? dbRow.sender_label.trim() : 'PedeHub';
      identityVerified = typeof dbRow.identity_verified_at === 'string' && dbRow.identity_verified_at.trim().length > 0;

      if (typeof dbRow.credentials_enc !== 'string' || !dbRow.credentials_enc.trim()) {
        return { available: false, reason: 'invalid_credentials', routingMode: dbRoutingMode };
      }
      try {
        token = decryptIntegrationSecret(dbRow.credentials_enc, {
          tenantId: 'platform',
          storeId: `central-auth:${appEnv}`,
          provider: `central-auth:${instanceId ?? 'default'}`,
          field: 'central_auth_whatsapp_token_enc',
        });
      } catch {
        this.logger.warn('Central auth WhatsApp credential decryption failed; failing closed.');
        return { available: false, reason: 'invalid_credentials', routingMode: dbRoutingMode };
      }
      if (!token || !token.trim()) {
        return { available: false, reason: 'invalid_credentials', routingMode: dbRoutingMode };
      }
    } else {
      const envProvider = (this.getEnv('CENTRAL_AUTH_WHATSAPP_PROVIDER') ?? 'disabled').trim();
      if (envProvider !== 'evolution_go') {
        return { available: false, reason: 'disabled', routingMode: envRoutingMode };
      }
      baseUrl = validateStrictHttpsOrigin(this.getEnv('CENTRAL_AUTH_WHATSAPP_EVOLUTION_URL'));
      instanceId = this.getEnv('CENTRAL_AUTH_WHATSAPP_INSTANCE_ID')?.trim() || null;
      token = this.getEnv('CENTRAL_AUTH_WHATSAPP_TOKEN')?.trim() || null;
      senderPhone = this.getEnv('CENTRAL_AUTH_WHATSAPP_SENDER_PHONE')?.trim() || null;
      senderLabel = this.getEnv('CENTRAL_AUTH_WHATSAPP_SENDER_LABEL')?.trim() || 'PedeHub';
      identityVerified = this.getEnv('CENTRAL_AUTH_WHATSAPP_DEDICATED_INSTANCE_VERIFIED')?.trim() === 'true';
    }

    if (!baseUrl) {
      return { available: false, reason: 'invalid_provider_url', routingMode: effectiveRoutingMode };
    }
    if (!token || !token.trim()) {
      return { available: false, reason: 'incomplete_config', routingMode: effectiveRoutingMode };
    }
    const normalizedSenderPhone = normalizeBrazilianMobileDigits(senderPhone ?? '');
    if (!instanceId || !INSTANCE_ID_RE.test(instanceId) || !normalizedSenderPhone) {
      return { available: false, reason: 'incomplete_identity', routingMode: effectiveRoutingMode };
    }
    if (!identityVerified) {
      return { available: false, reason: 'identity_unverified', routingMode: effectiveRoutingMode };
    }
    if (globalKey && token.trim() === globalKey) {
      this.logger.warn('Central auth WhatsApp rejected global Evolution Go key.');
      return { available: false, reason: 'global_key_forbidden', routingMode: effectiveRoutingMode };
    }

    try {
      const db = this.supabase.getAdminClient();
      const storeConnPromise = UUID_RE.test(instanceId)
        ? db.from('store_whatsapp_connections').select('store_id').eq('instance_id', instanceId).limit(1)
        : Promise.resolve({ data: [], error: null });
      const [storeConnRes, otherEnvRes] = await Promise.all([
        storeConnPromise,
        db
          .from('platform_central_auth_whatsapp_config')
          .select('environment, instance_id, sender_phone')
          .neq('environment', appEnv),
      ]);
      if (storeConnRes.error || otherEnvRes.error) {
        this.logger.warn('Central auth WhatsApp isolation check failed; failing closed.');
        return { available: false, reason: 'db_error', routingMode: effectiveRoutingMode };
      }
      if (Array.isArray(storeConnRes.data) && storeConnRes.data.length > 0) {
        this.logger.warn('Central auth WhatsApp blocked: instance_id matches a store connection.');
        return { available: false, reason: 'store_instance_collision', routingMode: effectiveRoutingMode };
      }
      const otherRows = Array.isArray(otherEnvRes.data) ? otherEnvRes.data : [];
      for (const row of otherRows) {
        const otherInstance = typeof row?.instance_id === 'string' ? row.instance_id.trim().toLowerCase() : '';
        const otherPhone = normalizeBrazilianMobileDigits(
          typeof row?.sender_phone === 'string' ? row.sender_phone : '',
        );
        if (
          (otherInstance && otherInstance === instanceId.toLowerCase()) ||
          (otherPhone && otherPhone === normalizedSenderPhone)
        ) {
          this.logger.warn('Central auth WhatsApp blocked: cross-environment identity collision.');
          return { available: false, reason: 'cross_env_collision', routingMode: effectiveRoutingMode };
        }
      }
    } catch {
      return { available: false, reason: 'db_error', routingMode: effectiveRoutingMode };
    }

    try {
      // Validates HTTPS origin constraint without contacting the provider.
      new EvolutionGoAdapter(baseUrl, async () => null);
    } catch {
      return { available: false, reason: 'invalid_provider_url', routingMode: effectiveRoutingMode };
    }

    return {
      available: true,
      environment: appEnv,
      routingMode: effectiveRoutingMode,
      provider: 'evolution_go',
      senderPhone: normalizedSenderPhone,
      senderLabel,
      baseUrl,
      instanceId,
      token: token.trim(),
      source,
    };
  }

  async isAvailableForStore(storeId?: string | null): Promise<boolean> {
    const resolved = await this.resolveConfigForStore(storeId);
    return resolved.available;
  }

  /**
   * Verifies Standard Webhooks HMAC-SHA256 signature sent by GoTrue v2.189+.
   * Expects the EXACT raw request body bytes as UTF-8.
   */
  verifyGotrueHookSignature(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    nowMs = Date.now(),
  ): boolean {
    const rawSecrets = this.getEnv('GOTRUE_HOOK_SEND_SMS_SECRETS')?.trim();
    if (!rawSecrets || !rawBody) return false;

    const getHeader = (name: string): string | null => {
      const val = headers[name] ?? headers[name.toLowerCase()];
      if (Array.isArray(val)) return val[0] ?? null;
      return typeof val === 'string' ? val : null;
    };

    const webhookId = getHeader('webhook-id')?.trim();
    const webhookTimestamp = getHeader('webhook-timestamp')?.trim();
    const webhookSignature = getHeader('webhook-signature')?.trim();
    if (!webhookId || !webhookTimestamp || !webhookSignature) return false;
    if (!/^\d+$/.test(webhookTimestamp)) return false;

    const tsSec = Number(webhookTimestamp);
    if (!Number.isFinite(tsSec) || Math.abs(nowMs / 1000 - tsSec) > 300) {
      return false;
    }

    const signedContent = `${webhookId}.${webhookTimestamp}.${rawBody}`;
    const candidateSigs = webhookSignature
      .split(/\s+/)
      .map((part) => part.trim())
      .filter((part) => part.startsWith('v1,'))
      .map((part) => part.slice(3));

    if (candidateSigs.length === 0) return false;

    const secrets = rawSecrets
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s.startsWith('v1,whsec_') ? s.slice(9) : s.startsWith('whsec_') ? s.slice(6) : s));

    for (const secretB64 of secrets) {
      let keyBuf: Buffer;
      try {
        keyBuf = Buffer.from(secretB64, 'base64');
      } catch {
        continue;
      }
      if (keyBuf.length === 0) continue;
      const expected = createHmac('sha256', keyBuf).update(signedContent, 'utf8').digest('base64');
      const expectedBuf = Buffer.from(expected, 'utf8');
      for (const candidate of candidateSigs) {
        const candBuf = Buffer.from(candidate, 'utf8');
        if (candBuf.length === expectedBuf.length && timingSafeEqual(candBuf, expectedBuf)) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Dispatches an OTP via the homologated EvolutionGoAdapter using ONLY the central PedeHub sender.
   * Re-validates pilot allowlist, environment, maintenance mode, routing mode, and DB/env config
   * immediately before contacting the provider. Never logs phone, OTP, or token; never auto-retries
   * ambiguous outcomes.
   */
  async dispatchOtp(
    input: { storeId: string; phone: string; otpCode: string },
    requestImpl: typeof fetch = fetch,
  ): Promise<TransportResult> {
    const cfg = await this.resolveConfigForStore(input.storeId);
    if (!cfg.available) {
      return { state: 'suppressed' };
    }
    const sender = resolveAllowedSenderForPurpose(cfg.routingMode, 'consumer_auth_otp');
    assertNeverStoreSenderForAuth(sender);
    if (sender !== 'central') {
      return { state: 'suppressed' };
    }

    if (!/^\d{6}$/.test(input.otpCode.trim())) {
      return { state: 'failed', reason: 'rejected' };
    }

    const message = `${cfg.senderLabel}: seu código de verificação é ${input.otpCode.trim()}. Ele expira em poucos minutos. Nunca compartilhe este código.`;
    const adapter = new EvolutionGoAdapter(
      cfg.baseUrl,
      async (id) => (id === 'central-auth' ? cfg.token : null),
      requestImpl,
    );

    const result = await adapter.sendText({
      storeId: 'central-auth',
      phone: input.phone,
      text: message,
      timeoutMs: 3500,
      expectedIdentity: {
        instanceId: cfg.instanceId,
        senderPhone: cfg.senderPhone,
      },
    });

    if (result.state === 'uncertain') {
      this.logger.warn('Central auth WhatsApp OTP dispatch returned uncertain state; no auto-retry.');
    } else if (result.state === 'failed') {
      this.logger.warn(`Central auth WhatsApp OTP dispatch failed (${result.reason}).`);
    }

    return result;
  }
}

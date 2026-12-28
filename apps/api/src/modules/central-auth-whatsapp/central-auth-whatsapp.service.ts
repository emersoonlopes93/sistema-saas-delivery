import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { decryptIntegrationSecret } from '../integrations/integration-secrets.crypto.js';

export type CentralAuthProviderKind = 'disabled' | 'evolution_go' | 'meta_cloud';

export interface CentralAuthWhatsappRuntimeConfig {
  enabled: boolean;
  provider: CentralAuthProviderKind;
  senderPhone: string | null;
  senderLabel: string;
  baseUrl: string | null;
  instanceId: string | null;
  token: string | null;
  pilotStoreIds: string[];
}

function normalizeOriginUrl(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
    return parsed.origin;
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

  /**
   * Resolve a configuração ativa do canal central de autenticação do PedeHub.
   * Prioriza a tabela centralizada (`platform_central_auth_whatsapp_config`) para permitir
   * troca de número/provedor sem alterar código ou recompilar, com fallback para env vars.
   * Completamente independente das instâncias transacionais dos lojistas.
   */
  async resolveConfig(): Promise<CentralAuthWhatsappRuntimeConfig> {
    const envEnabled = this.config.get<string>('CENTRAL_AUTH_WHATSAPP_ENABLED') === 'true';
    const envPilotRaw = this.config.get<string>('CENTRAL_AUTH_WHATSAPP_PILOT_STORE_IDS') ?? '';
    const envPilotIds = [...new Set(envPilotRaw.split(',').map((s) => s.trim()).filter(Boolean))];
    const envProvider = (this.config.get<string>('CENTRAL_AUTH_WHATSAPP_PROVIDER') ?? 'evolution_go').trim() as CentralAuthProviderKind;
    const envBaseUrl = normalizeOriginUrl(this.config.get<string>('CENTRAL_AUTH_WHATSAPP_EVOLUTION_URL'));
    const envInstanceId = this.config.get<string>('CENTRAL_AUTH_WHATSAPP_INSTANCE_ID')?.trim() || null;
    const envToken = this.config.get<string>('CENTRAL_AUTH_WHATSAPP_TOKEN')?.trim() || null;
    const envSenderPhone = this.config.get<string>('CENTRAL_AUTH_WHATSAPP_SENDER_PHONE')?.trim() || null;
    const envSenderLabel = this.config.get<string>('CENTRAL_AUTH_WHATSAPP_SENDER_LABEL')?.trim() || 'PedeHub';

    try {
      const db = this.supabase.getAdminClient();
      const { data, error } = await db
        .from('platform_central_auth_whatsapp_config')
        .select('enabled, provider, sender_phone, sender_label, provider_base_url, instance_id, credentials_enc, pilot_store_ids')
        .eq('id', 'default')
        .maybeSingle();

      if (!error && data && data.provider && data.provider !== 'disabled') {
        const dbToken = data.credentials_enc
          ? decryptIntegrationSecret(String(data.credentials_enc), {
              tenantId: 'platform',
              storeId: 'central-auth',
              provider: `central-auth:${String(data.instance_id ?? 'default')}`,
              field: 'central_auth_whatsapp_token_enc',
            })
          : null;

        const dbPilotIds = Array.isArray(data.pilot_store_ids)
          ? data.pilot_store_ids.map((x: unknown) => String(x).trim()).filter(Boolean)
          : [];

        return {
          enabled: envEnabled && Boolean(data.enabled),
          provider: data.provider as CentralAuthProviderKind,
          senderPhone: data.sender_phone ? String(data.sender_phone) : envSenderPhone,
          senderLabel: data.sender_label ? String(data.sender_label) : envSenderLabel,
          baseUrl: normalizeOriginUrl(data.provider_base_url ? String(data.provider_base_url) : null) ?? envBaseUrl,
          instanceId: data.instance_id ? String(data.instance_id) : envInstanceId,
          token: dbToken ?? envToken,
          pilotStoreIds: dbPilotIds.length > 0 ? dbPilotIds : envPilotIds,
        };
      }
    } catch {
      // Fail-closed para DB opcional durante bootstrap/testes; usa configuração de ambiente.
    }

    return {
      enabled: envEnabled,
      provider: envEnabled ? envProvider : 'disabled',
      senderPhone: envSenderPhone,
      senderLabel: envSenderLabel,
      baseUrl: envBaseUrl,
      instanceId: envInstanceId,
      token: envToken,
      pilotStoreIds: envPilotIds,
    };
  }

  async isAvailableForStore(storeId?: string | null): Promise<boolean> {
    if (this.config.get<string>('MAINTENANCE_MODE') === 'true') return false;
    const cfg = await this.resolveConfig();
    if (!cfg.enabled || cfg.provider === 'disabled') return false;
    if (!cfg.baseUrl || !cfg.token) return false;
    if (cfg.pilotStoreIds.length > 0) {
      if (!storeId || !cfg.pilotStoreIds.includes(storeId)) return false;
    }
    return true;
  }

  /**
   * Verifica assinatura Standard Webhooks enviada pelo Supabase GoTrue (v2.189+)
   * no Send SMS Hook (`GOTRUE_HOOK_SEND_SMS_SECRETS`, formato `v1,whsec_<base64>`).
   */
  verifyGotrueHookSignature(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    nowMs = Date.now(),
  ): boolean {
    const rawSecrets = this.config.get<string>('GOTRUE_HOOK_SEND_SMS_SECRETS')?.trim();
    if (!rawSecrets) return false;

    const getHeader = (name: string): string | null => {
      const val = headers[name] ?? headers[name.toLowerCase()];
      if (Array.isArray(val)) return val[0] ?? null;
      return typeof val === 'string' ? val : null;
    };

    const webhookId = getHeader('webhook-id');
    const webhookTimestamp = getHeader('webhook-timestamp');
    const webhookSignature = getHeader('webhook-signature');
    if (!webhookId || !webhookTimestamp || !webhookSignature) return false;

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
   * Envia o código OTP de verificação pelo canal central do PedeHub.
   * Nunca registra o número, OTP ou token em logs.
   */
  async sendOtp(phoneDigitsOrE164: string, otpCode: string, fetchImpl: typeof fetch = fetch): Promise<void> {
    const cfg = await this.resolveConfig();
    if (!cfg.enabled || cfg.provider === 'disabled' || !cfg.baseUrl || !cfg.token) {
      throw new ServiceUnavailableException('Canal central de verificação por WhatsApp indisponível no momento.');
    }

    const digits = phoneDigitsOrE164.replace(/\D/g, '');
    if (!/^[0-9]{10,15}$/.test(digits) || !/^\d{4,10}$/.test(otpCode.trim())) {
      throw new ServiceUnavailableException('Parâmetros inválidos para envio do código de verificação.');
    }

    const message = `${cfg.senderLabel}: seu código de verificação é *${otpCode.trim()}*. Ele expira em poucos minutos. Nunca compartilhe este código com terceiros.`;

    if (cfg.provider === 'evolution_go') {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetchImpl(`${cfg.baseUrl}/send/text`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: cfg.token,
          },
          body: JSON.stringify({
            number: digits,
            text: message,
          }),
          redirect: 'error',
          signal: controller.signal,
        });
        if (!res.ok) {
          this.logger.warn(`Central auth WhatsApp dispatch failed with status ${res.status}`);
          throw new ServiceUnavailableException('Não foi possível enviar o código no WhatsApp no momento.');
        }
      } catch (err) {
        if (err instanceof ServiceUnavailableException) throw err;
        this.logger.warn('Central auth WhatsApp provider unreachable');
        throw new ServiceUnavailableException('Serviço de verificação por WhatsApp temporariamente indisponível.');
      } finally {
        clearTimeout(timeout);
      }
      return;
    }

    if (cfg.provider === 'meta_cloud') {
      if (!cfg.instanceId) {
        throw new ServiceUnavailableException('Configuração do remetente Meta Cloud incompleta.');
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetchImpl(`${cfg.baseUrl}/v21.0/${encodeURIComponent(cfg.instanceId)}/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.token}`,
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: digits,
            type: 'template',
            template: {
              name: this.config.get<string>('CENTRAL_AUTH_META_TEMPLATE_NAME')?.trim() || 'pedehub_auth_otp',
              language: { code: 'pt_BR' },
              components: [
                {
                  type: 'body',
                  parameters: [{ type: 'text', text: otpCode.trim() }],
                },
                {
                  type: 'button',
                  sub_type: 'url',
                  index: '0',
                  parameters: [{ type: 'text', text: otpCode.trim() }],
                },
              ],
            },
          }),
          redirect: 'error',
          signal: controller.signal,
        });
        if (!res.ok) {
          this.logger.warn(`Central auth Meta Cloud dispatch failed with status ${res.status}`);
          throw new ServiceUnavailableException('Não foi possível enviar o código no WhatsApp no momento.');
        }
      } catch (err) {
        if (err instanceof ServiceUnavailableException) throw err;
        this.logger.warn('Central auth Meta Cloud provider unreachable');
        throw new ServiceUnavailableException('Serviço de verificação por WhatsApp temporariamente indisponível.');
      } finally {
        clearTimeout(timeout);
      }
      return;
    }

    throw new ServiceUnavailableException('Provedor de verificação por WhatsApp não configurado.');
  }
}

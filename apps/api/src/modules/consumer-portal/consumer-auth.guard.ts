import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

export function resolveTrustedConsumerClientIp(
  request: { headers?: Record<string, unknown>; ip?: unknown; socket?: { remoteAddress?: unknown } },
  secretOverride?: string,
): string {
  const fallbackIp = String(request?.ip || request?.socket?.remoteAddress || 'unknown');
  const secret = (secretOverride ?? process.env.CONSUMER_BFF_INTERNAL_SECRET ?? '').trim();
  if (!secret || secret.length < 16 || !request?.headers) {
    return fallbackIp;
  }

  const getHeader = (name: string): string | null => {
    const val = request.headers?.[name];
    if (Array.isArray(val)) return typeof val[0] === 'string' ? val[0].trim() : null;
    return typeof val === 'string' ? val.trim() : null;
  };

  const claimedIp = getHeader('x-pedehub-bff-client-ip');
  const tsRaw = getHeader('x-pedehub-bff-ts');
  const sig = getHeader('x-pedehub-bff-sig');
  if (!claimedIp || !tsRaw || !sig || !isIP(claimedIp) || !/^\d{10,16}$/.test(tsRaw) || !/^[a-f0-9]{64}$/i.test(sig)) {
    return fallbackIp;
  }

  const tsMs = Number(tsRaw);
  if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 60_000) {
    return fallbackIp;
  }

  const expected = createHmac('sha256', secret).update(`${tsRaw}:${claimedIp}`, 'utf8').digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const sigBuf = Buffer.from(sig.toLowerCase(), 'utf8');
  if (expectedBuf.length !== sigBuf.length || !timingSafeEqual(expectedBuf, sigBuf)) {
    return fallbackIp;
  }

  return claimedIp;
}

function extractValidatedSessionIdFromJwt(token: string): string | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      session_id?: unknown;
    };
    if (
      typeof payload.session_id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.session_id)
    ) {
      return payload.session_id;
    }
    return null;
  } catch {
    return null;
  }
}

export interface AuthenticatedConsumerContext {
  id: string;
  authUserId: string;
  email: string | null;
  fullName: string | null;
  phone: string | null;
  accessToken: string;
  sessionId: string | null;
}

@Injectable()
export class ConsumerAuthRateGuard implements CanActivate {
  private readonly buckets = new Map<string, { until: number; count: number }>();

  canActivate(context: ExecutionContext): boolean {
    if (process.env.NODE_ENV === 'test' && process.env.RATE_LIMIT_ENABLED === 'false') {
      return true;
    }
    const request = context.switchToHttp().getRequest();
    const path = String(request.originalUrl || request.url || '').split('?')[0];
    // GoTrue Send SMS Hook is authenticated by Standard Webhooks HMAC + DB replay protection
    // + atomic per-phone/IP/store authorization, not by caller IP (GoTrue uses a single internal IP).
    // Read-only phone/status is called by the storefront BFF for every visitor behind a shared server IP.
    if (
      path.endsWith('/public/customer-auth/hooks/send-sms') ||
      path.endsWith('/public/customer-auth/phone/status')
    ) {
      return true;
    }
    const now = Date.now();
    const ip = resolveTrustedConsumerClientIp(request);
    const isJarCheck = path.endsWith('/public/customer-auth/jar-check');
    const bucketKey = isJarCheck ? `jar:${ip}` : ip;
    const maxPerMinute = isJarCheck ? 600 : 25;
    let bucket = this.buckets.get(bucketKey);
    if (!bucket || bucket.until <= now) {
      if (this.buckets.size >= 10000) {
        for (const [key, value] of this.buckets) {
          if (value.until <= now) this.buckets.delete(key);
        }
      }
      if (this.buckets.size >= 10000 && !this.buckets.has(bucketKey)) {
        throw new HttpException('Muitas tentativas. Aguarde um minuto.', 429);
      }
      bucket = { until: now + 60_000, count: 0 };
      this.buckets.set(bucketKey, bucket);
    }
    if (++bucket.count > maxPerMinute) {
      throw new HttpException('Muitas tentativas. Aguarde um minuto.', 429);
    }
    return true;
  }
}

@Injectable()
export class ConsumerAuthGuard implements CanActivate {
  constructor(private readonly supabaseService: SupabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Sessão de consumidor ausente ou inválida.');
    }

    const token = authHeader.split(' ')[1];
    if (!token) {
      throw new UnauthorizedException('Token de consumidor não fornecido.');
    }

    const user = await this.supabaseService.validateUserToken(token);
    if (!user) {
      throw new UnauthorizedException('Sessão expirada ou inválida. Entre novamente.');
    }

    const sessionId = extractValidatedSessionIdFromJwt(token);
    if (!sessionId) {
      throw new UnauthorizedException('Sessão de consumidor sem identificador de sessão válido.');
    }

    const admin = this.supabaseService.getAdminClient();
    const { data: active, error: rpcErr } = await admin.rpc('is_consumer_session_active', {
      p_auth_user_id: user.id,
      p_auth_session_id: sessionId,
    });
    if (rpcErr) {
      throw new UnauthorizedException('Não foi possível validar a sessão do consumidor.');
    }
    if (active !== true) {
      throw new UnauthorizedException('Sessão revogada ou conta não habilitada para o portal.');
    }

    const { data: consumer, error: consumerErr } = await admin
      .from('consumer_accounts')
      .select('id, auth_user_id, full_name, email, phone, status')
      .eq('auth_user_id', user.id)
      .eq('status', 'active')
      .maybeSingle();

    if (consumerErr || !consumer) {
      throw new ForbiddenException('Conta de consumidor não encontrada ou inativa.');
    }

    const ctx: AuthenticatedConsumerContext = {
      id: String(consumer.id),
      authUserId: String(consumer.auth_user_id),
      email: consumer.email ? String(consumer.email) : null,
      fullName: consumer.full_name ? String(consumer.full_name) : null,
      phone: consumer.phone ? String(consumer.phone) : null,
      accessToken: token,
      sessionId,
    };

    request.consumer = ctx;
    return true;
  }
}

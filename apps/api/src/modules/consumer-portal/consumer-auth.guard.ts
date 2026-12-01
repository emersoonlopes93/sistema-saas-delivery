import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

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
  email: string;
  fullName: string;
  phone: string | null;
  accessToken: string;
  sessionId: string | null;
}

@Injectable()
export class ConsumerAuthRateGuard implements CanActivate {
  private readonly buckets = new Map<string, { until: number; count: number }>();

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const now = Date.now();
    const ip = String(request.ip || request.socket?.remoteAddress || 'unknown');
    let bucket = this.buckets.get(ip);
    if (!bucket || bucket.until <= now) {
      if (this.buckets.size >= 10000) {
        for (const [key, value] of this.buckets) {
          if (value.until <= now) this.buckets.delete(key);
        }
      }
      if (this.buckets.size >= 10000 && !this.buckets.has(ip)) {
        throw new HttpException('Muitas tentativas. Aguarde um minuto.', 429);
      }
      bucket = { until: now + 60_000, count: 0 };
      this.buckets.set(ip, bucket);
    }
    if (++bucket.count > 25) {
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
    const admin = this.supabaseService.getAdminClient();

    if (typeof (admin as any).rpc === 'function') {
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
    } else {
      const { data: platformUser } = await admin
        .from('platform_users')
        .select('user_id')
        .eq('user_id', user.id)
        .eq('status', 'active')
        .maybeSingle();
      if (platformUser) {
        throw new ForbiddenException('Conta administrativa não autorizada no portal do consumidor.');
      }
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
      email: String(consumer.email),
      fullName: String(consumer.full_name),
      phone: consumer.phone ? String(consumer.phone) : null,
      accessToken: token,
      sessionId,
    };

    request.consumer = ctx;
    return true;
  }
}

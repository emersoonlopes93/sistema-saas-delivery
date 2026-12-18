import { measure } from '../observability/server-timing.js';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';

function extractValidatedSessionIdFromJwt(token: string): string | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { session_id?: unknown };
    if (typeof payload.session_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.session_id)) {
      return payload.session_id;
    }
    return null;
  } catch {
    return null;
  }
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly supabaseService: SupabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    return measure('guard.auth', async () => {
      const request = context.switchToHttp().getRequest();
      const authHeader = request.headers.authorization;

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw new UnauthorizedException('Token de autenticação ausente ou inválido');
      }

      const token = authHeader.split(' ')[1];
      if (!token) {
        throw new UnauthorizedException('Token de autenticação não fornecido');
      }

      const user = await measure('auth.get_user', () => this.supabaseService.validateUserToken(token));
      if (!user) {
        throw new UnauthorizedException('Sessão expirada ou usuário não autenticado');
      }

      // Garante separação estrita no servidor: contas de consumidor não acessam rotas operacionais.
      const admin = this.supabaseService.getAdminClient();
      const { data: eligible, error: eligErr } = await measure('auth.eligibility', () => admin.rpc('is_operational_user_eligible', {
        p_auth_user_id: user.id,
      }));
      if (eligErr || eligible !== true) {
        throw new ForbiddenException('Identidade não autorizada para operação administrativa');
      }

      request.user = {
        id: user.id,
        email: user.email,
        accessToken: token,
        sessionId: extractValidatedSessionIdFromJwt(token),
        userMetadata: user.user_metadata,
      };

      // A validated JWT's session claim cannot be removed by omitting a client header.
      // Preserve the legacy no-session contract, but mobile requests and /driver-app/* always require a live session.
      const mobileClient = request.headers['x-pedehub-client'];
      const reqPath = String(request.path || request.url || '');
      const isDriverAppRoute =
        reqPath.startsWith('/api/driver-app') || reqPath.startsWith('/driver-app');
      if (
        request.user.sessionId ||
        mobileClient === 'merchant-mobile' ||
        mobileClient === 'driver-mobile' ||
        isDriverAppRoute
      ) {
        const { data: active, error } = await admin.rpc('is_web_push_session_active', {
          p_user_id: user.id, p_auth_session_id: request.user.sessionId,
        });
        if (error || active !== true) throw new UnauthorizedException('Sessão revogada ou expirada.');
        const platform = await admin.from('platform_users').select('id').eq('user_id', user.id).eq('status', 'active').maybeSingle();
        if (platform.error || platform.data) throw new ForbiddenException('Identidade não autorizada para operação mobile.');
      }

      return true;
    });
  }
}

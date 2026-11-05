import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly supabaseService: SupabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Token de autenticação ausente ou inválido');
    }

    const token = authHeader.split(' ')[1];
    if (!token) {
      throw new UnauthorizedException('Token de autenticação não fornecido');
    }

    const user = await this.supabaseService.validateUserToken(token);
    if (!user) {
      throw new UnauthorizedException('Sessão expirada ou usuário não autenticado');
    }

    request.user = {
      id: user.id,
      email: user.email,
      accessToken: token,
      userMetadata: user.user_metadata,
    };

    return true;
  }
}

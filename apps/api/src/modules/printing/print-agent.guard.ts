import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

export type AuthenticatedPrintAgent = {
  id: string;
  tenantId: string;
  storeId: string;
  name: string;
};

export function hashPrintAgentToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

@Injectable()
export class PrintAgentGuard implements CanActivate {
  constructor(private readonly supabaseService: SupabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers?.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Token do agente de impressão ausente ou inválido');
    }

    const token = authHeader.slice(7).trim();
    if (!token.startsWith('phpa_') || token.length < 24 || token.length > 200) {
      throw new UnauthorizedException('Formato de token do agente de impressão inválido');
    }

    const tokenHash = hashPrintAgentToken(token);
    const admin = this.supabaseService.getAdminClient();
    const { data, error } = await admin
      .from('print_agents')
      .select('id, tenant_id, store_id, name, status')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (error || !data || data.status !== 'active') {
      throw new UnauthorizedException('Agente de impressão não autorizado ou revogado');
    }

    const agent: AuthenticatedPrintAgent = {
      id: String(data.id),
      tenantId: String(data.tenant_id),
      storeId: String(data.store_id),
      name: String(data.name),
    };

    // O escopo vem exclusivamente do registro autenticado no banco, ignorando headers do cliente.
    request.printAgent = agent;
    return true;
  }
}

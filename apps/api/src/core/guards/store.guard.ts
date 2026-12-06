import { measure } from '../observability/server-timing.js';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';

@Injectable()
export class StoreGuard implements CanActivate {
  constructor(private readonly supabaseService: SupabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    return measure('guard.store', async () => {
      const request = context.switchToHttp().getRequest();
      const tenant = request.tenant;

      if (!tenant) {
        throw new ForbiddenException('Contexto de Tenant não inicializado antes do StoreGuard');
      }

      const headerStoreId = request.headers?.['x-store-id'];
      const paramStoreId = request.params?.storeId;

      if (headerStoreId && paramStoreId && headerStoreId !== paramStoreId) {
        throw new ForbiddenException(
          'A loja informada na rota diverge da unidade ativa selecionada (x-store-id)'
        );
      }

      const storeId = headerStoreId || paramStoreId;

      if (!storeId) {
        throw new BadRequestException('Identificador de Loja não fornecido (header x-store-id requerido)');
      }

      const admin = this.supabaseService.getAdminClient();

      // Consulta loja e verifica se pertence ao tenant autenticado
      const storeRequest = admin
        .from('stores')
        .select('id, tenant_id, name, slug, status')
        .eq('id', storeId)
        .eq('tenant_id', tenant.id)
        .single();
      // Both reads are independent; neither result authorizes access by itself.
      const membershipRequest = !['owner', 'admin'].includes(tenant.role)
        ? admin.from('store_memberships').select('id')
          .eq('store_id', storeId).eq('user_id', request.user.id).eq('status', 'active').maybeSingle()
        : Promise.resolve(null);
      const [{ data: store, error }, membershipResult] = await Promise.all([storeRequest, membershipRequest]);

      if (error || !store) {
        throw new ForbiddenException('Loja não encontrada ou não pertence ao seu tenant');
      }

      if (store.status !== 'active') {
        throw new ForbiddenException('Esta loja está inativa');
      }

      if (!['owner', 'admin'].includes(tenant.role)) {
        const { data: membership, error: membershipError } = membershipResult ?? {};
        if (membershipError || !membership) {
          throw new ForbiddenException('Você não possui acesso a esta loja');
        }
      }

      // Injeta a loja no contexto da requisição
      request.store = {
        id: store.id,
        name: store.name,
        slug: store.slug,
      };

      return true;
    });
  }
}

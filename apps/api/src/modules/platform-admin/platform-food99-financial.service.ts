import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  adminAuthorizeNine9FoodFinancialSchema,
  adminBlockNine9FoodFinancialSchema,
  adminRevokeNine9FoodFinancialSchema,
  type PlatformNine9FoodFinancialAuthorizationAuditDto,
  type PlatformNine9FoodFinancialConnectionDto,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { readNine9FoodPlatformCredentials } from '../integrations/nine9food.adapter.js';

function mapAdminFinancialRpcError(err: { message?: string; code?: string }): never {
  const msg = String(err?.message ?? '');
  if (msg.includes('integration_connection_not_found') || err?.code === 'P0002') {
    throw new NotFoundException('Conexão 99Food não encontrada.');
  }
  if (
    msg.includes('platform_financial_authorization_forbidden') ||
    msg.includes('platform_financial_revocation_forbidden') ||
    msg.includes('financial_entitlement_denied') ||
    msg.includes('financial_tenant_or_store_inactive') ||
    err?.code === '42501'
  ) {
    throw new ForbiddenException('Papel administrativo, assinatura ou vínculo insuficiente para autorizar/revogar API financeira.');
  }
  if (
    msg.includes('authorization_not_ready') ||
    msg.includes('app_shop_id_required') ||
    msg.includes('financial_app_identity_required') ||
    msg.includes('financial_app_shop_id_mismatch')
  ) {
    throw new ConflictException(
      'A loja precisa estar conectada operacionalmente à 99Food com appShopId/externalStoreId válido e credenciais do aplicativo (app_id/client_id) antes da autorização financeira.',
    );
  }
  if (
    msg.includes('financial_contract_version_required') ||
    msg.includes('financial_evidence_ref_required') ||
    msg.includes('financial_authorization_reason_required') ||
    msg.includes('financial_revocation_reason_required') ||
    msg.includes('invalid_integration_provider') ||
    err?.code === '22023'
  ) {
    throw new BadRequestException(`Parâmetros inválidos para governança financeira: ${msg.slice(0, 160)}`);
  }
  throw new InternalServerErrorException(
    `Falha ao processar autorização financeira da plataforma: ${msg.slice(0, 160)}`,
  );
}

@Injectable()
export class PlatformFood99FinancialService {
  constructor(private readonly supabaseService: SupabaseService) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  async listConnections(filters?: {
    tenantId?: string;
    onlyAuthorized?: boolean;
  }): Promise<PlatformNine9FoodFinancialConnectionDto[]> {
    let query = this.db
      .from('integration_connections')
      .select(`
        id,
        tenant_id,
        store_id,
        provider,
        environment,
        status,
        enabled,
        external_store_id,
        financial_provider_shop_id,
        financial_authorized_environment,
        financial_authorized_external_store_id,
        financial_authorized_app_id,
        financial_api_enabled,
        financial_api_authorized,
        financial_contract_version,
        financial_api_authorized_at,
        financial_api_authorization_evidence_ref,
        financial_api_revoked_at,
        financial_api_revocation_reason,
        financial_last_sync_at,
        financial_last_success_at,
        financial_last_error
      `)
      .eq('provider', '99food')
      .order('updated_at', { ascending: false })
      .limit(200);

    if (filters?.tenantId) {
      query = query.eq('tenant_id', filters.tenantId);
    }
    if (filters?.onlyAuthorized !== undefined) {
      query = query.eq('financial_api_authorized', filters.onlyAuthorized);
    }

    const { data, error } = await query;
    if (error) {
      throw new InternalServerErrorException('Não foi possível listar conexões financeiras 99Food.');
    }

    const rows = data ?? [];
    const connIds = rows.map((r: any) => String(r.id));
    const tenantIds = Array.from(new Set(rows.map((r: any) => String(r.tenant_id))));
    const storeIds = Array.from(new Set(rows.map((r: any) => String(r.store_id))));
    const activeRunsByConn = new Map<string, number>();
    const tenantById = new Map<string, { name: string; slug: string }>();
    const storeById = new Map<string, { name: string; slug: string }>();

    if (connIds.length > 0) {
      const [{ data: activeRuns }, { data: tenantRows }, { data: storeRows }] = await Promise.all([
        this.db
          .from('marketplace_financial_sync_runs')
          .select('connection_id')
          .in('connection_id', connIds)
          .in('status', ['pending', 'processing', 'failed']),
        this.db.from('tenants').select('id, name, slug').in('id', tenantIds),
        this.db.from('stores').select('id, name, slug').in('id', storeIds),
      ]);

      for (const r of activeRuns ?? []) {
        const cid = String((r as any).connection_id);
        activeRunsByConn.set(cid, (activeRunsByConn.get(cid) ?? 0) + 1);
      }
      for (const t of tenantRows ?? []) {
        tenantById.set(String((t as any).id), {
          name: String((t as any).name ?? 'Tenant'),
          slug: String((t as any).slug ?? ''),
        });
      }
      for (const s of storeRows ?? []) {
        storeById.set(String((s as any).id), {
          name: String((s as any).name ?? 'Loja'),
          slug: String((s as any).slug ?? ''),
        });
      }
    }

    return rows.map((row: any) => {
      const tenantMeta = tenantById.get(String(row.tenant_id));
      const storeMeta = storeById.get(String(row.store_id));
      return {
        connectionId: String(row.id),
        tenantId: String(row.tenant_id),
        tenantName: tenantMeta?.name ?? String(row.tenants?.name ?? 'Tenant'),
        tenantSlug: tenantMeta?.slug ?? String(row.tenants?.slug ?? ''),
        storeId: String(row.store_id),
        storeName: storeMeta?.name ?? String(row.stores?.name ?? 'Loja'),
        storeSlug: storeMeta?.slug ?? String(row.stores?.slug ?? ''),
      environment: row.environment === 'sandbox' ? 'sandbox' : 'production',
      operationalStatus: String(row.status),
      operationalEnabled: Boolean(row.enabled),
      externalStoreId: row.external_store_id ? String(row.external_store_id) : null,
      financialProviderShopId: row.financial_provider_shop_id
        ? String(row.financial_provider_shop_id)
        : null,
      authorizedEnvironment: row.financial_authorized_environment
        ? (row.financial_authorized_environment === 'sandbox' ? 'sandbox' : 'production')
        : null,
      authorizedExternalStoreId: row.financial_authorized_external_store_id
        ? String(row.financial_authorized_external_store_id)
        : null,
      authorizedAppId: row.financial_authorized_app_id
        ? String(row.financial_authorized_app_id)
        : null,
      financialApiEnabled: Boolean(row.financial_api_enabled),
      financialApiAuthorized: Boolean(row.financial_api_authorized),
      financialContractVersion: row.financial_contract_version
        ? String(row.financial_contract_version)
        : null,
      financialApiAuthorizedAt: row.financial_api_authorized_at
        ? String(row.financial_api_authorized_at)
        : null,
      financialApiAuthorizationEvidenceRef: row.financial_api_authorization_evidence_ref
        ? String(row.financial_api_authorization_evidence_ref)
        : null,
      financialApiRevokedAt: row.financial_api_revoked_at
        ? String(row.financial_api_revoked_at)
        : null,
      financialApiRevocationReason: row.financial_api_revocation_reason
        ? String(row.financial_api_revocation_reason)
        : null,
        financialLastSyncAt: row.financial_last_sync_at ? String(row.financial_last_sync_at) : null,
        financialLastSuccessAt: row.financial_last_success_at
          ? String(row.financial_last_success_at)
          : null,
        financialLastError: row.financial_last_error ? String(row.financial_last_error) : null,
        activeRunsCount: activeRunsByConn.get(String(row.id)) ?? 0,
      };
    });
  }

  async getConnectionAudit(
    connectionId: string,
  ): Promise<PlatformNine9FoodFinancialAuthorizationAuditDto[]> {
    const { data, error } = await this.db
      .from('marketplace_financial_authorizations')
      .select(
        'id, connection_id, tenant_id, store_id, action, contract_version, authorized_environment, authorized_external_store_id, authorized_app_id, external_evidence_ref, reason, actor_platform_user_id, correlation_id, previous_state, new_state, created_at',
      )
      .eq('connection_id', connectionId)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar auditoria de autorização financeira.');
    }

    return (data ?? []).map((row: any) => ({
      id: String(row.id),
      connectionId: String(row.connection_id),
      tenantId: String(row.tenant_id),
      storeId: String(row.store_id),
      action: row.action,
      contractVersion: String(row.contract_version),
      authorizedEnvironment: row.authorized_environment
        ? (row.authorized_environment === 'sandbox' ? 'sandbox' : 'production')
        : null,
      authorizedExternalStoreId: row.authorized_external_store_id
        ? String(row.authorized_external_store_id)
        : null,
      authorizedAppId: row.authorized_app_id ? String(row.authorized_app_id) : null,
      externalEvidenceRef: String(row.external_evidence_ref),
      reason: String(row.reason),
      actorPlatformUserId: row.actor_platform_user_id ? String(row.actor_platform_user_id) : null,
      correlationId: row.correlation_id ? String(row.correlation_id) : null,
      previousState: (row.previous_state as Record<string, unknown> | null) ?? null,
      newState: (row.new_state as Record<string, unknown>) ?? {},
      createdAt: String(row.created_at),
    }));
  }

  async authorizeConnection(
    actor: PlatformAuthenticatedUser,
    connectionId: string,
    body: unknown,
    correlationId?: string,
  ) {
    const parsed = adminAuthorizeNine9FoodFinancialSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados de autorização financeira inválidos.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const platformAppId = readNine9FoodPlatformCredentials().appId;
    const { data, error } = await this.db.rpc('admin_authorize_99food_financial_connection', {
      p_connection_id: connectionId,
      p_contract_version: parsed.data.contractVersion,
      p_external_evidence_ref: parsed.data.externalEvidenceRef,
      p_reason: parsed.data.reason,
      p_actor_platform_user_id: actor.platformUserId,
      p_actor_auth_user_id: actor.userId,
      p_correlation_id: correlationId ?? null,
      p_provider_shop_id: parsed.data.providerShopId?.trim() || null,
      p_app_id: platformAppId,
    });

    if (error) {
      mapAdminFinancialRpcError(error);
    }

    return data;
  }

  async revokeConnection(
    actor: PlatformAuthenticatedUser,
    connectionId: string,
    body: unknown,
    correlationId?: string,
  ) {
    const parsed = adminRevokeNine9FoodFinancialSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Motivo de revogação financeira inválido.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { data, error } = await this.db.rpc('admin_revoke_99food_financial_connection', {
      p_connection_id: connectionId,
      p_reason: parsed.data.reason,
      p_actor_platform_user_id: actor.platformUserId,
      p_actor_auth_user_id: actor.userId,
      p_correlation_id: correlationId ?? null,
    });

    if (error) {
      mapAdminFinancialRpcError(error);
    }

    return data;
  }

  async setEmergencyBlock(
    actor: PlatformAuthenticatedUser,
    connectionId: string,
    body: unknown,
    correlationId?: string,
  ) {
    const parsed = adminBlockNine9FoodFinancialSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Motivo de bloqueio/desbloqueio de emergência inválido.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { data, error } = await this.db.rpc('admin_set_99food_financial_block', {
      p_connection_id: connectionId,
      p_block: parsed.data.block,
      p_reason: parsed.data.reason,
      p_actor_platform_user_id: actor.platformUserId,
      p_actor_auth_user_id: actor.userId,
      p_correlation_id: correlationId ?? null,
    });

    if (error) {
      mapAdminFinancialRpcError(error);
    }

    return data;
  }
}

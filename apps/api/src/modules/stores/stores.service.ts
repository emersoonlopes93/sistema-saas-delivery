import {
  Injectable,
  BadRequestException,
  ConflictException,
  Inject,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { BRAZILIAN_UFS, type CreateStoreInput, type StoreAddressPatch, type UpdateStoreInput } from '@saas/contracts';
import { buildAuditDiff, versionMatches, type AuditResult } from '../settings-audit.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';

export const STORE_CONFLICT_MESSAGE =
  'A loja foi alterada por outro operador. Atualize e tente novamente.';

@Injectable()
export class StoresService {
  private readonly logger = new Logger(StoresService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    @Optional()
    @Inject(EntitlementsService)
    private readonly entitlementsService?: EntitlementsService,
  ) {}

  async listByTenant(tenantId: string, accessToken: string) {
    const admin = this.supabaseService.getClientForUser(accessToken);

    const { data: stores, error } = await admin
      .from('stores')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: true });

    if (error) {
      throw new InternalServerErrorException('Erro ao listar lojas');
    }

    return stores || [];
  }

  async findById(tenantId: string, storeId: string, accessToken: string) {
    const admin = this.supabaseService.getClientForUser(accessToken);

    const { data: store, error } = await admin
      .from('stores')
      .select('*')
      .eq('id', storeId)
      .eq('tenant_id', tenantId)
      .single();

    if (error || !store) {
      throw new NotFoundException('Loja não encontrada');
    }

    return store;
  }

  async create(tenantId: string, userId: string, input: CreateStoreInput) {
    if (this.entitlementsService) {
      await this.entitlementsService.assertWithinLimit(tenantId, 'stores');
    }
    const admin = this.supabaseService.getAdminClient();

    // Verifica slug único dentro do tenant
    const { data: existing } = await admin
      .from('stores')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('slug', input.slug)
      .maybeSingle();

    if (existing) {
      throw new ConflictException('Já existe uma loja com este identificador nesta empresa');
    }

    const { data: store, error } = await admin
      .from('stores')
      .insert({
        tenant_id: tenantId,
        name: input.name,
        slug: input.slug,
        phone: input.phone,
        document: input.document || null,
        address: input.address || null,
        settings: input.settings || {
          currency: 'BRL',
          timezone: 'America/Sao_Paulo',
          allowDelivery: true,
          allowTakeout: true,
        },
        status: 'active',
      })
      .select()
      .single();

    if (error || !store) {
      throw new InternalServerErrorException('Erro ao cadastrar loja');
    }

    // Registra auditoria (falha não desfaz a criação, mas é registrada em log)
    const { error: auditError } = await admin.from('audit_logs').insert({
      tenant_id: tenantId,
      user_id: userId,
      action: 'STORE_CREATED',
      entity_type: 'stores',
      entity_id: store.id,
      new_values: { name: store.name, slug: store.slug },
    });
    if (auditError) {
      this.logger.error(`Falha ao registrar auditoria STORE_CREATED (loja ${store.id}): ${auditError.code ?? 'sem código'}`);
    }

    return store;
  }

  /**
   * Atualização parcial da unidade com escopo de tenant e concorrência otimista obrigatória.
   *
   * - Escopo: `WHERE id = :storeId AND tenant_id = :tenantId` em leitura e escrita;
   *   loja de outro tenant resulta em 404, sem modificação.
   * - Campos ausentes são preservados; `address` usa merge por chave (RFC 7396).
   * - UPDATE condicional atômico em `updated_at` (trigger `handle_updated_at`).
   * - Auditoria verificada; falha não desfaz o UPDATE e é sinalizada em `audit.recorded`.
   */
  async update(tenantId: string, storeId: string, userId: string, input: UpdateStoreInput) {
    const admin = this.supabaseService.getAdminClient();

    const { data: current, error: fetchError } = await admin
      .from('stores')
      .select('id, tenant_id, name, slug, phone, document, address, settings, status, created_at, updated_at')
      .eq('id', storeId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (fetchError) {
      throw new InternalServerErrorException('Erro ao consultar loja');
    }
    if (!current) {
      throw new NotFoundException('Loja não encontrada');
    }

    if (!versionMatches(current.updated_at, input.expectedUpdatedAt)) {
      throw new ConflictException(STORE_CONFLICT_MESSAGE);
    }

    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.phone !== undefined) patch.phone = input.phone;
    if (input.document !== undefined) patch.document = input.document;
    if (input.settings !== undefined) {
      const settings = current.settings && typeof current.settings === 'object' && !Array.isArray(current.settings) ? current.settings : {};
      patch.settings = { ...settings, ...input.settings };
    }
    if (input.address !== undefined) {
      const mergedAddress = mergeAddress(current.address, input.address);
      assertValidMergedAddress(mergedAddress);
      patch.address = mergedAddress;
    }

    const { data: updated, error: updateError } = await admin
      .from('stores')
      .update(patch)
      .eq('id', storeId)
      .eq('tenant_id', tenantId)
      .eq('updated_at', input.expectedUpdatedAt)
      .select('*')
      .maybeSingle();

    if (updateError) {
      throw new InternalServerErrorException('Erro ao atualizar loja');
    }

    if (!updated) {
      throw new ConflictException(STORE_CONFLICT_MESSAGE);
    }

    const audit = await this.recordUpdateAudit(tenantId, storeId, userId, current, updated);
    return { ...updated, audit };
  }

  private async recordUpdateAudit(
    tenantId: string,
    storeId: string,
    userId: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>
  ): Promise<AuditResult> {
    const diff = buildAuditDiff(before, after, {
      name: 'plain',
      phone: 'masked',
      document: 'masked',
      address: 'keys-only',
      settings: 'keys-only',
    });
    try {
      const { error } = await this.supabaseService
        .getAdminClient()
        .from('audit_logs')
        .insert({
          tenant_id: tenantId,
          user_id: userId,
          action: 'STORE_UPDATED',
          entity_type: 'stores',
          entity_id: storeId,
          old_values: diff.oldValues,
          new_values: { ...diff.newValues, changed_fields: diff.changedFields },
        });
      if (error) {
        this.logger.error(`Falha ao registrar auditoria STORE_UPDATED (loja ${storeId}): ${error.code ?? 'sem código'}`);
        return { recorded: false };
      }
      return { recorded: true };
    } catch (err) {
      this.logger.error(`Falha ao registrar auditoria STORE_UPDATED (loja ${storeId}): ${(err as Error).message}`);
      return { recorded: false };
    }
  }
}

/**
 * Aplica o patch de endereço sobre o valor atual (JSON Merge Patch):
 * chave ausente preserva, null remove, valor substitui. Endereço vazio vira null.
 */
export function mergeAddress(
  current: unknown,
  patch: StoreAddressPatch | null
): Record<string, string> | null {
  if (patch === null) return null;
  const base: Record<string, string> =
    current && typeof current === 'object' && !Array.isArray(current)
      ? { ...(current as Record<string, string>) }
      : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) delete base[key];
    else base[key] = value;
  }
  return Object.keys(base).length > 0 ? base : null;
}

/**
 * Garante a integridade estrutural do endereço resultante após o merge parcial:
 * - `null` é permitido (endereço ausente/removido por completo).
 * - Se houver qualquer chave de endereço preenchida, `city` e `state` (UF válida)
 *   devem estar presentes no objeto resultante.
 */
export function assertValidMergedAddress(address: Record<string, string> | null): void {
  if (address === null) return;
  const city = typeof address.city === 'string' ? address.city.trim() : '';
  const state = typeof address.state === 'string' ? address.state.trim().toUpperCase() : '';
  if (!city || !(BRAZILIAN_UFS as readonly string[]).includes(state)) {
    throw new BadRequestException(
      'Endereço incompleto: cidade e UF válida são obrigatórias quando o endereço é informado.'
    );
  }
}

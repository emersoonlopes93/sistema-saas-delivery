import { ConflictException, ForbiddenException, Injectable, InternalServerErrorException, Logger, NotFoundException, BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

export interface CommercialActor {
  tenantId: string;
  storeId: string;
  userId: string;
  role: string;
}

const TENANT_WIDE_ROLES = new Set(['owner', 'admin', 'super_admin']);

/**
 * Escopo efetivo de edição comercial, validado no backend (independente de service_role):
 *  - definições GLOBAIS do tenant (combos, vitrines, etiquetas, regras) exigem escopo tenant-wide:
 *    owner/admin ou usuário com vínculo ativo em TODAS as lojas ativas do tenant;
 *  - configurações da UNIDADE (disponibilidade, preço da loja, aplicabilidade) valem apenas para a loja ativa
 *    já validada pelo StoreGuard.
 */
@Injectable()
export class CommercialScopeService {
  constructor(private readonly supabase: SupabaseService) {}
  private get db() { return this.supabase.getAdminClient(); }

  async hasTenantWideScope(actor: CommercialActor): Promise<boolean> {
    if (TENANT_WIDE_ROLES.has(actor.role)) return true;
    const stores = await this.db.from('stores').select('id').eq('tenant_id', actor.tenantId).eq('status', 'active');
    if (stores.error) throw new InternalServerErrorException('Não foi possível validar o escopo de lojas.');
    const ids = (stores.data ?? []).map((row: { id: string }) => row.id);
    if (ids.length === 0) return false;
    const memberships = await this.db.from('store_memberships').select('store_id').eq('user_id', actor.userId).eq('status', 'active').in('store_id', ids);
    if (memberships.error) throw new InternalServerErrorException('Não foi possível validar o escopo de lojas.');
    const covered = new Set((memberships.data ?? []).map((row: { store_id: string }) => row.store_id));
    return ids.every((id: string) => covered.has(id));
  }

  async assertTenantWide(actor: CommercialActor): Promise<void> {
    if (!(await this.hasTenantWideScope(actor))) {
      throw new ForbiddenException('Esta alteração afeta todas as unidades. Solicite a um administrador com acesso a todas as lojas.');
    }
  }

  /** Configuração de unidade: só a loja ativa do contexto (ou qualquer loja para escopo tenant-wide). */
  async assertStoreScope(actor: CommercialActor, targetStoreId: string): Promise<void> {
    if (targetStoreId === actor.storeId) return;
    if (await this.hasTenantWideScope(actor)) return;
    throw new ForbiddenException('Você não pode alterar configurações de outra unidade.');
  }
}

const COMBO_ERRORS: Array<[string, () => Error]> = [
  ['combo_revision_conflict', () => new ConflictException('O combo foi alterado por outra pessoa. Recarregue e tente novamente.')],
  ['combo_not_found', () => new NotFoundException('Combo não encontrado.')],
  ['combo_archived', () => new ConflictException('Este combo está arquivado.')],
  ['combo_not_published', () => new ConflictException('Publique o combo antes de ativá-lo.')],
  ['combo_nested_not_allowed', () => new UnprocessableEntityException('Combos não podem conter outros combos.')],
  ['combo_component_kind_mismatch', () => new UnprocessableEntityException('Tipo do componente não corresponde ao produto selecionado.')],
  ['combo_pizza_size_required', () => new UnprocessableEntityException('Selecione o tamanho da pizza para este item do combo.')],
  ['combo_pizza_size_invalid', () => new UnprocessableEntityException('O tamanho selecionado não pertence a esta pizza.')],
  ['combo_pizza_selection_required', () => new UnprocessableEntityException('Escolha os sabores da pizza incluída no combo.')],
  ['combo_pizza_size_mismatch', () => new UnprocessableEntityException('O tamanho escolhido não corresponde ao tamanho configurado no combo.')],
  ['combo_pizza_parts_exceeded', () => new UnprocessableEntityException('A quantidade de sabores escolhida excede o limite permitido neste combo.')],
  ['combo_pizza_flavor_not_allowed', () => new UnprocessableEntityException('Um dos sabores escolhidos não participa deste combo.')],
  ['pizza_version_changed', () => new ConflictException('A pizza deste combo foi atualizada. Reabra o combo para ver as novas opções.')],
  ['pizza_unavailable_in_store', () => new ConflictException('A pizza deste combo está indisponível nesta unidade.')],
  ['pizza_unavailable', () => new ConflictException('A pizza deste combo está indisponível.')],
  ['combo_choice_item_quantity', () => new UnprocessableEntityException('Itens de escolha devem ter quantidade 1.')],
  ['combo_not_publishable:no_groups', () => new UnprocessableEntityException('Adicione ao menos um grupo de componentes.')],
  ['combo_not_publishable:empty_group', () => new UnprocessableEntityException('Há um grupo sem componentes.')],
  ['combo_not_publishable:component_not_active', () => new UnprocessableEntityException('Há componentes inativos, arquivados ou sem variante ativa.')],
  ['combo_not_publishable:surcharge_in_fixed_mode', () => new UnprocessableEntityException('Preço fixo não admite acréscimos por escolha.')],
  ['combo_not_publishable:group_unsatisfiable', () => new UnprocessableEntityException('Um grupo exige mais escolhas do que os componentes permitem.')],
  ['combo_not_publishable:no_required_component', () => new UnprocessableEntityException('O combo precisa de ao menos um componente obrigatório.')],
  ['combo_unavailable_in_store', () => new ConflictException('Combo indisponível nesta unidade.')],
  ['combo_unavailable', () => new ConflictException('Combo indisponível.')],
  ['combo_version_changed', () => new ConflictException('O combo foi atualizado. Reabra o combo para ver as novas opções.')],
  ['combo_outside_schedule', () => new ConflictException('Combo fora do período de venda.')],
  ['combo_component_unavailable', () => new ConflictException('Um dos componentes escolhidos não está disponível.')],
  ['combo_group_cardinality', () => new UnprocessableEntityException('Quantidade de escolhas inválida em um dos grupos.')],
  ['combo_item_limit', () => new UnprocessableEntityException('Limite de repetições de um item excedido.')],
  ['combo_invalid_pick', () => new UnprocessableEntityException('Escolha inválida para este combo.')],
  ['combo_invalid_selection', () => new BadRequestException('Seleção de combo inválida.')],
  ['combo_invalid_definition', () => new BadRequestException('Definição de combo inválida.')],
  ['combo_requires_composition', () => new ConflictException('Combos exigem composição validada.')],
  ['modifier_group_limits', () => new UnprocessableEntityException('Quantidade de complementos fora dos limites do grupo.')],
  ['modifier_option_unavailable', () => new UnprocessableEntityException('Complemento indisponível ou quantidade inválida.')],
  ['modifier_group_unavailable', () => new UnprocessableEntityException('Grupo de complementos indisponível.')],
  ['modifier_not_in_product', () => new UnprocessableEntityException('Complemento não pertence ao componente.')],
  ['invalid_modifier_selection', () => new BadRequestException('Seleção de complementos inválida.')],
  ['price_overflow', () => new UnprocessableEntityException('Preço excede o limite permitido.')],
];

/** Converte erros de domínio do PostgreSQL em respostas HTTP sem expor mensagens brutas. */
export function mapComboError(error: { message?: string; code?: string } | null | undefined, log?: Logger): Error {
  const message = String(error?.message ?? '');
  for (const [needle, make] of COMBO_ERRORS) {
    if (message.includes(needle)) return make();
  }
  const safeCode = String(error?.code ?? 'unknown').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32) || 'unknown';
  log?.error(`combo RPC failed code=${safeCode}`);
  return new InternalServerErrorException('Não foi possível concluir a operação do combo.');
}

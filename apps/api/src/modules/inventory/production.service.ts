import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import type { ProductionInput } from '@saas/contracts';

@Injectable()
export class ProductionService {
  constructor(private readonly supabase: SupabaseService) {}
  private get db() { return this.supabase.getAdminClient(); }
  private async rpc(name: string, args: Record<string, unknown>) {
    const { data, error } = await this.db.rpc(name, args);
    if (error) {
      const messages: Record<string, string> = {
        insufficient_inventory: 'Insumos insuficientes. Confira os saldos antes de produzir.',
        production_full_valuation_required: 'Valorize integralmente os insumos pendentes antes de confirmar. Custo desconhecido ou parcial não é zero.',
        production_negative_output_balance: 'Regularize e valorize o saldo negativo do preparo antes de produzir.',
        production_justification_required: 'Informe uma justificativa de pelo menos cinco caracteres para a divergência.',
        production_correction_incompatible_history: 'Há saldo anterior ou movimentos posteriores incompatíveis. Para desperdício real, registre uma perda do preparo.',
        preparation_mode_requires_empty_balance: 'O preparo possui saldo físico. Trate esse saldo antes de mudar o modo.',
        preparation_mode_pending_references: 'Há inventário aberto ou referências diretas ao item produzido. Trate essas dependências antes de mudar o modo.',
        preparation_mode_reversible_orders: 'Há pedidos com consumo deste preparo que ainda podem ser cancelados. Resolva esses pedidos antes de mudar o modo.',
        preparation_physical_mode_required: 'Ative o controle físico desta receita na loja selecionada.',
        preparation_cycle_or_depth_limit: 'A composição cria um ciclo ou excede o limite de expansão.',
      };
      if (/version_conflict|idempotency_key_reused/.test(error.message)) throw new ConflictException('A receita mudou ou a chave já foi usada com outros dados. Recarregue e confira.');
      const key = Object.keys(messages).find(k => error.message.includes(k));
      throw new BadRequestException(key ? messages[key] : 'Confira a receita, as quantidades, as unidades e a loja selecionada.');
    }
    return data;
  }
  quote(tenant: string, store: string, production: ProductionInput) { return this.rpc('quote_inventory_production', { p_tenant: tenant, p_store: store, p_payload: production }); }
  confirm(tenant: string, store: string, actor: string, key: string, production: ProductionInput) { return this.rpc('confirm_inventory_production', { p_tenant: tenant, p_store: store, p_actor: actor, p_key: key, p_payload: production }); }
  configure(tenant: string, store: string, id: string, mode: string) { return this.rpc('configure_inventory_preparation_stock', { p_tenant: tenant, p_store: store, p_id: id, p_mode: mode }); }
  correct(tenant: string, store: string, actor: string, id: string, reason: string) { return this.rpc('correct_inventory_production', { p_tenant: tenant, p_store: store, p_id: id, p_actor: actor, p_reason: reason }); }
  async list(tenant: string, store: string) {
    const [history, modes, links] = await Promise.all([
      this.db.from('inventory_productions').select('*').eq('tenant_id', tenant).eq('store_id', store).order('created_at', { ascending: false }).limit(200),
      this.db.from('inventory_preparation_store_modes').select('*').eq('tenant_id', tenant).eq('store_id', store),
      this.db.from('inventory_preparation_stock_items').select('*').eq('tenant_id', tenant),
    ]);
    if ([history, modes, links].some(r => r.error)) throw new BadRequestException('Não foi possível carregar as produções.');
    const ids = (history.data ?? []).map(p => p.id);
    const corrections = ids.length ? await this.db.from('inventory_production_corrections').select('production_id,reason,created_at').eq('tenant_id', tenant).in('production_id', ids) : { data: [], error: null };
    if (corrections.error) throw new BadRequestException('Não foi possível carregar as correções.');
    return { history: history.data, modes: modes.data, links: links.data, corrections: corrections.data };
  }
}

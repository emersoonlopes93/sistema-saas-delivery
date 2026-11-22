import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import {
  AddCashMovementInput,
  CashCurrentResponse,
  CashMovementItem,
  CashSessionDetail,
  CashSessionsListResponse,
  CashSessionsQuery,
  CashSessionSummary,
  CloseCashSessionInput,
  OpenCashSessionInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { PrintingService } from '../printing/printing.service.js';

@Injectable()
export class CashService {
  constructor(
    private readonly supabase: SupabaseService,
    @Optional() @Inject(PrintingService) private readonly printing?: PrintingService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  async getCurrentSession(
    tenantId: string,
    storeId: string,
  ): Promise<CashCurrentResponse> {
    const { data: session, error } = await this.db
      .from('cash_sessions')
      .select(`
        id,
        status,
        opened_at,
        closed_at,
        opened_by_user_id,
        closed_by_user_id,
        opening_balance_cents,
        closing_balance_cents,
        expected_balance_cents,
        difference_cents,
        difference_reason,
        notes
      `)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('status', 'open')
      .maybeSingle();

    if (error) {
      throw new BadRequestException('Erro ao consultar sessão de caixa: ' + error.message);
    }

    if (!session) {
      return { session: null };
    }

    const detail = await this.enrichSession(tenantId, storeId, session);
    return { session: detail };
  }

  async openSession(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: OpenCashSessionInput,
  ) {
    const idempotencyKey = input.idempotencyKey || crypto.randomUUID();
    const { data, error } = await this.db.rpc('open_cash_session', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor_id: actorId,
      p_opening_balance_cents: input.openingBalanceCents,
      p_notes: input.notes || null,
      p_idempotency_key: idempotencyKey,
    });

    if (error?.code === 'PT409' || error?.message?.includes('cash_session_already_open')) {
      throw new ConflictException('Já existe uma sessão de caixa aberta para esta unidade');
    }
    if (error?.message?.includes('idempotency_key_mismatch')) {
      throw new BadRequestException('A chave de idempotência já foi utilizada na abertura de caixa com valor diferente');
    }
    if (error) {
      throw new InternalServerErrorException('Falha ao abrir caixa: ' + error.message);
    }

    return data;
  }

  async listSessions(
    tenantId: string,
    storeId: string,
    query: CashSessionsQuery,
  ): Promise<CashSessionsListResponse> {
    let q = this.db
      .from('cash_sessions')
      .select(`
        id,
        status,
        opened_at,
        closed_at,
        opened_by_user_id,
        closed_by_user_id,
        opening_balance_cents,
        closing_balance_cents,
        expected_balance_cents,
        difference_cents,
        difference_reason,
        notes
      `, { count: 'exact' })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId);

    if (query.status !== 'all') {
      q = q.eq('status', query.status);
    }

    const now = new Date();
    if (query.period === 'today') {
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      q = q.gte('opened_at', today.toISOString());
    } else if (query.period === '7d') {
      const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      q = q.gte('opened_at', cutoff.toISOString());
    } else if (query.period === '30d') {
      const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      q = q.gte('opened_at', cutoff.toISOString());
    }

    const { data, error, count } = await q
      .order('opened_at', { ascending: false })
      .range(query.offset, query.offset + query.limit - 1);

    if (error) {
      throw new BadRequestException('Erro ao listar sessões de caixa: ' + error.message);
    }

    const summaries: CashSessionSummary[] = [];
    for (const row of data || []) {
      const enriched = await this.enrichSession(tenantId, storeId, row, false);
      summaries.push(enriched);
    }

    return {
      data: summaries,
      total: count ?? summaries.length,
      limit: query.limit,
      offset: query.offset,
    };
  }

  async getSessionDetail(
    tenantId: string,
    storeId: string,
    sessionId: string,
  ): Promise<CashSessionDetail> {
    const { data: session, error } = await this.db
      .from('cash_sessions')
      .select(`
        id,
        status,
        opened_at,
        closed_at,
        opened_by_user_id,
        closed_by_user_id,
        opening_balance_cents,
        closing_balance_cents,
        expected_balance_cents,
        difference_cents,
        difference_reason,
        notes
      `)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', sessionId)
      .maybeSingle();

    if (error) {
      throw new BadRequestException('Erro ao consultar sessão: ' + error.message);
    }
    if (!session) {
      throw new NotFoundException('Sessão de caixa não encontrada nesta unidade');
    }

    return this.enrichSession(tenantId, storeId, session, true);
  }

  async addMovement(
    tenantId: string,
    storeId: string,
    sessionId: string,
    actorId: string,
    input: AddCashMovementInput,
  ) {
    const idempotencyKey = input.idempotencyKey || crypto.randomUUID();
    const { data, error } = await this.db.rpc('add_cash_movement', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_session_id: sessionId,
      p_actor_id: actorId,
      p_type: input.type,
      p_amount_cents: input.amountCents,
      p_reason: input.reason,
      p_idempotency_key: idempotencyKey,
    });

    if (error?.code === 'PT409' || error?.message?.includes('cash_session_closed')) {
      throw new ConflictException('Não é possível movimentar uma sessão de caixa fechada');
    }
    if (error?.message?.includes('idempotency_key_mismatch')) {
      throw new BadRequestException('A chave de idempotência já foi utilizada em outra movimentação com parâmetros diferentes');
    }
    if (error?.message?.includes('concurrent_movement_conflict')) {
      throw new ConflictException('Conflito de concorrência na movimentação de caixa. Tente novamente.');
    }
    if (error?.message?.includes('insufficient_cash_balance')) {
      throw new BadRequestException('Saldo em dinheiro insuficiente no caixa para realizar esta sangria');
    }
    if (error?.message?.includes('cash_session_not_found')) {
      throw new NotFoundException('Sessão de caixa não encontrada nesta unidade');
    }
    if (error) {
      throw new InternalServerErrorException('Falha ao registrar movimentação de caixa: ' + error.message);
    }

    return data;
  }

  async closeSession(
    tenantId: string,
    storeId: string,
    sessionId: string,
    actorId: string,
    input: CloseCashSessionInput,
  ) {
    const { data, error } = await this.db.rpc('close_cash_session', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_session_id: sessionId,
      p_actor_id: actorId,
      p_closing_balance_cents: input.closingBalanceCents,
      p_difference_reason: input.differenceReason || null,
      p_notes: input.notes || null,
    });

    if (error?.code === 'PT409' || error?.message?.includes('cash_session_already_closed')) {
      throw new ConflictException('Esta sessão de caixa já se encontra fechada');
    }
    if (error?.message?.includes('difference_reason_required')) {
      throw new BadRequestException('É obrigatório justificar divergência entre o valor contado e o saldo esperado');
    }
    if (error?.message?.includes('cash_session_not_found')) {
      throw new NotFoundException('Sessão de caixa não encontrada nesta unidade');
    }
    if (error) {
      throw new InternalServerErrorException('Falha ao fechar caixa: ' + error.message);
    }

    if (this.printing) {
      await this.printing.enqueueAutoPrintForCashClosureSafe({
        tenantId,
        storeId,
        sessionId,
        actorUserId: actorId,
      });
    }

    return data;
  }

  async addMovementToCurrent(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: AddCashMovementInput,
  ) {
    const current = await this.getCurrentSession(tenantId, storeId);
    if (!current.session) {
      throw new BadRequestException('Não há nenhuma sessão de caixa aberta nesta unidade');
    }
    return this.addMovement(tenantId, storeId, current.session.id, actorId, input);
  }

  async closeCurrent(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CloseCashSessionInput,
  ) {
    const current = await this.getCurrentSession(tenantId, storeId);
    if (!current.session) {
      throw new BadRequestException('Não há nenhuma sessão de caixa aberta nesta unidade');
    }
    return this.closeSession(tenantId, storeId, current.session.id, actorId, input);
  }

  private async enrichSession(
    tenantId: string,
    storeId: string,
    session: any,
    includeMovements = true,
  ): Promise<CashSessionDetail> {
    const sessionId = session.id;

    // 1. Agregação confiável no PostgreSQL via RPC (evita limites de paginação e truncamento da Supabase Data API)
    const { data: metrics, error: metricsErr } = await this.db.rpc('get_cash_session_metrics', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_session_id: sessionId,
    });

    if (metricsErr) {
      throw new BadRequestException('Erro ao calcular métricas da sessão de caixa: ' + metricsErr.message);
    }

    // 2. Consultar movimentações de suprimento e sangria com paginação segura contra limites da Data API
    const formattedMovements: CashMovementItem[] = [];
    const allMovements: any[] = [];

    if (includeMovements) {
      const PAGE_SIZE = 1000;
      let offset = 0;
      while (true) {
        const { data: batch, error: movErr } = await this.db
          .from('cash_movements')
          .select(`
            id,
            cash_session_id,
            type,
            amount_cents,
            reason,
            performed_by_user_id,
            created_at
          `)
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('cash_session_id', sessionId)
          .order('created_at', { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);

        if (movErr) {
          throw new BadRequestException('Erro ao consultar movimentações da sessão de caixa: ' + movErr.message);
        }

        if (batch && batch.length > 0) {
          allMovements.push(...batch);
        }
        if (!batch || batch.length < PAGE_SIZE) break;
        offset += PAGE_SIZE;
      }
    }

    const userIds = new Set<string>();
    if (session.opened_by_user_id) userIds.add(session.opened_by_user_id);
    if (session.closed_by_user_id) userIds.add(session.closed_by_user_id);
    for (const m of allMovements) {
      if (m.performed_by_user_id) userIds.add(m.performed_by_user_id);
    }

    const profileMap = new Map<string, string>();
    if (userIds.size > 0) {
      const { data: profs, error: profErr } = await this.db
        .from('profiles')
        .select('id, full_name')
        .in('id', Array.from(userIds));

      if (profErr) {
        throw new BadRequestException('Erro ao consultar perfis dos operadores: ' + profErr.message);
      }
      for (const p of profs || []) {
        profileMap.set(p.id, p.full_name);
      }
    }

    if (includeMovements) {
      for (const m of allMovements) {
        formattedMovements.push({
          id: m.id,
          cashSessionId: m.cash_session_id,
          type: m.type,
          amountCents: Number(m.amount_cents || 0),
          reason: m.reason,
          performedByUserId: m.performed_by_user_id,
          performedByName: profileMap.get(m.performed_by_user_id) || null,
          createdAt: m.created_at,
        });
      }
    }

    const openingBalance = Number(metrics.openingBalanceCents ?? session.opening_balance_cents ?? 0);
    const expectedBalance = Number(metrics.expectedBalanceCents ?? 0);
    const currentBalance = Number(metrics.currentBalanceCents ?? expectedBalance);

    return {
      id: session.id,
      status: session.status,
      openedAt: session.opened_at,
      closedAt: session.closed_at,
      openedByUserId: session.opened_by_user_id,
      openedByName: profileMap.get(session.opened_by_user_id) || null,
      closedByUserId: session.closed_by_user_id || null,
      closedByName: session.closed_by_user_id ? profileMap.get(session.closed_by_user_id) || null : null,
      openingBalanceCents: openingBalance,
      closingBalanceCents: session.closing_balance_cents != null ? Number(session.closing_balance_cents) : null,
      expectedBalanceCents: session.expected_balance_cents != null ? Number(session.expected_balance_cents) : expectedBalance,
      differenceCents: session.difference_cents != null ? Number(session.difference_cents) : null,
      differenceReason: session.difference_reason || null,
      notes: session.notes || null,
      cashSalesCents: Number(metrics.cashSalesCents || 0),
      cashRefundsCents: Number(metrics.cashRefundsCents || 0),
      suppliesCents: Number(metrics.suppliesCents || 0),
      bleedsCents: Number(metrics.bleedsCents || 0),
      pixSalesCents: Number(metrics.pixSalesCents || 0),
      cardSalesCents: Number(metrics.cardSalesCents || 0),
      currentBalanceCents: currentBalance,
      movements: formattedMovements,
    };
  }
}


import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import type {
  CreateFinancialAccountInput,
  CreateFinancialManualMovementInput,
  CreateFinancialTransferInput,
  FinanceAccountStatementResponse,
  FinanceBackfillPreviewDto,
  FinanceLedgerTransactionDto,
  FinancialAccountDto,
  FinancialAccountsSummaryResponse,
  FinancialAccountSubtype,
  FinancialAccountType,
  FinancialBalanceBreakdown,
  ReconcileFinancialAccountInput,
  ReverseLedgerTransactionInput,
  UpdateFinancialAccountInput,
} from '@saas/contracts';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

export function isFinanceLedgerPostingEnabled(): boolean {
  return process.env.FINANCE_LEDGER_POSTING_ENABLED === 'true';
}

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function mapCanonicalToLegacyType(
  canonical: FinancialAccountType,
): 'checking' | 'savings' | 'payment' | 'other' {
  switch (canonical) {
    case 'bank_account':
      return 'checking';
    case 'digital_wallet':
      return 'payment';
    default:
      return 'other';
  }
}

function defaultSubtypeForCanonical(canonical: FinancialAccountType): FinancialAccountSubtype {
  switch (canonical) {
    case 'bank_account':
      return 'checking';
    case 'cash_register':
      return 'cash_drawer';
    case 'digital_wallet':
      return 'payment';
    case 'marketplace_receivable':
      return 'marketplace';
    case 'gateway_receivable':
      return 'gateway';
    case 'acquirer_receivable':
      return 'acquirer';
    case 'in_transit':
      return 'transit';
    case 'courier_cash':
      return 'courier';
    default:
      return 'other';
  }
}

function mapLedgerRpcError(error: { message?: string; code?: string }): never {
  const msg = String(error?.message ?? '');
  if (msg.includes('idempotency_key_reused')) {
    throw new ConflictException('Chave de idempotência já utilizada com outra operação.');
  }
  if (msg.includes('finance_account_not_found') || msg.includes('ledger_transaction_not_found')) {
    throw new NotFoundException('Conta ou lançamento financeiro não encontrado nesta loja.');
  }
  if (msg.includes('ledger_transaction_already_reversed')) {
    throw new ConflictException('Este lançamento já foi estornado anteriormente.');
  }
  if (msg.includes('finance_account_archived')) {
    throw new ConflictException('Conta financeira arquivada não permite novas movimentações.');
  }
  if (msg.includes('negative_balance_not_allowed')) {
    throw new BadRequestException('Política da conta não permite saldo disponível negativo.');
  }
  if (msg.includes('incompatible_account_bucket')) {
    throw new BadRequestException('Bucket de saldo incompatível com o tipo canônico da conta.');
  }
  if (msg.includes('opening_balance_immutable')) {
    throw new ConflictException('Saldo inicial auditado é imutável após confirmação.');
  }
  if (msg.includes('account_type_reclassification_forbidden')) {
    throw new ConflictException('Não é permitido reclassificar conta de recebíveis/trânsito para conta disponível.');
  }
  if (msg.includes('finance_ledger_posting_disabled_for_store')) {
    throw new ConflictException('Modo sombra ativo: loja não possui política habilitada para postagem no ledger.');
  }
  if (msg.includes('insufficient_recognized_receivable_balance')) {
    throw new ConflictException('Saldo de recebíveis reconhecidos insuficiente para liquidar este repasse sem gerar saldo artificial.');
  }
  if (msg.includes('origin_before_cutoff_included_in_opening_balance')) {
    throw new ConflictException('Fato anterior à data de corte D0 já está refletido no saldo inicial auditado.');
  }
  if (msg.includes('effective_date_before_cutoff')) {
    throw new BadRequestException('Data efetiva da liquidação/estorno não pode ser anterior à data de corte D0.');
  }
  if (msg.includes('cutoff_date_immutable_after_postings')) {
    throw new ConflictException('Data de corte D0 é imutável após existirem movimentações confirmadas no ledger.');
  }
  if (msg.includes('opening_prerequisites_not_met')) {
    throw new ConflictException(`Pré-requisitos de abertura financeira não satisfeitos: ${msg}`);
  }
  if (msg.includes('finance_ledger_unbalanced_transaction') || msg.includes('ledger_invalid_amount')) {
    throw new BadRequestException('Lançamento inválido ou não balanceado no ledger financeiro.');
  }
  throw new InternalServerErrorException(`Falha ao processar ledger financeiro: ${msg.slice(0, 160)}`);
}

@Injectable()
export class FinanceLedgerService {
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private mapAccountRow(
    row: any,
    bal?: {
      available_cents?: number | string | null;
      projected_cents?: number | string | null;
      in_transit_cents?: number | string | null;
      blocked_cents?: number | string | null;
      total_managed_cents?: number | string | null;
      last_movement_at?: string | null;
    },
  ): FinancialAccountDto {
    const canonicalType = String(row.canonical_type ?? 'bank_account') as FinancialAccountType;
    const openingBalanceCents = Number(row.opening_balance_cents ?? 0);
    const availableCents = bal ? Number(bal.available_cents ?? 0) : 0;
    const projectedCents = bal ? Number(bal.projected_cents ?? 0) : 0;
    const inTransitCents = bal ? Number(bal.in_transit_cents ?? 0) : 0;
    const blockedCents = bal ? Number(bal.blocked_cents ?? 0) : 0;
    const totalManagedCents = bal
      ? Number(bal.total_managed_cents ?? availableCents + projectedCents + inTransitCents + blockedCents)
      : openingBalanceCents;

    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      storeId: String(row.store_id),
      name: String(row.name),
      canonicalType,
      accountSubtype: String(row.account_subtype ?? defaultSubtypeForCanonical(canonicalType)) as FinancialAccountSubtype,
      legacyAccountType: String(row.account_type ?? 'checking') as 'checking' | 'savings' | 'payment' | 'other',
      bankCode: row.bank_code ? String(row.bank_code) : null,
      branchMasked: row.branch_masked ? String(row.branch_masked) : null,
      accountMasked: String(row.account_masked),
      providerCode: row.provider_code ? String(row.provider_code) : null,
      active: Boolean(row.active),
      archivedAt: row.archived_at ? String(row.archived_at) : null,
      archivedReason: row.archived_reason ? String(row.archived_reason) : null,
      openingBalanceCents,
      openingBalanceAuditedAt: row.opening_balance_audited_at ? String(row.opening_balance_audited_at) : null,
      openingBalanceNotes: row.opening_balance_notes ? String(row.opening_balance_notes) : null,
      notes: row.notes ? String(row.notes) : null,
      balances: {
        availableCents,
        projectedCents,
        inTransitCents,
        blockedCents,
        totalManagedCents,
      },
      lastMovementAt: bal?.last_movement_at ? String(bal.last_movement_at) : null,
      lastReconciledAt: row.last_reconciled_at ? String(row.last_reconciled_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  async isStorePostingEnabled(tenantId: string, storeId: string): Promise<boolean> {
    if (!isFinanceLedgerPostingEnabled()) {
      return false;
    }
    const { data, error } = await this.db
      .from('finance_ledger_rollout_policies')
      .select('ledger_posting_enabled')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();
    if (error || !data || data.ledger_posting_enabled !== true) {
      return false;
    }
    return true;
  }

  async assertLedgerPostingAllowed(tenantId: string, storeId: string): Promise<void> {
    if (!isFinanceLedgerPostingEnabled()) {
      throw new ConflictException(
        'Modo sombra ativo (FINANCE_LEDGER_POSTING_ENABLED=false): postagens no ledger estão bloqueadas até habilitação explícita.',
      );
    }
    const { data, error } = await this.db
      .from('finance_ledger_rollout_policies')
      .select('ledger_posting_enabled')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();
    if (error || !data || data.ledger_posting_enabled !== true) {
      throw new ConflictException(
        'Política da loja não está explicitamente habilitada para postagem no ledger (fail-closed).',
      );
    }
  }

  async listAccounts(
    tenantId: string,
    storeId: string,
    includeArchived = false,
  ): Promise<FinancialAccountsSummaryResponse> {
    let query = this.db
      .from('finance_bank_accounts')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('active', { ascending: false })
      .order('created_at', { ascending: true });

    if (!includeArchived) {
      query = query.eq('active', true);
    }

    const [{ data: rows, error }, { data: balanceRows, error: balErr }] = await Promise.all([
      query,
      this.db.rpc('compute_finance_account_balances', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
      }),
    ]);

    if (error || balErr) {
      throw new InternalServerErrorException('Não foi possível consultar contas e saldos financeiros.');
    }

    const balById = new Map<string, any>();
    for (const b of Array.isArray(balanceRows) ? balanceRows : []) {
      balById.set(String((b as any).account_id), b);
    }

    const accounts = (rows ?? []).map((row: any) =>
      this.mapAccountRow(row, balById.get(String(row.id))),
    );

    const totals: FinancialBalanceBreakdown = accounts.reduce(
      (acc, item) => ({
        availableCents: acc.availableCents + item.balances.availableCents,
        projectedCents: acc.projectedCents + item.balances.projectedCents,
        inTransitCents: acc.inTransitCents + item.balances.inTransitCents,
        blockedCents: acc.blockedCents + item.balances.blockedCents,
        totalManagedCents: acc.totalManagedCents + item.balances.totalManagedCents,
      }),
      {
        availableCents: 0,
        projectedCents: 0,
        inTransitCents: 0,
        blockedCents: 0,
        totalManagedCents: 0,
      },
    );

    return {
      accounts,
      totals,
      ledgerPostingEnabled: isFinanceLedgerPostingEnabled(),
      custodyNotice:
        'Contas, caixas e carteiras são controles gerenciais internos do estabelecimento e não representam custódia real de moeda.',
    };
  }

  async createAccount(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: CreateFinancialAccountInput,
  ): Promise<FinancialAccountDto> {
    const subtype = input.accountSubtype ?? defaultSubtypeForCanonical(input.canonicalType);
    const nowIso = new Date().toISOString();
    const { data, error } = await this.db
      .from('finance_bank_accounts')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        name: input.name.trim(),
        canonical_type: input.canonicalType,
        account_subtype: subtype,
        account_type: mapCanonicalToLegacyType(input.canonicalType),
        bank_code: input.bankCode ?? null,
        branch_masked: input.branchMasked ?? null,
        account_masked: input.accountMasked.trim(),
        provider_code: input.providerCode ?? null,
        opening_balance_cents: input.openingBalanceCents,
        opening_balance_audited_at: nowIso,
        opening_balance_audited_by_user_id: actorUserId,
        opening_balance_notes: input.openingBalanceNotes ?? null,
        notes: input.notes ?? null,
        active: true,
        created_by_user_id: actorUserId,
      })
      .select('*')
      .single();

    if (error || !data) {
      if (String(error?.code) === '23505') {
        throw new ConflictException('Já existe uma conta financeira com este nome nesta loja.');
      }
      throw new InternalServerErrorException('Não foi possível criar a conta financeira.');
    }

    const summary = await this.listAccounts(tenantId, storeId, true);
    return summary.accounts.find((a) => a.id === String(data.id)) ?? this.mapAccountRow(data);
  }

  async updateAccount(
    tenantId: string,
    storeId: string,
    accountId: string,
    input: UpdateFinancialAccountInput,
  ): Promise<FinancialAccountDto> {
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.canonicalType !== undefined) {
      patch.canonical_type = input.canonicalType;
      patch.account_type = mapCanonicalToLegacyType(input.canonicalType);
      if (input.accountSubtype === undefined) {
        patch.account_subtype = defaultSubtypeForCanonical(input.canonicalType);
      }
    }
    if (input.accountSubtype !== undefined) patch.account_subtype = input.accountSubtype;
    if (input.bankCode !== undefined) patch.bank_code = input.bankCode;
    if (input.branchMasked !== undefined) patch.branch_masked = input.branchMasked;
    if (input.accountMasked !== undefined) patch.account_masked = input.accountMasked;
    if (input.providerCode !== undefined) patch.provider_code = input.providerCode;
    if (input.notes !== undefined) patch.notes = input.notes;
    if (input.active !== undefined) {
      patch.active = input.active;
      patch.archived_at = input.active ? null : new Date().toISOString();
      patch.archived_reason = input.active ? null : input.archivedReason ?? 'Arquivada pelo operador';
    }

    const { data, error } = await this.db
      .from('finance_bank_accounts')
      .update(patch)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', accountId)
      .select('*')
      .maybeSingle();

    if (error) {
      if (String(error.code) === '23505') {
        throw new ConflictException('Já existe outra conta financeira com este nome.');
      }
      throw new InternalServerErrorException('Não foi possível atualizar a conta financeira.');
    }
    if (!data) {
      throw new NotFoundException('Conta financeira não encontrada.');
    }

    const summary = await this.listAccounts(tenantId, storeId, true);
    return summary.accounts.find((a) => a.id === accountId) ?? this.mapAccountRow(data);
  }

  async getAccountStatement(
    tenantId: string,
    storeId: string,
    accountId: string,
    limit = 50,
    offset = 0,
  ): Promise<FinanceAccountStatementResponse> {
    const summary = await this.listAccounts(tenantId, storeId, true);
    const account = summary.accounts.find((a) => a.id === accountId);
    if (!account) {
      throw new NotFoundException('Conta financeira não encontrada.');
    }

    const boundedLimit = Math.min(Math.max(limit, 1), 100);
    const boundedOffset = Math.max(offset, 0);

    const { data: txRows, count, error } = await this.db
      .from('finance_ledger_transactions')
      .select('*', { count: 'exact' })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .or(`from_account_id.eq.${accountId},to_account_id.eq.${accountId}`)
      .order('effective_date', { ascending: false })
      .order('posted_at', { ascending: false })
      .range(boundedOffset, boundedOffset + boundedLimit - 1);

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar o extrato da conta.');
    }

    const txIds = (txRows ?? []).map((t: any) => String(t.id));
    const entriesByTx = new Map<string, any[]>();
    if (txIds.length > 0) {
      const { data: entryRows } = await this.db
        .from('finance_ledger_entries')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('transaction_id', txIds);

      for (const e of entryRows ?? []) {
        const key = String((e as any).transaction_id);
        const list = entriesByTx.get(key) ?? [];
        list.push(e);
        entriesByTx.set(key, list);
      }
    }

    const accountMap = new Map(summary.accounts.map((a) => [a.id, a]));
    const items: FinanceLedgerTransactionDto[] = (txRows ?? []).map((tx: any) => ({
      id: String(tx.id),
      tenantId: String(tx.tenant_id),
      storeId: String(tx.store_id),
      entryKind: tx.entry_kind,
      status: tx.status,
      originDomain: String(tx.origin_domain),
      originEntityId: String(tx.origin_entity_id),
      fromAccountId: tx.from_account_id ? String(tx.from_account_id) : null,
      toAccountId: tx.to_account_id ? String(tx.to_account_id) : null,
      amountCents: Number(tx.amount_cents),
      currency: String(tx.currency ?? 'BRL'),
      competenceDate: String(tx.competence_date),
      effectiveDate: String(tx.effective_date),
      reason: String(tx.reason),
      reference: tx.reference ? String(tx.reference) : null,
      reversalOfTransactionId: tx.reversal_of_transaction_id ? String(tx.reversal_of_transaction_id) : null,
      reversedByTransactionId: tx.reversed_by_transaction_id ? String(tx.reversed_by_transaction_id) : null,
      actorUserId: tx.actor_user_id ? String(tx.actor_user_id) : null,
      postedAt: String(tx.posted_at),
      entries: (entriesByTx.get(String(tx.id)) ?? []).map((e: any) => {
        const acc = e.account_id ? accountMap.get(String(e.account_id)) : null;
        return {
          id: String(e.id),
          transactionId: String(e.transaction_id),
          accountId: e.account_id ? String(e.account_id) : '',
          accountName: acc?.name ?? (e.nominal_code ? String(e.nominal_code) : null),
          accountType: acc?.canonicalType ?? null,
          entrySide: e.entry_side,
          signedDeltaCents: Number(e.signed_delta_cents),
          amountCents: Number(e.amount_cents),
          balanceBucket: e.balance_bucket,
          isRevenueImpact: Boolean(e.is_revenue_impact),
          isExpenseImpact: Boolean(e.is_expense_impact),
          createdAt: String(e.created_at),
        };
      }),
    }));

    return {
      account,
      items,
      total: Number(count ?? items.length),
      limit: boundedLimit,
      offset: boundedOffset,
    };
  }

  async postTransfer(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: CreateFinancialTransferInput,
  ) {
    await this.assertLedgerPostingAllowed(tenantId, storeId);
    const accounts = await this.listAccounts(tenantId, storeId, false);
    const fromAcc = accounts.accounts.find((a) => a.id === input.fromAccountId);
    const toAcc = accounts.accounts.find((a) => a.id === input.toAccountId);
    if (!fromAcc || !toAcc) {
      throw new NotFoundException('Conta de origem ou destino inativa/não encontrada.');
    }

    const fromBucket = this.defaultBucketForAccount(fromAcc.canonicalType);
    const toBucket = input.toBucket ?? this.defaultBucketForAccount(toAcc.canonicalType);
    const requestHash = sha256(input);

    const { data, error } = await this.db.rpc('post_finance_ledger_transaction', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_entry_kind: 'internal_transfer',
      p_origin_domain: 'manual_transfer',
      p_origin_entity_id: input.idempotencyKey,
      p_from_account_id: input.fromAccountId,
      p_to_account_id: input.toAccountId,
      p_amount_cents: input.amountCents,
      p_competence_date: input.competenceDate ?? input.effectiveDate,
      p_effective_date: input.effectiveDate,
      p_reason: input.reason.trim(),
      p_reference: input.reference ?? null,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_actor_user_id: actorUserId,
      p_entries: [
        {
          accountId: input.fromAccountId,
          entrySide: 'credit',
          amountCents: input.amountCents,
          balanceBucket: fromBucket,
          isRevenueImpact: false,
          isExpenseImpact: false,
        },
        {
          accountId: input.toAccountId,
          entrySide: 'debit',
          amountCents: input.amountCents,
          balanceBucket: toBucket,
          isRevenueImpact: false,
          isExpenseImpact: false,
        },
      ],
    });

    if (error) mapLedgerRpcError(error);
    return data;
  }

  async postManualMovement(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: CreateFinancialManualMovementInput,
  ) {
    await this.assertLedgerPostingAllowed(tenantId, storeId);
    const accounts = await this.listAccounts(tenantId, storeId, false);
    const targetAcc = accounts.accounts.find((a) => a.id === input.accountId);
    if (!targetAcc) {
      throw new NotFoundException('Conta financeira não encontrada ou arquivada.');
    }

    const isPositiveInflow =
      input.movementType === 'inflow' ||
      input.movementType === 'capital_inflow' ||
      (input.movementType === 'adjustment' && (input.signedAdjustmentCents ?? input.amountCents) >= 0);

    const entryKind =
      input.movementType === 'capital_inflow'
        ? 'capital_inflow'
        : input.movementType === 'owner_withdrawal'
          ? 'owner_withdrawal'
          : input.movementType === 'adjustment'
            ? 'manual_adjustment'
            : isPositiveInflow
              ? 'sale_revenue'
              : 'expense_payment';

    const nominalCode =
      input.movementType === 'capital_inflow'
        ? 'EQUITY_CAPITAL'
        : input.movementType === 'owner_withdrawal'
          ? 'EQUITY_DRAW'
          : input.movementType === 'adjustment'
            ? 'ADJUSTMENT_CONTRA'
            : isPositiveInflow
              ? 'REVENUE_SALES'
              : 'EXPENSE_OPERATIONAL';

    const requestHash = sha256(input);
    const { data, error } = await this.db.rpc('post_finance_ledger_transaction', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_entry_kind: entryKind,
      p_origin_domain: 'manual_account_movement',
      p_origin_entity_id: input.idempotencyKey,
      p_from_account_id: isPositiveInflow ? null : input.accountId,
      p_to_account_id: isPositiveInflow ? input.accountId : null,
      p_amount_cents: input.amountCents,
      p_competence_date: input.competenceDate ?? input.effectiveDate,
      p_effective_date: input.effectiveDate,
      p_reason: input.reason.trim(),
      p_reference: input.reference ?? null,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_actor_user_id: actorUserId,
      p_entries: [
        {
          accountId: input.accountId,
          entrySide: isPositiveInflow ? 'debit' : 'credit',
          amountCents: input.amountCents,
          balanceBucket: input.balanceBucket,
          isRevenueImpact: input.movementType === 'inflow',
          isExpenseImpact: input.movementType === 'outflow',
        },
        {
          nominalCode,
          entrySide: isPositiveInflow ? 'credit' : 'debit',
          amountCents: input.amountCents,
          balanceBucket: input.balanceBucket,
          isRevenueImpact: input.movementType === 'inflow',
          isExpenseImpact: input.movementType === 'outflow',
        },
      ],
    });

    if (error) mapLedgerRpcError(error);
    return data;
  }

  async reverseTransaction(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    transactionId: string,
    input: ReverseLedgerTransactionInput,
  ) {
    await this.assertLedgerPostingAllowed(tenantId, storeId);
    const requestHash = sha256({ transactionId, ...input });
    const { data, error } = await this.db.rpc('reverse_finance_ledger_transaction', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_transaction_id: transactionId,
      p_reason: input.reason.trim(),
      p_effective_date: input.effectiveDate ?? null,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_actor_user_id: actorUserId,
    });

    if (error) mapLedgerRpcError(error);
    return data;
  }

  async reconcileAccountStatement(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    accountId: string,
    input: ReconcileFinancialAccountInput,
  ) {
    if (input.createAdjustmentIfDivergent) {
      await this.assertLedgerPostingAllowed(tenantId, storeId);
    }
    const requestHash = sha256({
      accountId,
      statementDate: input.statementDate,
      statementBalanceCents: input.statementBalanceCents,
      createAdjustmentIfDivergent: input.createAdjustmentIfDivergent,
      notes: input.notes ?? null,
    });

    const { data, error } = await this.db.rpc('reconcile_finance_account_statement', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_account_id: accountId,
      p_statement_date: input.statementDate,
      p_statement_balance_cents: input.statementBalanceCents,
      p_create_adjustment_if_divergent: input.createAdjustmentIfDivergent,
      p_notes: input.notes ?? null,
      p_actor_user_id: actorUserId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_allow_negative_balance: Boolean(input.allowNegativeBalance),
    });

    if (error) mapLedgerRpcError(error);
    return data;
  }

  async getRolloutPolicy(tenantId: string, storeId: string) {
    const { data } = await this.db
      .from('finance_ledger_rollout_policies')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    return {
      globalEnvEnabled: isFinanceLedgerPostingEnabled(),
      storePolicyEnabled: data ? Boolean(data.ledger_posting_enabled) : false,
      effectivePostingEnabled: await this.isStorePostingEnabled(tenantId, storeId),
      allowNegativeCashBalance: Boolean(data?.allow_negative_cash_balance),
      cutoffAt: data?.cutoff_at ? String(data.cutoff_at) : null,
      cutoffTimezone: data?.cutoff_timezone ? String(data.cutoff_timezone) : 'America/Sao_Paulo',
      openingConfirmedAt: data?.opening_confirmed_at ? String(data.opening_confirmed_at) : null,
      openingEvidenceRef: data?.opening_evidence_ref ? String(data.opening_evidence_ref) : null,
      activatedAt: data?.activated_at ? String(data.activated_at) : null,
      notes: data?.notes ? String(data.notes) : null,
    };
  }

  async updateRolloutPolicy(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: { ledgerPostingEnabled: boolean; allowNegativeCashBalance?: boolean; notes?: string | null },
  ) {
    if (input.ledgerPostingEnabled) {
      const current = await this.getRolloutPolicy(tenantId, storeId);
      if (!current.cutoffAt || !current.openingConfirmedAt) {
        throw new ConflictException(
          'Ativação bloqueada: confirme primeiro a abertura financeira com data de corte D0 e saldos iniciais auditados.',
        );
      }
      const preview = await this.previewBackfill(tenantId, storeId);
      if (
        (preview.routingDiagnostics?.liquidAccountsCount ?? 0) === 0 ||
        (preview.routingDiagnostics?.routingRulesCount ?? 0) === 0 ||
        (preview.routingDiagnostics?.ambiguousRulesCount ?? 0) > 0 ||
        (preview.routingDiagnostics?.incompatibleRulesCount ?? 0) > 0 ||
        (preview.routingDiagnostics?.openIssuesCount ?? 0) > 0
      ) {
        throw new ConflictException(
          'Ativação bloqueada: existem contas líquidas ausentes, regras de roteamento pendentes/ambíguas/incompatíveis ou pendências em aberto.',
        );
      }
    }

    const nowIso = new Date().toISOString();
    const { data, error } = await this.db
      .from('finance_ledger_rollout_policies')
      .upsert(
        {
          tenant_id: tenantId,
          store_id: storeId,
          ledger_posting_enabled: input.ledgerPostingEnabled,
          allow_negative_cash_balance: Boolean(input.allowNegativeCashBalance),
          activated_at: input.ledgerPostingEnabled ? nowIso : null,
          activated_by_user_id: input.ledgerPostingEnabled ? actorUserId : null,
          notes: input.notes ?? null,
          updated_at: nowIso,
        },
        { onConflict: 'tenant_id,store_id' },
      )
      .select('*')
      .single();

    if (error || !data) {
      throw new InternalServerErrorException('Não foi possível salvar política de ativação do ledger.');
    }
    return this.getRolloutPolicy(tenantId, storeId);
  }

  async confirmFinancialOpening(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: {
      cutoffAt: string;
      cutoffTimezone?: string;
      openingEvidenceRef?: string | null;
      openingNotes?: string | null;
      activatePosting?: boolean;
      allowNegativeCashBalance?: boolean;
      balances: Array<{
        accountId: string;
        balanceBucket: 'available' | 'projected' | 'in_transit' | 'blocked';
        openingBalanceCents: number;
        evidenceRef?: string | null;
        notes?: string | null;
      }>;
    },
  ) {
    if (input.activatePosting && !isFinanceLedgerPostingEnabled()) {
      throw new ConflictException(
        'Ativação bloqueada: variável global FINANCE_LEDGER_POSTING_ENABLED permanece desligada (false).',
      );
    }

    const { data, error } = await this.db.rpc('confirm_finance_opening_and_rollout', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor_user_id: actorUserId,
      p_cutoff_at: input.cutoffAt,
      p_cutoff_timezone: input.cutoffTimezone ?? 'America/Sao_Paulo',
      p_opening_evidence_ref: input.openingEvidenceRef ?? null,
      p_opening_notes: input.openingNotes ?? null,
      p_balances: input.balances,
      p_activate_posting: Boolean(input.activatePosting),
      p_allow_negative_cash_balance: Boolean(input.allowNegativeCashBalance),
    });

    if (error) mapLedgerRpcError(error);
    return data;
  }

  async previewBackfill(
    tenantId: string,
    storeId: string,
    actorUserId?: string,
    recordRun = false,
  ): Promise<FinanceBackfillPreviewDto> {
    const { data: sqlPreview, error: rpcErr } = await this.db.rpc('preview_finance_backfill', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
    });

    if (rpcErr || !sqlPreview || typeof sqlPreview !== 'object') {
      throw new InternalServerErrorException(
        `Falha fail-closed ao gerar preview de backfill financeiro: ${rpcErr?.message ?? 'resposta vazia'}`,
      );
    }

    const raw = sqlPreview as Record<string, any>;
    const counts = (raw.counts ?? {}) as Record<string, any>;
    const totals = (raw.totalsCents ?? {}) as Record<string, any>;
    const cutoff = (raw.cutoff ?? {}) as Record<string, any>;
    const coverage = (raw.coverage ?? {}) as Record<string, any>;
    const routingDiagnostics = (raw.routingDiagnostics ?? {}) as Record<string, any>;
    const routingRulesCount = Number(counts.routingRulesCount ?? 0);
    const accountsCount = Number(counts.accountsCount ?? 0);
    const missingRoutingDestinations = Number(counts.missingRoutingDestinations ?? 0);
    const ambiguousRulesCount = Number(routingDiagnostics.ambiguousRulesCount ?? 0);
    const incompatibleRulesCount = Number(routingDiagnostics.incompatibleRulesCount ?? 0);
    const ordersBeforeCutoff = Number(counts.ordersBeforeCutoff ?? 0);
    const partiallyPostedOrders = Number(counts.partiallyPostedOrders ?? 0);
    const reversedOrders = Number(counts.reversedOrders ?? 0);
    const storePostingEnabled = await this.isStorePostingEnabled(tenantId, storeId);

    const warnings: string[] = [
      'Saldos iniciais não são inventados automaticamente; informe o saldo inicial auditado em cada conta na data de corte antes da virada definitiva.',
      'Valores de pedidos utilizam exclusivamente projeções financeiras canônicas (order_financial_projections) com financial_state=known.',
      ...(cutoff.cutoffAt
        ? [`Data de corte D0 configurada: ${cutoff.cutoffAt} (${cutoff.cutoffTimezone ?? 'America/Sao_Paulo'}). ${ordersBeforeCutoff} pedido(s) anteriores a D0 permanecem fora da fila de postagem automática por já comporem os saldos iniciais.`]
        : ['Data de corte D0 ainda não configurada; pedidos permanecem sem barreira de abertura até a definição da data de corte.']),
      ...(accountsCount === 0
        ? ['Nenhuma conta financeira ativa cadastrada na loja.']
        : []),
      ...(routingRulesCount === 0
        ? ['Nenhuma regra de roteamento (finance_receipt_routing_rules) configurada na loja; defina os destinos antes de habilitar o ledger.']
        : []),
      ...(missingRoutingDestinations > 0
        ? [`Existem ${missingRoutingDestinations} pendência(s) de roteamento financeiro em aberto.`]
        : []),
      ...(ambiguousRulesCount > 0
        ? [`Existem ${ambiguousRulesCount} regra(s) de roteamento ambígua(s) na loja; resolva antes da virada.`]
        : []),
      ...(incompatibleRulesCount > 0
        ? [`Existem ${incompatibleRulesCount} regra(s) de roteamento apontando para conta incompatível/inativa.`]
        : []),
      ...(partiallyPostedOrders > 0
        ? [`Existem ${partiallyPostedOrders} pedido(s) parcialmente postado(s) (ex.: pagamento dividido com parcela pendente).`]
        : []),
      ...(Number(coverage.unavailableOrdersCount ?? 0) > 0
        ? [`Existem ${coverage.unavailableOrdersCount} pedido(s) sem cobertura financeira suficiente (financial_state=unavailable); não serão inventados.`]
        : []),
      ...(storePostingEnabled
        ? []
        : ['Posting automático do ledger permanece DESLIGADO (modo sombra fail-closed) até habilitação explícita.']),
    ];

    const preview: FinanceBackfillPreviewDto = {
      ledgerPostingEnabled: storePostingEnabled,
      generatedAt: new Date().toISOString(),
      cutoff: {
        cutoffAt: cutoff.cutoffAt ?? null,
        cutoffTimezone: cutoff.cutoffTimezone ?? 'America/Sao_Paulo',
        cutoffDate: cutoff.cutoffDate ?? null,
        openingConfirmedAt: cutoff.openingConfirmedAt ?? null,
        openingEvidenceRef: cutoff.openingEvidenceRef ?? null,
      },
      coverage: {
        knownOrdersCount: Number(coverage.knownOrdersCount ?? 0),
        estimatedOrdersCount: Number(coverage.estimatedOrdersCount ?? 0),
        unavailableOrdersCount: Number(coverage.unavailableOrdersCount ?? 0),
      },
      routingDiagnostics: {
        liquidAccountsCount: Number(routingDiagnostics.liquidAccountsCount ?? 0),
        routingRulesCount: Number(routingDiagnostics.routingRulesCount ?? routingRulesCount),
        ambiguousRulesCount,
        incompatibleRulesCount,
        missingDestinationOrdersCount: Number(routingDiagnostics.missingDestinationOrdersCount ?? 0),
        openIssuesCount: Number(routingDiagnostics.openIssuesCount ?? missingRoutingDestinations),
      },
      counts: {
        eligiblePaidOrders: Number(counts.eligiblePaidOrders ?? 0),
        ordersBeforeCutoff,
        ordersTotalPaid: Number(counts.ordersTotalPaid ?? 0),
        eligiblePayables: Number(counts.eligiblePayables ?? 0),
        eligibleConfirmedSettlements: Number(counts.eligibleConfirmedSettlements ?? 0),
        eligibleCourierBatches: Number(counts.eligibleCourierBatches ?? 0),
        eligibleDriverPayouts: Number(counts.eligibleDriverPayouts ?? 0),
        alreadyPostedOrigins: Number(counts.alreadyPostedOrigins ?? 0),
        partiallyPostedOrders,
        reversedOrders,
        pendingBackfillOrigins: Number(counts.pendingBackfillOrigins ?? 0),
        missingRoutingDestinations,
        accountsCount,
        routingRulesCount,
      },
      totalsCents: {
        ordersNetRecognizedCents: Number(totals.ordersNetRecognizedCents ?? 0),
        payablesOutflowCents: Number(totals.payablesOutflowCents ?? 0),
        confirmedSettlementsCents: Number(totals.confirmedSettlementsCents ?? 0),
        courierBatchesCents: Number(totals.courierBatchesCents ?? 0),
        driverPayoutsCents: Number(totals.driverPayoutsCents ?? 0),
      },
      byMovementType: Array.isArray(raw.byMovementType) ? raw.byMovementType : [],
      byAccount: Array.isArray(raw.byAccount) ? raw.byAccount : [],
      warnings,
    };

    if (recordRun) {
      const { error: runErr } = await this.db.from('finance_backfill_runs').insert({
        tenant_id: tenantId,
        store_id: storeId,
        mode: 'shadow_reconcile',
        status: 'completed',
        summary_json: preview,
        warnings_json: preview.warnings,
        actor_user_id: actorUserId ?? null,
      });
      if (runErr) {
        throw new InternalServerErrorException(
          `Preview gerado, mas falha ao persistir auditoria em finance_backfill_runs: ${runErr.message}`,
        );
      }
    }

    return preview;
  }

  async retryPendingOutbox(tenantId: string, storeId: string) {
    await this.assertLedgerPostingAllowed(tenantId, storeId);
    const { data: pendingRows, error } = await this.db
      .from('finance_ledger_outbox')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(50);

    if (error) {
      throw new InternalServerErrorException(`Erro ao consultar outbox financeira: ${error.message}`);
    }

    let postedCount = 0;
    let failedCount = 0;
    for (const row of pendingRows ?? []) {
      const nextAttempt = Number(row.attempts ?? 0) + 1;
      const { data: ledRes, error: ledErr } = await this.db.rpc(
        'post_finance_ledger_transaction',
        row.payload_json,
      );
      if (ledErr) {
        failedCount += 1;
        await this.db
          .from('finance_ledger_outbox')
          .update({
            status: nextAttempt >= 5 ? 'dead_letter' : 'pending',
            attempts: nextAttempt,
            last_error: String(ledErr.message ?? '').slice(0, 500),
            updated_at: new Date().toISOString(),
          })
          .eq('id', row.id);
      } else {
        postedCount += 1;
        await this.db
          .from('finance_ledger_outbox')
          .update({
            status: 'posted',
            attempts: nextAttempt,
            ledger_transaction_id: (ledRes as any)?.transactionId ?? null,
            last_error: null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', row.id);
      }
    }

    return {
      processedCount: (pendingRows ?? []).length,
      postedCount,
      failedCount,
    };
  }

  private defaultBucketForAccount(
    canonicalType: FinancialAccountType,
  ): 'available' | 'projected' | 'in_transit' | 'blocked' {
    if (
      canonicalType === 'marketplace_receivable' ||
      canonicalType === 'gateway_receivable' ||
      canonicalType === 'acquirer_receivable'
    ) {
      return 'projected';
    }
    if (canonicalType === 'in_transit' || canonicalType === 'courier_cash') {
      return 'in_transit';
    }
    return 'available';
  }
}

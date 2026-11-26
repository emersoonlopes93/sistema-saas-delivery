'use client';

import * as React from 'react';
import {
  FINANCIAL_ACCOUNT_TYPES,
  type CourierCashHoldingDto,
  type FinanceAccountStatementResponse,
  type FinanceBackfillPreviewDto,
  type FinanceRoutingIssueDto,
  type FinancialAccountDto,
  type FinancialAccountsSummaryResponse,
  type FinancialAccountType,
  type ReceiptRoutingRuleDto,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  ModalForm,
} from '@saas/ui';
import { ArrowLeftRight, Plus, Scale, ShieldCheck, Truck, Wallet, X } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  FinanceAccessGuard,
  FinanceNavTabs,
  formatCentsBRL,
  parseReaisToCents,
} from '../finance-shared';

const ACCOUNT_TYPE_LABELS: Record<FinancialAccountType, string> = {
  cash_register: 'Caixa físico',
  bank_account: 'Conta bancária',
  digital_wallet: 'Carteira digital',
  marketplace_receivable: 'Recebíveis marketplace',
  gateway_receivable: 'Recebíveis gateway',
  acquirer_receivable: 'Recebíveis cartão/adquirente',
  in_transit: 'Valores em trânsito',
  courier_cash: 'Em posse de entregadores',
};

const ACCOUNT_BADGE_MAP: Record<FinancialAccountType, 'default' | 'secondary' | 'outline'> = {
  cash_register: 'default',
  bank_account: 'default',
  digital_wallet: 'default',
  marketplace_receivable: 'secondary',
  gateway_receivable: 'secondary',
  acquirer_receivable: 'secondary',
  in_transit: 'outline',
  courier_cash: 'outline',
};

const ENTRY_KIND_LABELS: Record<string, string> = {
  opening_balance: 'Saldo inicial',
  sale_revenue: 'Entrada / Receita',
  receivable_recognition: 'Recebível reconhecido',
  settlement_liquidation: 'Liquidação de repasse',
  internal_transfer: 'Transferência interna',
  expense_payment: 'Saída / Despesa',
  capital_inflow: 'Aporte',
  owner_withdrawal: 'Retirada',
  refund_reversal: 'Estorno',
  manual_adjustment: 'Ajuste justificado',
  courier_settlement: 'Prestação de contas',
  customer_advance: 'Pagamento antecipado',
  driver_payout: 'Repasse entregador',
};

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function AccountsContent() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canManage = can(Permissions.FINANCE_MANAGE);

  const [tab, setTab] = React.useState<'accounts' | 'routing' | 'courier' | 'backfill'>('accounts');
  const [includeArchived, setIncludeArchived] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [reloadSeq, setReloadSeq] = React.useState(0);

  const [summary, setSummary] = React.useState<FinancialAccountsSummaryResponse | null>(null);
  const [rules, setRules] = React.useState<ReceiptRoutingRuleDto[]>([]);
  const [routingIssues, setRoutingIssues] = React.useState<FinanceRoutingIssueDto[]>([]);
  const [holdings, setHoldings] = React.useState<CourierCashHoldingDto[]>([]);
  const [payouts, setPayouts] = React.useState<any[]>([]);
  const [backfill, setBackfill] = React.useState<FinanceBackfillPreviewDto | null>(null);
  const [openingCutoffAt, setOpeningCutoffAt] = React.useState(`${todayIso()}T00:00`);
  const [openingTimezone, setOpeningTimezone] = React.useState('America/Sao_Paulo');
  const [openingEvidenceRef, setOpeningEvidenceRef] = React.useState('');
  const [openingNotes, setOpeningNotes] = React.useState('');
  const [openingBalances, setOpeningBalances] = React.useState<
    Record<string, { bucket: 'available' | 'projected' | 'in_transit' | 'blocked'; reais: string }>
  >({});
  const [openingSubmitting, setOpeningSubmitting] = React.useState(false);

  // Drawer extrato individual
  const [drawerAccountId, setDrawerAccountId] = React.useState<string | null>(null);
  const [statement, setStatement] = React.useState<FinanceAccountStatementResponse | null>(null);
  const [statementOffset, setStatementOffset] = React.useState(0);
  const [statementLoading, setStatementLoading] = React.useState(false);

  // Modais rápidos
  const [createOpen, setCreateOpen] = React.useState(false);
  const [newName, setNewName] = React.useState('');
  const [newType, setNewType] = React.useState<FinancialAccountType>('cash_register');
  const [newMasked, setNewMasked] = React.useState('');
  const [newOpeningReais, setNewOpeningReais] = React.useState('0,00');
  const [newNotes, setNewNotes] = React.useState('');

  const [transferOpen, setTransferOpen] = React.useState(false);
  const [trFrom, setTrFrom] = React.useState('');
  const [trTo, setTrTo] = React.useState('');
  const [trAmount, setTrAmount] = React.useState('');
  const [trDate, setTrDate] = React.useState(todayIso());
  const [trReason, setTrReason] = React.useState('');

  const [moveOpen, setMoveOpen] = React.useState(false);
  const [mvAccountId, setMvAccountId] = React.useState('');
  const [mvType, setMvType] = React.useState<'inflow' | 'outflow' | 'adjustment' | 'capital_inflow' | 'owner_withdrawal'>('inflow');
  const [mvAmount, setMvAmount] = React.useState('');
  const [mvDate, setMvDate] = React.useState(todayIso());
  const [mvReason, setMvReason] = React.useState('');

  const [reconOpen, setReconOpen] = React.useState(false);
  const [rcAccountId, setRcAccountId] = React.useState('');
  const [rcBalance, setRcBalance] = React.useState('');
  const [rcDate, setRcDate] = React.useState(todayIso());
  const [rcAdjust, setRcAdjust] = React.useState(false);
  const [rcNotes, setRcNotes] = React.useState('');

  const [ruleOpen, setRuleOpen] = React.useState(false);
  const [rlName, setRlName] = React.useState('');
  const [rlChannel, setRlChannel] = React.useState<string>('storefront');
  const [rlMethod, setRlMethod] = React.useState('pix');
  const [rlResp, setRlResp] = React.useState('store');
  const [rlDestId, setRlDestId] = React.useState('');

  const [submitting, setSubmitting] = React.useState(false);

  // Carrega somente dados da aba ativa
  React.useEffect(() => {
    if (!tenantId || !storeId) return;
    let active = true;
    setLoading(true);
    setError('');

    const load = async () => {
      try {
        const accRes = await apiClient<FinancialAccountsSummaryResponse>(
          `/finance/accounts?includeArchived=${includeArchived ? 'true' : 'false'}`,
          { tenantId, storeId },
        );
        if (!active) return;
        setSummary(accRes);
        const firstAcc = accRes.accounts[0];
        if (firstAcc && !trFrom) {
          setTrFrom(firstAcc.id);
          setMvAccountId(firstAcc.id);
          setRcAccountId(firstAcc.id);
          setRlDestId(firstAcc.id);
          const secondAcc = accRes.accounts[1];
          if (secondAcc) setTrTo(secondAcc.id);
        }

        if (tab === 'routing') {
          const [rList, iList] = await Promise.all([
            apiClient<ReceiptRoutingRuleDto[]>('/finance/routing/rules', { tenantId, storeId }),
            apiClient<FinanceRoutingIssueDto[]>('/finance/routing/issues?status=open', { tenantId, storeId }),
          ]);
          if (active) {
            setRules(rList);
            setRoutingIssues(iList);
          }
        } else if (tab === 'courier') {
          const [hList, pList] = await Promise.all([
            apiClient<CourierCashHoldingDto[]>('/finance/courier/holdings', { tenantId, storeId }),
            apiClient<any[]>('/finance/courier/payouts', { tenantId, storeId }),
          ]);
          if (active) {
            setHoldings(hList);
            setPayouts(pList);
          }
        } else if (tab === 'backfill') {
          const [bf, accSummary] = await Promise.all([
            apiClient<FinanceBackfillPreviewDto>('/finance/ledger/backfill-preview', {
              tenantId,
              storeId,
            }),
            summary
              ? Promise.resolve(summary)
              : apiClient<FinancialAccountsSummaryResponse>('/finance/accounts', { tenantId, storeId }),
          ]);
          if (active) {
            setBackfill(bf);
            if (!summary) setSummary(accSummary);
            if (bf.cutoff?.cutoffAt) {
              setOpeningCutoffAt(bf.cutoff.cutoffAt.slice(0, 16));
            }
            if (bf.cutoff?.cutoffTimezone) {
              setOpeningTimezone(bf.cutoff.cutoffTimezone);
            }
            if (bf.cutoff?.openingEvidenceRef) {
              setOpeningEvidenceRef(bf.cutoff.openingEvidenceRef);
            }
            setOpeningBalances((prev) => {
              const next = { ...prev };
              for (const acc of accSummary.accounts) {
                if (!next[acc.id]) {
                  const defaultBucket =
                    acc.canonicalType === 'marketplace_receivable' ||
                    acc.canonicalType === 'gateway_receivable' ||
                    acc.canonicalType === 'acquirer_receivable'
                      ? 'projected'
                      : acc.canonicalType === 'in_transit' || acc.canonicalType === 'courier_cash'
                        ? 'in_transit'
                        : 'available';
                  next[acc.id] = {
                    bucket: defaultBucket,
                    reais: (acc.openingBalanceCents / 100).toFixed(2).replace('.', ','),
                  };
                }
              }
              return next;
            });
          }
        }
      } catch (err: any) {
        if (active) setError(err?.message || 'Erro ao carregar central de contas.');
      } finally {
        if (active) setLoading(false);
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, [tenantId, storeId, tab, includeArchived, reloadSeq]);

  React.useEffect(() => {
    if (!tenantId || !storeId || !drawerAccountId) return;
    let active = true;
    setStatementLoading(true);
    apiClient<FinanceAccountStatementResponse>(
      `/finance/accounts/${drawerAccountId}/statement?limit=25&offset=${statementOffset}`,
      { tenantId, storeId },
    )
      .then((res) => {
        if (active) setStatement(res);
      })
      .catch((err) => {
        if (active) setError(err?.message || 'Falha ao carregar extrato da conta.');
      })
      .finally(() => {
        if (active) setStatementLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tenantId, storeId, drawerAccountId, statementOffset, reloadSeq]);

  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault();
    const openingCents = parseReaisToCents(newOpeningReais) ?? 0;
    setSubmitting(true);
    setError('');
    try {
      await apiClient('/finance/accounts', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          name: newName.trim(),
          canonicalType: newType,
          accountMasked: newMasked.trim(),
          openingBalanceCents: openingCents,
          notes: newNotes.trim() || null,
        }),
      });
      setCreateOpen(false);
      setNewName('');
      setNewMasked('');
      setNewOpeningReais('0,00');
      setNewNotes('');
      setNotice('Conta financeira cadastrada com saldo inicial auditado.');
      setReloadSeq((s) => s + 1);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível criar a conta.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTransfer(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseReaisToCents(trAmount);
    if (!cents || cents <= 0) {
      setError('Informe um valor válido maior que zero.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await apiClient('/finance/ledger/transfers', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          fromAccountId: trFrom,
          toAccountId: trTo,
          amountCents: cents,
          effectiveDate: trDate,
          reason: trReason.trim(),
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setTransferOpen(false);
      setTrAmount('');
      setTrReason('');
      setNotice('Transferência registrada no ledger (movimento interno sem impacto de receita/despesa).');
      setReloadSeq((s) => s + 1);
    } catch (err: any) {
      setError(err?.message || 'Erro ao registrar transferência.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleManualMovement(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseReaisToCents(mvAmount);
    if (!cents || cents <= 0) {
      setError('Informe um valor válido maior que zero.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await apiClient('/finance/ledger/movements', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          accountId: mvAccountId,
          movementType: mvType,
          amountCents: cents,
          effectiveDate: mvDate,
          reason: mvReason.trim(),
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setMoveOpen(false);
      setMvAmount('');
      setMvReason('');
      setNotice('Movimentação registrada no ledger financeiro.');
      setReloadSeq((s) => s + 1);
    } catch (err: any) {
      setError(err?.message || 'Erro ao lançar movimentação.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReconcile(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseReaisToCents(rcBalance);
    if (cents === null) {
      setError('Informe o saldo do extrato em reais.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await apiClient(`/finance/accounts/${rcAccountId}/reconcile`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          statementBalanceCents: cents,
          statementDate: rcDate,
          notes: rcNotes.trim() || null,
          createAdjustmentIfDivergent: rcAdjust,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setReconOpen(false);
      setRcBalance('');
      setRcNotes('');
      setNotice('Conferência de extrato concluída.');
      setReloadSeq((s) => s + 1);
    } catch (err: any) {
      setError(err?.message || 'Erro ao conciliar conta.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateRule(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      await apiClient('/finance/routing/rules', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          name: rlName.trim(),
          salesChannel: rlChannel || null,
          paymentMethod: rlMethod,
          collectionResponsibility: rlResp || null,
          destinationAccountId: rlDestId,
          priority: 100,
          active: true,
        }),
      });
      setRuleOpen(false);
      setRlName('');
      setNotice('Regra de roteamento salva. Movimentações futuras usarão este destino sem alterar histórico.');
      setReloadSeq((s) => s + 1);
    } catch (err: any) {
      setError(err?.message || 'Erro ao salvar regra de roteamento.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReverseTx(txId: string) {
    const reason = window.prompt('Justificativa obrigatória para o estorno (mínimo 5 caracteres):');
    if (!reason || reason.trim().length < 5) return;
    setSubmitting(true);
    try {
      await apiClient(`/finance/ledger/transactions/${txId}/reverse`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({ reason: reason.trim(), idempotencyKey: crypto.randomUUID() }),
      });
      setNotice('Estorno contabilizado com contra-lançamento imutável vinculado.');
      setReloadSeq((s) => s + 1);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível estornar o lançamento.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleArchive(acc: FinancialAccountDto) {
    setSubmitting(true);
    try {
      await apiClient(`/finance/accounts/${acc.id}`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({
          active: !acc.active,
          archivedReason: acc.active ? 'Arquivada via Contas e Caixas' : null,
        }),
      });
      setNotice(acc.active ? 'Conta arquivada preservando histórico.' : 'Conta reativada.');
      setReloadSeq((s) => s + 1);
    } catch (err: any) {
      setError(err?.message || 'Falha ao atualizar status da conta.');
    } finally {
      setSubmitting(false);
    }
  }

  const activeAccounts = summary?.accounts.filter((a) => a.active) ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Contas, Caixas e Carteiras"
        description="Gestão gerencial de disponibilidades, recebíveis de marketplaces/gateways e ledger centralizado com partida dobrada."
        action={
          canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => setTransferOpen(true)} disabled={activeAccounts.length < 2}>
                <ArrowLeftRight className="mr-1.5 h-4 w-4" /> Transferência
              </Button>
              <Button variant="outline" size="sm" onClick={() => setMoveOpen(true)} disabled={activeAccounts.length === 0}>
                Movimentar / Ajustar
              </Button>
              <Button variant="outline" size="sm" onClick={() => setReconOpen(true)} disabled={activeAccounts.length === 0}>
                <Scale className="mr-1.5 h-4 w-4" /> Conciliar Saldo
              </Button>
              <Button size="sm" onClick={() => setCreateOpen(true)} data-testid="btn-new-financial-account">
                <Plus className="mr-1.5 h-4 w-4" /> Nova Conta
              </Button>
            </div>
          ) : null
        }
      />

      <FinanceNavTabs active="/finance/accounts" />

      {summary?.custodyNotice && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
          <span className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-primary" />
            {summary.custodyNotice}
          </span>
          <Badge variant={summary.ledgerPostingEnabled ? 'default' : 'outline'}>
            {summary.ledgerPostingEnabled ? 'Auto-posting Ledger Ativo' : 'Modo Sombra / Manual (Flag Desligada)'}
          </Badge>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* 4 Buckets separados — nunca mistura recebível futuro com saldo disponível */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Disponível Imediato (Caixa / Banco)</CardDescription>
            <CardTitle className="text-2xl" data-testid="acct-kpi-available">
              {formatCentsBRL(summary?.totals.availableCents ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Caixas físicos, contas correntes e carteiras liquidadas
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Previsto a Receber (Mkt / Gateway / Cartão)</CardDescription>
            <CardTitle className="text-2xl" data-testid="acct-kpi-projected">
              {formatCentsBRL(summary?.totals.projectedCents ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Recebíveis ainda não creditados em conta bancária
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Em Trânsito / Com Entregadores</CardDescription>
            <CardTitle className="text-2xl" data-testid="acct-kpi-transit">
              {formatCentsBRL(summary?.totals.inTransitCents ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Valores aguardando prestação de contas ou liquidação
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Bloqueado / Retido</CardDescription>
            <CardTitle className="text-2xl" data-testid="acct-kpi-blocked">
              {formatCentsBRL(summary?.totals.blockedCents ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Reservas ou valores sob contestação
          </CardContent>
        </Card>
      </div>

      {/* Sub-abas da Central de Contas */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex flex-wrap gap-2">
          {[
            { id: 'accounts', label: 'Contas e Carteiras' },
            { id: 'routing', label: 'Roteamento Automático' },
            { id: 'courier', label: 'Entregadores e Trânsito' },
            { id: 'backfill', label: 'Migração Segura & Preview' },
          ].map((t) => (
            <Button
              key={t.id}
              type="button"
              size="sm"
              variant={tab === t.id ? 'primary' : 'outline'}
              onClick={() => setTab(t.id as any)}
            >
              {t.label}
            </Button>
          ))}
        </div>
        {tab === 'accounts' && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => setIncludeArchived(e.target.checked)}
            />
            Exibir arquivadas
          </label>
        )}
      </div>

      {loading ? (
        <div className="py-10 text-center text-sm text-muted-foreground">Carregando dados...</div>
      ) : tab === 'accounts' ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {(summary?.accounts ?? []).map((acc) => (
            <Card key={acc.id} className={!acc.active ? 'opacity-65' : ''}>
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base flex items-center gap-2">
                      <Wallet className="h-4 w-4 text-primary" />
                      {acc.name}
                    </CardTitle>
                    <CardDescription className="font-mono text-xs mt-1">
                      {acc.accountMasked} {acc.bankCode ? `· Banco ${acc.bankCode}` : ''}
                    </CardDescription>
                  </div>
                  <Badge variant={ACCOUNT_BADGE_MAP[acc.canonicalType]}>
                    {ACCOUNT_TYPE_LABELS[acc.canonicalType]}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-2 gap-2 rounded-lg bg-muted/40 p-2.5 text-xs">
                  <div>
                    <div className="text-muted-foreground">Disponível</div>
                    <div className="font-semibold text-sm">{formatCentsBRL(acc.balances.availableCents)}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Previsto</div>
                    <div className="font-semibold text-sm">{formatCentsBRL(acc.balances.projectedCents)}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Em trânsito</div>
                    <div className="font-medium">{formatCentsBRL(acc.balances.inTransitCents)}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Saldo inicial</div>
                    <div className="font-medium">{formatCentsBRL(acc.openingBalanceCents)}</div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setStatementOffset(0);
                      setDrawerAccountId(acc.id);
                    }}
                  >
                    Extrato Individual
                  </Button>
                  {canManage && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => handleToggleArchive(acc)}
                    >
                      {acc.active ? 'Arquivar' : 'Reativar'}
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
          {(summary?.accounts.length ?? 0) === 0 && (
            <Card className="col-span-full">
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                Nenhuma conta cadastrada ainda. Crie sua primeira conta ou caixa para iniciar o controle de saldos.
              </CardContent>
            </Card>
          )}
        </div>
      ) : tab === 'routing' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Regras de Destino Automático</h3>
              <p className="text-xs text-muted-foreground">
                Cada movimentação captura a regra vigente no instante da transação; alterações não mudam o passado.
              </p>
            </div>
            {canManage && (
              <Button size="sm" onClick={() => setRuleOpen(true)}>
                <Plus className="mr-1.5 h-4 w-4" /> Nova Regra
              </Button>
            )}
          </div>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr>
                  <th className="p-2.5">Regra</th>
                  <th className="p-2.5">Canal</th>
                  <th className="p-2.5">Pagamento</th>
                  <th className="p-2.5">Responsável</th>
                  <th className="p-2.5">Conta de Destino</th>
                  <th className="p-2.5">Prioridade</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rules.map((r) => (
                  <tr key={r.id}>
                    <td className="p-2.5 font-medium">{r.name}</td>
                    <td className="p-2.5">{r.salesChannel ?? 'Qualquer'}</td>
                    <td className="p-2.5">{r.paymentMethod}</td>
                    <td className="p-2.5">{r.collectionResponsibility ?? 'Qualquer'}</td>
                    <td className="p-2.5">{r.destinationAccountName ?? r.destinationAccountId}</td>
                    <td className="p-2.5">{r.priority}</td>
                  </tr>
                ))}
                {rules.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-4 text-center text-muted-foreground">
                      Nenhuma regra configurada. Sem regra válida, o sistema gera pendência explícita sem inventar conta.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Pendências de Roteamento em Aberto ({routingIssues.length})</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {routingIssues.length === 0 ? (
                <p className="text-muted-foreground">Nenhuma pendência de roteamento aberta.</p>
              ) : (
                routingIssues.map((iss) => (
                  <div key={iss.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2">
                    <div>
                      <span className="font-medium">{iss.reasonMessage}</span>
                      <div className="text-muted-foreground">
                        Canal: {iss.salesChannel ?? '—'} · Valor: {formatCentsBRL(iss.amountCents)}
                      </div>
                    </div>
                    <Badge variant="outline">{iss.reasonCode}</Badge>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      ) : tab === 'courier' ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Truck className="h-4 w-4" /> Valores em Posse de Entregadores ({holdings.length})
              </CardTitle>
              <CardDescription>
                Recebimentos na entrega pendentes de prestação de contas para Caixa/Banco.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {holdings.length === 0 ? (
                <p className="text-muted-foreground">Nenhum valor pendente com entregadores no momento.</p>
              ) : (
                holdings.map((h) => (
                  <div key={h.id} className="flex items-center justify-between rounded border p-2.5">
                    <div>
                      <div className="font-medium">
                        {h.driverName} · Pedido #{h.orderNumber ?? h.orderId.slice(0, 6)}
                      </div>
                      <div className="text-muted-foreground">
                        {h.paymentMethod} · {h.paymentTiming}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-semibold">{formatCentsBRL(h.expectedCents)}</div>
                      <Badge variant="outline">{h.status}</Badge>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Repasses Pagos a Entregadores ({payouts.length})</CardTitle>
              <CardDescription>
                Custos operacionais de entrega própria liquidados por competência e caixa.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {payouts.length === 0 ? (
                <p className="text-muted-foreground">Nenhum pagamento de entregador registrado.</p>
              ) : (
                payouts.map((p) => (
                  <div key={p.id} className="flex items-center justify-between rounded border p-2.5">
                    <div>
                      <div className="font-medium">{p.driverName} ({p.deliveryRunCount} corridas)</div>
                      <div className="text-muted-foreground">{p.effectiveDate} · {p.sourceAccountName ?? 'Conta'}</div>
                    </div>
                    <div className="font-semibold">{formatCentsBRL(p.amountCents)}</div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Abertura Financeira (Data de Corte D0 &amp; Saldos Iniciais)</CardTitle>
              <CardDescription>
                Defina a data e o fuso de corte financeiro da loja, os saldos iniciais auditados por conta e a evidência de conferência. Fatos anteriores a D0 ficam bloqueados no ledger por já comporem os saldos iniciais.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              {backfill?.routingDiagnostics && (
                <div className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/30 p-3 text-xs sm:grid-cols-5">
                  <div>
                    <div className="text-muted-foreground">Contas líquidas</div>
                    <div className="font-semibold">{backfill.routingDiagnostics.liquidAccountsCount}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Regras ativas</div>
                    <div className="font-semibold">{backfill.routingDiagnostics.routingRulesCount}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Regras ambíguas</div>
                    <div className="font-semibold">{backfill.routingDiagnostics.ambiguousRulesCount}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Regras incompatíveis</div>
                    <div className="font-semibold">{backfill.routingDiagnostics.incompatibleRulesCount}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Pendências abertas</div>
                    <div className="font-semibold">{backfill.routingDiagnostics.openIssuesCount}</div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <Label className="text-xs">Data e hora de corte (D0)</Label>
                  <Input
                    type="datetime-local"
                    value={openingCutoffAt}
                    onChange={(e) => setOpeningCutoffAt(e.target.value)}
                    disabled={!canManage || Boolean(backfill?.cutoff?.openingConfirmedAt)}
                  />
                </div>
                <div>
                  <Label className="text-xs">Fuso horário</Label>
                  <Input
                    value={openingTimezone}
                    onChange={(e) => setOpeningTimezone(e.target.value)}
                    disabled={!canManage || Boolean(backfill?.cutoff?.openingConfirmedAt)}
                  />
                </div>
                <div>
                  <Label className="text-xs">Referência / Evidência (extrato, fechamento)</Label>
                  <Input
                    placeholder="Ex.: extrato-itau-2026-11-26"
                    value={openingEvidenceRef}
                    onChange={(e) => setOpeningEvidenceRef(e.target.value)}
                    disabled={!canManage}
                  />
                </div>
              </div>

              <div>
                <Label className="text-xs">Observações da abertura</Label>
                <Input
                  placeholder="Notas operacionais ou justificativa de saldo inicial"
                  value={openingNotes}
                  onChange={(e) => setOpeningNotes(e.target.value)}
                  disabled={!canManage}
                />
              </div>

              {(summary?.accounts ?? []).length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-muted-foreground">
                    Saldos iniciais por conta e bucket (R$)
                  </div>
                  <div className="space-y-2">
                    {(summary?.accounts ?? []).filter((a) => a.active).map((acc) => {
                      const entry = openingBalances[acc.id] ?? { bucket: 'available', reais: '0,00' };
                      return (
                        <div key={acc.id} className="grid grid-cols-1 gap-2 rounded-lg border p-2 sm:grid-cols-3 items-center">
                          <div className="text-xs">
                            <div className="font-medium">{acc.name}</div>
                            <div className="text-muted-foreground">{ACCOUNT_TYPE_LABELS[acc.canonicalType]}</div>
                          </div>
                          <select
                            className="h-9 rounded-md border bg-background px-2 text-xs"
                            value={entry.bucket}
                            disabled={!canManage}
                            onChange={(e) =>
                              setOpeningBalances((prev) => ({
                                ...prev,
                                [acc.id]: {
                                  ...entry,
                                  bucket: e.target.value as 'available' | 'projected' | 'in_transit' | 'blocked',
                                },
                              }))
                            }
                          >
                            <option value="available">Disponível (available)</option>
                            <option value="projected">Previsto / Recebível (projected)</option>
                            <option value="in_transit">Em trânsito (in_transit)</option>
                            <option value="blocked">Bloqueado (blocked)</option>
                          </select>
                          <Input
                            className="h-9 text-xs"
                            value={entry.reais}
                            disabled={!canManage}
                            placeholder="0,00"
                            onChange={(e) =>
                              setOpeningBalances((prev) => ({
                                ...prev,
                                [acc.id]: { ...entry, reais: e.target.value },
                              }))
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {canManage && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    {backfill?.cutoff?.openingConfirmedAt
                      ? `Abertura confirmada em ${new Date(backfill.cutoff.openingConfirmedAt).toLocaleString('pt-BR')}`
                      : 'Salvar abertura mantém o ledger em modo sombra (não ativa posting automático).'}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    disabled={openingSubmitting || !openingCutoffAt}
                    onClick={async () => {
                      if (!tenantId || !storeId) return;
                      setOpeningSubmitting(true);
                      setError('');
                      setNotice('');
                      try {
                        const balancesPayload = (summary?.accounts ?? [])
                          .filter((a) => a.active)
                          .map((acc) => {
                            const entry = openingBalances[acc.id] ?? { bucket: 'available', reais: '0,00' };
                            return {
                              accountId: acc.id,
                              balanceBucket: entry.bucket,
                              openingBalanceCents: parseReaisToCents(entry.reais) ?? 0,
                              evidenceRef: openingEvidenceRef.trim() || undefined,
                            };
                          });
                        await apiClient('/finance/ledger/opening', {
                          method: 'POST',
                          tenantId,
                          storeId,
                          body: JSON.stringify({
                            cutoffAt: openingCutoffAt.length === 16 ? `${openingCutoffAt}:00-03:00` : openingCutoffAt,
                            cutoffTimezone: openingTimezone.trim() || 'America/Sao_Paulo',
                            openingEvidenceRef: openingEvidenceRef.trim() || undefined,
                            openingNotes: openingNotes.trim() || undefined,
                            activatePosting: false,
                            balances: balancesPayload,
                          }),
                        });
                        setNotice('Abertura financeira (D0 e saldos iniciais) salva com sucesso em modo sombra.');
                        setReloadSeq((s) => s + 1);
                      } catch (err: any) {
                        setError(err?.message || 'Erro ao registrar abertura financeira.');
                      } finally {
                        setOpeningSubmitting(false);
                      }
                    }}
                  >
                    {openingSubmitting ? 'Salvando...' : 'Salvar Abertura D0 (Modo Sombra)'}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Preview Seguro de Migração &amp; Reconciliação (Modo Sombra)</CardTitle>
              <CardDescription>
                Simulação determinística pós-corte D0 antes da ativação do posting automático do ledger.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              {backfill && (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border p-3">
                      <div className="text-xs text-muted-foreground">Pedidos Pagos Pós-D0 Elegíveis</div>
                      <div className="text-lg font-semibold">{backfill.counts.eligiblePaidOrders}</div>
                      <div className="text-xs text-muted-foreground">
                        Total: {formatCentsBRL(backfill.totalsCents.ordersNetRecognizedCents)} · Pré-D0:{' '}
                        {backfill.counts.ordersBeforeCutoff ?? 0}
                      </div>
                    </div>
                    <div className="rounded-lg border p-3">
                      <div className="text-xs text-muted-foreground">Liquidações a Pagar / Parciais</div>
                      <div className="text-lg font-semibold">
                        {backfill.counts.eligiblePayables} · {backfill.counts.partiallyPostedOrders ?? 0} parciais
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Total: {formatCentsBRL(backfill.totalsCents.payablesOutflowCents)} · Estornos:{' '}
                        {backfill.counts.reversedOrders ?? 0}
                      </div>
                    </div>
                    <div className="rounded-lg border p-3">
                      <div className="text-xs text-muted-foreground">Repasses Confirmados</div>
                      <div className="text-lg font-semibold">{backfill.counts.eligibleConfirmedSettlements}</div>
                      <div className="text-xs text-muted-foreground">
                        Total: {formatCentsBRL(backfill.totalsCents.confirmedSettlementsCents)}
                      </div>
                    </div>
                  </div>

                  {backfill.coverage && (
                    <div className="rounded-lg border p-3 text-xs text-muted-foreground">
                      Cobertura das projeções: <strong>{backfill.coverage.knownOrdersCount}</strong> apurados (known) ·{' '}
                      <strong>{backfill.coverage.estimatedOrdersCount}</strong> estimados ·{' '}
                      <strong>{backfill.coverage.unavailableOrdersCount}</strong> indisponíveis (nunca zerados).
                    </div>
                  )}

                  {(backfill.byAccount?.length ?? 0) > 0 && (
                    <div className="overflow-x-auto rounded-lg border">
                      <table className="w-full text-xs">
                        <thead className="bg-muted/50 text-left text-muted-foreground">
                          <tr>
                            <th className="p-2">Conta</th>
                            <th className="p-2 text-right">Saldo Atual</th>
                            <th className="p-2 text-right">Delta Simulado</th>
                            <th className="p-2 text-right">Projetado Pós-Backfill</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {(backfill.byAccount ?? []).map((acc) => {
                            const currentCents = acc.availableCents + acc.projectedCents + acc.inTransitCents;
                            return (
                              <tr key={acc.accountId}>
                                <td className="p-2 font-medium">{acc.name}</td>
                                <td className="p-2 text-right">{formatCentsBRL(currentCents)}</td>
                                <td className="p-2 text-right">{formatCentsBRL(acc.simulatedDeltaCents ?? 0)}</td>
                                <td className="p-2 text-right font-semibold">
                                  {formatCentsBRL(acc.projectedAfterBackfillCents ?? currentCents)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <ul className="list-disc pl-5 text-xs text-muted-foreground space-y-1">
                    {backfill.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Drawer lateral de Extrato Individual da Conta */}
      {drawerAccountId && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs">
          <div className="flex h-full w-full max-w-2xl flex-col border-l border-border bg-card shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div>
                <h3 className="font-semibold text-base">
                  Extrato Individual · {statement?.account.name ?? 'Carregando...'}
                </h3>
                <p className="text-xs text-muted-foreground">
                  Lançamentos imutáveis no ledger (correções via estorno vinculado).
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setDrawerAccountId(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {statementLoading ? (
                <p className="text-sm text-muted-foreground">Carregando movimentações...</p>
              ) : !statement || statement.items.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  Nenhum lançamento registrado para esta conta até o momento.
                </p>
              ) : (
                statement.items.map((tx) => (
                  <div key={tx.id} className="rounded-lg border p-3 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge variant={tx.status === 'reversed' ? 'destructive' : 'outline'}>
                          {ENTRY_KIND_LABELS[tx.entryKind] ?? tx.entryKind}
                        </Badge>
                        <span className="text-muted-foreground">{tx.effectiveDate}</span>
                      </div>
                      <span className="font-semibold text-sm">{formatCentsBRL(tx.amountCents)}</span>
                    </div>
                    <div className="text-foreground">{tx.reason}</div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                      <span>Origem: {tx.originDomain}</span>
                      {canManage && tx.status === 'posted' && !tx.reversalOfTransactionId && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={submitting}
                          onClick={() => handleReverseTx(tx.id)}
                        >
                          Estornar
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modais de Ação Rápida (<ModalForm>) */}
      <ModalForm
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="Nova Conta, Caixa ou Carteira"
        description="Cadastre uma conta gerencial com saldo inicial auditado."
        onSubmit={handleCreateAccount}
        isLoading={submitting}
      >
        <div className="space-y-3">
          <div>
            <Label>Nome da conta</Label>
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} required placeholder="Ex.: Caixa Balcão 01 ou Banco Inter" />
          </div>
          <div>
            <Label>Tipo canônico</Label>
            <select
              className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
              value={newType}
              onChange={(e) => setNewType(e.target.value as FinancialAccountType)}
            >
              {FINANCIAL_ACCOUNT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ACCOUNT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label>Identificador mascarado</Label>
              <Input value={newMasked} onChange={(e) => setNewMasked(e.target.value)} required placeholder="Ex.: CAIXA-01 ou ****1234" />
            </div>
            <div>
              <Label>Saldo inicial auditado (R$)</Label>
              <Input value={newOpeningReais} onChange={(e) => setNewOpeningReais(e.target.value)} placeholder="0,00" />
            </div>
          </div>
          <div>
            <Label>Observações</Label>
            <Input value={newNotes} onChange={(e) => setNewNotes(e.target.value)} placeholder="Opcional" />
          </div>
        </div>
      </ModalForm>

      <ModalForm
        open={transferOpen}
        onOpenChange={setTransferOpen}
        title="Transferência entre Contas"
        description="Movimentação interna balanceada (não gera receita nem despesa no DRE)."
        onSubmit={handleTransfer}
        isLoading={submitting}
      >
        <div className="space-y-3">
          <div>
            <Label>Conta de origem</Label>
            <select className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm" value={trFrom} onChange={(e) => setTrFrom(e.target.value)}>
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name} ({ACCOUNT_TYPE_LABELS[a.canonicalType]})</option>
              ))}
            </select>
          </div>
          <div>
            <Label>Conta de destino</Label>
            <select className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm" value={trTo} onChange={(e) => setTrTo(e.target.value)}>
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name} ({ACCOUNT_TYPE_LABELS[a.canonicalType]})</option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Valor (R$)</Label>
              <Input value={trAmount} onChange={(e) => setTrAmount(e.target.value)} required placeholder="100,00" />
            </div>
            <div>
              <Label>Data efetiva</Label>
              <Input type="date" value={trDate} onChange={(e) => setTrDate(e.target.value)} required />
            </div>
          </div>
          <div>
            <Label>Motivo</Label>
            <Input value={trReason} onChange={(e) => setTrReason(e.target.value)} required placeholder="Ex.: Depósito de fechamento de caixa" />
          </div>
        </div>
      </ModalForm>

      <ModalForm
        open={moveOpen}
        onOpenChange={setMoveOpen}
        title="Movimentação ou Ajuste Justificado"
        description="Registra entrada, saída, aporte, retirada ou ajuste com partida dobrada no ledger."
        onSubmit={handleManualMovement}
        isLoading={submitting}
      >
        <div className="space-y-3">
          <div>
            <Label>Conta</Label>
            <select className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm" value={mvAccountId} onChange={(e) => setMvAccountId(e.target.value)}>
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </div>
          <div>
            <Label>Tipo de movimento</Label>
            <select className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm" value={mvType} onChange={(e) => setMvType(e.target.value as any)}>
              <option value="inflow">Entrada operacional</option>
              <option value="outflow">Saída operacional</option>
              <option value="capital_inflow">Aporte de capital</option>
              <option value="owner_withdrawal">Retirada dos sócios</option>
              <option value="adjustment">Ajuste justificado</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Valor (R$)</Label>
              <Input value={mvAmount} onChange={(e) => setMvAmount(e.target.value)} required placeholder="50,00" />
            </div>
            <div>
              <Label>Data efetiva</Label>
              <Input type="date" value={mvDate} onChange={(e) => setMvDate(e.target.value)} required />
            </div>
          </div>
          <div>
            <Label>Justificativa</Label>
            <Input value={mvReason} onChange={(e) => setMvReason(e.target.value)} required minLength={5} placeholder="Mínimo 5 caracteres" />
          </div>
        </div>
      </ModalForm>

      <ModalForm
        open={reconOpen}
        onOpenChange={setReconOpen}
        title="Conciliar Saldo da Conta"
        description="Compare o saldo calculado no ledger com o extrato real ou conferência física."
        onSubmit={handleReconcile}
        isLoading={submitting}
      >
        <div className="space-y-3">
          <div>
            <Label>Conta</Label>
            <select className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm" value={rcAccountId} onChange={(e) => setRcAccountId(e.target.value)}>
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Saldo no extrato/físico (R$)</Label>
              <Input value={rcBalance} onChange={(e) => setRcBalance(e.target.value)} required placeholder="150,00" />
            </div>
            <div>
              <Label>Data de conferência</Label>
              <Input type="date" value={rcDate} onChange={(e) => setRcDate(e.target.value)} required />
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={rcAdjust} onChange={(e) => setRcAdjust(e.target.checked)} />
            Gerar lançamento de ajuste caso haja diferença
          </label>
          <div>
            <Label>Observação</Label>
            <Input value={rcNotes} onChange={(e) => setRcNotes(e.target.value)} placeholder="Opcional" />
          </div>
        </div>
      </ModalForm>

      <ModalForm
        open={ruleOpen}
        onOpenChange={setRuleOpen}
        title="Nova Regra de Roteamento Automático"
        description="Define a conta de destino padrão por canal, método e responsável pela cobrança."
        onSubmit={handleCreateRule}
        isLoading={submitting}
      >
        <div className="space-y-3">
          <div>
            <Label>Nome da regra</Label>
            <Input value={rlName} onChange={(e) => setRlName(e.target.value)} required placeholder="Ex.: Pix MP -> Recebíveis MP" />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <Label>Canal</Label>
              <select className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-xs" value={rlChannel} onChange={(e) => setRlChannel(e.target.value)}>
                <option value="storefront">Cardápio Digital</option>
                <option value="pos">PDV</option>
                <option value="99food">99Food</option>
                <option value="ifood">iFood</option>
              </select>
            </div>
            <div>
              <Label>Pagamento</Label>
              <select className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-xs" value={rlMethod} onChange={(e) => setRlMethod(e.target.value)}>
                <option value="cash">Dinheiro</option>
                <option value="pix">Pix</option>
                <option value="card">Cartão</option>
                <option value="bank_transfer">Transferência</option>
              </select>
            </div>
            <div>
              <Label>Responsável</Label>
              <select className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-xs" value={rlResp} onChange={(e) => setRlResp(e.target.value)}>
                <option value="store">Loja</option>
                <option value="courier">Entregador</option>
                <option value="gateway">Gateway</option>
                <option value="marketplace">Marketplace</option>
              </select>
            </div>
          </div>
          <div>
            <Label>Conta de destino</Label>
            <select className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm" value={rlDestId} onChange={(e) => setRlDestId(e.target.value)}>
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

export default function FinanceAccountsPage() {
  return (
    <FinanceAccessGuard>
      <AccountsContent />
    </FinanceAccessGuard>
  );
}

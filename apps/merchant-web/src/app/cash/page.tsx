'use client';

import * as React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownRight,
  Banknote,
  CheckCircle2,
  Coins,
  History,
  Lock,
  MinusCircle,
  PlusCircle,
  Receipt,
  RefreshCw,
  Unlock,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type {
  CashCurrentResponse,
  CashSessionDetail,
  CashSessionSummary,
  CashSessionsListResponse,
} from '@saas/contracts';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PrintActionButton } from '@/components/printing/print-trigger-button';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

function formatDate(isoString: string | null | undefined): string {
  if (!isoString) return '—';
  try {
    const d = new Date(isoString);
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return '—';
  }
}

const MOVEMENT_TYPE_LABELS: Record<string, { label: string; positive: boolean }> = {
  opening: { label: 'Abertura de Caixa', positive: true },
  sale_cash: { label: 'Venda em Dinheiro', positive: true },
  refund_cash: { label: 'Estorno em Dinheiro', positive: false },
  supply: { label: 'Suprimento (Reforço)', positive: true },
  bleed: { label: 'Sangria (Retirada)', positive: false },
};

export default function CashPage() {
  const { tenantId, storeId, can, loading: shellLoading } = useMerchantAdmin();
  const canViewCash = can(Permissions.CASH_VIEW);
  const canManageCash = can(Permissions.CASH_MANAGE);

  const [currentSession, setCurrentSession] = React.useState<CashSessionDetail | null>(null);
  const [pastSessions, setPastSessions] = React.useState<CashSessionSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState('');
  const [actionNotice, setActionNotice] = React.useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Modais de Ação
  const [openModalOpen, setOpenModalOpen] = React.useState(false);
  const [openBalanceReais, setOpenBalanceReais] = React.useState('0,00');
  const [openNotes, setOpenNotes] = React.useState('');
  const [openBusy, setOpenBusy] = React.useState(false);

  const [movementModalType, setMovementModalType] = React.useState<'supply' | 'bleed' | null>(null);
  const [movementAmountReais, setMovementAmountReais] = React.useState('');
  const [movementReason, setMovementReason] = React.useState('');
  const [movementBusy, setMovementBusy] = React.useState(false);

  const [closeModalOpen, setCloseModalOpen] = React.useState(false);
  const [closeCountedReais, setCloseCountedReais] = React.useState('');
  const [closeReason, setCloseReason] = React.useState('');
  const [closeNotes, setCloseNotes] = React.useState('');
  const [closeBusy, setCloseBusy] = React.useState(false);

  // Idempotência por intenção
  const openIntentRef = React.useRef<{ key: string; signature: string } | null>(null);
  const movementIntentRef = React.useRef<{ key: string; signature: string } | null>(null);

  const getOrRenewKey = (
    ref: React.MutableRefObject<{ key: string; signature: string } | null>,
    signature: string
  ): string => {
    if (ref.current && ref.current.signature === signature) {
      return ref.current.key;
    }
    const key = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2) + Date.now().toString(36);
    ref.current = { key, signature };
    return key;
  };

  // Auxiliares de conversão de valor digitado (ex: "150,50" -> 15050 cents)
  function parseReaisToCents(val: string): number {
    const cleaned = val.replace(/[^\d.,]/g, '').replace(',', '.');
    const parsed = parseFloat(cleaned);
    return isNaN(parsed) ? 0 : Math.round(parsed * 100);
  }

  const loadData = React.useCallback(
    async (isBackground = false) => {
      if (!storeId || !tenantId) return;
      if (isBackground) setRefreshing(true);
      else setLoading(true);
      setError('');

      try {
        const [currentRes, pastRes] = await Promise.all([
          apiClient<CashCurrentResponse>('/cash/current'),
          apiClient<CashSessionsListResponse>('/cash/sessions?limit=10'),
        ]);

        setCurrentSession(currentRes.session);
        setPastSessions((pastRes.data || []).filter((s) => s.status === 'closed'));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Falha ao carregar dados do caixa.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [storeId, tenantId]
  );

  React.useEffect(() => {
    void loadData();
  }, [loadData]);

  // Abertura de Caixa
  const handleOpenCash = async () => {
    const cents = parseReaisToCents(openBalanceReais);
    if (cents < 0) {
      setActionNotice({ type: 'error', message: 'O saldo inicial não pode ser negativo.' });
      return;
    }
    const signature = `${cents}:${openNotes.trim()}`;
    const idempotencyKey = getOrRenewKey(openIntentRef, signature);

    setOpenBusy(true);
    setActionNotice(null);
    try {
      await apiClient('/cash/open', {
        method: 'POST',
        body: JSON.stringify({
          openingBalanceCents: cents,
          notes: openNotes.trim() || undefined,
          idempotencyKey,
        }),
      });
      setActionNotice({ type: 'success', message: 'Caixa aberto com sucesso!' });
      openIntentRef.current = null;
      setOpenModalOpen(false);
      setOpenBalanceReais('0,00');
      setOpenNotes('');
      await loadData(true);
    } catch (err) {
      setActionNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Falha ao abrir o caixa.',
      });
    } finally {
      setOpenBusy(false);
    }
  };

  // Suprimento ou Sangria
  const handleMovementSubmit = async () => {
    if (!movementModalType) return;
    const cents = parseReaisToCents(movementAmountReais);
    if (cents <= 0) {
      setActionNotice({ type: 'error', message: 'O valor deve ser maior que zero.' });
      return;
    }
    if (movementReason.trim().length < 3) {
      setActionNotice({
        type: 'error',
        message: 'O motivo da movimentação é obrigatório (mínimo de 3 caracteres).',
      });
      return;
    }

    if (movementModalType === 'bleed') {
      const currentPhysicalBalance = currentSession?.currentBalanceCents ?? 0;
      if (cents > currentPhysicalBalance) {
        setActionNotice({
          type: 'error',
          message: `Saldo físico insuficiente para sangria. Disponível em dinheiro: ${formatCurrencyCentsBRL(
            currentPhysicalBalance
          )}.`,
        });
        return;
      }
    }

    const signature = `${movementModalType}:${cents}:${movementReason.trim()}`;
    const idempotencyKey = getOrRenewKey(movementIntentRef, signature);

    setMovementBusy(true);
    setActionNotice(null);
    try {
      await apiClient('/cash/movements', {
        method: 'POST',
        body: JSON.stringify({
          type: movementModalType,
          amountCents: cents,
          reason: movementReason.trim(),
          idempotencyKey,
        }),
      });
      setActionNotice({
        type: 'success',
        message: `${movementModalType === 'supply' ? 'Suprimento' : 'Sangria'} registrado com sucesso!`,
      });
      movementIntentRef.current = null;
      setMovementModalType(null);
      setMovementAmountReais('');
      setMovementReason('');
      await loadData(true);
    } catch (err) {
      setActionNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Falha ao registrar movimentação.',
      });
    } finally {
      setMovementBusy(false);
    }
  };

  // Fechamento de Caixa
  const handleCloseCash = async () => {
    const countedCents = parseReaisToCents(closeCountedReais);
    const expectedCents = currentSession?.currentBalanceCents ?? 0;
    const diff = countedCents - expectedCents;

    if (diff !== 0 && closeReason.trim().length < 3) {
      setActionNotice({
        type: 'error',
        message: 'Há divergência entre o valor contado e o saldo esperado. A justificativa é obrigatória.',
      });
      return;
    }

    setCloseBusy(true);
    setActionNotice(null);
    try {
      await apiClient('/cash/close', {
        method: 'POST',
        body: JSON.stringify({
          closingBalanceCents: countedCents,
          differenceReason: diff !== 0 ? closeReason.trim() : undefined,
          notes: closeNotes.trim() || undefined,
        }),
      });
      setActionNotice({ type: 'success', message: 'Caixa fechado com sucesso!' });
      setCloseModalOpen(false);
      setCloseCountedReais('');
      setCloseReason('');
      setCloseNotes('');
      await loadData(true);
    } catch (err) {
      setActionNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Falha ao fechar o caixa.',
      });
    } finally {
      setCloseBusy(false);
    }
  };

  if (shellLoading) {
    return <LoadingState message="Carregando contexto..." />;
  }

  if (!canViewCash) {
    return (
      <ErrorState
        title="Acesso não autorizado"
        message="Você não tem permissão para visualizar o controle e operações de caixa."
      />
    );
  }

  const isCashOpen = !!currentSession && currentSession.status === 'open';
  const movements = currentSession?.movements ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Operação de Caixa"
        description="Abertura, fechamento, suprimentos, sangrias e conferência física dos recebimentos em dinheiro."
        action={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadData(true)}
              disabled={refreshing}
              className="gap-2"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
              Atualizar
            </Button>
            {!isCashOpen && canManageCash && (
              <Button
                variant="primary"
                size="sm"
                className="gap-2 bg-emerald-600 hover:bg-emerald-700 text-white"
                onClick={() => {
                  setOpenBalanceReais('0,00');
                  setOpenNotes('');
                  setOpenModalOpen(true);
                }}
              >
                <Unlock className="h-4 w-4" />
                Abrir Caixa
              </Button>
            )}
            {isCashOpen && canManageCash && (
              <Button
                variant="destructive"
                size="sm"
                className="gap-2"
                onClick={() => {
                  setCloseCountedReais('');
                  setCloseReason('');
                  setCloseNotes('');
                  setCloseModalOpen(true);
                }}
              >
                <Lock className="h-4 w-4" />
                Fechar Caixa
              </Button>
            )}
          </div>
        }
      />

      {actionNotice && (
        <div
          role="alert"
          className={`flex items-center justify-between rounded-lg p-4 text-sm font-medium ${
            actionNotice.type === 'success'
              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20'
              : 'bg-destructive/10 text-destructive border border-destructive/20'
          }`}
        >
          <div className="flex items-center gap-2">
            {actionNotice.type === 'success' ? (
              <CheckCircle2 className="h-5 w-5 shrink-0" />
            ) : (
              <AlertTriangle className="h-5 w-5 shrink-0" />
            )}
            <span>{actionNotice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="p-1 opacity-70 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="py-20">
          <LoadingState message="Carregando status do caixa..." />
        </div>
      ) : error ? (
        <ErrorState title="Erro ao carregar dados do caixa" message={error} />
      ) : !isCashOpen ? (
        /* Caixa Fechado Banner */
        <Card className="border-dashed border-2 border-border bg-card/50">
          <CardContent className="flex flex-col items-center justify-center py-12 text-center">
            <div className="grid h-14 w-14 place-items-center rounded-2xl bg-muted text-muted-foreground mb-4">
              <Lock className="h-7 w-7" />
            </div>
            <h3 className="text-xl font-bold text-foreground">O Caixa está Fechado</h3>
            <p className="max-w-md text-sm text-muted-foreground mt-2 mb-6">
              Nenhuma sessão de caixa está aberta nesta loja no momento. Abra o caixa informando o fundo de
              troco para registrar vendas em dinheiro e movimentações.
            </p>
            {canManageCash && (
              <Button
                variant="primary"
                size="lg"
                className="gap-2 bg-emerald-600 hover:bg-emerald-700 text-white"
                onClick={() => {
                  setOpenBalanceReais('0,00');
                  setOpenNotes('');
                  setOpenModalOpen(true);
                }}
              >
                <Unlock className="h-5 w-5" />
                Abrir Caixa Agora
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        /* Caixa Aberto: Detalhes, Métricas e Movimentações */
        <div className="space-y-6">
          {/* Sessão Ativa Banner */}
          <div className="flex flex-col gap-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-600 text-white">
                <Unlock className="h-5 w-5" />
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-bold text-foreground">Caixa Aberto</h3>
                  <Badge variant="success">Em Operação</Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Aberto por <strong className="text-foreground">{currentSession.openedByName || 'Operador'}</strong> em{' '}
                  {formatDate(currentSession.openedAt)}
                </p>
              </div>
            </div>

            {canManageCash && (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => {
                    setMovementModalType('supply');
                    setMovementAmountReais('');
                    setMovementReason('');
                  }}
                >
                  <PlusCircle className="h-4 w-4 text-emerald-600" />
                  Suprimento
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => {
                    setMovementModalType('bleed');
                    setMovementAmountReais('');
                    setMovementReason('');
                  }}
                >
                  <MinusCircle className="h-4 w-4 text-destructive" />
                  Sangria
                </Button>
              </div>
            )}
          </div>

          {/* Cards de Métricas Físicas e Eletrônicas */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="border-l-4 border-l-emerald-600">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  Saldo Físico em Dinheiro
                </CardTitle>
                <Banknote className="h-4 w-4 text-emerald-600" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold tracking-tight text-emerald-600 dark:text-emerald-400">
                  {formatCurrencyCentsBRL(currentSession.currentBalanceCents)}
                </div>
                <p className="text-[11px] text-muted-foreground mt-1">
                  Valor que deve estar na gaveta neste momento
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  Fundo de Troco (Inicial)
                </CardTitle>
                <Coins className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold tracking-tight text-foreground">
                  {formatCurrencyCentsBRL(currentSession.openingBalanceCents)}
                </div>
                <p className="text-[11px] text-muted-foreground mt-1">
                  Saldo informado na abertura
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  Movimentações Manuais
                </CardTitle>
                <ArrowDownRight className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Suprimentos:</span>
                    <span className="font-semibold text-emerald-600">
                      +{formatCurrencyCentsBRL(currentSession.suppliesCents)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Sangrias:</span>
                    <span className="font-semibold text-destructive">
                      -{formatCurrencyCentsBRL(currentSession.bleedsCents)}
                    </span>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  Vendas da Sessão
                </CardTitle>
                <Receipt className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Dinheiro:</span>
                    <span className="font-semibold text-foreground">
                      {formatCurrencyCentsBRL(currentSession.cashSalesCents)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Pix / Cartão:</span>
                    <span className="font-semibold text-muted-foreground">
                      {formatCurrencyCentsBRL(currentSession.pixSalesCents + currentSession.cardSalesCents)}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-border pt-1 font-semibold text-foreground">
                    <span>Total Vendas:</span>
                    <span>
                      {formatCurrencyCentsBRL(
                        currentSession.cashSalesCents + currentSession.pixSalesCents + currentSession.cardSalesCents
                      )}
                    </span>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Tabela de Movimentações da Sessão Ativa */}
          <Card>
            <CardHeader className="border-b border-border py-4">
              <CardTitle className="text-sm font-bold text-foreground">
                Movimentações da Sessão Atual ({movements.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {!movements.length ? (
                <div className="py-10">
                  <EmptyState
                    title="Nenhuma movimentação registrada"
                    description="As vendas em dinheiro, suprimentos e sangrias desta sessão serão listadas aqui."
                  />
                </div>
              ) : (
                <>
                  <div className="divide-y divide-border md:hidden">
                    {movements.map((mov) => {
                      const typeConfig = MOVEMENT_TYPE_LABELS[mov.type] ?? {
                        label: mov.type,
                        positive: true,
                      };
                      return (
                        <div key={mov.id} className="space-y-1.5 p-4 text-sm">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-foreground">{typeConfig.label}</span>
                            <span
                              className={
                                typeConfig.positive
                                  ? 'font-bold text-emerald-600 dark:text-emerald-400'
                                  : 'font-bold text-destructive'
                              }
                            >
                              {typeConfig.positive ? '+' : '-'}
                              {formatCurrencyCentsBRL(mov.amountCents)}
                            </span>
                          </div>
                          {mov.reason && (
                            <p className="text-xs text-muted-foreground">{mov.reason}</p>
                          )}
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span>{mov.performedByName || 'Sistema'}</span>
                            <span>{formatDate(mov.createdAt)}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full text-left text-sm">
                    <thead className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      <tr>
                        <th className="px-4 py-3">Tipo</th>
                        <th className="px-4 py-3">Valor</th>
                        <th className="px-4 py-3">Motivo / Descrição</th>
                        <th className="px-4 py-3">Operador</th>
                        <th className="px-4 py-3">Horário</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {movements.map((mov) => {
                        const typeConfig = MOVEMENT_TYPE_LABELS[mov.type] ?? {
                          label: mov.type,
                          positive: true,
                        };
                        return (
                          <tr key={mov.id} className="hover:bg-muted/30 transition-colors">
                            <td className="px-4 py-3">
                              <span className="font-medium text-foreground">{typeConfig.label}</span>
                            </td>
                            <td className="px-4 py-3 font-semibold whitespace-nowrap">
                              <span
                                className={
                                  typeConfig.positive
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-destructive'
                                }
                              >
                                {typeConfig.positive ? '+' : '-'}
                                {formatCurrencyCentsBRL(mov.amountCents)}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-muted-foreground">
                              {mov.reason || '—'}
                            </td>
                            <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                              {mov.performedByName || 'Sistema'}
                            </td>
                            <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                              {formatDate(mov.createdAt)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Histórico de Caixas Anteriores Fechados */}
      <div className="space-y-3 pt-6 border-t border-border">
        <div className="flex items-center gap-2">
          <History className="h-5 w-5 text-muted-foreground" />
          <h3 className="text-base font-bold text-foreground">Histórico de Caixas Anteriores</h3>
        </div>

        <Card>
          <CardContent className="p-0">
            {!pastSessions.length ? (
              <div className="py-10">
                <EmptyState
                  title="Nenhum histórico disponível"
                  description="Os fechamentos de caixa anteriores da loja aparecerão listados aqui."
                />
              </div>
            ) : (
              <>
                <div className="divide-y divide-border md:hidden">
                  {pastSessions.map((session) => {
                    const diff = session.differenceCents ?? 0;
                    return (
                      <div key={session.id} className="space-y-2.5 p-4 text-sm">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="text-xs">
                            <p className="font-semibold text-foreground">
                              {formatDate(session.openedAt)}
                            </p>
                            <p className="text-muted-foreground">
                              até {formatDate(session.closedAt)}
                            </p>
                          </div>
                          {diff === 0 ? (
                            <Badge variant="outline" className="text-emerald-600 border-emerald-500/30">
                              Conferido (R$ 0,00)
                            </Badge>
                          ) : diff < 0 ? (
                            <Badge variant="destructive">
                              Quebra: {formatCurrencyCentsBRL(diff)}
                            </Badge>
                          ) : (
                            <Badge variant="default" className="bg-blue-600 text-white">
                              Sobra: +{formatCurrencyCentsBRL(diff)}
                            </Badge>
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-2 rounded-lg border border-border/70 bg-muted/20 p-2.5 text-xs">
                          <div>
                            <p className="text-muted-foreground">Inicial</p>
                            <p className="font-semibold text-foreground">
                              {formatCurrencyCentsBRL(session.openingBalanceCents)}
                            </p>
                          </div>
                          <div>
                            <p className="text-muted-foreground">Esperado</p>
                            <p className="font-semibold text-foreground">
                              {formatCurrencyCentsBRL(session.expectedBalanceCents ?? 0)}
                            </p>
                          </div>
                          <div>
                            <p className="text-muted-foreground">Contado</p>
                            <p className="font-bold text-foreground">
                              {formatCurrencyCentsBRL(session.closingBalanceCents ?? 0)}
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span>
                            {session.openedByName || 'Operador'}
                            {session.closedByName ? ` · Fechou: ${session.closedByName}` : ''}
                          </span>
                          {can(Permissions.PRINTING_PRINT) && tenantId && storeId && (
                            <PrintActionButton
                              mode="cash"
                              targetId={session.id}
                              tenantId={tenantId}
                              storeId={storeId}
                              label="Imprimir fechamento"
                            />
                          )}
                        </div>
                        {(session.differenceReason || session.notes) && (
                          <p className="text-xs text-muted-foreground">
                            Obs: {session.differenceReason || session.notes}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-sm">
                  <thead className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground uppercase tracking-wider">
                    <tr>
                      <th className="px-4 py-3">Abertura / Fechamento</th>
                      <th className="px-4 py-3">Operadores</th>
                      <th className="px-4 py-3">Fundo Inicial</th>
                      <th className="px-4 py-3">Dinheiro Esperado</th>
                      <th className="px-4 py-3">Dinheiro Contado</th>
                      <th className="px-4 py-3">Diferença</th>
                      <th className="px-4 py-3">Justificativa</th>
                      <th className="px-4 py-3">Impressão</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {pastSessions.map((session) => {
                      const diff = session.differenceCents ?? 0;
                      return (
                        <tr key={session.id} className="hover:bg-muted/30 transition-colors">
                          <td className="px-4 py-3 text-xs">
                            <div className="font-medium text-foreground">{formatDate(session.openedAt)}</div>
                            <div className="text-muted-foreground">até {formatDate(session.closedAt)}</div>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            <div className="text-foreground">{session.openedByName || 'Operador'}</div>
                            {session.closedByName && (
                              <div className="text-muted-foreground">Fechou: {session.closedByName}</div>
                            )}
                          </td>
                          <td className="px-4 py-3 font-medium">
                            {formatCurrencyCentsBRL(session.openingBalanceCents)}
                          </td>
                          <td className="px-4 py-3 font-medium">
                            {formatCurrencyCentsBRL(session.expectedBalanceCents ?? 0)}
                          </td>
                          <td className="px-4 py-3 font-semibold text-foreground">
                            {formatCurrencyCentsBRL(session.closingBalanceCents ?? 0)}
                          </td>
                          <td className="px-4 py-3 font-semibold whitespace-nowrap">
                            {diff === 0 ? (
                              <Badge variant="outline" className="text-emerald-600 border-emerald-500/30">
                                Conferido (R$ 0,00)
                              </Badge>
                            ) : diff < 0 ? (
                              <Badge variant="destructive">
                                Quebra: {formatCurrencyCentsBRL(diff)}
                              </Badge>
                            ) : (
                              <Badge variant="default" className="bg-blue-600 text-white">
                                Sobra: +{formatCurrencyCentsBRL(diff)}
                              </Badge>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs text-muted-foreground max-w-xs truncate">
                            {session.differenceReason || session.notes || '—'}
                          </td>
                          <td className="px-4 py-3 text-xs">
                            {can(Permissions.PRINTING_PRINT) && tenantId && storeId && (
                              <PrintActionButton
                                mode="cash"
                                targetId={session.id}
                                tenantId={tenantId}
                                storeId={storeId}
                                label="Imprimir fechamento"
                                data-testid={`cash-print-closure-${session.id}`}
                              />
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Modal Abertura de Caixa */}
      {openModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="max-h-[92dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl sm:p-6">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2 text-emerald-600">
                <Unlock className="h-5 w-5" />
                <h3 className="text-lg font-bold text-foreground">Abrir Caixa</h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  openIntentRef.current = null;
                  setOpenModalOpen(false);
                }}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 text-sm">
              <div>
                <label className="text-xs font-medium text-foreground block mb-1">
                  Fundo de Troco Inicial (R$) *
                </label>
                <Input
                  type="text"
                  placeholder="Ex: 100,00"
                  value={openBalanceReais}
                  onChange={(e) => setOpenBalanceReais(e.target.value)}
                  className="text-base font-bold text-emerald-600"
                />
                <p className="text-[11px] text-muted-foreground mt-1">
                  Informe o valor físico em moedas e cédulas disponível para início do atendimento.
                </p>
              </div>

              <div>
                <label className="text-xs font-medium text-foreground block mb-1">
                  Observações de Abertura (opcional)
                </label>
                <textarea
                  rows={2}
                  placeholder="Ex: Troco em notas de 5 e 10..."
                  value={openNotes}
                  onChange={(e) => setOpenNotes(e.target.value)}
                  className="w-full rounded-md border border-border bg-background p-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  openIntentRef.current = null;
                  setOpenModalOpen(false);
                }}
                disabled={openBusy}
              >
                Cancelar
              </Button>
              <Button
                variant="primary"
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
                onClick={handleOpenCash}
                disabled={openBusy}
              >
                {openBusy ? 'Abrindo...' : 'Confirmar Abertura'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Suprimento / Sangria */}
      {movementModalType && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="max-h-[92dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl sm:p-6">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                {movementModalType === 'supply' ? (
                  <>
                    <PlusCircle className="h-5 w-5 text-emerald-600" />
                    <h3 className="text-lg font-bold text-foreground">Registrar Suprimento (Reforço)</h3>
                  </>
                ) : (
                  <>
                    <MinusCircle className="h-5 w-5 text-destructive" />
                    <h3 className="text-lg font-bold text-foreground">Registrar Sangria (Retirada)</h3>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  movementIntentRef.current = null;
                  setMovementModalType(null);
                }}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 text-sm">
              {movementModalType === 'bleed' && (
                <div className="rounded-lg bg-muted/40 p-3 text-xs flex justify-between">
                  <span className="text-muted-foreground">Saldo Físico Atual Disponível:</span>
                  <span className="font-bold text-foreground">
                    {formatCurrencyCentsBRL(currentSession?.currentBalanceCents ?? 0)}
                  </span>
                </div>
              )}

              <div>
                <label className="text-xs font-medium text-foreground block mb-1">
                  Valor da Movimentação (R$) *
                </label>
                <Input
                  type="text"
                  placeholder="Ex: 50,00"
                  value={movementAmountReais}
                  onChange={(e) => setMovementAmountReais(e.target.value)}
                  className="text-base font-bold"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-foreground block mb-1">
                  Motivo da Movimentação (obrigatório) *
                </label>
                <textarea
                  rows={2}
                  required
                  placeholder={
                    movementModalType === 'supply'
                      ? 'Ex: Reforço de troco para o turno da noite...'
                      : 'Ex: Recolhimento de valores para depósito / pagamento fornecedor...'
                  }
                  value={movementReason}
                  onChange={(e) => setMovementReason(e.target.value)}
                  className="w-full rounded-md border border-border bg-background p-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  movementIntentRef.current = null;
                  setMovementModalType(null);
                }}
                disabled={movementBusy}
              >
                Cancelar
              </Button>
              <Button
                variant={movementModalType === 'supply' ? 'primary' : 'destructive'}
                className={
                  movementModalType === 'supply'
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : undefined
                }
                onClick={handleMovementSubmit}
                disabled={movementBusy || movementReason.trim().length < 3}
              >
                {movementBusy ? 'Registrando...' : 'Confirmar Movimentação'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Fechamento de Caixa com Conferência */}
      {closeModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="max-h-[92dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl sm:p-6">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2 text-destructive">
                <Lock className="h-5 w-5" />
                <h3 className="text-lg font-bold text-foreground">Fechamento e Conferência de Caixa</h3>
              </div>
              <button
                type="button"
                onClick={() => setCloseModalOpen(false)}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 text-sm">
              <div className="rounded-lg bg-muted/40 p-3 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Saldo Físico Esperado (Servidor):</span>
                  <span className="text-sm font-bold text-foreground">
                    {formatCurrencyCentsBRL(currentSession?.currentBalanceCents ?? 0)}
                  </span>
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>(Fundo: {formatCurrencyCentsBRL(currentSession?.openingBalanceCents ?? 0)} + Dinheiro: {formatCurrencyCentsBRL(currentSession?.cashSalesCents ?? 0)} + Suprim: {formatCurrencyCentsBRL(currentSession?.suppliesCents ?? 0)} - Sangrias: {formatCurrencyCentsBRL(currentSession?.bleedsCents ?? 0)})</span>
                </div>
              </div>

              <div>
                <label className="text-xs font-medium text-foreground block mb-1">
                  Valor Contado na Gaveta (R$) *
                </label>
                <Input
                  type="text"
                  placeholder="Ex: 350,00"
                  value={closeCountedReais}
                  onChange={(e) => setCloseCountedReais(e.target.value)}
                  className="text-base font-bold text-foreground"
                />
              </div>

              {/* Cálculo dinâmico da diferença */}
              {closeCountedReais.trim() !== '' && (() => {
                const counted = parseReaisToCents(closeCountedReais);
                const expected = currentSession?.currentBalanceCents ?? 0;
                const diff = counted - expected;

                if (diff === 0) {
                  return (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>Conferência perfeita! Saldo contado bate 100% com o saldo esperado.</span>
                    </div>
                  );
                }

                return (
                  <div className="space-y-2">
                    <div
                      className={`rounded-lg border p-3 text-xs flex items-center gap-2 ${
                        diff < 0
                          ? 'border-destructive/30 bg-destructive/10 text-destructive'
                          : 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400'
                      }`}
                    >
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <div>
                        <strong>{diff < 0 ? 'Quebra de Caixa:' : 'Sobra de Caixa:'}</strong>{' '}
                        {diff < 0 ? formatCurrencyCentsBRL(diff) : `+${formatCurrencyCentsBRL(diff)}`}
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-medium text-foreground block mb-1">
                        Justificativa da Divergência (obrigatório) *
                      </label>
                      <textarea
                        rows={2}
                        required
                        placeholder="Informe detalhadamente a justificativa para a diferença no fechamento..."
                        value={closeReason}
                        onChange={(e) => setCloseReason(e.target.value)}
                        className="w-full rounded-md border border-border bg-background p-2 text-sm focus:outline-none focus:ring-2 focus:ring-destructive"
                      />
                    </div>
                  </div>
                );
              })()}

              <div>
                <label className="text-xs font-medium text-foreground block mb-1">
                  Notas de Fechamento (opcional)
                </label>
                <textarea
                  rows={2}
                  placeholder="Observações adicionais do turno..."
                  value={closeNotes}
                  onChange={(e) => setCloseNotes(e.target.value)}
                  className="w-full rounded-md border border-border bg-background p-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setCloseModalOpen(false)}
                disabled={closeBusy}
              >
                Cancelar
              </Button>
              <Button
                variant="destructive"
                onClick={handleCloseCash}
                disabled={
                  closeBusy ||
                  (parseReaisToCents(closeCountedReais) !== (currentSession?.currentBalanceCents ?? 0) &&
                    closeReason.trim().length < 3)
                }
              >
                {closeBusy ? 'Fechando...' : 'Confirmar Fechamento'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

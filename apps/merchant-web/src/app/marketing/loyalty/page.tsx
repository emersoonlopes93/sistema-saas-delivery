'use client';

import * as React from 'react';
import { Award, Coins, Plus, Search, Wallet } from 'lucide-react';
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
  Label,
  LoadingState,
  ModalForm,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { CustomerLoyaltyWallet } from '@saas/contracts';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

interface CashbackSettings {
  enabled: boolean;
  percentBps: number;
  maxCashbackPerOrderCents: number | null;
  minOrderCents: number;
  expirationDays: number | null;
  allowWithCoupon: boolean;
}

interface PointsSettings {
  enabled: boolean;
  pointsPerReal: number;
  minPointsToRedeem: number;
  expirationDays: number | null;
}

interface LoyaltyReward {
  id: string;
  name: string;
  description: string | null;
  pointsCost: number;
  discountCents: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

function parseReaisToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/\./g, '').replace(',', '.');
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

export default function MarketingLoyaltyPage() {
  const { tenantId, storeId, crmLoyaltyEnabled, can, loading: shellLoading, error: shellError } =
    useMerchantAdmin();

  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');

  // Cashback form state
  const [cbEnabled, setCbEnabled] = React.useState(false);
  const [cbPercent, setCbPercent] = React.useState('5');
  const [cbMaxReais, setCbMaxReais] = React.useState('');
  const [cbMinOrderReais, setCbMinOrderReais] = React.useState('0,00');
  const [cbExpirationDays, setCbExpirationDays] = React.useState('90');
  const [cbAllowWithCoupon, setCbAllowWithCoupon] = React.useState(false);
  const [savingCb, setSavingCb] = React.useState(false);

  // Points form state
  const [ptsEnabled, setPtsEnabled] = React.useState(false);
  const [ptsPerReal, setPtsPerReal] = React.useState('1');
  const [ptsMinRedeem, setPtsMinRedeem] = React.useState('100');
  const [ptsExpirationDays, setPtsExpirationDays] = React.useState('180');
  const [savingPts, setSavingPts] = React.useState(false);

  // Rewards catalog
  const [rewards, setRewards] = React.useState<LoyaltyReward[]>([]);
  const [rewardModalOpen, setRewardModalOpen] = React.useState(false);
  const [editingReward, setEditingReward] = React.useState<LoyaltyReward | null>(null);
  const [rewardName, setRewardName] = React.useState('');
  const [rewardDescription, setRewardDescription] = React.useState('');
  const [rewardPointsCost, setRewardPointsCost] = React.useState('100');
  const [rewardDiscountReais, setRewardDiscountReais] = React.useState('10,00');
  const [rewardActive, setRewardActive] = React.useState(true);
  const [savingReward, setSavingReward] = React.useState(false);

  // Customer wallet lookup
  const [customerSearch, setCustomerSearch] = React.useState('');
  const [customerResults, setCustomerResults] = React.useState<
    Array<{ customerId: string; name: string; phone: string; cashbackBalanceCents: number; pointsBalance: number }>
  >([]);
  const [searchingCustomer, setSearchingCustomer] = React.useState(false);
  const [selectedWallet, setSelectedWallet] = React.useState<CustomerLoyaltyWallet | null>(null);
  const [loadingWallet, setLoadingWallet] = React.useState(false);

  const canView = crmLoyaltyEnabled && can(Permissions.LOYALTY_VIEW);
  const canManage = crmLoyaltyEnabled && can(Permissions.LOYALTY_MANAGE);

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId || !canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [cb, pts, rwList] = await Promise.all([
        apiClient<CashbackSettings>('/marketing/loyalty/cashback/settings', { tenantId, storeId }),
        apiClient<PointsSettings>('/marketing/loyalty/points/settings', { tenantId, storeId }),
        apiClient<LoyaltyReward[]>('/marketing/loyalty/rewards', { tenantId, storeId }),
      ]);
      setCbEnabled(cb.enabled);
      setCbPercent(String(cb.percentBps / 100));
      setCbMaxReais(cb.maxCashbackPerOrderCents != null ? (cb.maxCashbackPerOrderCents / 100).toFixed(2).replace('.', ',') : '');
      setCbMinOrderReais((cb.minOrderCents / 100).toFixed(2).replace('.', ','));
      setCbExpirationDays(cb.expirationDays != null ? String(cb.expirationDays) : '');
      setCbAllowWithCoupon(cb.allowWithCoupon);

      setPtsEnabled(pts.enabled);
      setPtsPerReal(String(pts.pointsPerReal));
      setPtsMinRedeem(String(pts.minPointsToRedeem));
      setPtsExpirationDays(pts.expirationDays != null ? String(pts.expirationDays) : '');

      setRewards(rwList);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar configurações de fidelidade.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, canView]);

  React.useEffect(() => {
    if (!shellLoading) void load();
  }, [shellLoading, load]);

  async function handleSaveCashback(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !storeId) return;
    const pctNum = Number(cbPercent.replace(',', '.'));
    if (!Number.isFinite(pctNum) || pctNum < 0 || pctNum > 100) {
      setError('Percentual de cashback inválido (0 a 100%).');
      return;
    }
    const maxCents = cbMaxReais.trim() ? parseReaisToCents(cbMaxReais) : null;
    if (cbMaxReais.trim() && maxCents === null) {
      setError('Teto máximo de cashback inválido.');
      return;
    }
    const minCents = parseReaisToCents(cbMinOrderReais) ?? 0;
    const expDays = cbExpirationDays.trim() ? Number(cbExpirationDays) : null;

    setSavingCb(true);
    setError('');
    setFeedback('');
    try {
      await apiClient('/marketing/loyalty/cashback/settings', {
        method: 'PUT',
        tenantId,
        storeId,
        body: JSON.stringify({
          enabled: cbEnabled,
          percentBps: Math.round(pctNum * 100),
          maxCashbackPerOrderCents: maxCents,
          minOrderCents: minCents,
          expirationDays: expDays,
          allowWithCoupon: cbAllowWithCoupon,
        }),
      });
      setFeedback('Regras de cashback salvas com sucesso.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar cashback.');
    } finally {
      setSavingCb(false);
    }
  }

  async function handleSavePoints(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !storeId) return;
    const perReal = Number(ptsPerReal);
    const minRedeem = Number(ptsMinRedeem);
    if (!Number.isInteger(perReal) || perReal < 0 || !Number.isInteger(minRedeem) || minRedeem < 1) {
      setError('Informe valores inteiros válidos para pontos por real e mínimo de resgate.');
      return;
    }
    const expDays = ptsExpirationDays.trim() ? Number(ptsExpirationDays) : null;

    setSavingPts(true);
    setError('');
    setFeedback('');
    try {
      await apiClient('/marketing/loyalty/points/settings', {
        method: 'PUT',
        tenantId,
        storeId,
        body: JSON.stringify({
          enabled: ptsEnabled,
          pointsPerReal: perReal,
          minPointsToRedeem: minRedeem,
          expirationDays: expDays,
        }),
      });
      setFeedback('Regras de pontos salvas com sucesso.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar programa de pontos.');
    } finally {
      setSavingPts(false);
    }
  }

  function openNewReward() {
    setEditingReward(null);
    setRewardName('');
    setRewardDescription('');
    setRewardPointsCost('100');
    setRewardDiscountReais('10,00');
    setRewardActive(true);
    setRewardModalOpen(true);
  }

  function openEditReward(rw: LoyaltyReward) {
    setEditingReward(rw);
    setRewardName(rw.name);
    setRewardDescription(rw.description ?? '');
    setRewardPointsCost(String(rw.pointsCost));
    setRewardDiscountReais((rw.discountCents / 100).toFixed(2).replace('.', ','));
    setRewardActive(rw.active);
    setRewardModalOpen(true);
  }

  async function handleSaveReward(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !storeId) return;
    const cost = Number(rewardPointsCost);
    const discountCents = parseReaisToCents(rewardDiscountReais);
    if (!Number.isInteger(cost) || cost < 1 || discountCents === null || discountCents < 1) {
      setError('Informe custo em pontos (>= 1) e desconto em R$ (> 0) válidos.');
      return;
    }

    setSavingReward(true);
    setError('');
    setFeedback('');
    try {
      const payload = {
        name: rewardName.trim(),
        description: rewardDescription.trim() || null,
        pointsCost: cost,
        discountCents,
        active: rewardActive,
      };
      if (editingReward) {
        await apiClient(`/marketing/loyalty/rewards/${editingReward.id}`, {
          method: 'PATCH',
          tenantId,
          storeId,
          body: JSON.stringify(payload),
        });
        setFeedback('Recompensa atualizada.');
      } else {
        await apiClient('/marketing/loyalty/rewards', {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify(payload),
        });
        setFeedback('Recompensa criada.');
      }
      setRewardModalOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar recompensa.');
    } finally {
      setSavingReward(false);
    }
  }

  async function handleToggleReward(rw: LoyaltyReward) {
    if (!tenantId || !storeId || !canManage) return;
    setError('');
    try {
      await apiClient(`/marketing/loyalty/rewards/${rw.id}`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({ active: !rw.active }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar recompensa.');
    }
  }

  async function handleSearchCustomer(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !storeId) return;
    setSearchingCustomer(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        segment: 'all',
        limit: '10',
        offset: '0',
        ...(customerSearch.trim() ? { search: customerSearch.trim() } : {}),
      });
      const res = await apiClient<{
        items: Array<{
          customerId: string;
          name: string;
          phone: string;
          cashbackBalanceCents: number;
          pointsBalance: number;
        }>;
      }>(`/marketing/segments?${qs.toString()}`, { tenantId, storeId });
      setCustomerResults(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao buscar clientes.');
    } finally {
      setSearchingCustomer(false);
    }
  }

  async function handleSelectWallet(customerId: string) {
    if (!tenantId || !storeId) return;
    setLoadingWallet(true);
    setError('');
    try {
      const wallet = await apiClient<CustomerLoyaltyWallet>(
        `/marketing/customers/${customerId}/wallet`,
        { tenantId, storeId },
      );
      setSelectedWallet(wallet);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar carteira do cliente.');
    } finally {
      setLoadingWallet(false);
    }
  }

  if (shellLoading || loading) {
    return <LoadingState message="Carregando programa de fidelidade..." />;
  }

  if (shellError) {
    return <ErrorState title="Erro de sessão" message={shellError} />;
  }

  if (!canView) {
    return (
      <EmptyState
        title="Acesso indisponível"
        description="Seu plano ou permissão atual não libera a visualização do módulo de fidelidade."
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Cashback, Pontos e Recompensas"
        description="Configure acúmulo em pedidos pagos, catálogo de recompensas e consulte a carteira de clientes."
        action={
          canManage ? (
            <Button onClick={openNewReward}>
              <Plus className="mr-2 h-4 w-4" />
              Nova recompensa
            </Button>
          ) : null
        }
      />

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      ) : null}

      {feedback ? (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-900 dark:text-emerald-200"
        >
          {feedback}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Cashback Settings */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Coins className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              Regras de Cashback
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveCashback} className="space-y-4">
              <label className="flex items-center gap-2 text-sm font-medium text-foreground">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-input accent-primary"
                  checked={cbEnabled}
                  disabled={!canManage}
                  onChange={(e) => setCbEnabled(e.target.checked)}
                />
                Ativar acúmulo de cashback para esta loja
              </label>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="cb-percent">Percentual (%)</Label>
                  <Input
                    id="cb-percent"
                    value={cbPercent}
                    disabled={!canManage}
                    onChange={(e) => setCbPercent(e.target.value)}
                    placeholder="5"
                  />
                </div>
                <div>
                  <Label htmlFor="cb-max">Teto por pedido (R$, opcional)</Label>
                  <Input
                    id="cb-max"
                    value={cbMaxReais}
                    disabled={!canManage}
                    onChange={(e) => setCbMaxReais(e.target.value)}
                    placeholder="Ex.: 20,00"
                  />
                </div>
                <div>
                  <Label htmlFor="cb-min">Pedido mínimo (R$)</Label>
                  <Input
                    id="cb-min"
                    value={cbMinOrderReais}
                    disabled={!canManage}
                    onChange={(e) => setCbMinOrderReais(e.target.value)}
                    placeholder="0,00"
                  />
                </div>
                <div>
                  <Label htmlFor="cb-exp">Validade (dias, opcional)</Label>
                  <Input
                    id="cb-exp"
                    type="number"
                    min={1}
                    value={cbExpirationDays}
                    disabled={!canManage}
                    onChange={(e) => setCbExpirationDays(e.target.value)}
                    placeholder="90"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-input accent-primary"
                  checked={cbAllowWithCoupon}
                  disabled={!canManage}
                  onChange={(e) => setCbAllowWithCoupon(e.target.checked)}
                />
                Permitir gerar cashback em pedidos com cupom aplicado
              </label>

              {canManage ? (
                <Button type="submit" disabled={savingCb} className="w-full sm:w-auto">
                  {savingCb ? 'Salvando...' : 'Salvar regras de cashback'}
                </Button>
              ) : null}
            </form>
          </CardContent>
        </Card>

        {/* Points Settings */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Award className="h-4 w-4 text-primary" />
              Programa de Pontos
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSavePoints} className="space-y-4">
              <label className="flex items-center gap-2 text-sm font-medium text-foreground">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-input accent-primary"
                  checked={ptsEnabled}
                  disabled={!canManage}
                  onChange={(e) => setPtsEnabled(e.target.checked)}
                />
                Ativar programa de pontos para esta loja
              </label>

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <Label htmlFor="pts-per-real">Pontos por R$ 1</Label>
                  <Input
                    id="pts-per-real"
                    type="number"
                    min={0}
                    value={ptsPerReal}
                    disabled={!canManage}
                    onChange={(e) => setPtsPerReal(e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="pts-min">Mínimo p/ resgate</Label>
                  <Input
                    id="pts-min"
                    type="number"
                    min={1}
                    value={ptsMinRedeem}
                    disabled={!canManage}
                    onChange={(e) => setPtsMinRedeem(e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="pts-exp">Validade (dias)</Label>
                  <Input
                    id="pts-exp"
                    type="number"
                    min={1}
                    value={ptsExpirationDays}
                    disabled={!canManage}
                    onChange={(e) => setPtsExpirationDays(e.target.value)}
                    placeholder="180"
                  />
                </div>
              </div>

              <p className="text-xs text-muted-foreground">
                Pontos e cashback são creditados automaticamente somente após confirmação de pagamento e estornados em cancelamentos ou reembolsos. Resgates são realizados no PDV mediante identificação do cliente.
              </p>

              {canManage ? (
                <Button type="submit" disabled={savingPts} className="w-full sm:w-auto">
                  {savingPts ? 'Salvando...' : 'Salvar programa de pontos'}
                </Button>
              ) : null}
            </form>
          </CardContent>
        </Card>
      </div>

      {/* Rewards Catalog */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Catálogo de Recompensas (Troca por Pontos)</CardTitle>
        </CardHeader>
        <CardContent>
          {rewards.length === 0 ? (
            <EmptyState
              title="Nenhuma recompensa cadastrada"
              description="Cadastre recompensas para que clientes possam trocar pontos por descontos no PDV."
            />
          ) : (
            <div className="divide-y divide-border">
              {rewards.map((rw) => (
                <div key={rw.id} className="flex flex-wrap items-center justify-between gap-4 py-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-foreground">{rw.name}</span>
                      <Badge variant={rw.active ? 'success' : 'secondary'}>
                        {rw.active ? 'Ativa' : 'Inativa'}
                      </Badge>
                    </div>
                    {rw.description ? (
                      <p className="text-xs text-muted-foreground">{rw.description}</p>
                    ) : null}
                    <p className="mt-1 text-xs text-muted-foreground">
                      Custo: <strong className="text-foreground">{rw.pointsCost} pts</strong> · Desconto:{' '}
                      <strong className="text-foreground">{formatCurrencyCentsBRL(rw.discountCents)}</strong>
                    </p>
                  </div>
                  {canManage ? (
                    <div className="flex items-center gap-2">
                      <Button variant="outline" size="sm" onClick={() => openEditReward(rw)}>
                        Editar
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => void handleToggleReward(rw)}>
                        {rw.active ? 'Desativar' : 'Ativar'}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Customer Wallet Lookup */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Wallet className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            Consulta de Carteira do Cliente
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handleSearchCustomer} className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Input
              value={customerSearch}
              onChange={(e) => setCustomerSearch(e.target.value)}
              placeholder="Buscar por nome ou telefone..."
              className="w-full sm:max-w-sm"
            />
            <Button type="submit" variant="outline" disabled={searchingCustomer} className="w-full sm:w-auto">
              <Search className="mr-2 h-4 w-4" />
              {searchingCustomer ? 'Buscando...' : 'Buscar'}
            </Button>
          </form>

          {customerResults.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {customerResults.map((c) => (
                <button
                  key={c.customerId}
                  type="button"
                  onClick={() => void handleSelectWallet(c.customerId)}
                  className="w-full rounded-lg border border-border bg-muted/40 px-3 py-2 text-left text-xs transition hover:border-primary/50 hover:bg-muted sm:w-auto"
                >
                  <div className="font-semibold text-foreground">{c.name}</div>
                  <div className="text-muted-foreground">{c.phone}</div>
                  <div className="mt-1 font-medium text-emerald-700 dark:text-emerald-400">
                    {formatCurrencyCentsBRL(c.cashbackBalanceCents)} · {c.pointsBalance} pts
                  </div>
                </button>
              ))}
            </div>
          ) : null}

          {loadingWallet ? <LoadingState message="Carregando carteira..." /> : null}

          {selectedWallet && !loadingWallet ? (
            <div className="space-y-4 rounded-lg border border-border bg-muted/30 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="font-semibold text-foreground">{selectedWallet.customerName}</h4>
                  <p className="text-xs text-muted-foreground">{selectedWallet.customerPhone}</p>
                </div>
                <div className="flex flex-wrap gap-4 text-sm">
                  <div>
                    <span className="text-muted-foreground">Cashback disponível: </span>
                    <strong className="text-emerald-700 dark:text-emerald-400">
                      {formatCurrencyCentsBRL(selectedWallet.cashbackBalanceCents)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Pontos: </span>
                    <strong className="text-primary">{selectedWallet.pointsBalance} pts</strong>
                  </div>
                </div>
              </div>

              <div className="grid gap-4 text-xs md:grid-cols-3">
                <div>
                  <h5 className="mb-2 font-semibold text-foreground">Extrato de Cashback</h5>
                  {selectedWallet.cashbackHistory.length === 0 ? (
                    <p className="text-muted-foreground">Sem movimentações.</p>
                  ) : (
                    <ul className="space-y-1 text-foreground">
                      {selectedWallet.cashbackHistory.slice(0, 8).map((tx) => (
                        <li key={tx.id} className="flex justify-between gap-2">
                          <span className="text-muted-foreground">{tx.type}</span>
                          <span>{formatCurrencyCentsBRL(tx.amountCents)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <h5 className="mb-2 font-semibold text-foreground">Extrato de Pontos</h5>
                  {selectedWallet.pointsHistory.length === 0 ? (
                    <p className="text-muted-foreground">Sem movimentações.</p>
                  ) : (
                    <ul className="space-y-1 text-foreground">
                      {selectedWallet.pointsHistory.slice(0, 8).map((tx) => (
                        <li key={tx.id} className="flex justify-between gap-2">
                          <span className="text-muted-foreground">{tx.type}</span>
                          <span>{tx.points} pts</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <h5 className="mb-2 font-semibold text-foreground">Cupons Utilizados</h5>
                  {selectedWallet.couponsUsed.length === 0 ? (
                    <p className="text-muted-foreground">Nenhum cupom utilizado.</p>
                  ) : (
                    <ul className="space-y-1 text-foreground">
                      {selectedWallet.couponsUsed.slice(0, 8).map((u) => (
                        <li key={u.id} className="flex justify-between gap-2">
                          <span className="text-muted-foreground">{u.code}</span>
                          <span>-{formatCurrencyCentsBRL(u.discountCents)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Reward Modal */}
      <ModalForm
        open={rewardModalOpen}
        onOpenChange={setRewardModalOpen}
        title={editingReward ? 'Editar recompensa' : 'Nova recompensa'}
        submitLabel="Salvar"
        isLoading={savingReward}
        maxWidth="md"
        onSubmit={handleSaveReward}
      >
        <div className="space-y-4">
          <div>
            <Label htmlFor="rw-name">Nome da recompensa</Label>
            <Input
              id="rw-name"
              required
              value={rewardName}
              onChange={(e) => setRewardName(e.target.value)}
              placeholder="Ex.: Vale R$ 15,00"
            />
          </div>
          <div>
            <Label htmlFor="rw-desc">Descrição (opcional)</Label>
            <Input
              id="rw-desc"
              value={rewardDescription}
              onChange={(e) => setRewardDescription(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="rw-pts">Custo em pontos</Label>
              <Input
                id="rw-pts"
                type="number"
                min={1}
                required
                value={rewardPointsCost}
                onChange={(e) => setRewardPointsCost(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="rw-disc">Desconto (R$)</Label>
              <Input
                id="rw-disc"
                required
                value={rewardDiscountReais}
                onChange={(e) => setRewardDiscountReais(e.target.value)}
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-input accent-primary"
              checked={rewardActive}
              onChange={(e) => setRewardActive(e.target.checked)}
            />
            Recompensa ativa no catálogo
          </label>
        </div>
      </ModalForm>
    </div>
  );
}

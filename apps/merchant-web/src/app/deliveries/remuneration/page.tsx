'use client';

import * as React from 'react';
import { AlertTriangle, CheckCircle2, Clock, Coins, Play, RefreshCw, Square, X } from 'lucide-react';
import {
  DRIVER_PAY_MODE_LABELS,
  type DriverEarningItemDto,
  type ManagedDriversListResponse,
  type StoreRemunerationOverviewResponse,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState, ErrorState, LoadingState } from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import { LogisticsNav } from '../logistics-nav';
import { EMPTY_PAY_RULE_STATE, PayRuleFields, parseCurrencyToCents, validatePayRuleForm, type PayRuleFormState } from '../pay-rule-fields';

const formatMoney = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((Number(cents) || 0) / 100);

export default function DeliveryRemunerationPage() {
  const { tenantId, storeId, loading: ctxLoading, error: ctxError, can } = useMerchantAdmin();
  const canManagePay = can(Permissions.DELIVERIES_PAY_MANAGE);

  const [overview, setOverview] = React.useState<StoreRemunerationOverviewResponse | null>(null);
  const [driversList, setDriversList] = React.useState<ManagedDriversListResponse | null>(null);
  const [ruleEnabled, setRuleEnabled] = React.useState(false);
  const [ruleForm, setRuleForm] = React.useState<PayRuleFormState>(EMPTY_PAY_RULE_STATE);
  const [loading, setLoading] = React.useState(true);
  const [savingRule, setSavingRule] = React.useState(false);
  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [shiftDriverId, setShiftDriverId] = React.useState('');

  const [resolveTarget, setResolveTarget] = React.useState<DriverEarningItemDto | null>(null);
  const [resolveAmountReais, setResolveAmountReais] = React.useState('');
  const [resolveDistanceKm, setResolveDistanceKm] = React.useState('');
  const [resolveNote, setResolveNote] = React.useState('');
  const [resolveError, setResolveError] = React.useState('');

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId || !canManagePay) return;
    setLoading(true);
    setError('');
    try {
      const [remRes, drvRes] = await Promise.all([
        apiClient<StoreRemunerationOverviewResponse>('/deliveries/remuneration'),
        can(Permissions.DELIVERIES_DRIVERS_MANAGE)
          ? apiClient<ManagedDriversListResponse>('/deliveries/drivers/managed?status=active')
          : Promise.resolve(null),
      ]);
      setOverview(remRes);
      setDriversList(drvRes);
      setRuleEnabled(remRes.storeDefaultRule.enabled);
      setRuleForm({
        payMode: remRes.storeDefaultRule.payMode,
        dailyRateCents: remRes.storeDefaultRule.dailyRateCents,
        fixedAmountCents: remRes.storeDefaultRule.fixedAmountCents,
        percentageBps: remRes.storeDefaultRule.percentageBps,
        rateTable: remRes.storeDefaultRule.rateTable.length
          ? remRes.storeDefaultRule.rateTable
          : [{ upToKm: null, amountCents: 0 }],
      });
    } catch (e: any) {
      setError(e?.message || 'Não foi possível carregar remuneração e turnos.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, canManagePay, can]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (ruleEnabled) {
      const msg = validatePayRuleForm(ruleForm);
      if (msg) {
        setError(msg);
        return;
      }
    }
    setSavingRule(true);
    try {
      await apiClient('/deliveries/remuneration/settings', {
        method: 'PUT',
        body: JSON.stringify({ enabled: ruleEnabled, ...ruleForm }),
      });
      setNotice('Regra padrão da unidade atualizada. Novas entregas passarão a usar esta regra.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível salvar a regra padrão.');
    } finally {
      setSavingRule(false);
    }
  };

  const handleOpenShift = async () => {
    if (!shiftDriverId) return;
    setBusyKey('open-shift');
    setError('');
    try {
      await apiClient('/deliveries/remuneration/shifts/open', {
        method: 'POST',
        body: JSON.stringify({ driverId: shiftDriverId }),
      });
      setNotice('Turno remunerado aberto para o entregador.');
      setShiftDriverId('');
      await load();
    } catch (e: any) {
      setError(e?.message || 'Não foi possível abrir o turno.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCloseShift = async (shiftId: string) => {
    setBusyKey(`close:${shiftId}`);
    setError('');
    try {
      await apiClient(`/deliveries/remuneration/shifts/${shiftId}/close`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setNotice('Turno encerrado e diária consolidada.');
      await load();
    } catch (e: any) {
      setError(e?.message || 'Não foi possível encerrar o turno.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolveTarget) return;
    setResolveError('');
    setBusyKey('resolve');
    try {
      const payload: Record<string, unknown> = { note: resolveNote.trim() };
      if (resolveAmountReais.trim()) payload.amountCents = parseCurrencyToCents(resolveAmountReais);
      if (resolveDistanceKm.trim()) {
        const km = Number(resolveDistanceKm.replace(',', '.'));
        if (!Number.isFinite(km) || km < 0) {
          setResolveError('Informe uma distância em km válida.');
          setBusyKey(null);
          return;
        }
        payload.roadDistanceMeters = Math.round(km * 1000);
      }
      await apiClient(`/deliveries/remuneration/earnings/${resolveTarget.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setNotice('Pendência de ganho resolvida e auditada.');
      setResolveTarget(null);
      setResolveAmountReais('');
      setResolveDistanceKm('');
      setResolveNote('');
      await load();
    } catch (err: any) {
      setResolveError(err?.message || 'Não foi possível resolver a pendência.');
    } finally {
      setBusyKey(null);
    }
  };

  if (ctxLoading) return <LoadingState message="Carregando contexto..." />;
  if (ctxError) return <ErrorState message={ctxError} />;
  if (!canManagePay) {
    return (
      <EmptyState
        title="Acesso restrito"
        description="Seu perfil atual não possui permissão para gerenciar remuneração e turnos."
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Remuneração e Turnos"
        description="Configure diária por turno, modalidade variável por entrega, controle de turnos e apuração operacional."
        action={
          <Button type="button" variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>
        }
      />

      <LogisticsNav />

      {notice && (
        <div role="status" className="flex items-start justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-300">
          <span className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4" />{notice}</span>
          <button type="button" onClick={() => setNotice('')}><X className="h-4 w-4" /></button>
        </div>
      )}
      {error && <ErrorState message={error} />}

      {overview && (
        <>
          <div className="rounded-xl border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            <Coins className="mr-1.5 inline h-4 w-4 text-primary" />
            {overview.disclaimer}
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <Card><CardHeader className="pb-2"><CardDescription>Entregas apuradas (30d)</CardDescription><CardTitle>{formatMoney(overview.totals.confirmedDeliveriesCents)}</CardTitle></CardHeader></Card>
            <Card><CardHeader className="pb-2"><CardDescription>Diárias consolidadas</CardDescription><CardTitle>{formatMoney(overview.totals.dailyConsolidatedCents)}</CardTitle></CardHeader></Card>
            <Card><CardHeader className="pb-2"><CardDescription>Total apurado (estimado/bruto)</CardDescription><CardTitle>{formatMoney(overview.totals.totalAccruedCents)}</CardTitle></CardHeader></Card>
            <Card><CardHeader className="pb-2"><CardDescription>Pendências de cálculo</CardDescription><CardTitle>{overview.totals.pendingCount}</CardTitle></CardHeader></Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Regra padrão da unidade</CardTitle>
              <CardDescription>
                Entregadores sem regra individual herdam esta configuração. Alterações valem apenas para entregas futuras.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void handleSaveRule(e)} className="space-y-4">
                <label className="flex items-center gap-2 text-sm font-semibold">
                  <input
                    type="checkbox"
                    checked={ruleEnabled}
                    onChange={(e) => setRuleEnabled(e.target.checked)}
                  />
                  Ativar controle de remuneração nesta unidade
                </label>
                {ruleEnabled && <PayRuleFields value={ruleForm} onChange={setRuleForm} idPrefix="store-pay" />}
                <Button type="submit" disabled={savingRule}>
                  {savingRule ? 'Salvando...' : 'Salvar regra padrão'}
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Turnos remunerados (diária)</CardTitle>
              <CardDescription>
                Abrir e encerrar turno controla a diária. Ficar online/offline no app não abre nova diária.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {driversList && (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={shiftDriverId}
                    onChange={(e) => setShiftDriverId(e.target.value)}
                    className="min-w-[220px] rounded-lg border border-border bg-background px-3 py-2 text-sm"
                  >
                    <option value="">Selecione um entregador...</option>
                    {driversList.drivers
                      .filter((d) => !d.openShift && d.operationalActive)
                      .map((d) => (
                        <option key={d.userId} value={d.userId}>{d.fullName}</option>
                      ))}
                  </select>
                  <Button type="button" onClick={() => void handleOpenShift()} disabled={!shiftDriverId || busyKey === 'open-shift'}>
                    <Play className="mr-1.5 h-4 w-4" />
                    Abrir turno
                  </Button>
                </div>
              )}

              {overview.openShifts.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhum turno remunerado em aberto agora.</p>
              ) : (
                <div className="space-y-2">
                  {overview.openShifts.map((s) => (
                    <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                      <div>
                        <p className="font-semibold">{s.driverName || 'Entregador'} · {s.competenceDate}</p>
                        <p className="text-xs text-muted-foreground">
                          <Clock className="mr-1 inline h-3.5 w-3.5" />
                          Aberto em {new Date(s.openedAt).toLocaleString('pt-BR')} · Diária configurada: {formatMoney(s.dailyRateCents)}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busyKey === `close:${s.id}`}
                        onClick={() => void handleCloseShift(s.id)}
                      >
                        <Square className="mr-1.5 h-3.5 w-3.5" />
                        Encerrar e consolidar diária
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Ganhos apurados por entrega (30 dias)</CardTitle>
              <CardDescription>Somente entregas próprias efetivamente concluídas.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {overview.earnings.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhum ganho registrado nos últimos 30 dias.</p>
              ) : (
                overview.earnings.map((e) => (
                  <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">Pedido #{e.orderNumber ?? '—'} · {e.driverName}</span>
                        <Badge variant={e.status === 'pending_resolution' ? 'destructive' : 'success'}>
                          {e.status === 'pending_resolution'
                            ? 'Pendência de cálculo'
                            : e.status === 'adjusted'
                              ? 'Resolvido manualmente'
                              : 'Apurado'}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {DRIVER_PAY_MODE_LABELS[e.payMode]} · {new Date(e.completedAt).toLocaleString('pt-BR')}
                        {e.roadDistanceMeters !== null ? ` · ${(e.roadDistanceMeters / 1000).toFixed(2)} km` : ''}
                        {e.pendingReason === 'missing_road_distance' ? ' · Sem distância viária calculada' : ''}
                        {e.pendingReason === 'missing_normal_fee' ? ' · Sem taxa normal identificável' : ''}
                      </p>
                      {e.resolutionNote && <p className="text-xs text-muted-foreground">Obs.: {e.resolutionNote}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold">{e.status === 'pending_resolution' ? 'Pendente' : formatMoney(e.amountCents)}</span>
                      {e.status === 'pending_resolution' && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setResolveTarget(e);
                            setResolveAmountReais('');
                            setResolveDistanceKm('');
                            setResolveNote('');
                            setResolveError('');
                          }}
                        >
                          <AlertTriangle className="mr-1.5 h-3.5 w-3.5" />
                          Resolver
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </>
      )}

      {resolveTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-xl space-y-4">
            <h2 className="text-base font-bold">Resolver pendência — Pedido #{resolveTarget.orderNumber ?? '—'}</h2>
            <p className="text-xs text-muted-foreground">
              Informe a distância viária (km) para aplicar a faixa configurada ou informe o valor apurado diretamente com justificativa.
            </p>
            <form onSubmit={(e) => void handleResolveSubmit(e)} className="space-y-3">
              {resolveError && <ErrorState message={resolveError} />}
              {resolveTarget.payMode === 'distance_table' && (
                <div>
                  <label className="mb-1 block text-xs font-medium">Distância viária loja → cliente (km)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    value={resolveDistanceKm}
                    onChange={(e) => setResolveDistanceKm(e.target.value)}
                    placeholder="Ex.: 4.2"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                  />
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-medium">Ou valor apurado manual (R$)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={resolveAmountReais}
                  onChange={(e) => setResolveAmountReais(e.target.value)}
                  placeholder="Opcional se informar km"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">Justificativa obrigatória</label>
                <textarea
                  required
                  minLength={3}
                  rows={2}
                  value={resolveNote}
                  onChange={(e) => setResolveNote(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setResolveTarget(null)}>Cancelar</Button>
                <Button type="submit" disabled={busyKey === 'resolve'}>Salvar resolução</Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

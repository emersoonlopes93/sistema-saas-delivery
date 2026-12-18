'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Bike,
  CheckCircle2,
  Clock,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import {
  DRIVER_PAY_MODE_LABELS,
  DRIVER_PRESENCE_LABELS,
  DRIVER_VEHICLE_LABELS,
  DRIVER_VEHICLE_TYPES,
  type DriverVehicleType,
  type ManagedDriverItem,
  type ManagedDriversListResponse,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorState, LoadingState } from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import { resolveDriverAppUrl } from '@/lib/route-guard';
import { LogisticsNav } from '../logistics-nav';
import { EMPTY_PAY_RULE_STATE, PayRuleFields, validatePayRuleForm, type PayRuleFormState } from '../pay-rule-fields';

const formatMoney = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((Number(cents) || 0) / 100);

export default function ManagedDriversPage() {
  const { tenantId, storeId, loading: ctxLoading, error: ctxError, can } = useMerchantAdmin();
  const canManageDrivers = can(Permissions.DELIVERIES_DRIVERS_MANAGE);
  const canManageTenantMembers = can(Permissions.TENANT_MEMBERS_MANAGE);

  const [data, setData] = React.useState<ManagedDriversListResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [storeFilter, setStoreFilter] = React.useState<'current' | 'all'>('current');
  const [statusFilter, setStatusFilter] = React.useState<'all' | 'active' | 'inactive'>('all');
  const [search, setSearch] = React.useState('');

  const [modalOpen, setModalOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<ManagedDriverItem | null>(null);
  const [fullName, setFullName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [vehicleType, setVehicleType] = React.useState<DriverVehicleType>('motorcycle');
  const [selectedStoreIds, setSelectedStoreIds] = React.useState<string[]>([]);
  const [notes, setNotes] = React.useState('');
  const [overrideEnabled, setOverrideEnabled] = React.useState(false);
  const [payForm, setPayForm] = React.useState<PayRuleFormState>(EMPTY_PAY_RULE_STATE);
  const [formError, setFormError] = React.useState('');
  const [saving, setSaving] = React.useState(false);

  const [deactivateTarget, setDeactivateTarget] = React.useState<ManagedDriverItem | null>(null);
  const [deactivateMode, setDeactivateMode] = React.useState<'deactivate' | 'revoke'>('deactivate');
  const [deactivateReason, setDeactivateReason] = React.useState('');
  const [confirmActiveRuns, setConfirmActiveRuns] = React.useState(false);
  const [activeRunsWarning, setActiveRunsWarning] = React.useState<string | null>(null);
  const [deactivating, setDeactivating] = React.useState(false);

  const driverAppUrl = resolveDriverAppUrl(process.env.NEXT_PUBLIC_DRIVER_APP_URL) || 'https://pedehub-entregador.vercel.app';

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId || !canManageDrivers) return;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        storeFilter,
        status: statusFilter,
        ...(search.trim() ? { q: search.trim() } : {}),
      });
      const res = await apiClient<ManagedDriversListResponse>(`/deliveries/drivers/managed?${qs.toString()}`);
      setData(res);
    } catch (e: any) {
      setError(e?.message || 'Não foi possível carregar os entregadores.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, canManageDrivers, storeFilter, statusFilter, search]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setFullName('');
    setEmail('');
    setPhone('');
    setVehicleType('motorcycle');
    setSelectedStoreIds(storeId ? [storeId] : []);
    setNotes('');
    setOverrideEnabled(false);
    setPayForm(EMPTY_PAY_RULE_STATE);
    setFormError('');
    setModalOpen(true);
  };

  const openEdit = (d: ManagedDriverItem) => {
    setEditing(d);
    setFullName(d.fullName);
    setEmail(d.email);
    setPhone(d.phone || '');
    setVehicleType(d.vehicleType);
    setSelectedStoreIds(d.storeIds.length ? d.storeIds : storeId ? [storeId] : []);
    setNotes(d.notes || '');
    setOverrideEnabled(Boolean(d.payOverride?.overrideEnabled));
    setPayForm(
      d.payOverride
        ? {
            payMode: d.payOverride.payMode,
            dailyRateCents: d.payOverride.dailyRateCents,
            fixedAmountCents: d.payOverride.fixedAmountCents,
            percentageBps: d.payOverride.percentageBps,
            rateTable: d.payOverride.rateTable.length ? d.payOverride.rateTable : [{ upToKm: null, amountCents: 0 }],
          }
        : EMPTY_PAY_RULE_STATE,
    );
    setFormError('');
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (overrideEnabled) {
      const errMsg = validatePayRuleForm(payForm);
      if (errMsg) {
        setFormError(errMsg);
        return;
      }
    }
    setSaving(true);
    try {
      const payOverride = { overrideEnabled, ...payForm };
      if (editing) {
        await apiClient(`/deliveries/drivers/managed/${editing.userId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            fullName: fullName.trim(),
            phone: phone.trim() || null,
            vehicleType,
            ...(canManageTenantMembers ? { storeIds: selectedStoreIds } : {}),
            notes: notes.trim() || null,
            payOverride,
          }),
        });
        setNotice(`Cadastro de ${fullName.trim()} atualizado.`);
      } else {
        const res = await apiClient<{ mode: string; email?: string }>('/deliveries/drivers/managed', {
          method: 'POST',
          body: JSON.stringify({
            fullName: fullName.trim(),
            email: email.trim(),
            phone: phone.trim() || null,
            vehicleType,
            storeIds: selectedStoreIds,
            notes: notes.trim() || null,
            payOverride,
          }),
        });
        setNotice(
          res.mode === 'invited'
            ? `Convite enviado para ${res.email}. Após aceitar o convite no e-mail, o entregador deve acessar ${driverAppUrl} ou o app Android PedeHub Entregador.`
            : 'Entregador vinculado e cadastro atualizado com sucesso.',
        );
      }
      setModalOpen(false);
      await load();
    } catch (err: any) {
      setFormError(err?.message || 'Não foi possível salvar o entregador.');
    } finally {
      setSaving(false);
    }
  };

  const handleReactivate = async (d: ManagedDriverItem) => {
    try {
      await apiClient(`/deliveries/drivers/managed/${d.userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ operationalActive: true }),
      });
      setNotice(`${d.fullName} reativado operacionalmente.`);
      await load();
    } catch (e: any) {
      setError(e?.message || 'Não foi possível reativar o entregador.');
    }
  };

  const handleDeactivateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deactivateTarget) return;
    setDeactivating(true);
    setActiveRunsWarning(null);
    try {
      await apiClient(`/deliveries/drivers/managed/${deactivateTarget.userId}/deactivate`, {
        method: 'POST',
        body: JSON.stringify({
          mode: deactivateMode,
          confirmActiveRuns,
          reason: deactivateReason.trim() || undefined,
        }),
      });
      setNotice(`${deactivateTarget.fullName} ${deactivateMode === 'revoke' ? 'teve o vínculo revogado' : 'foi desativado operacionalmente'}.`);
      setDeactivateTarget(null);
      setConfirmActiveRuns(false);
      setDeactivateReason('');
      await load();
    } catch (err: any) {
      if (err?.status === 409) {
        setActiveRunsWarning(err?.message || 'Este entregador possui corridas ativas. Confirme para continuar.');
      } else {
        setActiveRunsWarning(err?.message || 'Não foi possível concluir a desativação.');
      }
    } finally {
      setDeactivating(false);
    }
  };

  if (ctxLoading) return <LoadingState message="Carregando contexto da unidade..." />;
  if (ctxError) return <ErrorState message={ctxError} />;
  if (!canManageDrivers) {
    return (
      <EmptyState
        title="Acesso restrito"
        description="Seu perfil atual não possui permissão para gerenciar o cadastro de entregadores."
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Entregadores"
        description="Cadastre, convide, vincule por unidade, configure regras individuais e acompanhe disponibilidade e ganhos."
        action={
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Atualizar
            </Button>
            <Button type="button" onClick={openCreate}>
              <Plus className="mr-2 h-4 w-4" />
              Novo entregador
            </Button>
          </div>
        }
      />

      <LogisticsNav />

      {notice && (
        <div role="status" className="flex items-start justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-300">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{notice}</span>
          </div>
          <button type="button" onClick={() => setNotice('')} aria-label="Fechar aviso">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {error && <ErrorState message={error} />}

      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-4">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <input
              type="search"
              placeholder="Buscar por nome, e-mail ou telefone..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-border bg-background py-2 pl-9 pr-3 text-sm text-foreground"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filtrar por unidade"
              value={storeFilter}
              onChange={(e) => setStoreFilter(e.target.value as 'current' | 'all')}
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
            >
              <option value="current">Unidade ativa</option>
              <option value="all">Todas as unidades</option>
            </select>
            <select
              aria-label="Filtrar por situação cadastral"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
            >
              <option value="all">Todos os cadastros</option>
              <option value="active">Somente ativos</option>
              <option value="inactive">Inativos / revogados</option>
            </select>
          </div>
        </CardContent>
      </Card>

      <div className="rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
        <strong>Acesso do entregador:</strong> aplicativo Android (<code>com.pedehub.entregador</code>) ou navegador em{' '}
        <span className="font-medium text-foreground">{driverAppUrl}</span> usando o próprio e-mail e senha do convite aceito. Para vínculos administrativos multirrole, utilize{' '}
        <Link href="/settings/team" className="underline">Equipe e acessos</Link>.
      </div>

      {loading && !data ? (
        <LoadingState message="Carregando entregadores..." />
      ) : !data || data.drivers.length === 0 ? (
        <EmptyState
          title="Nenhum entregador encontrado"
          description="Cadastre o primeiro entregador para enviar convite e habilitar a logística própria da loja."
        />
      ) : (
        <div className="grid gap-3">
          {data.drivers.map((d) => (
            <Card key={d.userId}>
              <CardContent className="flex flex-col gap-3 pt-4 md:flex-row md:items-center md:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">{d.fullName}</span>
                    <Badge variant={d.operationalActive && d.membershipStatus === 'active' ? 'success' : 'secondary'}>
                      {d.membershipStatus !== 'active' ? 'Vínculo revogado' : d.operationalActive ? 'Cadastro ativo' : 'Desativado'}
                    </Badge>
                    <Badge variant="outline">
                      {DRIVER_PRESENCE_LABELS[d.presence]}
                    </Badge>
                    {d.openShift && <Badge variant="default">Turno aberto</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {d.email} {d.phone ? `· ${d.phone}` : ''} · <Bike className="inline h-3.5 w-3.5" /> {DRIVER_VEHICLE_LABELS[d.vehicleType]}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Unidades: {d.stores.length ? d.stores.map((s) => s.storeName).join(', ') : 'Nenhuma'} · Corridas ativas: {d.activeRuns}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Regra: {d.effectiveRule.enabled ? `${DRIVER_PAY_MODE_LABELS[d.effectiveRule.payMode]} (${d.effectiveRule.source === 'driver_override' ? 'individual' : 'padrão da loja'})` : 'Controle de remuneração desativado'}
                    {' · '}30 dias: {d.periodSummary.deliveredCount} entrega(s), {formatMoney(d.periodSummary.confirmedCents + d.periodSummary.dailyConsolidatedCents)} apurados
                    {d.periodSummary.pendingCount > 0 ? ` (${d.periodSummary.pendingCount} pendência)` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => openEdit(d)}>
                    <Pencil className="mr-1.5 h-3.5 w-3.5" />
                    Editar
                  </Button>
                  {d.operationalActive && d.membershipStatus === 'active' ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setDeactivateTarget(d);
                        setDeactivateMode('deactivate');
                        setConfirmActiveRuns(false);
                        setActiveRunsWarning(null);
                      }}
                    >
                      <UserX className="mr-1.5 h-3.5 w-3.5" />
                      Desativar
                    </Button>
                  ) : d.membershipStatus === 'active' ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => void handleReactivate(d)}>
                      <UserCheck className="mr-1.5 h-3.5 w-3.5" />
                      Reativar
                    </Button>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {data && data.pendingInvitations.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Convites de entregadores pendentes ({data.pendingInvitations.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.pendingInvitations.map((inv) => (
              <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                <div>
                  <p className="font-medium text-foreground">
                    <Mail className="mr-1.5 inline h-4 w-4 text-muted-foreground" />
                    {inv.displayName ? `${inv.displayName} (${inv.email})` : inv.email}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {DRIVER_VEHICLE_LABELS[inv.vehicleType]} · Expira em {new Date(inv.expiresAt).toLocaleDateString('pt-BR')}
                  </p>
                </div>
                <Badge variant="outline">
                  <Clock className="mr-1 h-3 w-3" /> Aguardando aceite
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {modalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-card p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-bold text-foreground">
                {editing ? `Editar entregador — ${editing.fullName}` : 'Cadastrar ou convidar entregador'}
              </h2>
              <button type="button" onClick={() => setModalOpen(false)} aria-label="Fechar modal">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
              {formError && <ErrorState message={formError} />}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium">Nome completo</label>
                  <input
                    required
                    minLength={2}
                    maxLength={120}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium">E-mail de acesso</label>
                  <input
                    type="email"
                    required
                    disabled={Boolean(editing)}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium">Telefone / WhatsApp</label>
                  <input
                    maxLength={30}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="(11) 99999-9999"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium">Veículo</label>
                  <select
                    value={vehicleType}
                    onChange={(e) => setVehicleType(e.target.value as DriverVehicleType)}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                  >
                    {DRIVER_VEHICLE_TYPES.map((v) => (
                      <option key={v} value={v}>{DRIVER_VEHICLE_LABELS[v]}</option>
                    ))}
                  </select>
                </div>
              </div>

              {data?.stores && (canManageTenantMembers || !editing) && (
                <div>
                  <p className="mb-1 text-sm font-medium">Unidades autorizadas</p>
                  <div className="flex flex-wrap gap-2">
                    {(canManageTenantMembers ? data.stores : data.stores.filter((s) => s.id === storeId)).map((s) => {
                      const checked = selectedStoreIds.includes(s.id);
                      return (
                        <label key={s.id} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setSelectedStoreIds((prev) =>
                                e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id),
                              )
                            }
                          />
                          {s.name}
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block text-sm font-medium">Observações internas (opcional)</label>
                <textarea
                  rows={2}
                  maxLength={500}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </div>

              <div className="space-y-3 rounded-xl border border-border p-4">
                <label className="flex items-center gap-2 text-sm font-semibold">
                  <input
                    type="checkbox"
                    checked={overrideEnabled}
                    onChange={(e) => setOverrideEnabled(e.target.checked)}
                  />
                  Regra de remuneração personalizada nesta unidade
                </label>
                {!overrideEnabled ? (
                  <p className="text-xs text-muted-foreground">
                    Usa a regra padrão configurada para a unidade em Remuneração e turnos.
                  </p>
                ) : (
                  <PayRuleFields value={payForm} onChange={setPayForm} idPrefix="driver-override" />
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={saving || selectedStoreIds.length === 0}>
                  {saving ? 'Salvando...' : editing ? 'Salvar alterações' : 'Cadastrar e convidar'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deactivateTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-xl space-y-4">
            <div className="flex items-center gap-2 text-amber-600">
              <ShieldAlert className="h-5 w-5" />
              <h2 className="text-base font-bold">Desativar entregador</h2>
            </div>
            <p className="text-sm text-muted-foreground">
              Desativar <strong>{deactivateTarget.fullName}</strong> preserva todo o histórico de entregas e ganhos.
            </p>
            <form onSubmit={(e) => void handleDeactivateSubmit(e)} className="space-y-3">
              {canManageTenantMembers && (
                <select
                  value={deactivateMode}
                  onChange={(e) => setDeactivateMode(e.target.value as 'deactivate' | 'revoke')}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                >
                  <option value="deactivate">Desativar operacionalmente (mantém vínculo)</option>
                  <option value="revoke">Revogar acesso na empresa</option>
                </select>
              )}
              <input
                type="text"
                placeholder="Motivo (opcional)"
                value={deactivateReason}
                onChange={(e) => setDeactivateReason(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
              {activeRunsWarning && (
                <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
                  <p className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{activeRunsWarning}</p>
                  <label className="flex items-center gap-2 font-semibold">
                    <input
                      type="checkbox"
                      checked={confirmActiveRuns}
                      onChange={(e) => setConfirmActiveRuns(e.target.checked)}
                    />
                    Confirmar desativação mesmo com corridas ativas
                  </label>
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setDeactivateTarget(null)}>Cancelar</Button>
                <Button type="submit" variant="destructive" disabled={deactivating}>
                  {deactivating ? 'Processando...' : 'Confirmar'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

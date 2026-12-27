'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AlertTriangle, ArrowLeft, Plus, Wallet } from 'lucide-react';
import { Permissions } from '@saas/permissions';
import type {
  EmployeeAdvance,
  EmployeeCompensationRule,
  EmployeeEntry,
  EmployeeSettlement,
  EmployeeSummary,
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import {
  ADVANCE_STATUS_LABELS,
  EMPLOYEE_STATUS_LABELS,
  EMPLOYMENT_TYPE_LABELS,
  ENTRY_TYPE_LABELS,
  formatBRL,
  formatDateBR,
  parseMoneyToCents,
  RULE_TYPE_LABELS,
  SETTLEMENT_PERIOD_LABELS,
  SETTLEMENT_STATUS_LABELS,
  todayISO,
} from '../employee-helpers';

type DetailResponse = {
  employee: EmployeeSummary;
  canViewCompensation: boolean;
  rules: EmployeeCompensationRule[];
  entries: EmployeeEntry[];
  advances: EmployeeAdvance[];
  settlements: EmployeeSettlement[];
};

export default function EmployeeDetailPage() {
  const params = useParams<{ id: string }>();
  const { storeId, can } = useMerchantAdmin();
  const [data, setData] = React.useState<DetailResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [ruleOpen, setRuleOpen] = React.useState(false);
  const [ruleType, setRuleType] = React.useState('daily_rate');
  const [ruleAmount, setRuleAmount] = React.useState('');
  const [ruleValidFrom, setRuleValidFrom] = React.useState(todayISO());
  const [savingRule, setSavingRule] = React.useState(false);
  const [editOpen, setEditOpen] = React.useState(false);
  const [editName, setEditName] = React.useState('');
  const [editRole, setEditRole] = React.useState('');
  const [editPhone, setEditPhone] = React.useState('');
  const [editStatus, setEditStatus] = React.useState('active');
  const [editLinkedUserId, setEditLinkedUserId] = React.useState('');
  const [savingEdit, setSavingEdit] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!params?.id || !storeId) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<DetailResponse>(`/employees/${params.id}`);
      setData(res);
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível carregar o funcionário.');
    } finally {
      setLoading(false);
    }
  }, [params?.id, storeId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!params?.id) return;
    setSavingRule(true);
    setError('');
    try {
      const isCommission = ruleType === 'commission_pct';
      const numeric = Number.parseFloat(ruleAmount.replace(',', '.')) || 0;
      await apiClient(`/employees/${params.id}/compensation-rules`, {
        method: 'POST',
        body: JSON.stringify({
          ruleType,
          amountCents: isCommission ? 0 : parseMoneyToCents(ruleAmount),
          rateBps: isCommission ? Math.round(numeric * 100) : 0,
          validFrom: ruleValidFrom,
        }),
      });
      setRuleOpen(false);
      setRuleAmount('');
      await load();
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível salvar regra.');
    } finally {
      setSavingRule(false);
    }
  };

  if (loading) {
    return <div className="mx-auto max-w-5xl p-6 text-sm text-muted-foreground">Carregando extrato...</div>;
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 p-6">
        <Link href="/employees" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Voltar para funcionários
        </Link>
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
          {error || 'Funcionário não encontrado.'}
        </div>
      </div>
    );
  }

  const { employee, canViewCompensation, rules, entries, advances, settlements } = data;
  const canApprove = can(Permissions.EMPLOYEES_SETTLEMENTS_APPROVE);
  const canManage = can(Permissions.EMPLOYEES_MANAGE);

  const openEditModal = () => {
    setEditName(employee.fullName);
    setEditRole(employee.roleTitle);
    setEditPhone(employee.phone ?? '');
    setEditStatus(employee.status);
    setEditLinkedUserId(employee.linkedUserId ?? '');
    setEditOpen(true);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEdit(true);
    setError('');
    try {
      await apiClient(`/employees/${employee.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: editName.trim(),
          roleTitle: editRole.trim(),
          phone: editPhone.trim() || null,
          status: editStatus,
          linkedUserId: editLinkedUserId.trim() || null,
        }),
      });
      setEditOpen(false);
      await load();
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível atualizar o funcionário.');
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Link href="/employees" className="mb-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-3.5 w-3.5" /> Funcionários
          </Link>
          <h1 className="text-2xl font-bold">{employee.fullName}</h1>
          <p className="text-sm text-muted-foreground">
            {employee.roleTitle} · {EMPLOYMENT_TYPE_LABELS[employee.employmentType] ?? employee.employmentType} · Desde {formatDateBR(employee.hiredAt)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="inline-flex items-center rounded-full bg-muted px-3 py-1 text-xs font-medium">
            {EMPLOYEE_STATUS_LABELS[employee.status] ?? employee.status}
          </span>
          {canManage && (
            <button
              type="button"
              onClick={openEditModal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium hover:bg-muted"
            >
              Editar
            </button>
          )}
          {canViewCompensation && (
            <Link
              href={`/employees/settlements?employeeId=${employee.id}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground"
            >
              <Wallet className="h-4 w-4" /> Gerar acerto
            </Link>
          )}
        </div>
      </div>

      {employee.hasDriverProfileWarning && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Este funcionário também está vinculado a uma conta de entregador. Verifique para não duplicar pagamentos entre Entregas e Funcionários.</span>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <p className="text-xs text-muted-foreground">Telefone</p>
          <p className="mt-1 font-medium">{employee.phone || '—'}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <p className="text-xs text-muted-foreground">E-mail</p>
          <p className="mt-1 font-medium">{employee.email || 'Sem login vinculado'}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <p className="text-xs text-muted-foreground">Lojas vinculadas</p>
          <p className="mt-1 font-medium">{employee.stores.map((s) => s.storeName).join(', ') || '—'}</p>
        </div>
      </div>

      {!canViewCompensation ? (
        <div className="rounded-xl border border-border bg-muted/40 p-6 text-sm text-muted-foreground">
          Dados salariais, extrato individual, vales e acertos são restritos a usuários com permissão financeira de funcionários.
        </div>
      ) : (
        <>
          {/* Regras remuneratórias */}
          <section className="rounded-xl border border-border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-semibold">Regras de remuneração</h2>
              {canApprove && (
                <button
                  type="button"
                  onClick={() => setRuleOpen((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted"
                >
                  <Plus className="h-3.5 w-3.5" /> Nova vigência
                </button>
              )}
            </div>

            {ruleOpen && (
              <form onSubmit={handleSaveRule} className="mb-4 grid gap-3 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-4">
                <select value={ruleType} onChange={(e) => setRuleType(e.target.value)} className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm">
                  <option value="daily_rate">Valor da diária</option>
                  <option value="monthly_salary">Salário mensal</option>
                  <option value="hourly_rate">Valor da hora</option>
                  <option value="commission_pct">Comissão (%)</option>
                  <option value="fixed_bonus">Bônus fixo</option>
                </select>
                <input
                  required
                  value={ruleAmount}
                  onChange={(e) => setRuleAmount(e.target.value)}
                  placeholder={ruleType === 'commission_pct' ? 'Ex.: 5' : 'Ex.: 120,00'}
                  className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                />
                <input
                  type="date"
                  required
                  value={ruleValidFrom}
                  onChange={(e) => setRuleValidFrom(e.target.value)}
                  className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                />
                <button type="submit" disabled={savingRule} className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground">
                  {savingRule ? 'Salvando...' : 'Salvar'}
                </button>
              </form>
            )}

            {rules.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma regra remuneratória cadastrada.</p>
            ) : (
              <div className="divide-y divide-border text-sm">
                {rules.map((r) => (
                  <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div>
                      <span className="font-medium">{RULE_TYPE_LABELS[r.ruleType] ?? r.ruleType}</span>
                      <span className="ml-2 text-xs text-muted-foreground">a partir de {formatDateBR(r.validFrom)}</span>
                    </div>
                    <span className="font-semibold">
                      {r.ruleType === 'commission_pct' ? `${(r.rateBps / 100).toFixed(2)}%` : formatBRL(r.amountCents)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Extrato de lançamentos */}
          <section className="overflow-x-auto rounded-xl border border-border bg-card">
            <div className="border-b border-border p-4">
              <h2 className="font-semibold">Extrato de lançamentos</h2>
            </div>
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5">Data</th>
                  <th className="px-4 py-2.5">Origem</th>
                  <th className="px-4 py-2.5">Descrição</th>
                  <th className="px-4 py-2.5 text-right">Valor</th>
                  <th className="px-4 py-2.5">Situação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {entries.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">Sem lançamentos ainda.</td>
                  </tr>
                ) : (
                  entries.map((entry) => (
                    <tr key={entry.id}>
                      <td className="whitespace-nowrap px-4 py-2.5">{formatDateBR(entry.competenceDate)}</td>
                      <td className="px-4 py-2.5">{ENTRY_TYPE_LABELS[entry.entryType] ?? entry.entryType}</td>
                      <td className="px-4 py-2.5 text-muted-foreground">{entry.description}</td>
                      <td className={`whitespace-nowrap px-4 py-2.5 text-right font-medium ${entry.direction === 'debit' ? 'text-destructive' : ''}`}>
                        {entry.direction === 'debit' ? '-' : ''}
                        {formatBRL(entry.totalAmountCents)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-xs">
                        {entry.status === 'settled' ? 'Fechado' : entry.status === 'canceled' ? 'Cancelado' : 'Aberto'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </section>

          {/* Vales e Acertos */}
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-xl border border-border bg-card p-4">
              <h2 className="mb-3 font-semibold">Vales e adiantamentos</h2>
              {advances.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhum vale registrado.</p>
              ) : (
                <div className="divide-y divide-border text-sm">
                  {advances.map((a) => (
                    <div key={a.id} className="flex items-center justify-between py-2">
                      <div>
                        <p className="font-medium">{a.description}</p>
                        <p className="text-xs text-muted-foreground">
                          {formatDateBR(a.competenceDate)} · {ADVANCE_STATUS_LABELS[a.status] ?? a.status}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold">{formatBRL(a.amountCents)}</p>
                        {a.availableAmountCents > 0 && (
                          <p className="text-xs text-primary">Disponível: {formatBRL(a.availableAmountCents)}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-xl border border-border bg-card p-4">
              <h2 className="mb-3 font-semibold">Histórico de acertos</h2>
              {settlements.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhum acerto realizado.</p>
              ) : (
                <div className="divide-y divide-border text-sm">
                  {settlements.map((s) => (
                    <div key={s.id} className="flex items-center justify-between py-2">
                      <div>
                        <p className="font-medium">
                          {SETTLEMENT_PERIOD_LABELS[s.periodType] ?? s.periodType} ({formatDateBR(s.periodStart)} – {formatDateBR(s.periodEnd)})
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Bruto {formatBRL(s.grossEarningsCents)} · Vale abatido {formatBRL(s.appliedAdvancesCents)} · {SETTLEMENT_STATUS_LABELS[s.status] ?? s.status}
                        </p>
                      </div>
                      <p className="font-semibold">{formatBRL(s.netPayableCents)}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}

      {editOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4">
          <div className="w-full max-w-md rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl">
            <h2 className="mb-3 text-lg font-semibold">Editar funcionário</h2>
            <form onSubmit={handleSaveEdit} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium">Nome completo</label>
                <input required value={editName} onChange={(e) => setEditName(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">Cargo / função</label>
                <input required value={editRole} onChange={(e) => setEditRole(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">Telefone</label>
                <input value={editPhone} onChange={(e) => setEditPhone(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">Situação</label>
                <select value={editStatus} onChange={(e) => setEditStatus(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm">
                  <option value="active">Ativo</option>
                  <option value="on_leave">Afastado</option>
                  <option value="inactive">Inativo (mantém histórico e não revoga login)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">ID de usuário vinculado (opcional)</label>
                <input value={editLinkedUserId} onChange={(e) => setEditLinkedUserId(e.target.value)} placeholder="Deixe vazio se não usar login" className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditOpen(false)} className="rounded-lg border border-border px-4 py-2 text-sm">Cancelar</button>
                <button type="submit" disabled={savingEdit} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
                  {savingEdit ? 'Salvando...' : 'Salvar alterações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

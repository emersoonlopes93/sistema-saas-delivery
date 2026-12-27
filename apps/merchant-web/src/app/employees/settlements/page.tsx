'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowLeft, CheckCircle2, X } from 'lucide-react';
import { Permissions } from '@saas/permissions';
import type {
  EmployeeAdvance,
  EmployeeEntry,
  EmployeeSettlement,
  EmployeeSettlementPeriodType,
  EmployeeSummary,
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import {
  clearIntentIdempotencyKey,
  ENTRY_TYPE_LABELS,
  formatBRL,
  formatDateBR,
  getIntentIdempotencyKey,
  parseMoneyToCents,
  SETTLEMENT_PERIOD_LABELS,
  SETTLEMENT_STATUS_LABELS,
  todayISO,
} from '../employee-helpers';

type PreviewResponse = {
  employee: { id: string; fullName: string; roleTitle: string };
  entries: EmployeeEntry[];
  eligibleAdvances: EmployeeAdvance[];
  totals: {
    grossEarningsCents: number;
    deductionsCents: number;
    availableAdvancesCents: number;
    suggestedNetCents: number;
  };
};

export default function EmployeeSettlementsPage() {
  const { storeId, employeesEnabled, can } = useMerchantAdmin();
  const canViewComp = can(Permissions.EMPLOYEES_COMPENSATION_VIEW);
  const canApprove = can(Permissions.EMPLOYEES_SETTLEMENTS_APPROVE);
  const canPay = can(Permissions.EMPLOYEES_PAYMENTS_MANAGE);

  const [employees, setEmployees] = React.useState<EmployeeSummary[]>([]);
  const [settlements, setSettlements] = React.useState<EmployeeSettlement[]>([]);
  const [employeeId, setEmployeeId] = React.useState('');
  const [periodType, setPeriodType] = React.useState<EmployeeSettlementPeriodType>('weekly');
  const [periodStart, setPeriodStart] = React.useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d.toISOString().slice(0, 10);
  });
  const [periodEnd, setPeriodEnd] = React.useState(todayISO());
  const [dueDate, setDueDate] = React.useState(todayISO());
  const [preview, setPreview] = React.useState<PreviewResponse | null>(null);
  const [selectedEntries, setSelectedEntries] = React.useState<string[]>([]);
  const [advanceInputs, setAdvanceInputs] = React.useState<Record<string, string>>({});
  const [payTarget, setPayTarget] = React.useState<EmployeeSettlement | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const loadList = React.useCallback(async () => {
    if (!storeId || !employeesEnabled || !canViewComp) return;
    try {
      const [emps, sets] = await Promise.all([
        apiClient<{ items: EmployeeSummary[] }>('/employees?status=active'),
        apiClient<{ items: EmployeeSettlement[] }>('/employees/settlements?limit=50'),
      ]);
      setEmployees(emps.items ?? []);
      setSettlements(sets.items ?? []);
      if (!employeeId && emps.items?.[0]) {
        const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
        setEmployeeId(params.get('employeeId') || emps.items[0].id);
      }
    } catch (err: any) {
      setError(err?.message ?? 'Erro ao carregar acertos.');
    }
  }, [storeId, employeesEnabled, canViewComp, employeeId]);

  React.useEffect(() => {
    void loadList();
  }, [loadList]);

  const handlePreview = async () => {
    if (!employeeId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiClient<PreviewResponse>('/employees/settlements/preview', {
        method: 'POST',
        body: JSON.stringify({ employeeId, periodType, periodStart, periodEnd }),
      });
      setPreview(res);
      setSelectedEntries(res.entries.map((e) => e.id));
      const initialOffsets: Record<string, string> = {};
      for (const adv of res.eligibleAdvances) {
        initialOffsets[adv.id] = (adv.availableAmountCents / 100).toFixed(2).replace('.', ',');
      }
      setAdvanceInputs(initialOffsets);
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível gerar a prévia do acerto.');
    } finally {
      setBusy(false);
    }
  };

  const selectedGross = (preview?.entries ?? [])
    .filter((e) => selectedEntries.includes(e.id) && e.direction === 'credit')
    .reduce((sum, e) => sum + e.totalAmountCents, 0);
  const selectedDeductions = (preview?.entries ?? [])
    .filter((e) => selectedEntries.includes(e.id) && e.direction === 'debit')
    .reduce((sum, e) => sum + e.totalAmountCents, 0);
  const appliedAdvances = (preview?.eligibleAdvances ?? []).reduce((sum, adv) => {
    const raw = advanceInputs[adv.id] ?? '';
    const cents = parseMoneyToCents(raw);
    return sum + Math.min(cents, adv.availableAmountCents);
  }, 0);
  const netToPay = Math.max(0, selectedGross - selectedDeductions - appliedAdvances);

  const handleApprove = async () => {
    if (!preview || selectedEntries.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const advanceOffsets = preview.eligibleAdvances
        .map((adv) => ({
          advanceId: adv.id,
          amountCents: Math.min(parseMoneyToCents(advanceInputs[adv.id] ?? ''), adv.availableAmountCents),
        }))
        .filter((o) => o.amountCents > 0);

      const approvePayload = {
        employeeId: preview.employee.id,
        periodType,
        periodStart,
        periodEnd,
        competenceDate: periodEnd,
        dueDate,
        entryIds: [...selectedEntries].sort(),
        advanceOffsets: [...advanceOffsets].sort((a, b) => a.advanceId.localeCompare(b.advanceId)),
      };
      await apiClient('/employees/settlements', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: preview.employee.id,
          periodType,
          periodStart,
          periodEnd,
          competenceDate: periodEnd,
          dueDate,
          entryIds: selectedEntries,
          advanceOffsets,
          idempotencyKey: getIntentIdempotencyKey('emp_approve_settlement', approvePayload),
        }),
      });
      clearIntentIdempotencyKey('emp_approve_settlement');
      setPreview(null);
      setNotice('Acerto aprovado! O saldo restante foi enviado para Contas a pagar sem duplicar vales.');
      await loadList();
    } catch (err: any) {
      setError(err?.message ?? 'Erro ao aprovar acerto.');
    } finally {
      setBusy(false);
    }
  };

  if (!employeesEnabled || !canViewComp) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <PageHeader title="Fechamentos e acertos" description="Acesso restrito." />
        <p className="mt-4 text-sm text-muted-foreground">
          Você não possui acesso ao módulo de fechamentos salariais.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <div>
        <Link href="/employees" className="mb-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-3.5 w-3.5" /> Funcionários
        </Link>
        <PageHeader
          title="Fechamentos e acertos"
          description="Revise diárias, abata vales já pagos e acompanhe o saldo a pagar sem dupla contagem."
        />
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
          {error}
        </div>
      )}

      {/* Gerador de prévia */}
      <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
        <h2 className="mb-3 font-semibold">Novo fechamento</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="mb-1 block text-xs font-medium">Funcionário</label>
            <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm">
              {employees.map((e) => (
                <option key={e.id} value={e.id}>{e.fullName}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Período</label>
            <select value={periodType} onChange={(e) => setPeriodType(e.target.value as EmployeeSettlementPeriodType)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm">
              <option value="daily">Diário</option>
              <option value="weekly">Semanal</option>
              <option value="biweekly">Quinzenal</option>
              <option value="monthly">Mensal</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Data inicial</label>
            <input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Data final</label>
            <input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
          </div>
          <div className="flex items-end">
            <button
              type="button"
              disabled={busy || !employeeId}
              onClick={() => void handlePreview()}
              className="w-full rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
            >
              {busy ? 'Carregando...' : 'Calcular prévia'}
            </button>
          </div>
        </div>

        {preview && (
          <div className="mt-5 space-y-4 border-t border-border pt-4">
            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <h3 className="mb-2 text-sm font-semibold">Lançamentos abertos ({preview.entries.length})</h3>
                {preview.entries.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Nenhum lançamento em aberto nesse período.</p>
                ) : (
                  <div className="divide-y divide-border rounded-lg border border-border">
                    {preview.entries.map((entry) => {
                      const checked = selectedEntries.includes(entry.id);
                      return (
                        <label key={entry.id} className="flex cursor-pointer items-center justify-between gap-2 p-2.5 text-sm">
                          <div className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedEntries((prev) =>
                                  checked ? prev.filter((id) => id !== entry.id) : [...prev, entry.id],
                                )
                              }
                            />
                            <div>
                              <p className="font-medium">{entry.description}</p>
                              <p className="text-xs text-muted-foreground">
                                {formatDateBR(entry.competenceDate)} · {ENTRY_TYPE_LABELS[entry.entryType] ?? entry.entryType}
                              </p>
                            </div>
                          </div>
                          <span className={entry.direction === 'debit' ? 'font-medium text-destructive' : 'font-medium'}>
                            {entry.direction === 'debit' ? '-' : ''}
                            {formatBRL(entry.totalAmountCents)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-sm font-semibold">Vales pagos disponíveis para abater ({preview.eligibleAdvances.length})</h3>
                {preview.eligibleAdvances.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Nenhum vale pago aguardando abatimento.</p>
                ) : (
                  <div className="space-y-2">
                    {preview.eligibleAdvances.map((adv) => (
                      <div key={adv.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-2.5 text-sm">
                        <div>
                          <p className="font-medium">{adv.description}</p>
                          <p className="text-xs text-muted-foreground">Disponível: {formatBRL(adv.availableAmountCents)}</p>
                        </div>
                        <input
                          value={advanceInputs[adv.id] ?? ''}
                          onChange={(e) => setAdvanceInputs((prev) => ({ ...prev, [adv.id]: e.target.value }))}
                          className="w-28 rounded-lg border border-border bg-background px-2.5 py-1.5 text-right text-sm"
                          placeholder="0,00"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-3 rounded-xl bg-muted/40 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
                <div>
                  <span className="text-xs text-muted-foreground">Bruto</span>
                  <p className="font-semibold">{formatBRL(selectedGross)}</p>
                </div>
                <div>
                  <span className="text-xs text-muted-foreground">Descontos</span>
                  <p className="font-semibold text-destructive">-{formatBRL(selectedDeductions)}</p>
                </div>
                <div>
                  <span className="text-xs text-muted-foreground">Vales abatidos</span>
                  <p className="font-semibold text-amber-700 dark:text-amber-300">-{formatBRL(appliedAdvances)}</p>
                </div>
                <div>
                  <span className="text-xs text-muted-foreground">Restante a pagar</span>
                  <p className="text-lg font-bold text-primary">{formatBRL(netToPay)}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                  title="Data de vencimento"
                />
                {canApprove && (
                  <button
                    type="button"
                    disabled={busy || selectedEntries.length === 0}
                    onClick={() => void handleApprove()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    Aprovar fechamento
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Histórico de acertos */}
      <section className="overflow-x-auto rounded-xl border border-border bg-card">
        <div className="border-b border-border p-4">
          <h2 className="font-semibold">Acertos realizados</h2>
        </div>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Funcionário</th>
              <th className="px-4 py-3">Período</th>
              <th className="px-4 py-3 text-right">Bruto</th>
              <th className="px-4 py-3 text-right">Vales</th>
              <th className="px-4 py-3 text-right">Líquido</th>
              <th className="px-4 py-3 text-right">Restante</th>
              <th className="px-4 py-3">Situação</th>
              <th className="px-4 py-3 text-right">Ação</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {settlements.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-muted-foreground">
                  Nenhum acerto fechado ainda.
                </td>
              </tr>
            ) : (
              settlements.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-3 font-medium">{s.employeeName ?? '—'}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs">
                    {SETTLEMENT_PERIOD_LABELS[s.periodType] ?? s.periodType}: {formatDateBR(s.periodStart)} – {formatDateBR(s.periodEnd)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">{formatBRL(s.grossEarningsCents)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right text-muted-foreground">-{formatBRL(s.appliedAdvancesCents)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right font-medium">{formatBRL(s.netPayableCents)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-primary">{formatBRL(s.remainingCents)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs">{SETTLEMENT_STATUS_LABELS[s.status] ?? s.status}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    {canPay && (s.status === 'approved' || s.status === 'partially_paid') && s.remainingCents > 0 && (
                      <button
                        type="button"
                        onClick={() => setPayTarget(s)}
                        className="rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"
                      >
                        Registrar pagamento
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      {payTarget && (
        <PaySettlementModal
          settlement={payTarget}
          onClose={() => setPayTarget(null)}
          onSaved={() => {
            setPayTarget(null);
            setNotice('Pagamento registrado com sucesso!');
            void loadList();
          }}
        />
      )}
    </div>
  );
}

function PaySettlementModal({
  settlement,
  onClose,
  onSaved,
}: {
  settlement: EmployeeSettlement;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [amountStr, setAmountStr] = React.useState((settlement.remainingCents / 100).toFixed(2).replace('.', ','));
  const [paymentMethod, setPaymentMethod] = React.useState('pix');
  const [proofRef, setProofRef] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const amountCents = parseMoneyToCents(amountStr);
    if (amountCents <= 0 || amountCents > settlement.remainingCents) {
      setErr('Informe um valor entre R$ 0,01 e o saldo restante.');
      return;
    }
    setBusy(true);
    try {
      const payPayload = {
        settlementId: settlement.id,
        amountCents,
        paymentMethod,
        proofReference: proofRef || null,
      };
      await apiClient(`/employees/settlements/${settlement.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          amountCents,
          paymentMethod,
          proofReference: proofRef || undefined,
          idempotencyKey: getIntentIdempotencyKey('emp_pay_settlement', payPayload),
        }),
      });
      clearIntentIdempotencyKey('emp_pay_settlement');
      onSaved();
    } catch (error: any) {
      setErr(error?.message ?? 'Erro ao registrar pagamento.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4">
      <div className="w-full max-w-md rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Pagar acerto</h2>
          <button type="button" onClick={onClose} aria-label="Fechar"><X className="h-5 w-5" /></button>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Saldo restante para <strong>{settlement.employeeName}</strong>: <strong>{formatBRL(settlement.remainingCents)}</strong>. Você pode registrar pagamento total ou parcial.
          </p>
          {err && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p>}
          <div>
            <label className="mb-1 block text-xs font-medium">Valor a pagar (R$)</label>
            <input required value={amountStr} onChange={(e) => setAmountStr(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Forma de pagamento</label>
            <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm">
              <option value="pix">Pix</option>
              <option value="cash">Dinheiro</option>
              <option value="bank_transfer">Transferência</option>
              <option value="card">Cartão</option>
              <option value="other">Outro</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Comprovante (opcional)</label>
            <input value={proofRef} onChange={(e) => setProofRef(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" placeholder="Código ou referência" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">Cancelar</button>
            <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
              {busy ? 'Salvando...' : 'Confirmar pagamento'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

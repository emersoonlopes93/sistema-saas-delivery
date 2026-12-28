'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Banknote,
  CalendarDays,
  ChevronRight,
  KeyRound,
  Plus,
  Search,
  UserCheck,
  UserPlus,
  Wallet,
  X,
} from 'lucide-react';
import { Permissions } from '@saas/permissions';
import {
  isTenantWideRole,
  TEAM_ROLE_LABELS,
  type EmployeeAccessOptions,
  type EmployeeAccessResult,
  type EmployeeAdvance,
  type EmployeeEntry,
  type EmployeeOverviewStats,
  type EmployeeSummary,
  type EmploymentType,
  type RoleCode,
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import {
  ADVANCE_STATUS_LABELS,
  ADVANCE_TYPE_LABELS,
  clearIntentIdempotencyKey,
  EMPLOYEE_ACCESS_STATUS_LABELS,
  EMPLOYEE_ACCESS_STATUS_STYLES,
  EMPLOYEE_STATUS_LABELS,
  EMPLOYEE_STATUS_STYLES,
  EMPLOYMENT_TYPE_LABELS,
  ENTRY_TYPE_LABELS,
  formatBRL,
  formatDateBR,
  getIntentIdempotencyKey,
  parseMoneyToCents,
  RULE_TYPE_LABELS,
  todayISO,
} from './employee-helpers';

type TabKey = 'employees' | 'entries' | 'advances';

export default function EmployeesPage() {
  const { storeId, stores, employeesEnabled, can } = useMerchantAdmin();
  const canViewComp = can(Permissions.EMPLOYEES_COMPENSATION_VIEW);
  const canManage = can(Permissions.EMPLOYEES_MANAGE);
  const canManageAccess = can(Permissions.TENANT_MEMBERS_MANAGE);
  const canEntries = can(Permissions.EMPLOYEES_ENTRIES_MANAGE);
  const canPay = can(Permissions.EMPLOYEES_PAYMENTS_MANAGE);

  const [tab, setTab] = React.useState<TabKey>('employees');
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState('active');
  const [accessFilter, setAccessFilter] = React.useState('all');
  const [overview, setOverview] = React.useState<EmployeeOverviewStats | null>(null);
  const [employees, setEmployees] = React.useState<EmployeeSummary[]>([]);
  const [entries, setEntries] = React.useState<EmployeeEntry[]>([]);
  const [advances, setAdvances] = React.useState<EmployeeAdvance[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [partialWarning, setPartialWarning] = React.useState<{ employeeId: string; message: string } | null>(null);

  // Modais
  const [createOpen, setCreateOpen] = React.useState(false);
  const [entryModalOpen, setEntryModalOpen] = React.useState(false);
  const [advanceModalOpen, setAdvanceModalOpen] = React.useState(false);
  const [payAdvanceTarget, setPayAdvanceTarget] = React.useState<EmployeeAdvance | null>(null);
  const [cancelAdvanceTarget, setCancelAdvanceTarget] = React.useState<EmployeeAdvance | null>(null);

  const loadData = React.useCallback(async () => {
    if (!storeId || !employeesEnabled || !can(Permissions.EMPLOYEES_VIEW)) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ status: statusFilter });
      if (accessFilter !== 'all') qs.set('accessStatus', accessFilter);
      if (search.trim()) qs.set('search', search.trim());

      const tasks: Promise<any>[] = [
        apiClient<EmployeeOverviewStats>('/employees/overview'),
        apiClient<{ items: EmployeeSummary[] }>(`/employees?${qs.toString()}`),
      ];
      if (canViewComp) {
        tasks.push(apiClient<{ items: EmployeeEntry[] }>('/employees/entries?limit=50'));
        tasks.push(apiClient<{ items: EmployeeAdvance[] }>('/employees/advances?limit=50'));
      }
      const results = await Promise.all(tasks);
      setOverview(results[0]);
      setEmployees(results[1]?.items ?? []);
      if (canViewComp) {
        setEntries(results[2]?.items ?? []);
        setAdvances(results[3]?.items ?? []);
      }
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível carregar os dados de funcionários.');
    } finally {
      setLoading(false);
    }
  }, [storeId, employeesEnabled, can, canViewComp, statusFilter, accessFilter, search]);

  React.useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!employeesEnabled) {
    return (
      <div className="mx-auto max-w-3xl p-4 sm:p-6">
        <PageHeader title="Funcionários" description="Controle de equipe, diárias, vales e acertos." />
        <div className="mt-6 rounded-xl border border-border bg-card p-6 text-center">
          <UserCheck className="mx-auto mb-3 h-10 w-10 text-muted-foreground" />
          <h2 className="text-lg font-semibold">Módulo não habilitado para este plano</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            O controle de funcionários, diárias, vales e acertos é opcional. Fale com o suporte para ativá-lo na sua empresa.
          </p>
        </div>
      </div>
    );
  }

  if (!can(Permissions.EMPLOYEES_VIEW)) {
    return (
      <div className="mx-auto max-w-3xl p-4 sm:p-6">
        <PageHeader title="Funcionários" description="Acesso restrito." />
        <div className="mt-6 rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
          Você não tem permissão para visualizar o cadastro de funcionários.
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <PageHeader
          title="Funcionários"
          description="Cadastro independente do login, diárias, vales e acertos da sua equipe."
        />
        <div className="flex flex-wrap gap-2">
          {canEntries && (
            <>
              <button
                type="button"
                onClick={() => setEntryModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium hover:bg-muted"
              >
                <CalendarDays className="h-4 w-4" />
                Lançar diária / bônus
              </button>
              <button
                type="button"
                onClick={() => setAdvanceModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium hover:bg-muted"
              >
                <Banknote className="h-4 w-4" />
                Registrar vale
              </button>
            </>
          )}
          {canViewComp && (
            <Link
              href="/employees/settlements"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium hover:bg-muted"
            >
              <Wallet className="h-4 w-4" />
              Acertos
            </Link>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
            >
              <UserPlus className="h-4 w-4" />
              Novo funcionário
            </button>
          )}
        </div>
      </div>

      {partialWarning && (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{partialWarning.message}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Link
              href={`/employees/${partialWarning.employeeId}`}
              className="rounded-md bg-amber-600 px-3 py-1 text-xs font-medium text-white hover:opacity-90"
            >
              Abrir ficha
            </Link>
            <button type="button" onClick={() => setPartialWarning(null)} aria-label="Fechar alerta">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label="Fechar aviso">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
          {error}
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Ativos</p>
          <p className="mt-1 text-2xl font-bold">{overview?.activeEmployeesCount ?? 0}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Diárias no mês</p>
          <p className="mt-1 text-2xl font-bold">{overview?.dailyEntriesThisMonthCount ?? 0}</p>
        </div>
        {canViewComp ? (
          <>
            <div className="rounded-xl border border-border bg-card p-4">
              <p className="text-xs font-medium text-muted-foreground">Vales em aberto</p>
              <p className="mt-1 text-2xl font-bold">{formatBRL(overview?.openAdvancesCents)}</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-4">
              <p className="text-xs font-medium text-muted-foreground">A pagar (acertos)</p>
              <p className="mt-1 text-2xl font-bold text-primary">{formatBRL(overview?.upcomingPayablesCents)}</p>
            </div>
          </>
        ) : (
          <div className="col-span-2 rounded-xl border border-border bg-muted/40 p-4 text-xs text-muted-foreground">
            Valores salariais, vales e acertos são visíveis apenas para quem tem permissão financeira de funcionários.
          </div>
        )}
      </div>

      {/* Abas */}
      <div className="flex gap-1 border-b border-border">
        <button
          type="button"
          onClick={() => setTab('employees')}
          className={`border-b-2 px-4 py-2 text-sm font-medium transition ${
            tab === 'employees' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          Funcionários ({employees.length})
        </button>
        {canViewComp && (
          <>
            <button
              type="button"
              onClick={() => setTab('entries')}
              className={`border-b-2 px-4 py-2 text-sm font-medium transition ${
                tab === 'entries' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              Lançamentos ({entries.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('advances')}
              className={`border-b-2 px-4 py-2 text-sm font-medium transition ${
                tab === 'advances' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              Vales ({advances.length})
            </button>
          </>
        )}
      </div>

      {/* Lista de funcionários */}
      {tab === 'employees' && (
        <div className="space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por nome ou função..."
                className="w-full rounded-lg border border-border bg-card py-2 pl-9 pr-3 text-sm outline-none focus:border-primary"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filtrar por situação do funcionário"
              className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
            >
              <option value="active">Ativos</option>
              <option value="on_leave">Afastados</option>
              <option value="inactive">Desligados</option>
              <option value="all">Todas as situações</option>
            </select>
            <select
              value={accessFilter}
              onChange={(e) => setAccessFilter(e.target.value)}
              aria-label="Filtrar por acesso ao sistema"
              className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
            >
              <option value="all">Todos os acessos</option>
              <option value="active">Acesso ativo</option>
              <option value="invite_pending">Convite pendente</option>
              <option value="blocked">Acesso bloqueado</option>
              <option value="none">Sem acesso</option>
            </select>
          </div>

          {loading ? (
            <div className="rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
              Carregando funcionários...
            </div>
          ) : employees.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-card p-8 text-center">
              <p className="font-medium">Nenhum funcionário encontrado</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Cadastre sua equipe sem precisar criar contas de login para cada pessoa.
              </p>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {employees.map((emp) => (
                <Link
                  key={emp.id}
                  href={`/employees/${emp.id}`}
                  className="group flex flex-col justify-between rounded-xl border border-border bg-card p-4 transition hover:border-primary/50"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-semibold group-hover:text-primary">{emp.fullName}</h3>
                        <p className="text-xs text-muted-foreground">{emp.roleTitle}</p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          EMPLOYEE_STATUS_STYLES[emp.status] ?? 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {EMPLOYEE_STATUS_LABELS[emp.status] ?? emp.status}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                          EMPLOYEE_ACCESS_STATUS_STYLES[emp.access?.status ?? 'none'] ?? 'bg-muted text-muted-foreground'
                        }`}
                      >
                        <KeyRound className="h-3 w-3" />
                        {EMPLOYEE_ACCESS_STATUS_LABELS[emp.access?.status ?? 'none'] ?? 'Sem acesso'}
                      </span>
                      <span className="rounded-md bg-muted px-2 py-0.5">
                        {EMPLOYMENT_TYPE_LABELS[emp.employmentType] ?? emp.employmentType}
                      </span>
                      {emp.stores.map((s) => (
                        <span key={s.storeId} className="rounded-md border border-border px-2 py-0.5 text-muted-foreground">
                          {s.storeName}
                        </span>
                      ))}
                    </div>

                    {emp.status === 'inactive' && emp.access?.status === 'active' && (
                      <div className="mt-2 flex items-center gap-1.5 rounded-md bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>Funcionário desligado ainda possui acesso ativo ao sistema.</span>
                      </div>
                    )}

                    {emp.hasDriverProfileWarning && (
                      <div className="mt-2 flex items-center gap-1.5 rounded-md bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>Também possui perfil de entregador — evite dupla remuneração.</span>
                      </div>
                    )}
                  </div>

                  {canViewComp && (
                    <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-xs">
                      <div className="space-y-0.5">
                        <p className="text-muted-foreground">
                          {emp.currentRule
                            ? `${RULE_TYPE_LABELS[emp.currentRule.ruleType] ?? 'Regra'}: ${
                                emp.currentRule.ruleType === 'commission_pct'
                                  ? `${(emp.currentRule.rateBps / 100).toFixed(2)}%`
                                  : formatBRL(emp.currentRule.amountCents)
                              }`
                            : 'Sem regra cadastrada'}
                        </p>
                        {(emp.pendingAmountCents ?? 0) > 0 && (
                          <p className="font-medium text-primary">
                            Pendente: {formatBRL(emp.pendingAmountCents)}
                          </p>
                        )}
                      </div>
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    </div>
                  )}
                </Link>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Aba de Lançamentos */}
      {tab === 'entries' && canViewComp && (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Data</th>
                <th className="px-4 py-3">Funcionário</th>
                <th className="px-4 py-3">Tipo</th>
                <th className="px-4 py-3">Descrição</th>
                <th className="px-4 py-3 text-right">Valor</th>
                <th className="px-4 py-3">Situação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                    Nenhum lançamento registrado nesta loja.
                  </td>
                </tr>
              ) : (
                entries.map((item) => (
                  <tr key={item.id}>
                    <td className="whitespace-nowrap px-4 py-3">{formatDateBR(item.competenceDate)}</td>
                    <td className="px-4 py-3 font-medium">{item.employeeName ?? '—'}</td>
                    <td className="px-4 py-3">{ENTRY_TYPE_LABELS[item.entryType] ?? item.entryType}</td>
                    <td className="px-4 py-3 text-muted-foreground">{item.description}</td>
                    <td
                      className={`whitespace-nowrap px-4 py-3 text-right font-medium ${
                        item.direction === 'debit' ? 'text-destructive' : ''
                      }`}
                    >
                      {item.direction === 'debit' ? '-' : ''}
                      {formatBRL(item.totalAmountCents)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs">
                      {item.status === 'settled'
                        ? 'Fechado'
                        : item.status === 'canceled'
                          ? 'Cancelado'
                          : 'Aberto p/ acerto'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Aba de Vales */}
      {tab === 'advances' && canViewComp && (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Data</th>
                <th className="px-4 py-3">Funcionário</th>
                <th className="px-4 py-3">Tipo</th>
                <th className="px-4 py-3 text-right">Valor</th>
                <th className="px-4 py-3 text-right">Disponível</th>
                <th className="px-4 py-3">Situação</th>
                <th className="px-4 py-3 text-right">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {advances.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">
                    Nenhum vale ou adiantamento registrado.
                  </td>
                </tr>
              ) : (
                advances.map((adv) => (
                  <tr key={adv.id}>
                    <td className="whitespace-nowrap px-4 py-3">{formatDateBR(adv.competenceDate)}</td>
                    <td className="px-4 py-3 font-medium">{adv.employeeName ?? '—'}</td>
                    <td className="px-4 py-3">{ADVANCE_TYPE_LABELS[adv.advanceType] ?? adv.advanceType}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">{formatBRL(adv.amountCents)}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-medium">
                      {formatBRL(adv.availableAmountCents)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs">
                      {ADVANCE_STATUS_LABELS[adv.status] ?? adv.status}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {canPay && adv.status === 'pending_payment' && (
                          <button
                            type="button"
                            onClick={() => setPayAdvanceTarget(adv)}
                            className="rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"
                          >
                            Registrar pagamento
                          </button>
                        )}
                        {canEntries && adv.status === 'pending_payment' && (
                          <button
                            type="button"
                            onClick={() => setCancelAdvanceTarget(adv)}
                            className="rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-destructive"
                          >
                            Cancelar
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Modal: Novo funcionário */}
      {createOpen && (
        <CreateEmployeeModal
          stores={stores}
          currentStoreId={storeId}
          canViewComp={canViewComp}
          canManageAccess={canManageAccess}
          onClose={() => setCreateOpen(false)}
          onSaved={(created) => {
            setCreateOpen(false);
            const ar = created.accessResult;
            if (ar?.status === 'invite_failed' || ar?.status === 'link_failed') {
              setNotice('');
              setPartialWarning({
                employeeId: created.id,
                message: ar.message ?? 'Funcionário cadastrado, mas não foi possível concluir o acesso ao sistema agora.',
              });
            } else if (ar?.status === 'invite_sent') {
              setPartialWarning(null);
              setNotice(ar.message ?? 'Funcionário cadastrado e convite enviado por e-mail.');
            } else if (ar?.status === 'linked') {
              setPartialWarning(null);
              setNotice('Funcionário cadastrado e vinculado à conta de acesso.');
            } else {
              setPartialWarning(null);
              setNotice('Funcionário cadastrado com sucesso (sem acesso ao sistema).');
            }
            void loadData();
          }}
        />
      )}

      {/* Modal: Cancelar vale */}
      {cancelAdvanceTarget && (
        <CancelAdvanceModal
          advance={cancelAdvanceTarget}
          onClose={() => setCancelAdvanceTarget(null)}
          onDone={() => {
            setCancelAdvanceTarget(null);
            setNotice('Vale cancelado com sucesso.');
            void loadData();
          }}
        />
      )}

      {/* Modal: Lançar diária / bônus */}
      {entryModalOpen && (
        <CreateEntryModal
          employees={employees}
          onClose={() => setEntryModalOpen(false)}
          onSaved={() => {
            setEntryModalOpen(false);
            setNotice('Lançamento registrado.');
            void loadData();
          }}
        />
      )}

      {/* Modal: Registrar vale */}
      {advanceModalOpen && (
        <CreateAdvanceModal
          employees={employees}
          onClose={() => setAdvanceModalOpen(false)}
          onSaved={() => {
            setAdvanceModalOpen(false);
            setNotice('Vale registrado e enviado para Contas a pagar.');
            void loadData();
          }}
        />
      )}

      {/* Modal: Pagar vale */}
      {payAdvanceTarget && (
        <PayAdvanceModal
          advance={payAdvanceTarget}
          onClose={() => setPayAdvanceTarget(null)}
          onSaved={() => {
            setPayAdvanceTarget(null);
            setNotice('Pagamento do vale registrado no caixa.');
            void loadData();
          }}
        />
      )}
    </div>
  );
}

function ModalShell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1 hover:bg-muted" aria-label="Fechar">
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function CreateEmployeeModal({
  stores,
  currentStoreId,
  canViewComp,
  canManageAccess,
  onClose,
  onSaved,
}: {
  stores: { id: string; name: string }[];
  currentStoreId: string;
  canViewComp: boolean;
  canManageAccess: boolean;
  onClose: () => void;
  onSaved: (created: EmployeeSummary & { accessResult?: EmployeeAccessResult }) => void;
}) {
  const [fullName, setFullName] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [cpfLast4, setCpfLast4] = React.useState('');
  const [roleTitle, setRoleTitle] = React.useState('');
  const [employmentType, setEmploymentType] = React.useState<EmploymentType>('daily');
  const [hiredAt, setHiredAt] = React.useState(todayISO());
  const [notes, setNotes] = React.useState('');
  const [amountStr, setAmountStr] = React.useState('');
  const [selectedStores, setSelectedStores] = React.useState<string[]>(currentStoreId ? [currentStoreId] : []);

  // Acesso ao sistema
  const [allowAccess, setAllowAccess] = React.useState(false);
  const [accessMode, setAccessMode] = React.useState<'invite' | 'link_user' | 'link_invitation'>('invite');
  const [accessEmail, setAccessEmail] = React.useState('');
  const [accessRole, setAccessRole] = React.useState<RoleCode>('attendant');
  const [accessStoreIds, setAccessStoreIds] = React.useState<string[]>(currentStoreId ? [currentStoreId] : []);
  const [selectedUserId, setSelectedUserId] = React.useState('');
  const [selectedInvitationId, setSelectedInvitationId] = React.useState('');
  const [accessOptions, setAccessOptions] = React.useState<EmployeeAccessOptions | null>(null);
  const [loadingOptions, setLoadingOptions] = React.useState(false);

  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  React.useEffect(() => {
    if (!allowAccess || !canManageAccess) return;
    let active = true;
    setLoadingOptions(true);
    const qs = email.trim() ? `?email=${encodeURIComponent(email.trim())}` : '';
    apiClient<EmployeeAccessOptions>(`/employees/access-options${qs}`)
      .then((opts) => {
        if (!active) return;
        setAccessOptions(opts);
        if (!accessEmail && email.trim()) {
          setAccessEmail(email.trim());
        }
      })
      .catch(() => {
        if (!active) return;
        setAccessOptions(null);
      })
      .finally(() => {
        if (active) setLoadingOptions(false);
      });
    return () => {
      active = false;
    };
  }, [allowAccess, canManageAccess, email, accessEmail]);

  const toggleStore = (id: string) => {
    setSelectedStores((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAccessStore = (id: string) => {
    setAccessStoreIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (selectedStores.length === 0) {
      setErr('Selecione pelo menos uma loja vinculada.');
      return;
    }

    let accessPayload: Record<string, unknown> | undefined;
    if (allowAccess && canManageAccess) {
      if (accessMode === 'invite') {
        const targetEmail = (accessEmail || email).trim().toLowerCase();
        if (!targetEmail || !targetEmail.includes('@')) {
          setErr('Informe um e-mail válido para enviar o convite de acesso.');
          return;
        }
        if (!isTenantWideRole(accessRole) && accessStoreIds.length === 0) {
          setErr('Selecione ao menos uma loja autorizada para o acesso ao sistema.');
          return;
        }
        accessPayload = {
          mode: 'invite',
          email: targetEmail,
          roleCode: accessRole,
          storeIds: accessStoreIds,
        };
      } else if (accessMode === 'link_user') {
        if (!selectedUserId) {
          setErr('Selecione um integrante da equipe para vincular.');
          return;
        }
        accessPayload = { mode: 'link_user', userId: selectedUserId };
      } else if (accessMode === 'link_invitation') {
        if (!selectedInvitationId) {
          setErr('Selecione um convite pendente para vincular.');
          return;
        }
        accessPayload = { mode: 'link_invitation', invitationId: selectedInvitationId };
      }
    }

    setBusy(true);
    try {
      const amountCents = parseMoneyToCents(amountStr);
      const created = await apiClient<EmployeeSummary & { accessResult?: EmployeeAccessResult }>('/employees', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullName.trim(),
          roleTitle: roleTitle.trim(),
          employmentType,
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
          cpfLast4: cpfLast4.trim() || undefined,
          hiredAt,
          notes: notes.trim() || undefined,
          storeIds: selectedStores,
          primaryStoreId: selectedStores[0],
          ...(canViewComp && amountCents > 0
            ? {
                initialRule: {
                  ruleType:
                    employmentType === 'monthly'
                      ? 'monthly_salary'
                      : employmentType === 'hourly'
                        ? 'hourly_rate'
                        : 'daily_rate',
                  amountCents,
                  validFrom: hiredAt,
                },
              }
            : {}),
          ...(accessPayload ? { access: accessPayload } : {}),
        }),
      });
      onSaved(created);
    } catch (error: any) {
      setErr(error?.message ?? 'Erro ao cadastrar funcionário.');
    } finally {
      setBusy(false);
    }
  };

  const suggestedMembers = (accessOptions?.members ?? []).filter((m) => m.emailMatch);
  const suggestedInvites = (accessOptions?.invitations ?? []).filter((i) => i.emailMatch);
  const availableRoles = accessOptions?.roles ?? [
    { code: 'attendant' as RoleCode, name: TEAM_ROLE_LABELS.attendant },
    { code: 'cashier' as RoleCode, name: TEAM_ROLE_LABELS.cashier },
    { code: 'kitchen' as RoleCode, name: TEAM_ROLE_LABELS.kitchen },
    { code: 'manager' as RoleCode, name: TEAM_ROLE_LABELS.manager },
    { code: 'admin' as RoleCode, name: TEAM_ROLE_LABELS.admin },
    { code: 'driver' as RoleCode, name: TEAM_ROLE_LABELS.driver },
  ];

  return (
    <ModalShell title="Novo funcionário" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-5">
        {err && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p>}

        {/* 1. Dados pessoais */}
        <section className="space-y-3 rounded-xl border border-border/80 p-3.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Dados pessoais</h3>
          <div>
            <label className="mb-1 block text-xs font-medium">Nome completo *</label>
            <input
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              placeholder="Ex.: Maria Oliveira"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium">Telefone (opcional)</label>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                placeholder="(11) 99999-9999"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">E-mail de contato (opcional)</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                placeholder="nome@exemplo.com"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Últimos 4 dígitos do CPF (opcional)</label>
            <input
              maxLength={4}
              inputMode="numeric"
              value={cpfLast4}
              onChange={(e) => setCpfLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
              className="w-full max-w-[140px] rounded-lg border border-border bg-background px-3 py-2 text-sm"
              placeholder="0000"
            />
          </div>
        </section>

        {/* 2. Dados profissionais */}
        <section className="space-y-3 rounded-xl border border-border/80 p-3.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Dados profissionais</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium">Cargo / função *</label>
              <input
                required
                value={roleTitle}
                onChange={(e) => setRoleTitle(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                placeholder="Ex.: Cozinheira"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Formato</label>
              <select
                value={employmentType}
                onChange={(e) => setEmploymentType(e.target.value as EmploymentType)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="daily">Diarista</option>
                <option value="monthly">Mensalista</option>
                <option value="hourly">Horista</option>
                <option value="commission">Comissionado</option>
                <option value="mixed">Fixo + variável</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium">Data de início *</label>
              <input
                type="date"
                required
                value={hiredAt}
                onChange={(e) => setHiredAt(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Observações (opcional)</label>
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                placeholder="Ex.: Turno da noite"
              />
            </div>
          </div>
        </section>

        {/* 3. Lojas vinculadas */}
        <section className="space-y-2 rounded-xl border border-border/80 p-3.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Lojas vinculadas *</h3>
          <div className="flex flex-wrap gap-2">
            {stores.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => toggleStore(s.id)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  selectedStores.includes(s.id)
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border text-muted-foreground'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
        </section>

        {/* 4. Remuneração */}
        {canViewComp && (
          <section className="space-y-2 rounded-xl border border-border/80 p-3.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Remuneração</h3>
            <div>
              <label className="mb-1 block text-xs font-medium">
                Valor combinado inicial ({employmentType === 'monthly' ? 'salário mensal' : employmentType === 'hourly' ? 'valor/hora' : 'valor/diária'})
              </label>
              <input
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                placeholder="Ex.: 100,00 (opcional)"
              />
            </div>
          </section>
        )}

        {/* 5. Acesso ao sistema */}
        <section className="space-y-3 rounded-xl border border-border/80 p-3.5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Acesso ao sistema</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {allowAccess
                  ? 'Escolha enviar um convite ou vincular uma conta da equipe já existente.'
                  : 'Opcional. Funcionários sem acesso não precisam de e-mail nem senha.'}
              </p>
            </div>
            {canManageAccess && (
              <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={allowAccess}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setAllowAccess(checked);
                    if (checked && !accessEmail && email.trim()) {
                      setAccessEmail(email.trim());
                    }
                    if (checked && accessStoreIds.length === 0) {
                      setAccessStoreIds(selectedStores.length > 0 ? selectedStores : currentStoreId ? [currentStoreId] : []);
                    }
                  }}
                />
                Permitir acesso ao sistema
              </label>
            )}
          </div>

          {!canManageAccess && (
            <p className="text-xs text-muted-foreground">
              Apenas proprietários e administradores podem conceder ou vincular acesso ao sistema.
            </p>
          )}

          {allowAccess && canManageAccess && (
            <div className="space-y-3 border-t border-border/60 pt-3">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setAccessMode('invite')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                    accessMode === 'invite' ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                  }`}
                >
                  Enviar convite por e-mail
                </button>
                <button
                  type="button"
                  onClick={() => setAccessMode('link_user')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                    accessMode === 'link_user' ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                  }`}
                >
                  Vincular conta existente
                </button>
                {(accessOptions?.invitations?.length ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => setAccessMode('link_invitation')}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                      accessMode === 'link_invitation' ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                    }`}
                  >
                    Vincular convite pendente
                  </button>
                )}
              </div>

              {loadingOptions && (
                <p className="text-xs text-muted-foreground">Carregando opções de equipe...</p>
              )}

              {accessMode === 'invite' && (
                <div className="space-y-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium">E-mail de acesso *</label>
                    <input
                      type="email"
                      required
                      value={accessEmail}
                      onChange={(e) => setAccessEmail(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                      placeholder="colaborador@empresa.com.br"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Perfil e permissões *</label>
                    <select
                      value={accessRole}
                      onChange={(e) => setAccessRole(e.target.value as RoleCode)}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                    >
                      {availableRoles.map((r) => (
                        <option key={r.code} value={r.code}>{r.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium">
                      Lojas autorizadas {!isTenantWideRole(accessRole) ? '*' : ''}
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {stores.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => toggleAccessStore(s.id)}
                          className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                            accessStoreIds.includes(s.id)
                              ? 'border-primary bg-primary/10 text-primary'
                              : 'border-border text-muted-foreground'
                          }`}
                        >
                          {s.name}
                        </button>
                      ))}
                    </div>
                    {isTenantWideRole(accessRole) && (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        Proprietários e administradores possuem acesso administrativo a todas as unidades.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {accessMode === 'link_user' && (
                <div className="space-y-2">
                  {suggestedMembers[0] && (
                    <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5 text-xs text-sky-800 dark:text-sky-200">
                      Sugestão encontrada pelo mesmo e-mail (confirme manualmente abaixo):{' '}
                      <strong>{suggestedMembers[0].fullName}</strong> ({suggestedMembers[0].email})
                    </div>
                  )}
                  <label className="mb-1 block text-xs font-medium">Integrante da equipe</label>
                  {(accessOptions?.members?.length ?? 0) === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Não há contas disponíveis sem vínculo nesta empresa. Você pode enviar um convite por e-mail.
                    </p>
                  ) : (
                    <select
                      value={selectedUserId}
                      onChange={(e) => setSelectedUserId(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                    >
                      <option value="">Selecione um integrante...</option>
                      {(accessOptions?.members ?? []).map((m) => (
                        <option key={m.userId} value={m.userId}>
                          {m.emailMatch ? '★ Sugestão: ' : ''}
                          {m.fullName} — {m.email} ({m.roleName})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              {accessMode === 'link_invitation' && (
                <div className="space-y-2">
                  {suggestedInvites[0] && (
                    <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5 text-xs text-sky-800 dark:text-sky-200">
                      Convite pendente encontrado com o mesmo e-mail: <strong>{suggestedInvites[0].email}</strong>
                    </div>
                  )}
                  <label className="mb-1 block text-xs font-medium">Convite pendente</label>
                  <select
                    value={selectedInvitationId}
                    onChange={(e) => setSelectedInvitationId(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                  >
                    <option value="">Selecione um convite...</option>
                    {(accessOptions?.invitations ?? []).map((inv) => (
                      <option key={inv.invitationId} value={inv.invitationId}>
                        {inv.emailMatch ? '★ Sugestão: ' : ''}
                        {inv.email} ({inv.roleName})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}
        </section>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">
            Cancelar
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
          >
            <Plus className="h-4 w-4" />
            {busy ? 'Salvando...' : allowAccess && accessMode === 'invite' ? 'Cadastrar e convidar' : 'Salvar'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function CancelAdvanceModal({
  advance,
  onClose,
  onDone,
}: {
  advance: EmployeeAdvance;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 3) {
      setErr('Informe o motivo com pelo menos 3 caracteres.');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await apiClient(`/employees/advances/${advance.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() }),
      });
      onDone();
    } catch (error: any) {
      setErr(error?.message ?? 'Erro ao cancelar vale.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="Cancelar vale" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Confirmar cancelamento do vale de <strong>{formatBRL(advance.amountCents)}</strong> ({advance.employeeName ?? 'Funcionário'}).
        </p>
        {err && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p>}
        <div>
          <label className="mb-1 block text-xs font-medium">Motivo do cancelamento *</label>
          <input
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Ex.: Lançado em duplicidade"
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">Voltar</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-destructive px-4 py-2 text-sm font-medium text-destructive-foreground disabled:opacity-60">
            {busy ? 'Cancelando...' : 'Confirmar cancelamento'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function CreateEntryModal({
  employees,
  onClose,
  onSaved,
}: {
  employees: EmployeeSummary[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [employeeId, setEmployeeId] = React.useState(employees[0]?.id ?? '');
  const [entryType, setEntryType] = React.useState('daily_work');
  const [competenceDate, setCompetenceDate] = React.useState(todayISO());
  const [amountStr, setAmountStr] = React.useState('100,00');
  const [description, setDescription] = React.useState('Diária trabalhada');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const unitAmountCents = parseMoneyToCents(amountStr);
    if (!employeeId || unitAmountCents <= 0) {
      setErr('Selecione um funcionário e informe um valor maior que zero.');
      return;
    }
    setBusy(true);
    try {
      const entryPayload = {
        employeeId,
        entryType,
        competenceDate,
        quantity: 1,
        unitAmountCents,
        description,
      };
      await apiClient('/employees/entries', {
        method: 'POST',
        body: JSON.stringify({
          ...entryPayload,
          idempotencyKey: getIntentIdempotencyKey('emp_entry', entryPayload),
        }),
      });
      clearIntentIdempotencyKey('emp_entry');
      onSaved();
    } catch (error: any) {
      setErr(error?.message ?? 'Erro ao salvar lançamento.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="Lançar diária, bônus ou desconto" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        {err && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p>}
        <div>
          <label className="mb-1 block text-xs font-medium">Funcionário</label>
          <select
            required
            value={employeeId}
            onChange={(e) => setEmployeeId(e.target.value)}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          >
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>{emp.fullName}</option>
            ))}
          </select>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium">Tipo</label>
            <select
              value={entryType}
              onChange={(e) => setEntryType(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            >
              <option value="daily_work">Diária</option>
              <option value="hourly_work">Horas trabalhadas</option>
              <option value="monthly_salary">Salário mensal</option>
              <option value="bonus">Bonificação</option>
              <option value="commission">Comissão</option>
              <option value="reimbursement">Reembolso</option>
              <option value="benefit">Benefício</option>
              <option value="deduction">Desconto</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Data</label>
            <input
              type="date"
              required
              value={competenceDate}
              onChange={(e) => setCompetenceDate(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            />
          </div>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium">Valor (R$)</label>
          <input
            required
            value={amountStr}
            onChange={(e) => setAmountStr(e.target.value)}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium">Descrição</label>
          <input
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">
            Cancelar
          </button>
          <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
            {busy ? 'Salvando...' : 'Salvar lançamento'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function CreateAdvanceModal({
  employees,
  onClose,
  onSaved,
}: {
  employees: EmployeeSummary[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [employeeId, setEmployeeId] = React.useState(employees[0]?.id ?? '');
  const [advanceType, setAdvanceType] = React.useState('advance');
  const [deductible, setDeductible] = React.useState(true);
  const [amountStr, setAmountStr] = React.useState('100,00');
  const [date, setDate] = React.useState(todayISO());
  const [description, setDescription] = React.useState('Adiantamento salarial');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const amountCents = parseMoneyToCents(amountStr);
    if (!employeeId || amountCents <= 0) {
      setErr('Selecione um funcionário e informe um valor válido.');
      return;
    }
    setBusy(true);
    try {
      const advPayload = {
        employeeId,
        advanceType,
        deductible,
        amountCents,
        competenceDate: date,
        dueDate: date,
        description,
      };
      await apiClient('/employees/advances', {
        method: 'POST',
        body: JSON.stringify({
          ...advPayload,
          idempotencyKey: getIntentIdempotencyKey('emp_advance', advPayload),
        }),
      });
      clearIntentIdempotencyKey('emp_advance');
      onSaved();
    } catch (error: any) {
      setErr(error?.message ?? 'Erro ao registrar vale.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="Registrar vale / adiantamento" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-xs text-muted-foreground">
          O vale entra como saída de caixa quando pago e pode ser abatido no próximo acerto sem duplicar despesa.
        </p>
        {err && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p>}
        <div>
          <label className="mb-1 block text-xs font-medium">Funcionário</label>
          <select
            required
            value={employeeId}
            onChange={(e) => setEmployeeId(e.target.value)}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          >
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>{emp.fullName}</option>
            ))}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium">Valor (R$)</label>
            <input required value={amountStr} onChange={(e) => setAmountStr(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Data</label>
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
          </div>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium">Tipo</label>
          <select value={advanceType} onChange={(e) => {
            const val = e.target.value;
            setAdvanceType(val);
            if (val === 'reimbursement_advance') setDeductible(false);
            if (val === 'advance') setDeductible(true);
          }} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm">
            <option value="advance">Vale salarial</option>
            <option value="benefit_advance">Adiantamento de benefício</option>
            <option value="reimbursement_advance">Reembolso antecipado</option>
          </select>
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={deductible} onChange={(e) => setDeductible(e.target.checked)} />
          Descontar este valor no próximo acerto
        </label>
        <div>
          <label className="mb-1 block text-xs font-medium">Descrição</label>
          <input required value={description} onChange={(e) => setDescription(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">Cancelar</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
            {busy ? 'Salvando...' : 'Registrar vale'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function PayAdvanceModal({
  advance,
  onClose,
  onSaved,
}: {
  advance: EmployeeAdvance;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [paymentMethod, setPaymentMethod] = React.useState('pix');
  const [proofRef, setProofRef] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const payAdvPayload = {
        advanceId: advance.id,
        amountCents: advance.amountCents,
        paymentMethod,
        proofReference: proofRef || null,
      };
      await apiClient(`/employees/advances/${advance.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          amountCents: advance.amountCents,
          paymentMethod,
          proofReference: proofRef || undefined,
          idempotencyKey: getIntentIdempotencyKey('emp_pay_advance', payAdvPayload),
        }),
      });
      clearIntentIdempotencyKey('emp_pay_advance');
      onSaved();
    } catch (error: any) {
      setErr(error?.message ?? 'Erro ao registrar pagamento do vale.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="Pagar vale" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm">
          Confirmar pagamento de <strong>{formatBRL(advance.amountCents)}</strong> para <strong>{advance.employeeName}</strong>.
        </p>
        {err && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p>}
        <div>
          <label className="mb-1 block text-xs font-medium">Forma de pagamento</label>
          <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm">
            <option value="pix">Pix</option>
            <option value="cash">Dinheiro</option>
            <option value="bank_transfer">Transferência</option>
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
            {busy ? 'Confirmando...' : 'Confirmar pagamento'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

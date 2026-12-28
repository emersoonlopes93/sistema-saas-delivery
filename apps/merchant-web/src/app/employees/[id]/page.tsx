'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  KeyRound,
  Link2,
  MailPlus,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldOff,
  Unlink,
  UserMinus,
  Wallet,
  X,
} from 'lucide-react';
import { Permissions } from '@saas/permissions';
import {
  isTenantWideRole,
  TEAM_ROLE_LABELS,
  type EmployeeAccessOptions,
  type EmployeeAdvance,
  type EmployeeCompensationRule,
  type EmployeeEntry,
  type EmployeeSettlement,
  type EmployeeSummary,
  type RoleCode,
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import {
  ADVANCE_STATUS_LABELS,
  EMPLOYEE_ACCESS_STATUS_LABELS,
  EMPLOYEE_ACCESS_STATUS_STYLES,
  EMPLOYEE_STATUS_LABELS,
  EMPLOYEE_STATUS_STYLES,
  EMPLOYMENT_TYPE_LABELS,
  ENTRY_TYPE_LABELS,
  formatBRL,
  formatDateBR,
  formatDateTimeBR,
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

function ModalShell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl">
        <div className="mb-4 flex items-center justify-between gap-2">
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

export default function EmployeeDetailPage() {
  const params = useParams<{ id: string }>();
  const { storeId, stores, role: actorRole, can } = useMerchantAdmin();
  const [data, setData] = React.useState<DetailResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  // Regras
  const [ruleOpen, setRuleOpen] = React.useState(false);
  const [ruleType, setRuleType] = React.useState('daily_rate');
  const [ruleAmount, setRuleAmount] = React.useState('');
  const [ruleValidFrom, setRuleValidFrom] = React.useState(todayISO());
  const [savingRule, setSavingRule] = React.useState(false);

  // Edição cadastral (sem UUID técnico!)
  const [editOpen, setEditOpen] = React.useState(false);
  const [editName, setEditName] = React.useState('');
  const [editRole, setEditRole] = React.useState('');
  const [editPhone, setEditPhone] = React.useState('');
  const [editEmail, setEditEmail] = React.useState('');
  const [editStatus, setEditStatus] = React.useState('active');
  const [editNotes, setEditNotes] = React.useState('');
  const [editStoreIds, setEditStoreIds] = React.useState<string[]>([]);
  const [savingEdit, setSavingEdit] = React.useState(false);

  // Modais de Acesso ao sistema
  const [grantOpen, setGrantOpen] = React.useState(false);
  const [permOpen, setPermOpen] = React.useState(false);
  const [revokeOpen, setRevokeOpen] = React.useState(false);
  const [cancelInviteOpen, setCancelInviteOpen] = React.useState(false);
  const [resendInviteOpen, setResendInviteOpen] = React.useState(false);
  const [unlinkOpen, setUnlinkOpen] = React.useState(false);
  const [offboardOpen, setOffboardOpen] = React.useState(false);
  const [actionBusy, setActionBusy] = React.useState(false);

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
      setNotice('Regra de remuneração atualizada.');
      await load();
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível salvar regra.');
    } finally {
      setSavingRule(false);
    }
  };

  if (loading) {
    return <div className="mx-auto max-w-5xl p-6 text-sm text-muted-foreground">Carregando ficha do funcionário...</div>;
  }

  if (!data) {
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
  const access = employee.access;
  const accessStatus = access?.status ?? 'none';
  const canApprove = can(Permissions.EMPLOYEES_SETTLEMENTS_APPROVE);
  const canManage = can(Permissions.EMPLOYEES_MANAGE);
  const canManageAccess = can(Permissions.TENANT_MEMBERS_MANAGE);
  const canModifyLinkedOwner = actorRole === 'owner' || !access?.isOwner;

  const openEditModal = () => {
    setEditName(employee.fullName);
    setEditRole(employee.roleTitle);
    setEditPhone(employee.phone ?? '');
    setEditEmail(employee.email ?? '');
    setEditStatus(employee.status);
    setEditNotes(employee.notes ?? '');
    setEditStoreIds(employee.stores.map((s) => s.storeId));
    setEditOpen(true);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editStoreIds.length === 0) {
      setError('Selecione pelo menos uma loja vinculada.');
      return;
    }
    setSavingEdit(true);
    setError('');
    try {
      await apiClient(`/employees/${employee.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: editName.trim(),
          roleTitle: editRole.trim(),
          phone: editPhone.trim() || null,
          email: editEmail.trim() || null,
          status: editStatus,
          notes: editNotes.trim() || null,
          storeIds: editStoreIds,
          primaryStoreId: editStoreIds[0],
        }),
      });
      setEditOpen(false);
      setNotice('Dados cadastrais atualizados.');
      await load();
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível atualizar o funcionário.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCancelInvite = async () => {
    setActionBusy(true);
    setError('');
    try {
      await apiClient(`/employees/${employee.id}/access/invitation`, { method: 'DELETE' });
      setCancelInviteOpen(false);
      setNotice('Convite pendente cancelado e desvinculado do cadastro.');
      await load();
    } catch (err: any) {
      setCancelInviteOpen(false);
      setError(err?.message ?? 'Não foi possível cancelar o convite.');
      await load();
    } finally {
      setActionBusy(false);
    }
  };

  const handleResendInvite = async () => {
    if (!access?.email || !access.roleCode) return;
    setActionBusy(true);
    setError('');
    try {
      await apiClient(`/employees/${employee.id}/access/invite`, {
        method: 'POST',
        body: JSON.stringify({
          email: access.email,
          roleCode: access.roleCode,
          storeIds: access.storeIds,
          replacePendingInvitation: true,
        }),
      });
      setResendInviteOpen(false);
      setNotice(`Novo convite enviado para ${access.email}. O link anterior foi cancelado.`);
      await load();
    } catch (err: any) {
      setResendInviteOpen(false);
      setError(err?.message ?? 'Não foi possível reenviar o convite.');
      await load();
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmRevoke = async () => {
    setActionBusy(true);
    setError('');
    try {
      await apiClient(`/employees/${employee.id}/access/revoke`, { method: 'POST' });
      setRevokeOpen(false);
      setNotice('Acesso ao sistema revogado. O cadastro administrativo e o histórico financeiro foram preservados.');
      await load();
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível revogar o acesso.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleReactivateAccess = async () => {
    if (!access?.roleCode) return;
    setActionBusy(true);
    setError('');
    try {
      const targetRole = access.roleCode === 'super_admin' ? 'admin' : access.roleCode;
      const targetStores = isTenantWideRole(targetRole)
        ? []
        : employee.stores.map((s) => s.storeId);
      await apiClient(`/employees/${employee.id}/access`, {
        method: 'PATCH',
        body: JSON.stringify({
          roleCode: targetRole,
          storeIds: targetStores,
          status: 'active',
        }),
      });
      setNotice('Acesso ao sistema reativado.');
      await load();
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível reativar o acesso. Ajuste as lojas em Alterar permissões.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmUnlink = async () => {
    setActionBusy(true);
    setError('');
    try {
      await apiClient(`/employees/${employee.id}/access/link`, { method: 'DELETE' });
      setUnlinkOpen(false);
      setNotice('Vínculo entre o cadastro do funcionário e a conta de usuário removido. A conta em Equipe e acessos não foi excluída.');
      await load();
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível desvincular a conta.');
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Link href="/employees" className="mb-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-3.5 w-3.5" /> Funcionários
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold">{employee.fullName}</h1>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${EMPLOYEE_STATUS_STYLES[employee.status] ?? 'bg-muted text-muted-foreground'}`}>
              {EMPLOYEE_STATUS_LABELS[employee.status] ?? employee.status}
            </span>
            <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${EMPLOYEE_ACCESS_STATUS_STYLES[accessStatus] ?? 'bg-muted text-muted-foreground'}`}>
              <KeyRound className="h-3 w-3" />
              {EMPLOYEE_ACCESS_STATUS_LABELS[accessStatus] ?? 'Sem acesso'}
            </span>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {employee.roleTitle} · {EMPLOYMENT_TYPE_LABELS[employee.employmentType] ?? employee.employmentType} · Desde {formatDateBR(employee.hiredAt)}
            {employee.terminatedAt ? ` · Desligado em ${formatDateBR(employee.terminatedAt)}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage && (
            <button
              type="button"
              onClick={openEditModal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium hover:bg-muted"
            >
              Editar cadastro
            </button>
          )}
          {canManage && employee.status !== 'inactive' && (
            <button
              type="button"
              onClick={() => setOffboardOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/40 bg-card px-3 py-2 text-sm font-medium text-destructive hover:bg-destructive/10"
            >
              <UserMinus className="h-4 w-4" /> Desligar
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

      {notice && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label="Fechar aviso">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {employee.status === 'inactive' && accessStatus === 'active' && (
        <div className="flex flex-col gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>Atenção: este funcionário está desligado, mas ainda possui acesso ativo ao sistema.</span>
          </div>
          {canManageAccess && canModifyLinkedOwner && (
            <button
              type="button"
              onClick={() => setRevokeOpen(true)}
              className="shrink-0 rounded-lg bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground"
            >
              Revogar acesso agora
            </button>
          )}
        </div>
      )}

      {employee.hasDriverProfileWarning && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Este funcionário também está vinculado a uma conta de entregador. Verifique para não duplicar pagamentos entre Entregas e Funcionários.</span>
        </div>
      )}

      {/* Resumo cadastral */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <p className="text-xs text-muted-foreground">Telefone</p>
          <p className="mt-1 font-medium">{employee.phone || '—'}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <p className="text-xs text-muted-foreground">E-mail de contato</p>
          <p className="mt-1 font-medium">{employee.email || '—'}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <p className="text-xs text-muted-foreground">Lojas vinculadas</p>
          <p className="mt-1 font-medium">{employee.stores.map((s) => s.storeName).join(', ') || '—'}</p>
        </div>
      </div>

      {/* Seção: Acesso ao sistema */}
      <section className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" />
              <h2 className="font-semibold">Acesso ao sistema</h2>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${EMPLOYEE_ACCESS_STATUS_STYLES[accessStatus] ?? 'bg-muted text-muted-foreground'}`}>
                {EMPLOYEE_ACCESS_STATUS_LABELS[accessStatus] ?? 'Sem acesso'}
              </span>
            </div>

            {accessStatus === 'none' && (
              <p className="text-sm text-muted-foreground">
                Este funcionário não possui conta de acesso ao sistema. O cadastro administrativo e financeiro funciona normalmente sem login.
              </p>
            )}

            {accessStatus === 'invite_pending' && (
              <div className="space-y-1 text-sm text-muted-foreground">
                <p>
                  Convite pendente enviado para <strong className="text-foreground">{access?.email}</strong>
                  {access?.roleName ? ` · Perfil: ${access.roleName}` : ''}.
                </p>
                <p className="text-xs">
                  Validade: {formatDateTimeBR(access?.invitationExpiresAt)}
                  {access?.stores && access.stores.length > 0
                    ? ` · Lojas: ${access.stores.map((s) => s.name).join(', ')}`
                    : ''}
                </p>
              </div>
            )}

            {(accessStatus === 'active' || accessStatus === 'blocked') && (
              <div className="space-y-1 text-sm text-muted-foreground">
                <p>
                  Conta vinculada: <strong className="text-foreground">{access?.email || '—'}</strong>
                  {access?.roleName ? ` · Perfil: ${access.roleName}` : ''}
                </p>
                {accessStatus === 'active' && (
                  <p className="text-xs">
                    {access?.roleCode && isTenantWideRole(access.roleCode)
                      ? 'Acesso administrativo a todas as unidades da empresa.'
                      : access?.stores && access.stores.length > 0
                        ? `Lojas autorizadas: ${access.stores.map((s) => s.name).join(', ')}`
                        : 'Nenhuma loja autorizada.'}
                  </p>
                )}
                {accessStatus === 'blocked' && (
                  <p className="text-xs text-destructive">
                    O acesso operacional desta conta está bloqueado/revogado. O cadastro e o histórico financeiro permanecem preservados.
                  </p>
                )}
              </div>
            )}
          </div>

              {access?.hasLinkConflict && (
                <div className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200">
                  <strong>Atenção — conflito de vínculo:</strong>{' '}
                  {access.linkConflictMessage ||
                    'O convite foi aceito e concedeu acesso ao sistema, mas o vínculo automático precisou de revisão manual.'}
                </div>
              )}

              {canManageAccess && (
            <div className="flex flex-wrap gap-2">
              {accessStatus === 'none' && !access?.hasLinkConflict && (
                <button
                  type="button"
                  onClick={() => setGrantOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground"
                >
                  <MailPlus className="h-3.5 w-3.5" /> Conceder acesso ao sistema
                </button>
              )}

              {accessStatus === 'invite_pending' && (
                <>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setResendInviteOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-60"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Substituir e reenviar convite
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setCancelInviteOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/40 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-60"
                  >
                    <X className="h-3.5 w-3.5" /> Cancelar convite
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setUnlinkOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted disabled:opacity-60"
                  >
                    <Unlink className="h-3.5 w-3.5" /> Desvincular cadastro
                  </button>
                </>
              )}

              {accessStatus === 'active' && !access?.hasLinkConflict && (
                <>
                  <button
                    type="button"
                    disabled={!canModifyLinkedOwner}
                    onClick={() => setPermOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
                  >
                    Alterar permissões
                  </button>
                  <button
                    type="button"
                    disabled={!canModifyLinkedOwner}
                    onClick={() => setRevokeOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/40 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
                  >
                    <ShieldOff className="h-3.5 w-3.5" /> Revogar acesso
                  </button>
                  <button
                    type="button"
                    onClick={() => setUnlinkOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted"
                  >
                    <Unlink className="h-3.5 w-3.5" /> Desvincular cadastro
                  </button>
                </>
              )}

              {access?.hasLinkConflict && (
                <>
                  {accessStatus === 'active' && (
                    <button
                      type="button"
                      disabled={!canModifyLinkedOwner}
                      onClick={() => setRevokeOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/40 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
                    >
                      <ShieldOff className="h-3.5 w-3.5" /> Revogar acesso
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setUnlinkOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted"
                  >
                    <Unlink className="h-3.5 w-3.5" /> Desvincular cadastro
                  </button>
                </>
              )}

              {accessStatus === 'blocked' && !access?.hasLinkConflict && (
                <>
                  <button
                    type="button"
                    disabled={actionBusy || !canModifyLinkedOwner}
                    onClick={() => void handleReactivateAccess()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                  >
                    Reativar acesso
                  </button>
                  <button
                    type="button"
                    disabled={!canModifyLinkedOwner}
                    onClick={() => setPermOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
                  >
                    Alterar permissões
                  </button>
                  <button
                    type="button"
                    onClick={() => setUnlinkOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted"
                  >
                    <Unlink className="h-3.5 w-3.5" /> Desvincular cadastro
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {canManageAccess && access?.isOwner && actorRole !== 'owner' && (
          <p className="mt-2 text-xs text-muted-foreground">
            Apenas proprietários podem alterar ou revogar o acesso de outro proprietário.
          </p>
        )}
        {!canManageAccess && (
          <p className="mt-2 text-xs text-muted-foreground">
            Apenas proprietários e administradores podem alterar o acesso ao sistema.
          </p>
        )}
      </section>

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

      {/* Modal: Editar cadastro administrativo */}
      {editOpen && (
        <ModalShell title="Editar cadastro" onClose={() => setEditOpen(false)}>
          <form onSubmit={handleSaveEdit} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-medium">Nome completo *</label>
              <input required value={editName} onChange={(e) => setEditName(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium">Cargo / função *</label>
                <input required value={editRole} onChange={(e) => setEditRole(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">Situação</label>
                <select value={editStatus} onChange={(e) => setEditStatus(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm">
                  <option value="active">Ativo</option>
                  <option value="on_leave">Afastado</option>
                  <option value="inactive">Desligado</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium">Telefone</label>
                <input value={editPhone} onChange={(e) => setEditPhone(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">E-mail de contato</label>
                <input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
              </div>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium">Lojas vinculadas *</label>
              <div className="flex flex-wrap gap-2">
                {stores.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() =>
                      setEditStoreIds((prev) =>
                        prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id],
                      )
                    }
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                      editStoreIds.includes(s.id) ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Observações</label>
              <textarea value={editNotes} onChange={(e) => setEditNotes(e.target.value)} rows={2} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
            </div>
            <p className="text-xs text-muted-foreground">
              Para gerenciar login, convites, permissões ou vincular conta, use a seção <strong>Acesso ao sistema</strong> na ficha do funcionário.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditOpen(false)} className="rounded-lg border border-border px-4 py-2 text-sm">Cancelar</button>
              <button type="submit" disabled={savingEdit} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
                {savingEdit ? 'Salvando...' : 'Salvar alterações'}
              </button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Modal: Conceder acesso */}
      {grantOpen && (
        <GrantAccessModal
          employee={employee}
          stores={stores}
          onClose={() => setGrantOpen(false)}
          onDone={(msg) => {
            setGrantOpen(false);
            setNotice(msg);
            void load();
          }}
        />
      )}

      {/* Modal: Alterar permissões */}
      {permOpen && access && (
        <EditPermissionsModal
          employee={employee}
          stores={stores}
          actorRole={actorRole}
          onClose={() => setPermOpen(false)}
          onDone={(msg) => {
            setPermOpen(false);
            setNotice(msg);
            void load();
          }}
        />
      )}

      {/* Modal: Revogar acesso */}
      {revokeOpen && (
        <ModalShell title="Revogar acesso ao sistema" onClose={() => setRevokeOpen(false)}>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Tem certeza que deseja revogar o acesso operacional de <strong className="text-foreground">{employee.fullName}</strong>?
            </p>
            <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
              O cadastro administrativo, lançamentos, vales, acertos e registros financeiros permanecerão <strong>integralmente preservados</strong>.
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setRevokeOpen(false)} className="rounded-lg border border-border px-4 py-2 text-sm">Cancelar</button>
              <button type="button" disabled={actionBusy} onClick={() => void handleConfirmRevoke()} className="rounded-lg bg-destructive px-4 py-2 text-sm font-medium text-destructive-foreground disabled:opacity-60">
                {actionBusy ? 'Revogando...' : 'Confirmar revogação'}
              </button>
            </div>
          </div>
        </ModalShell>
      )}

      {/* Modal: Substituir e reenviar convite */}
      {resendInviteOpen && access && (
        <ModalShell title="Substituir e reenviar convite" onClose={() => setResendInviteOpen(false)}>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              O convite pendente anterior enviado para <strong className="text-foreground">{access.email}</strong> será cancelado e um novo link de acesso será enviado por e-mail.
            </p>
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
              Se o colaborador já tiver acabado de aceitar o convite anterior, esta operação será bloqueada para evitar inconsistências.
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setResendInviteOpen(false)} className="rounded-lg border border-border px-4 py-2 text-sm">Voltar</button>
              <button type="button" disabled={actionBusy} onClick={() => void handleResendInvite()} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60">
                {actionBusy ? 'Enviando...' : 'Confirmar reenvio'}
              </button>
            </div>
          </div>
        </ModalShell>
      )}

      {/* Modal: Cancelar convite */}
      {cancelInviteOpen && access && (
        <ModalShell title="Cancelar convite pendente" onClose={() => setCancelInviteOpen(false)}>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Tem certeza que deseja cancelar o convite enviado para <strong className="text-foreground">{access.email}</strong>?
            </p>
            <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
              O link do convite será invalidado imediatamente. O cadastro administrativo e o histórico financeiro de <strong>{employee.fullName}</strong> serão preservados.
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCancelInviteOpen(false)} className="rounded-lg border border-border px-4 py-2 text-sm">Voltar</button>
              <button type="button" disabled={actionBusy} onClick={() => void handleCancelInvite()} className="rounded-lg bg-destructive px-4 py-2 text-sm font-medium text-destructive-foreground disabled:opacity-60">
                {actionBusy ? 'Cancelando...' : 'Confirmar cancelamento'}
              </button>
            </div>
          </div>
        </ModalShell>
      )}

      {/* Modal: Desvincular cadastro */}
      {unlinkOpen && (
        <ModalShell title="Desvincular cadastro" onClose={() => setUnlinkOpen(false)}>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Esta ação apenas remove a ligação entre o cadastro administrativo de <strong className="text-foreground">{employee.fullName}</strong> e {accessStatus === 'invite_pending' ? 'o convite pendente' : 'a conta de acesso'} em Equipe e acessos.
            </p>
            <p className="text-xs text-muted-foreground">
              {accessStatus === 'invite_pending'
                ? 'O convite continuará pendente em Equipe e acessos (para invalidá-lo, use "Cancelar convite").'
                : 'O acesso do usuário não será revogado (para bloqueá-lo, use "Revogar acesso").'}{' '}
              O histórico financeiro do funcionário será preservado.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setUnlinkOpen(false)} className="rounded-lg border border-border px-4 py-2 text-sm">Cancelar</button>
              <button type="button" disabled={actionBusy} onClick={() => void handleConfirmUnlink()} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60">
                {actionBusy ? 'Desvinculando...' : 'Confirmar desvínculo'}
              </button>
            </div>
          </div>
        </ModalShell>
      )}

      {/* Modal: Desligar funcionário */}
      {offboardOpen && (
        <OffboardEmployeeModal
          employee={employee}
          canManageAccess={canManageAccess && canModifyLinkedOwner}
          onClose={() => setOffboardOpen(false)}
          onDone={(msg) => {
            setOffboardOpen(false);
            setNotice(msg);
            void load();
          }}
        />
      )}
    </div>
  );
}

function GrantAccessModal({
  employee,
  stores,
  onClose,
  onDone,
}: {
  employee: EmployeeSummary;
  stores: { id: string; name: string }[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [mode, setMode] = React.useState<'invite' | 'link_user' | 'link_invitation'>('invite');
  const [email, setEmail] = React.useState(employee.email ?? '');
  const [roleCode, setRoleCode] = React.useState<RoleCode>('attendant');
  const [selectedStoreIds, setSelectedStoreIds] = React.useState<string[]>(employee.stores.map((s) => s.storeId));
  const [selectedUserId, setSelectedUserId] = React.useState('');
  const [selectedInvitationId, setSelectedInvitationId] = React.useState('');
  const [options, setOptions] = React.useState<EmployeeAccessOptions | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  React.useEffect(() => {
    let active = true;
    const qs = new URLSearchParams({ excludeEmployeeId: employee.id });
    if (employee.email) qs.set('email', employee.email);
    apiClient<EmployeeAccessOptions>(`/employees/access-options?${qs.toString()}`)
      .then((res) => {
        if (active) setOptions(res);
      })
      .catch(() => {
        if (active) setOptions(null);
      });
    return () => {
      active = false;
    };
  }, [employee.id, employee.email]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      if (mode === 'invite') {
        await apiClient(`/employees/${employee.id}/access/invite`, {
          method: 'POST',
          body: JSON.stringify({
            email: email.trim().toLowerCase(),
            roleCode,
            storeIds: selectedStoreIds,
          }),
        });
        onDone(`Convite de acesso enviado para ${email.trim().toLowerCase()}.`);
      } else if (mode === 'link_user') {
        if (!selectedUserId) {
          setErr('Selecione um integrante da equipe.');
          setBusy(false);
          return;
        }
        await apiClient(`/employees/${employee.id}/access/link`, {
          method: 'POST',
          body: JSON.stringify({ userId: selectedUserId }),
        });
        onDone('Conta de usuário vinculada ao funcionário.');
      } else {
        if (!selectedInvitationId) {
          setErr('Selecione um convite pendente.');
          setBusy(false);
          return;
        }
        await apiClient(`/employees/${employee.id}/access/link`, {
          method: 'POST',
          body: JSON.stringify({ invitationId: selectedInvitationId }),
        });
        onDone('Convite pendente vinculado ao funcionário.');
      }
    } catch (error: any) {
      setErr(error?.message ?? 'Não foi possível concluir a operação.');
    } finally {
      setBusy(false);
    }
  };

  const roles = options?.roles ?? [
    { code: 'attendant' as RoleCode, name: TEAM_ROLE_LABELS.attendant },
    { code: 'cashier' as RoleCode, name: TEAM_ROLE_LABELS.cashier },
    { code: 'kitchen' as RoleCode, name: TEAM_ROLE_LABELS.kitchen },
    { code: 'manager' as RoleCode, name: TEAM_ROLE_LABELS.manager },
    { code: 'admin' as RoleCode, name: TEAM_ROLE_LABELS.admin },
    { code: 'driver' as RoleCode, name: TEAM_ROLE_LABELS.driver },
  ];
  const suggestedMember = options?.members.find((m) => m.emailMatch);

  return (
    <ModalShell title="Conceder acesso ao sistema" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        {err && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p>}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setMode('invite')}
            className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium ${mode === 'invite' ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'}`}
          >
            <MailPlus className="h-3.5 w-3.5" /> Enviar convite
          </button>
          <button
            type="button"
            onClick={() => setMode('link_user')}
            className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium ${mode === 'link_user' ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'}`}
          >
            <Link2 className="h-3.5 w-3.5" /> Vincular conta existente
          </button>
          {(options?.invitations.length ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => setMode('link_invitation')}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${mode === 'link_invitation' ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'}`}
            >
              Vincular convite pendente
            </button>
          )}
        </div>

        {mode === 'invite' && (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium">E-mail de acesso *</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="colaborador@empresa.com.br"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Perfil e permissões *</label>
              <select
                value={roleCode}
                onChange={(e) => setRoleCode(e.target.value as RoleCode)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                {roles.map((r) => (
                  <option key={r.code} value={r.code}>{r.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium">
                Lojas autorizadas {!isTenantWideRole(roleCode) ? '*' : ''}
              </label>
              <div className="flex flex-wrap gap-2">
                {stores.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() =>
                      setSelectedStoreIds((prev) =>
                        prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id],
                      )
                    }
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                      selectedStoreIds.includes(s.id) ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {mode === 'link_user' && (
          <div className="space-y-2">
            {suggestedMember && (
              <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5 text-xs text-sky-800 dark:text-sky-200">
                Possível correspondência pelo e-mail (confirme manualmente): <strong>{suggestedMember.fullName}</strong> ({suggestedMember.email})
              </div>
            )}
            <label className="mb-1 block text-xs font-medium">Selecione o integrante da equipe</label>
            <select
              value={selectedUserId}
              onChange={(e) => setSelectedUserId(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            >
              <option value="">Selecione...</option>
              {(options?.members ?? []).map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.emailMatch ? '★ Sugestão: ' : ''}{m.fullName} — {m.email} ({m.roleName})
                </option>
              ))}
            </select>
          </div>
        )}

        {mode === 'link_invitation' && (
          <div className="space-y-2">
            <label className="mb-1 block text-xs font-medium">Selecione o convite pendente</label>
            <select
              value={selectedInvitationId}
              onChange={(e) => setSelectedInvitationId(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            >
              <option value="">Selecione...</option>
              {(options?.invitations ?? []).map((inv) => (
                <option key={inv.invitationId} value={inv.invitationId}>
                  {inv.emailMatch ? '★ Sugestão: ' : ''}{inv.email} ({inv.roleName})
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">Cancelar</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60">
            {busy ? 'Processando...' : mode === 'invite' ? 'Enviar convite' : 'Vincular agora'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function EditPermissionsModal({
  employee,
  stores,
  actorRole,
  onClose,
  onDone,
}: {
  employee: EmployeeSummary;
  stores: { id: string; name: string }[];
  actorRole: RoleCode | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const access = employee.access!;
  const [roleCode, setRoleCode] = React.useState<RoleCode>(
    access.roleCode && access.roleCode !== 'super_admin' ? access.roleCode : 'attendant',
  );
  const [status, setStatus] = React.useState<'active' | 'revoked'>(
    access.membershipStatus === 'revoked' ? 'revoked' : 'active',
  );
  const [selectedStoreIds, setSelectedStoreIds] = React.useState<string[]>(
    access.storeIds.length > 0 ? access.storeIds : employee.stores.map((s) => s.storeId),
  );
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  const roles: RoleCode[] = actorRole === 'owner'
    ? ['owner', 'admin', 'manager', 'cashier', 'attendant', 'kitchen', 'driver']
    : ['admin', 'manager', 'cashier', 'attendant', 'kitchen', 'driver'];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await apiClient(`/employees/${employee.id}/access`, {
        method: 'PATCH',
        body: JSON.stringify({
          roleCode,
          storeIds: status === 'revoked' ? [] : selectedStoreIds,
          status,
        }),
      });
      onDone('Permissões de acesso atualizadas.');
    } catch (error: any) {
      setErr(error?.message ?? 'Não foi possível atualizar permissões.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="Alterar permissões de acesso" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-xs text-muted-foreground">{access.email}</p>
        {err && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p>}
        <div>
          <label className="mb-1 block text-xs font-medium">Perfil e permissões</label>
          <select value={roleCode} onChange={(e) => setRoleCode(e.target.value as RoleCode)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm">
            {roles.map((code) => (
              <option key={code} value={code}>{TEAM_ROLE_LABELS[code]}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium">Situação do acesso</label>
          <select value={status} onChange={(e) => setStatus(e.target.value as 'active' | 'revoked')} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm">
            <option value="active">Acesso ativo</option>
            <option value="revoked">Acesso bloqueado</option>
          </select>
        </div>
        {status === 'active' && (
          <div>
            <label className="mb-1.5 block text-xs font-medium">
              Lojas autorizadas {!isTenantWideRole(roleCode) ? '*' : ''}
            </label>
            <div className="flex flex-wrap gap-2">
              {stores.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() =>
                    setSelectedStoreIds((prev) =>
                      prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id],
                    )
                  }
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                    selectedStoreIds.includes(s.id) ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                  }`}
                >
                  {s.name}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">Cancelar</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60">
            {busy ? 'Salvando...' : 'Salvar permissões'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function OffboardEmployeeModal({
  employee,
  canManageAccess,
  onClose,
  onDone,
}: {
  employee: EmployeeSummary;
  canManageAccess: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const hasActiveOrPending = employee.access?.status === 'active' || employee.access?.status === 'invite_pending';
  const [terminatedAt, setTerminatedAt] = React.useState(todayISO());
  const [notes, setNotes] = React.useState('');
  const [revokeAccess, setRevokeAccess] = React.useState(hasActiveOrPending && canManageAccess);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const res = await apiClient<{ accessRevoked?: boolean; invitationCanceled?: boolean }>(
        `/employees/${employee.id}/offboard`,
        {
          method: 'POST',
          body: JSON.stringify({
            terminatedAt,
            notes: notes.trim() || undefined,
            revokeAccess: Boolean(hasActiveOrPending && canManageAccess && revokeAccess),
          }),
        },
      );
      if (res.accessRevoked) {
        onDone('Funcionário desligado e acesso ao sistema revogado. Histórico financeiro preservado.');
      } else if (res.invitationCanceled) {
        onDone('Funcionário desligado e convite pendente cancelado. Histórico financeiro preservado.');
      } else {
        onDone('Funcionário desligado. Cadastro e histórico financeiro preservados.');
      }
    } catch (error: any) {
      setErr(error?.message ?? 'Não foi possível concluir o desligamento.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="Desligar funcionário" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Confirmar desligamento de <strong className="text-foreground">{employee.fullName}</strong>.
        </p>
        {err && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p>}
        <div>
          <label className="mb-1 block text-xs font-medium">Data de desligamento *</label>
          <input type="date" required value={terminatedAt} onChange={(e) => setTerminatedAt(e.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium">Observação (opcional)</label>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Ex.: Encerramento de contrato" className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
        </div>
        {hasActiveOrPending && canManageAccess && (
          <label className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <input type="checkbox" checked={revokeAccess} onChange={(e) => setRevokeAccess(e.target.checked)} className="mt-0.5" />
            <span>
              <strong>
                {employee.access?.status === 'invite_pending'
                  ? 'Cancelar convite pendente agora'
                  : 'Revogar acesso ao sistema agora'}
              </strong>
              <br />
              Recomendado para encerrar imediatamente o acesso operacional desta pessoa.
            </span>
          </label>
        )}
        <p className="text-xs text-muted-foreground">
          Todos os lançamentos, vales, acertos e pagamentos financeiros permanecerão intactos para consulta e auditoria.
        </p>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2 text-sm">Cancelar</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-destructive px-4 py-2 text-sm font-medium text-destructive-foreground disabled:opacity-60">
            {busy ? 'Processando...' : 'Confirmar desligamento'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

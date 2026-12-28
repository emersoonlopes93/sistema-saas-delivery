'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Link2,
  MailPlus,
  Pencil,
  ShieldAlert,
  Store,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  Input,
  Label,
  LoadingState,
  ModalForm,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { useRouter } from 'next/navigation';
import {
  isTenantWideRole,
  TEAM_ROLE_LABELS,
  type EmploymentType,
  type RoleCode,
  type TeamInvitationStatus,
  type TeamLinkedEmployeeRef,
  type TeamSuggestedEmployeeRef,
  type TeamUnlinkedEmployeeRef,
} from '@saas/contracts';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

interface TeamStoreRef {
  id: string;
  name: string;
  slug?: string;
}

interface TeamMember {
  membershipId: string;
  userId: string;
  fullName: string;
  email: string;
  roleCode: RoleCode;
  roleName: string;
  status: 'active' | 'invited' | 'revoked';
  storeIds: string[];
  stores: TeamStoreRef[];
  createdAt: string;
  linkedEmployee?: TeamLinkedEmployeeRef | null;
  suggestedEmployees?: TeamSuggestedEmployeeRef[];
}

interface TeamInvitation {
  id: string;
  email: string;
  roleCode: RoleCode;
  roleName: string;
  storeIds: string[];
  stores: TeamStoreRef[];
  status: TeamInvitationStatus;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  linkedEmployee?: TeamLinkedEmployeeRef | null;
  suggestedEmployees?: TeamSuggestedEmployeeRef[];
}

interface TeamRoleOption {
  code: RoleCode;
  name: string;
}

interface TeamResponse {
  employeesModuleEnabled?: boolean;
  members: TeamMember[];
  invitations: TeamInvitation[];
  stores: TeamStoreRef[];
  roles: TeamRoleOption[];
  unlinkedEmployees?: TeamUnlinkedEmployeeRef[];
}

const INVITE_STATUS_META: Record<
  TeamInvitationStatus,
  { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' | 'success' }
> = {
  pending: { label: 'Pendente', variant: 'outline' },
  accepted: { label: 'Aceito', variant: 'success' },
  revoked: { label: 'Cancelado', variant: 'secondary' },
  expired: { label: 'Expirado', variant: 'destructive' },
};

function formatDateBr(iso: string): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default function TeamSettingsPage() {
  const router = useRouter();
  const {
    tenantId,
    storeId: activeStoreId,
    changeStore,
    employeesEnabled: shellEmployeesEnabled,
    role: actorRole,
    userId: actorUserId,
    loading: shellLoading,
    can,
  } = useMerchantAdmin();
  const canManageTeam = can(Permissions.TENANT_MEMBERS_MANAGE);
  const canManageEmployees = can(Permissions.EMPLOYEES_MANAGE);
  const canViewEmployees = can(Permissions.EMPLOYEES_VIEW);

  const [team, setTeam] = React.useState<TeamResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  // Invite modal state
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [inviteEmail, setInviteEmail] = React.useState('');
  const [inviteRole, setInviteRole] = React.useState<RoleCode>('attendant');
  const [inviteStoreIds, setInviteStoreIds] = React.useState<string[]>([]);
  const [inviteBusy, setInviteBusy] = React.useState(false);
  const [inviteError, setInviteError] = React.useState('');

  // Edit modal state
  const [editTarget, setEditTarget] = React.useState<TeamMember | null>(null);
  const [editRole, setEditRole] = React.useState<RoleCode>('attendant');
  const [editStatus, setEditStatus] = React.useState<'active' | 'revoked'>('active');
  const [editStoreIds, setEditStoreIds] = React.useState<string[]>([]);
  const [editBusy, setEditBusy] = React.useState(false);
  const [editError, setEditError] = React.useState('');

  const [revokingInviteId, setRevokingInviteId] = React.useState<string | null>(null);

  // Integração opcional com Funcionários (apenas quando employees habilitado)
  const [linkTarget, setLinkTarget] = React.useState<
    | { kind: 'member'; userId: string; label: string; email: string; suggestedIds: string[] }
    | { kind: 'invitation'; invitationId: string; label: string; email: string; suggestedIds: string[] }
    | null
  >(null);
  const [selectedLinkEmployeeId, setSelectedLinkEmployeeId] = React.useState('');
  const [linkBusy, setLinkBusy] = React.useState(false);
  const [linkError, setLinkError] = React.useState('');

  const [createEmpTarget, setCreateEmpTarget] = React.useState<TeamMember | null>(null);
  const [createEmpRoleTitle, setCreateEmpRoleTitle] = React.useState('');
  const [createEmpType, setCreateEmpType] = React.useState<EmploymentType>('monthly');
  const [createEmpHiredAt, setCreateEmpHiredAt] = React.useState(() => new Date().toISOString().slice(0, 10));
  const [createEmpPhone, setCreateEmpPhone] = React.useState('');
  const [createEmpStoreIds, setCreateEmpStoreIds] = React.useState<string[]>([]);
  const [createEmpBusy, setCreateEmpBusy] = React.useState(false);
  const [createEmpError, setCreateEmpError] = React.useState('');

  const loadTeam = React.useCallback(async () => {
    if (!tenantId || !canManageTeam) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const data = await apiClient<TeamResponse>('/team', { tenantId });
      setTeam(data);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Não foi possível carregar a equipe.',
      );
    } finally {
      setLoading(false);
    }
  }, [tenantId, canManageTeam]);

  React.useEffect(() => {
    void loadTeam();
  }, [loadTeam]);

  const assignableRoles = React.useMemo(() => {
    const base = team?.roles || [];
    return base.filter((r) => (actorRole === 'owner' ? true : r.code !== 'owner'));
  }, [team?.roles, actorRole]);

  const toggleStoreId = (list: string[], setList: (next: string[]) => void, id: string) => {
    setList(list.includes(id) ? list.filter((item) => item !== id) : [...list, id]);
  };

  const openInviteModal = () => {
    setInviteEmail('');
    setInviteRole('attendant');
    const firstStore = team?.stores?.[0];
    setInviteStoreIds(firstStore ? [firstStore.id] : []);
    setInviteError('');
    setInviteOpen(true);
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantId || inviteBusy) return;
    setInviteBusy(true);
    setInviteError('');
    try {
      await apiClient('/team/invitations', {
        method: 'POST',
        tenantId,
        body: JSON.stringify({
          email: inviteEmail.trim(),
          roleCode: inviteRole,
          storeIds: inviteStoreIds,
        }),
      });
      setInviteOpen(false);
      setNotice(`Convite enviado para ${inviteEmail.trim()}.`);
      await loadTeam();
    } catch (caught) {
      setInviteError(
        caught instanceof Error ? caught.message : 'Não foi possível enviar o convite.',
      );
    } finally {
      setInviteBusy(false);
    }
  };

  const openEditModal = (member: TeamMember) => {
    setEditTarget(member);
    setEditRole(member.roleCode);
    setEditStatus(member.status === 'revoked' ? 'revoked' : 'active');
    setEditStoreIds(member.storeIds);
    setEditError('');
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantId || !editTarget || editBusy) return;
    setEditBusy(true);
    setEditError('');
    try {
      await apiClient(`/team/members/${editTarget.userId}`, {
        method: 'PATCH',
        tenantId,
        body: JSON.stringify({
          roleCode: editRole,
          storeIds: editStatus === 'revoked' ? [] : editStoreIds,
          status: editStatus,
        }),
      });
      setEditTarget(null);
      setNotice(`Permissões de ${editTarget.fullName || editTarget.email} atualizadas.`);
      await loadTeam();
    } catch (caught) {
      setEditError(
        caught instanceof Error ? caught.message : 'Não foi possível atualizar este membro.',
      );
    } finally {
      setEditBusy(false);
    }
  };

  const handleQuickRevokeMember = async (member: TeamMember) => {
    if (!tenantId) return;
    setError('');
    setNotice('');
    try {
      await apiClient(`/team/members/${member.userId}`, {
        method: 'PATCH',
        tenantId,
        body: JSON.stringify({
          roleCode: member.roleCode,
          storeIds: [],
          status: 'revoked',
        }),
      });
      setNotice(`Acesso de ${member.fullName || member.email} revogado.`);
      await loadTeam();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Não foi possível revogar o acesso.',
      );
    }
  };

  const handleRevokeInvitation = async (inv: TeamInvitation) => {
    if (!tenantId) return;
    setRevokingInviteId(inv.id);
    setError('');
    try {
      await apiClient(`/team/invitations/${inv.id}`, {
        method: 'DELETE',
        tenantId,
      });
      setNotice(`Convite para ${inv.email} cancelado.`);
      await loadTeam();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Não foi possível cancelar o convite.',
      );
    } finally {
      setRevokingInviteId(null);
    }
  };

  if (shellLoading) {
    return <LoadingState message="Carregando permissões..." />;
  }

  if (!canManageTeam) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Configurações"
          title="Equipe e acessos"
          description="Gerencie funcionários, funções e vínculos por unidade."
        />
        <EmptyState
          title="Acesso restrito"
          description="Apenas proprietários e administradores podem gerenciar a equipe desta empresa."
          icon={ShieldAlert}
        />
      </div>
    );
  }

  const employeesEnabled = Boolean(team?.employeesModuleEnabled ?? shellEmployeesEnabled);
  const members = team?.members || [];
  const invitations = team?.invitations || [];
  const stores = team?.stores || [];
  const unlinkedEmployees = team?.unlinkedEmployees || [];

  const openEmployeeRecord = (emp: TeamLinkedEmployeeRef) => {
    if (emp.primaryStoreId && activeStoreId && !emp.stores.some((s) => s.id === activeStoreId)) {
      changeStore(emp.primaryStoreId);
    }
    router.push(`/employees/${emp.id}`);
  };

  const openLinkModal = (
    target:
      | { kind: 'member'; userId: string; label: string; email: string; suggestedIds: string[] }
      | { kind: 'invitation'; invitationId: string; label: string; email: string; suggestedIds: string[] },
  ) => {
    setLinkTarget(target);
    setSelectedLinkEmployeeId(target.suggestedIds[0] || '');
    setLinkError('');
  };

  const handleLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantId || !linkTarget || !selectedLinkEmployeeId || linkBusy) return;
    setLinkBusy(true);
    setLinkError('');
    try {
      const path =
        linkTarget.kind === 'member'
          ? `/team/members/${linkTarget.userId}/link-employee`
          : `/team/invitations/${linkTarget.invitationId}/link-employee`;
      await apiClient(path, {
        method: 'POST',
        tenantId,
        body: JSON.stringify({ employeeId: selectedLinkEmployeeId }),
      });
      setLinkTarget(null);
      setNotice('Vínculo com o cadastro de funcionário confirmado.');
      await loadTeam();
    } catch (caught) {
      setLinkError(caught instanceof Error ? caught.message : 'Não foi possível vincular o funcionário.');
    } finally {
      setLinkBusy(false);
    }
  };

  const openCreateEmployeeModal = (member: TeamMember) => {
    setCreateEmpTarget(member);
    setCreateEmpRoleTitle(member.roleName || TEAM_ROLE_LABELS[member.roleCode] || '');
    setCreateEmpType('monthly');
    setCreateEmpHiredAt(new Date().toISOString().slice(0, 10));
    setCreateEmpPhone('');
    setCreateEmpStoreIds(
      member.storeIds.length > 0 ? member.storeIds : stores[0] ? [stores[0].id] : [],
    );
    setCreateEmpError('');
  };

  const handleCreateEmployeeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantId || !createEmpTarget || createEmpBusy) return;
    if (createEmpStoreIds.length === 0) {
      setCreateEmpError('Selecione ao menos uma loja vinculada.');
      return;
    }
    setCreateEmpBusy(true);
    setCreateEmpError('');
    try {
      await apiClient(`/team/members/${createEmpTarget.userId}/create-employee`, {
        method: 'POST',
        tenantId,
        body: JSON.stringify({
          roleTitle: createEmpRoleTitle.trim(),
          employmentType: createEmpType,
          hiredAt: createEmpHiredAt,
          phone: createEmpPhone.trim() || undefined,
          storeIds: createEmpStoreIds,
          primaryStoreId: createEmpStoreIds[0],
        }),
      });
      setCreateEmpTarget(null);
      setNotice(`Cadastro de funcionário criado e vinculado a ${createEmpTarget.fullName || createEmpTarget.email}.`);
      await loadTeam();
    } catch (caught) {
      setCreateEmpError(caught instanceof Error ? caught.message : 'Não foi possível criar o cadastro de funcionário.');
    } finally {
      setCreateEmpBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Link href="/settings" className="inline-flex items-center gap-1 hover:text-foreground">
          <ArrowLeft className="h-4 w-4" />
          Voltar para configurações
        </Link>
      </div>

      <PageHeader
        eyebrow="Configurações"
        title="Equipe e acessos"
        description="Convide colaboradores por e-mail, defina funções e autorize o acesso por unidade."
        action={
          <Button type="button" onClick={openInviteModal} disabled={!team || stores.length === 0}>
            <MailPlus className="mr-2 h-4 w-4" />
            Convidar funcionário
          </Button>
        }
      />

      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/10 px-4 py-3 text-sm text-foreground"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-primary" />
            {notice}
          </span>
          <Button type="button" size="sm" variant="ghost" onClick={() => setNotice('')}>
            Dispensar
          </Button>
        </div>
      )}

      {error && (
        <div role="alert">
          <ErrorState message={error} onRetry={() => void loadTeam()} />
        </div>
      )}

      {loading ? (
        <LoadingState message="Carregando membros e convites..." />
      ) : (
        <div className="space-y-6">
          <Card>
            <CardContent className="space-y-4 p-6">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="h-5 w-5 text-primary" />
                  <h2 className="text-base font-semibold">Funcionários ({members.length})</h2>
                </div>
              </div>

              {members.length === 0 ? (
                <EmptyState
                  title="Nenhum colaborador cadastrado"
                  description="Convide seu primeiro funcionário para operar as lojas."
                />
              ) : (
                <div className="divide-y divide-border">
                  {members.map((member) => {
                    const roleLabel =
                      member.roleName || TEAM_ROLE_LABELS[member.roleCode] || member.roleCode;
                    const canModifyMember =
                      actorRole === 'owner' || member.roleCode !== 'owner';
                    const isActive = member.status === 'active';
                    return (
                      <div
                        key={member.membershipId}
                        data-testid={`member-row-${member.userId}`}
                        className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-foreground">
                              {member.fullName || member.email}
                            </span>
                            {member.userId === actorUserId && (
                              <Badge variant="secondary">Você</Badge>
                            )}
                            <Badge variant="outline">{roleLabel}</Badge>
                            <Badge variant={isActive ? 'success' : 'destructive'}>
                              {isActive ? 'Ativo' : 'Revogado'}
                            </Badge>
                            {employeesEnabled && member.linkedEmployee && (
                              <Badge variant="secondary" className="gap-1">
                                <UserCheck className="h-3 w-3" />
                                Funcionário: {member.linkedEmployee.fullName}
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">{member.email}</p>
                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            <Store className="h-3.5 w-3.5 text-muted-foreground" />
                            {!isActive ? (
                              <span className="text-xs text-muted-foreground">Sem acesso às lojas</span>
                            ) : isTenantWideRole(member.roleCode) ? (
                              <Badge variant="secondary">Todas as unidades</Badge>
                            ) : member.stores.length === 0 ? (
                              <span className="text-xs text-muted-foreground">Nenhuma loja vinculada</span>
                            ) : (
                              member.stores.map((s) => (
                                <Badge key={s.id} variant="outline">
                                  {s.name}
                                </Badge>
                              ))
                            )}
                          </div>
                          {employeesEnabled &&
                            !member.linkedEmployee &&
                            isActive &&
                            member.suggestedEmployees?.[0] && (
                              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-xs text-sky-800 dark:text-sky-200">
                                <span>
                                  Possível vínculo pelo e-mail: <strong>{member.suggestedEmployees[0].fullName}</strong> ({member.suggestedEmployees[0].roleTitle})
                                </span>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-6 px-2 text-xs"
                                  onClick={() =>
                                    openLinkModal({
                                      kind: 'member',
                                      userId: member.userId,
                                      label: member.fullName || member.email,
                                      email: member.email,
                                      suggestedIds: (member.suggestedEmployees ?? []).map((s) => s.id),
                                    })
                                  }
                                >
                                  Confirmar vínculo
                                </Button>
                              </div>
                            )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {employeesEnabled && member.linkedEmployee && canViewEmployees && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => openEmployeeRecord(member.linkedEmployee!)}
                            >
                              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                              Abrir cadastro
                            </Button>
                          )}
                          {employeesEnabled && !member.linkedEmployee && isActive && (
                            <>
                              {unlinkedEmployees.length > 0 && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    openLinkModal({
                                      kind: 'member',
                                      userId: member.userId,
                                      label: member.fullName || member.email,
                                      email: member.email,
                                      suggestedIds: (member.suggestedEmployees || []).map((s) => s.id),
                                    })
                                  }
                                >
                                  <Link2 className="mr-1.5 h-3.5 w-3.5" />
                                  Vincular funcionário
                                </Button>
                              )}
                              {canManageEmployees && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openCreateEmployeeModal(member)}
                                >
                                  <UserPlus className="mr-1.5 h-3.5 w-3.5" />
                                  Criar funcionário
                                </Button>
                              )}
                            </>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!canModifyMember}
                            onClick={() => openEditModal(member)}
                          >
                            <Pencil className="mr-1.5 h-3.5 w-3.5" />
                            Editar
                          </Button>
                          {isActive && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={!canModifyMember}
                              onClick={() => void handleQuickRevokeMember(member)}
                            >
                              <UserMinus className="mr-1.5 h-3.5 w-3.5" />
                              Revogar acesso
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-4 p-6">
              <h2 className="text-base font-semibold">
                Convites enviados ({invitations.length})
              </h2>

              {invitations.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Nenhum convite registrado até o momento.
                </p>
              ) : (
                <div className="divide-y divide-border">
                  {invitations.map((inv) => {
                    const meta = INVITE_STATUS_META[inv.status];
                    const canRevokeInvite =
                      inv.status === 'pending' &&
                      (actorRole === 'owner' || inv.roleCode !== 'owner');
                    return (
                      <div
                        key={inv.id}
                        data-testid={`invite-row-${inv.email}`}
                        className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-foreground">{inv.email}</span>
                            <Badge variant="outline">
                              {inv.roleName || TEAM_ROLE_LABELS[inv.roleCode]}
                            </Badge>
                            <Badge variant={meta.variant}>{meta.label}</Badge>
                            {employeesEnabled && inv.linkedEmployee && (
                              <Badge variant="secondary" className="gap-1">
                                <UserCheck className="h-3 w-3" />
                                Funcionário: {inv.linkedEmployee.fullName}
                              </Badge>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <span>Expira em {formatDateBr(inv.expiresAt)}</span>
                            {inv.stores.length > 0 && (
                              <span>
                                · Lojas: {inv.stores.map((s) => s.name).join(', ')}
                              </span>
                            )}
                          </div>
                          {employeesEnabled &&
                            !inv.linkedEmployee &&
                            inv.status === 'pending' &&
                            inv.suggestedEmployees?.[0] && (
                              <p className="text-xs text-sky-700 dark:text-sky-300">
                                Sugestão pelo e-mail: <strong>{inv.suggestedEmployees[0].fullName}</strong> (não vinculado automaticamente).
                              </p>
                            )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {employeesEnabled && inv.linkedEmployee && canViewEmployees && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => openEmployeeRecord(inv.linkedEmployee!)}
                            >
                              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                              Abrir cadastro
                            </Button>
                          )}
                          {employeesEnabled &&
                            !inv.linkedEmployee &&
                            inv.status === 'pending' &&
                            unlinkedEmployees.length > 0 && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  openLinkModal({
                                    kind: 'invitation',
                                    invitationId: inv.id,
                                    label: inv.email,
                                    email: inv.email,
                                    suggestedIds: (inv.suggestedEmployees || []).map((s) => s.id),
                                  })
                                }
                              >
                                <Link2 className="mr-1.5 h-3.5 w-3.5" />
                                Vincular funcionário
                              </Button>
                            )}
                          {canRevokeInvite && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={revokingInviteId === inv.id}
                              onClick={() => void handleRevokeInvitation(inv)}
                            >
                              <XCircle className="mr-1.5 h-3.5 w-3.5" />
                              Cancelar convite
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      <ModalForm
        open={inviteOpen}
        onOpenChange={(next) => {
          setInviteOpen(next);
          if (!next) setInviteError('');
        }}
        title="Convidar funcionário"
        description="O colaborador receberá um link de uso único por e-mail para aceitar o acesso."
        submitLabel="Enviar convite"
        isLoading={inviteBusy}
        onSubmit={handleInviteSubmit}
      >
        {inviteError && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {inviteError}
          </p>
        )}

        <div>
          <Label htmlFor="invite-email" required>
            E-mail do colaborador
          </Label>
          <Input
            id="invite-email"
            type="email"
            required
            placeholder="colaborador@empresa.com.br"
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
            disabled={inviteBusy}
          />
        </div>

        <div>
          <Label htmlFor="invite-role" required>
            Função (RBAC)
          </Label>
          <select
            id="invite-role"
            value={inviteRole}
            onChange={(e) => setInviteRole(e.target.value as RoleCode)}
            disabled={inviteBusy}
            className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
          >
            {assignableRoles.map((r) => (
              <option key={r.code} value={r.code}>
                {r.name || TEAM_ROLE_LABELS[r.code]}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-2">
          <Label required={!isTenantWideRole(inviteRole)}>Lojas autorizadas</Label>
          <div className="max-h-44 space-y-2 overflow-y-auto rounded-lg border border-border p-3">
            {stores.map((store) => (
              <label key={store.id} className="flex items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={inviteStoreIds.includes(store.id)}
                  onChange={() => toggleStoreId(inviteStoreIds, setInviteStoreIds, store.id)}
                  disabled={inviteBusy}
                />
                <span>{store.name}</span>
              </label>
            ))}
          </div>
          {isTenantWideRole(inviteRole) && (
            <p className="text-xs text-muted-foreground">
              Proprietários e administradores possuem acesso administrativo às unidades da empresa.
            </p>
          )}
        </div>
      </ModalForm>

      <ModalForm
        open={editTarget !== null}
        onOpenChange={(next) => {
          if (!next) {
            setEditTarget(null);
            setEditError('');
          }
        }}
        title="Editar permissões do membro"
        description={editTarget ? editTarget.email : undefined}
        submitLabel="Salvar alterações"
        isLoading={editBusy}
        onSubmit={handleEditSubmit}
      >
        {editError && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {editError}
          </p>
        )}

        <div>
          <Label htmlFor="edit-role" required>
            Função
          </Label>
          <select
            id="edit-role"
            value={editRole}
            onChange={(e) => setEditRole(e.target.value as RoleCode)}
            disabled={editBusy}
            className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
          >
            {assignableRoles.map((r) => (
              <option key={r.code} value={r.code}>
                {r.name || TEAM_ROLE_LABELS[r.code]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <Label htmlFor="edit-status" required>
            Status do acesso
          </Label>
          <select
            id="edit-status"
            value={editStatus}
            onChange={(e) => setEditStatus(e.target.value as 'active' | 'revoked')}
            disabled={editBusy}
            className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
          >
            <option value="active">Ativo</option>
            <option value="revoked">Revogado</option>
          </select>
        </div>

        {editStatus === 'active' && (
          <div className="space-y-2">
            <Label required={!isTenantWideRole(editRole)}>Lojas autorizadas</Label>
            <div className="max-h-44 space-y-2 overflow-y-auto rounded-lg border border-border p-3">
              {stores.map((store) => (
                <label key={store.id} className="flex items-center gap-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={editStoreIds.includes(store.id)}
                    onChange={() => toggleStoreId(editStoreIds, setEditStoreIds, store.id)}
                    disabled={editBusy}
                  />
                  <span>{store.name}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </ModalForm>

      {employeesEnabled && (
        <ModalForm
          open={linkTarget !== null}
          onOpenChange={(next) => {
            if (!next) {
              setLinkTarget(null);
              setLinkError('');
            }
          }}
          title="Vincular a funcionário existente"
          description={
            linkTarget
              ? `Selecione manualmente o cadastro administrativo correspondente a ${linkTarget.label}.`
              : undefined
          }
          submitLabel="Confirmar vínculo"
          isLoading={linkBusy}
          onSubmit={handleLinkSubmit}
        >
          {linkError && (
            <p role="alert" className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
              {linkError}
            </p>
          )}
          <div>
            <Label htmlFor="link-employee-select" required>
              Funcionário
            </Label>
            <select
              id="link-employee-select"
              required
              value={selectedLinkEmployeeId}
              onChange={(e) => setSelectedLinkEmployeeId(e.target.value)}
              disabled={linkBusy}
              className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
            >
              <option value="">Selecione um funcionário sem vínculo...</option>
              {unlinkedEmployees.map((emp) => {
                const isSuggested = linkTarget?.suggestedIds.includes(emp.id);
                return (
                  <option key={emp.id} value={emp.id}>
                    {isSuggested ? '★ Sugestão: ' : ''}
                    {emp.fullName} — {emp.roleTitle}
                    {emp.email ? ` (${emp.email})` : ''}
                  </option>
                );
              })}
            </select>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Nenhum registro é vinculado automaticamente. Cada conta pode estar vinculada a apenas um funcionário nesta empresa.
            </p>
          </div>
        </ModalForm>
      )}

      {employeesEnabled && (
        <ModalForm
          open={createEmpTarget !== null}
          onOpenChange={(next) => {
            if (!next) {
              setCreateEmpTarget(null);
              setCreateEmpError('');
            }
          }}
          title="Criar cadastro de funcionário"
          description={
            createEmpTarget
              ? `Reaproveita os dados de ${createEmpTarget.fullName || createEmpTarget.email} sem duplicar o acesso.`
              : undefined
          }
          submitLabel="Criar e vincular"
          isLoading={createEmpBusy}
          onSubmit={handleCreateEmployeeSubmit}
        >
          {createEmpError && (
            <p role="alert" className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
              {createEmpError}
            </p>
          )}
          <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
            <strong className="text-foreground">{createEmpTarget?.fullName || createEmpTarget?.email}</strong> · {createEmpTarget?.email}
          </div>
          <div>
            <Label htmlFor="create-emp-role" required>
              Cargo / função
            </Label>
            <Input
              id="create-emp-role"
              required
              value={createEmpRoleTitle}
              onChange={(e) => setCreateEmpRoleTitle(e.target.value)}
              disabled={createEmpBusy}
              placeholder="Ex.: Atendente"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="create-emp-type" required>
                Formato
              </Label>
              <select
                id="create-emp-type"
                value={createEmpType}
                onChange={(e) => setCreateEmpType(e.target.value as EmploymentType)}
                disabled={createEmpBusy}
                className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                <option value="monthly">Mensalista</option>
                <option value="daily">Diarista</option>
                <option value="hourly">Horista</option>
                <option value="commission">Comissionado</option>
                <option value="mixed">Fixo + variável</option>
              </select>
            </div>
            <div>
              <Label htmlFor="create-emp-hired" required>
                Data de início
              </Label>
              <Input
                id="create-emp-hired"
                type="date"
                required
                value={createEmpHiredAt}
                onChange={(e) => setCreateEmpHiredAt(e.target.value)}
                disabled={createEmpBusy}
              />
            </div>
          </div>
          <div>
            <Label htmlFor="create-emp-phone">Telefone (opcional)</Label>
            <Input
              id="create-emp-phone"
              value={createEmpPhone}
              onChange={(e) => setCreateEmpPhone(e.target.value)}
              disabled={createEmpBusy}
              placeholder="(11) 99999-9999"
            />
          </div>
          <div className="space-y-2">
            <Label required>Lojas vinculadas</Label>
            <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border border-border p-3">
              {stores.map((store) => (
                <label key={store.id} className="flex items-center gap-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={createEmpStoreIds.includes(store.id)}
                    onChange={() =>
                      toggleStoreId(createEmpStoreIds, setCreateEmpStoreIds, store.id)
                    }
                    disabled={createEmpBusy}
                  />
                  <span>{store.name}</span>
                </label>
              ))}
            </div>
          </div>
        </ModalForm>
      )}
    </div>
  );
}


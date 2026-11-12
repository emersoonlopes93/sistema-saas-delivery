'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  CheckCircle2,
  MailPlus,
  Pencil,
  ShieldAlert,
  Store,
  UserMinus,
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
import {
  isTenantWideRole,
  TEAM_ROLE_LABELS,
  type RoleCode,
  type TeamInvitationStatus,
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
}

interface TeamRoleOption {
  code: RoleCode;
  name: string;
}

interface TeamResponse {
  members: TeamMember[];
  invitations: TeamInvitation[];
  stores: TeamStoreRef[];
  roles: TeamRoleOption[];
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
  const { tenantId, role: actorRole, userId: actorUserId, loading: shellLoading, can } =
    useMerchantAdmin();
  const canManageTeam = can(Permissions.TENANT_MEMBERS_MANAGE);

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

  const members = team?.members || [];
  const invitations = team?.invitations || [];
  const stores = team?.stores || [];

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
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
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
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <span>Expira em {formatDateBr(inv.expiresAt)}</span>
                            {inv.stores.length > 0 && (
                              <span>
                                · Lojas: {inv.stores.map((s) => s.name).join(', ')}
                              </span>
                            )}
                          </div>
                        </div>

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
    </div>
  );
}


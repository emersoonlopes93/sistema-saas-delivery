'use client';

import * as React from 'react';
import { CheckCircle2, MailPlus, Pencil, Users } from 'lucide-react';
import {
  PLATFORM_ROLE_LABELS,
  platformRoleEnum,
  type PlatformRole,
} from '@saas/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  ErrorState,
  Input,
  Label,
  LoadingState,
  ModalForm,
} from '@saas/ui';
import { PageHeader } from '@/components/page-header';
import { platformApiClient } from '@/lib/api-client';

export default function PlatformTeamPage() {
  const [members, setMembers] = React.useState<any[]>([]);
  const [invitations, setInvitations] = React.useState<any[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [inviteLink, setInviteLink] = React.useState('');

  // Invite modal
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [inviteEmail, setInviteEmail] = React.useState('');
  const [inviteName, setInviteName] = React.useState('');
  const [inviteRole, setInviteRole] = React.useState<PlatformRole>('support');
  const [inviteBusy, setInviteBusy] = React.useState(false);

  // Edit modal
  const [editTarget, setEditTarget] = React.useState<any>(null);
  const [editRole, setEditRole] = React.useState<PlatformRole>('support');
  const [editStatus, setEditStatus] = React.useState<'active' | 'inactive' | 'revoked'>('active');
  const [editReason, setEditReason] = React.useState('');
  const [editBusy, setEditBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await platformApiClient<{ members: any[]; invitations: any[] }>('/platform/staff');
      setMembers(res.members ?? []);
      setInvitations(res.invitations ?? []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar equipe interna.');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    setInviteBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await platformApiClient<any>('/platform/staff/invitations', {
        method: 'POST',
        body: JSON.stringify({
          email: inviteEmail.trim(),
          fullName: inviteName.trim(),
          role: inviteRole,
        }),
      });
      setInviteOpen(false);
      setInviteEmail('');
      setInviteName('');
      setInviteLink(res.acceptUrl || '');
      setNotice('Convite administrativo criado.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao convidar membro.');
    } finally {
      setInviteBusy(false);
    }
  }

  async function handleEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editTarget) return;
    setEditBusy(true);
    setError('');
    setNotice('');
    try {
      await platformApiClient(`/platform/staff/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          role: editRole,
          status: editStatus,
          reason: editReason.trim(),
          revokeSessions: true,
        }),
      });
      setEditTarget(null);
      setEditReason('');
      setNotice('Permissões atualizadas e sessões anteriores revogadas.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao atualizar funcionário.');
    } finally {
      setEditBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="RBAC Control Plane"
        title="Equipe Interna e Permissões"
        description="Gerencie funcionários internos da plataforma (papéis platform_* com MFA obrigatório para operações privilegiadas)."
        action={
          <Button onClick={() => setInviteOpen(true)}>
            <MailPlus className="mr-2 h-4 w-4" />
            Convidar Funcionário
          </Button>
        }
      />

      {notice && (
        <div className="space-y-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <span>{notice}</span>
          </div>
          {inviteLink && (
            <p className="break-all text-xs text-muted-foreground">Link de aceite: {inviteLink}</p>
          )}
        </div>
      )}
      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {loading ? (
        <LoadingState message="Carregando equipe interna..." />
      ) : (
        <div className="space-y-6">
          <Card>
            <CardContent className="space-y-3 p-6">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-primary" />
                <h2 className="text-base font-semibold">Membros ({members.length})</h2>
              </div>
              <div className="divide-y divide-border">
                {members.map((m) => (
                  <div key={m.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{m.full_name}</span>
                        <Badge variant="outline">
                          {PLATFORM_ROLE_LABELS[m.role as PlatformRole] || m.role}
                        </Badge>
                        <Badge variant={m.status === 'active' ? 'success' : 'destructive'}>
                          {m.status}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">{m.email}</p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setEditTarget(m);
                        setEditRole(m.role);
                        setEditStatus(m.status);
                        setEditReason('');
                      }}
                    >
                      <Pencil className="mr-1.5 h-3.5 w-3.5" />
                      Editar / Revogar
                    </Button>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-3 p-6">
              <h2 className="text-base font-semibold">Convites ({invitations.length})</h2>
              <div className="divide-y divide-border text-sm">
                {invitations.map((inv) => (
                  <div key={inv.id} className="flex items-center justify-between py-2.5">
                    <div>
                      <p className="font-medium">{inv.full_name} ({inv.email})</p>
                      <p className="text-xs text-muted-foreground">
                        Papel: {inv.role} · Expira em {new Date(inv.expires_at).toLocaleDateString('pt-BR')}
                      </p>
                    </div>
                    <Badge variant="outline">{inv.status}</Badge>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      <ModalForm
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        title="Convidar Funcionário da Plataforma"
        submitLabel="Gerar Convite"
        isLoading={inviteBusy}
        onSubmit={handleInvite}
      >
        <div className="space-y-3">
          <div>
            <Label htmlFor="st-name" required>Nome Completo</Label>
            <Input id="st-name" required value={inviteName} onChange={(e) => setInviteName(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="st-email" required>E-mail</Label>
            <Input id="st-email" type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="st-role">Papel no Control Plane</Label>
            <select
              id="st-role"
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as PlatformRole)}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              {platformRoleEnum.options.map((r) => (
                <option key={r} value={r}>
                  {PLATFORM_ROLE_LABELS[r]} ({r})
                </option>
              ))}
            </select>
          </div>
        </div>
      </ModalForm>

      <ModalForm
        open={editTarget !== null}
        onOpenChange={(open) => !open && setEditTarget(null)}
        title="Editar Papel ou Revogar Acesso"
        description={editTarget?.email}
        submitLabel="Salvar e Revogar Sessões"
        isLoading={editBusy}
        onSubmit={handleEdit}
      >
        <div className="space-y-3">
          <div>
            <Label htmlFor="ed-role">Papel</Label>
            <select
              id="ed-role"
              value={editRole}
              onChange={(e) => setEditRole(e.target.value as PlatformRole)}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              {platformRoleEnum.options.map((r) => (
                <option key={r} value={r}>
                  {PLATFORM_ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="ed-status">Status</Label>
            <select
              id="ed-status"
              value={editStatus}
              onChange={(e) => setEditStatus(e.target.value as any)}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="active">Ativo</option>
              <option value="inactive">Inativo</option>
              <option value="revoked">Revogado</option>
            </select>
          </div>
          <div>
            <Label htmlFor="ed-reason" required>Motivo (Auditoria)</Label>
            <Input id="ed-reason" required minLength={5} value={editReason} onChange={(e) => setEditReason(e.target.value)} />
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

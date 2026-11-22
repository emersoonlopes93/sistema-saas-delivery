'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Download, Lock, Send } from 'lucide-react';
import { PlatformPermissions } from '@saas/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  ErrorState,
  Label,
  LoadingState,
} from '@saas/ui';
import { PageHeader } from '@/components/page-header';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';

export default function PlatformSupportTicketDetailPage() {
  const params = useParams<{ ticketId: string }>();
  const ticketId = params?.ticketId;
  const { can } = usePlatformAdmin();
  const canManage = can(PlatformPermissions.SUPPORT_TICKETS_MANAGE);

  const [data, setData] = React.useState<any>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [replyBody, setReplyBody] = React.useState('');
  const [visibility, setVisibility] = React.useState<'public' | 'internal_note'>('public');
  const [nextStatus, setNextStatus] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!ticketId) return;
    setLoading(true);
    setError('');
    try {
      const res = await platformApiClient<any>(`/platform/support/tickets/${ticketId}`);
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar chamado.');
    } finally {
      setLoading(false);
    }
  }, [ticketId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function sendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!ticketId || !replyBody.trim()) return;
    setBusy(true);
    setError('');
    try {
      await platformApiClient(`/platform/support/tickets/${ticketId}/reply`, {
        method: 'POST',
        body: JSON.stringify({
          body: replyBody.trim(),
          visibility,
          ...(nextStatus ? { nextStatus } : {}),
        }),
      });
      setReplyBody('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao enviar resposta.');
    } finally {
      setBusy(false);
    }
  }

  async function downloadAttachment(attachmentId: string) {
    if (!ticketId) return;
    try {
      const res = await platformApiClient<{ url: string }>(
        `/platform/support/tickets/${ticketId}/attachments/${attachmentId}/download-url`,
      );
      window.open(res.url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setError(err?.message || 'Erro ao baixar anexo.');
    }
  }

  if (loading) return <LoadingState message="Carregando chamado..." />;
  if (error && !data) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return null;

  const { ticket, messages, attachments } = data;

  return (
    <div className="space-y-6">
      <Link
        href="/support"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Voltar à fila de suporte
      </Link>

      <PageHeader
        eyebrow={`Chamado #${ticket.ticket_number} · ${ticket.tenants?.name || ''}`}
        title={ticket.subject}
        description={`Status: ${ticket.status} · Prioridade: ${ticket.priority} · Categoria: ${ticket.category}`}
      />

      {error && <ErrorState message={error} />}

      <Card>
        <CardContent className="space-y-4 p-6">
          <h2 className="text-base font-semibold">Histórico de Conversa e Notas Internas</h2>
          <div className="space-y-3">
            {(messages ?? []).map((m: any) => (
              <div
                key={m.id}
                className={`rounded-xl border p-4 text-sm ${
                  m.visibility === 'internal_note'
                    ? 'border-amber-500/40 bg-amber-500/10'
                    : m.author_type === 'platform_user'
                      ? 'border-primary/30 bg-primary/5'
                      : 'border-border bg-card'
                }`}
              >
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">
                      {m.author_type === 'platform_user'
                        ? m.platform_users?.full_name || 'Equipe PedeHub'
                        : 'Cliente'}
                    </span>
                    {m.visibility === 'internal_note' && (
                      <Badge variant="outline" className="gap-1">
                        <Lock className="h-3 w-3" /> Nota Interna (privada)
                      </Badge>
                    )}
                  </div>
                  <span className="text-muted-foreground">
                    {new Date(m.created_at).toLocaleString('pt-BR')}
                  </span>
                </div>
                <p className="whitespace-pre-wrap">{m.body}</p>
              </div>
            ))}
          </div>

          {attachments?.length > 0 && (
            <div className="space-y-2 border-t border-border pt-4">
              <p className="text-xs font-semibold uppercase text-muted-foreground">Anexos</p>
              <div className="flex flex-wrap gap-2">
                {attachments.map((att: any) => (
                  <Button
                    key={att.id}
                    size="sm"
                    variant="outline"
                    onClick={() => void downloadAttachment(att.id)}
                  >
                    <Download className="mr-1.5 h-3.5 w-3.5" />
                    {att.file_name}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {canManage && (
        <Card>
          <CardContent className="p-6">
            <form onSubmit={sendReply} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="rep-vis">Visibilidade</Label>
                  <select
                    id="rep-vis"
                    value={visibility}
                    onChange={(e) => setVisibility(e.target.value as any)}
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  >
                    <option value="public">Resposta Pública (visível ao cliente)</option>
                    <option value="internal_note">Nota Interna (somente equipe)</option>
                  </select>
                </div>
                <div>
                  <Label htmlFor="rep-status">Alterar Status (opcional)</Label>
                  <select
                    id="rep-status"
                    value={nextStatus}
                    onChange={(e) => setNextStatus(e.target.value)}
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  >
                    <option value="">Manter / Automático</option>
                    <option value="in_progress">Em atendimento</option>
                    <option value="waiting_customer">Aguardando cliente</option>
                    <option value="resolved">Resolvido</option>
                    <option value="closed">Encerrado</option>
                  </select>
                </div>
              </div>
              <div>
                <Label htmlFor="rep-body" required>Mensagem</Label>
                <textarea
                  id="rep-body"
                  required
                  rows={4}
                  value={replyBody}
                  onChange={(e) => setReplyBody(e.target.value)}
                  className="mt-1 w-full rounded-md border border-input bg-background p-3 text-sm"
                  placeholder="Digite sua resposta ou nota interna..."
                />
              </div>
              <Button type="submit" isLoading={busy}>
                <Send className="mr-2 h-4 w-4" />
                Enviar
              </Button>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Download, Paperclip, RotateCcw, Send } from 'lucide-react';
import {
  Button,
  Card,
  CardContent,
  ErrorState,
  Input,
  Label,
  LoadingState,
} from '@saas/ui';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

export default function TenantSupportTicketDetailPage() {
  const params = useParams<{ ticketId: string }>();
  const ticketId = params?.ticketId;
  const { tenantId } = useMerchantAdmin();

  const [data, setData] = React.useState<any>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [body, setBody] = React.useState('');
  const [reopenReason, setReopenReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!tenantId || !ticketId) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<any>(`/support/tickets/${ticketId}`, { tenantId });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar chamado.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, ticketId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function sendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !ticketId || !body.trim()) return;
    setBusy(true);
    setError('');
    try {
      await apiClient(`/support/tickets/${ticketId}/messages`, {
        method: 'POST',
        tenantId,
        body: JSON.stringify({ body: body.trim() }),
      });
      setBody('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao enviar mensagem.');
    } finally {
      setBusy(false);
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !tenantId || !ticketId) return;
    setBusy(true);
    setError('');
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]!);
      }
      const contentBase64 = btoa(binary);
      await apiClient(`/support/tickets/${ticketId}/attachments`, {
        method: 'POST',
        tenantId,
        body: JSON.stringify({
          fileName: file.name,
          contentType: file.type || 'application/octet-stream',
          contentBase64,
        }),
      });
      await load();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível enviar o anexo.');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  async function downloadAttachment(attachmentId: string) {
    if (!tenantId || !ticketId) return;
    try {
      const res = await apiClient<{ url: string }>(
        `/support/tickets/${ticketId}/attachments/${attachmentId}/download-url`,
        { tenantId },
      );
      window.open(res.url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setError(err?.message || 'Erro ao baixar anexo.');
    }
  }

  async function handleReopen(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !ticketId || !reopenReason.trim()) return;
    setBusy(true);
    setError('');
    try {
      await apiClient(`/support/tickets/${ticketId}/reopen`, {
        method: 'POST',
        tenantId,
        body: JSON.stringify({ reason: reopenReason.trim() }),
      });
      setReopenReason('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao reabrir chamado.');
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <LoadingState message="Carregando conversa..." />;
  if (error && !data) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return null;

  const { ticket, messages, attachments } = data;
  const isClosedOrResolved = ['resolved', 'closed'].includes(ticket.status);

  return (
    <div className="space-y-6">
      <Link
        href="/support"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Voltar para Ajuda e Suporte
      </Link>

      <PageHeader
        eyebrow={`Chamado #${ticket.ticket_number}`}
        title={ticket.subject}
        description={`Status: ${ticket.status} · Prioridade: ${ticket.priority} · Categoria: ${ticket.category}`}
      />

      {error && <ErrorState message={error} />}

      <Card>
        <CardContent className="space-y-4 p-6">
          <div className="space-y-3">
            {(messages ?? []).map((m: any) => (
              <div
                key={m.id}
                className={`rounded-xl border p-4 text-sm ${
                  m.author_type === 'platform_user'
                    ? 'border-primary/30 bg-primary/5'
                    : 'border-border bg-card'
                }`}
              >
                <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                  <span className="font-semibold text-foreground">
                    {m.author_type === 'platform_user' ? 'Equipe PedeHub' : 'Você'}
                  </span>
                  <span>{new Date(m.created_at).toLocaleString('pt-BR')}</span>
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

      {ticket.status !== 'closed' && (
        <Card>
          <CardContent className="space-y-4 p-6">
            <form onSubmit={sendMessage} className="space-y-3">
              <Label htmlFor="msg-body">Enviar Mensagem</Label>
              <textarea
                id="msg-body"
                required
                rows={3}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="w-full rounded-md border border-input bg-background p-3 text-sm"
                placeholder="Escreva sua resposta..."
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-muted">
                  <Paperclip className="h-3.5 w-3.5" />
                  Anexar arquivo (PNG/JPG/WEBP/PDF/TXT até 5 MB)
                  <input
                    type="file"
                    accept=".png,.jpg,.jpeg,.webp,.pdf,.txt"
                    className="hidden"
                    onChange={(e) => void handleFileSelect(e)}
                    disabled={busy}
                  />
                </label>
                <Button type="submit" isLoading={busy}>
                  <Send className="mr-2 h-4 w-4" />
                  Enviar Resposta
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {isClosedOrResolved && (
        <Card>
          <CardContent className="p-6">
            <form onSubmit={handleReopen} className="space-y-3">
              <Label htmlFor="reopen-reason" required>
                Precisa continuar o atendimento? Reabra este chamado:
              </Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id="reopen-reason"
                  required
                  minLength={5}
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  placeholder="Informe o motivo da reabertura..."
                />
                <Button type="submit" variant="outline" isLoading={busy}>
                  <RotateCcw className="mr-1.5 h-4 w-4" />
                  Reabrir Chamado
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

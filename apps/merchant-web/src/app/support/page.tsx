'use client';

import * as React from 'react';
import Link from 'next/link';
import { LifeBuoy, Plus, Search } from 'lucide-react';
import {
  SUPPORT_TICKET_CATEGORY_VALUES,
  SUPPORT_TICKET_PRIORITY_VALUES,
} from './support-constants';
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
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

const STATUS_LABELS: Record<string, string> = {
  open: 'Aberto',
  in_progress: 'Em atendimento',
  waiting_customer: 'Aguardando sua resposta',
  resolved: 'Resolvido',
  closed: 'Encerrado',
};

const CATEGORY_LABELS: Record<string, string> = {
  billing: 'Planos e Faturamento',
  payments: 'Pagamentos e Pix',
  integrations: 'Integrações (99Food/iFood)',
  orders: 'Pedidos e Cardápio',
  account: 'Conta e Acessos',
  other: 'Outros',
};

export default function TenantSupportPage() {
  const { tenantId, storeId, role, assisted } = useMerchantAdmin();
  const [tickets, setTickets] = React.useState<any[]>([]);
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [search, setSearch] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const [openModal, setOpenModal] = React.useState(false);
  const [subject, setSubject] = React.useState('');
  const [category, setCategory] = React.useState('other');
  const [priority, setPriority] = React.useState('normal');
  const [description, setDescription] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ status: statusFilter });
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiClient<{ items: any[] }>(`/support/tickets?${qs.toString()}`, {
        tenantId,
      });
      setTickets(res.items ?? []);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível carregar seus chamados.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, statusFilter, search]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId) return;
    setBusy(true);
    setError('');
    try {
      await apiClient('/support/tickets', {
        method: 'POST',
        tenantId,
        ...(storeId ? { storeId } : {}),
        body: JSON.stringify({
          subject: subject.trim(),
          category,
          priority,
          description: description.trim(),
        }),
      });
      setOpenModal(false);
      setSubject('');
      setDescription('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível abrir o chamado.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Atendimento PedeHub"
        title="Ajuda e Suporte"
        description="Abra chamados técnicos ou comerciais, envie anexos e acompanhe o retorno da nossa equipe."
        action={
          <div className="flex flex-wrap gap-2">
            {!assisted && (role === 'owner' || role === 'admin') && (
              <Link href="/support/assistance">
                <Button variant="outline">Autorizações de assistência</Button>
              </Link>
            )}
            <Button onClick={() => setOpenModal(true)}>
              <Plus className="mr-2 h-4 w-4" />
              Abrir Chamado
            </Button>
          </div>
        }
      />

      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-3">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar chamados por assunto..."
              className="pl-9"
            />
          </div>
          <select
            aria-label="Filtrar status dos chamados"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="all">Todos os status</option>
            <option value="open">Aberto</option>
            <option value="in_progress">Em atendimento</option>
            <option value="waiting_customer">Aguardando resposta</option>
            <option value="resolved">Resolvido</option>
            <option value="closed">Encerrado</option>
          </select>
        </CardContent>
      </Card>

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {loading ? (
        <LoadingState message="Carregando chamados de suporte..." />
      ) : tickets.length === 0 ? (
        <EmptyState
          title="Nenhum chamado aberto"
          description="Precisa de ajuda com sua assinatura, pedidos ou integrações? Abra um chamado."
          icon={LifeBuoy}
        />
      ) : (
        <div className="space-y-3">
          {tickets.map((t) => (
            <Card key={t.id}>
              <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/support/${t.id}`}
                      className="font-semibold hover:text-primary hover:underline"
                    >
                      #{t.ticket_number} · {t.subject}
                    </Link>
                    <Badge variant="outline">{CATEGORY_LABELS[t.category] || t.category}</Badge>
                    <Badge variant={t.status === 'resolved' ? 'success' : 'secondary'}>
                      {STATUS_LABELS[t.status] || t.status}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Prioridade: {t.priority} · Atualizado em{' '}
                    {new Date(t.updated_at).toLocaleString('pt-BR')}
                  </p>
                </div>
                <Link href={`/support/${t.id}`}>
                  <Button size="sm" variant="outline">
                    Ver Conversa
                  </Button>
                </Link>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <ModalForm
        open={openModal}
        onOpenChange={setOpenModal}
        title="Abrir Chamado de Suporte"
        description="A empresa e a unidade ativas serão vinculadas automaticamente."
        submitLabel="Enviar Chamado"
        isLoading={busy}
        onSubmit={handleCreate}
      >
        <div className="space-y-3">
          <div>
            <Label htmlFor="sup-cat" required>Categoria</Label>
            <select
              id="sup-cat"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              {SUPPORT_TICKET_CATEGORY_VALUES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c] || c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="sup-prio">Prioridade</Label>
            <select
              id="sup-prio"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              {SUPPORT_TICKET_PRIORITY_VALUES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="sup-subj" required>Assunto</Label>
            <Input
              id="sup-subj"
              required
              minLength={5}
              maxLength={160}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Resumo do problema ou dúvida..."
            />
          </div>
          <div>
            <Label htmlFor="sup-desc" required>Descrição detalhada</Label>
            <textarea
              id="sup-desc"
              required
              minLength={10}
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 w-full rounded-md border border-input bg-background p-3 text-sm"
              placeholder="Descreva o que aconteceu e informe números de pedido, se aplicável..."
            />
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

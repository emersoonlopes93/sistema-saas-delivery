'use client';

import * as React from 'react';
import { MessageSquare, Star, X } from 'lucide-react';
import { Badge, Button, Card, CardContent, LoadingState } from '@saas/ui';
import { apiClient } from '@/lib/api-client';

type AfterSalesItem = {
  id: string;
  order_id: string | null;
  request_type: 'cancellation_request' | 'support' | 'refund_inquiry';
  subject: string;
  message: string;
  status: 'open' | 'in_review' | 'resolved' | 'rejected';
  merchant_response: string | null;
  created_at: string;
  orders?: { order_number?: number; operational_status?: string; payment_status?: string; total_cents?: number } | null;
};

type ReviewItem = {
  id: string;
  order_id: string;
  rating: number;
  comment: string | null;
  created_at: string;
  orders?: { order_number?: number } | null;
};

const REQUEST_TYPE_LABELS: Record<string, string> = {
  cancellation_request: 'Solicitação de cancelamento',
  support: 'Suporte ao cliente',
  refund_inquiry: 'Dúvida sobre estorno',
};

const STATUS_LABELS: Record<string, string> = {
  open: 'Aberta',
  in_review: 'Em análise',
  resolved: 'Resolvida',
  rejected: 'Recusada',
};

export function ConsumerAfterSalesDrawer({
  open,
  onClose,
  tenantId,
  storeId,
  canRespond,
}: {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  storeId: string;
  canRespond: boolean;
}) {
  const [tab, setTab] = React.useState<'requests' | 'reviews'>('requests');
  const [loading, setLoading] = React.useState(false);
  const [requests, setRequests] = React.useState<AfterSalesItem[]>([]);
  const [reviews, setReviews] = React.useState<ReviewItem[]>([]);
  const [draftResponses, setDraftResponses] = React.useState<Record<string, string>>({});
  const [savingId, setSavingId] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState('');

  const load = React.useCallback(async () => {
    if (!open || !tenantId || !storeId) return;
    setLoading(true);
    setFeedback('');
    try {
      const [reqRes, revRes] = await Promise.all([
        apiClient<{ items: AfterSalesItem[] }>('/orders/after-sales', { tenantId, storeId }),
        apiClient<{ items: ReviewItem[] }>('/orders/reviews', { tenantId, storeId }),
      ]);
      setRequests(reqRes.items ?? []);
      setReviews(revRes.items ?? []);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Erro ao carregar pós-venda.');
    } finally {
      setLoading(false);
    }
  }, [open, tenantId, storeId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const updateRequest = async (id: string, status: 'in_review' | 'resolved' | 'rejected') => {
    const responseText = (draftResponses[id] || '').trim();
    if (responseText.length < 2) {
      setFeedback('Informe uma resposta ao cliente antes de atualizar a solicitação.');
      return;
    }
    setSavingId(id);
    setFeedback('');
    try {
      await apiClient(`/orders/after-sales/${id}`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({ status, merchantResponse: responseText }),
      });
      setFeedback('Resposta registrada com sucesso. Lembrete: cancelamentos e estornos devem ser executados no fluxo próprio do pedido/pagamento.');
      await load();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Não foi possível atualizar a solicitação.');
    } finally {
      setSavingId(null);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" role="dialog" aria-modal="true" aria-label="Pós-venda e avaliações">
      <div className="flex h-full w-full max-w-xl flex-col bg-background shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <h2 className="text-base font-bold">Pós-venda e avaliações</h2>
            <p className="text-xs text-muted-foreground">
              Solicitações registradas no portal do cliente nunca executam estorno automático.
            </p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Fechar pós-venda">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex gap-2 border-b border-border px-5 py-2.5">
          <Button
            type="button"
            size="sm"
            variant={tab === 'requests' ? 'primary' : 'outline'}
            onClick={() => setTab('requests')}
          >
            <MessageSquare className="mr-1.5 h-3.5 w-3.5" />
            Solicitações ({requests.length})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={tab === 'reviews' ? 'primary' : 'outline'}
            onClick={() => setTab('reviews')}
          >
            <Star className="mr-1.5 h-3.5 w-3.5" />
            Avaliações ({reviews.length})
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {feedback && (
            <div className="rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs">
              {feedback}
            </div>
          )}

          {loading ? (
            <LoadingState message="Carregando registros..." />
          ) : tab === 'requests' ? (
            requests.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma solicitação de cliente registrada nesta unidade.</p>
            ) : (
              requests.map((item) => (
                <Card key={item.id}>
                  <CardContent className="space-y-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Badge variant="outline">{REQUEST_TYPE_LABELS[item.request_type] || item.request_type}</Badge>
                      <Badge variant={item.status === 'open' ? 'secondary' : 'outline'}>
                        {STATUS_LABELS[item.status] || item.status}
                      </Badge>
                    </div>
                    <div>
                      <p className="text-sm font-semibold">{item.subject}</p>
                      {item.orders?.order_number && (
                        <p className="text-xs text-muted-foreground">
                          Pedido #{item.orders.order_number} · Status: {item.orders.operational_status} · Pagamento: {item.orders.payment_status}
                        </p>
                      )}
                      <p className="mt-1.5 text-xs text-muted-foreground whitespace-pre-wrap">{item.message}</p>
                    </div>
                    {item.merchant_response && (
                      <div className="rounded-lg bg-muted/40 p-2.5 text-xs">
                        <span className="font-semibold">Resposta da loja: </span>
                        {item.merchant_response}
                      </div>
                    )}
                    {canRespond && (item.status === 'open' || item.status === 'in_review') && (
                      <div className="space-y-2 border-t border-border pt-2">
                        <textarea
                          rows={2}
                          value={draftResponses[item.id] ?? ''}
                          onChange={(e) => setDraftResponses((prev) => ({ ...prev, [item.id]: e.target.value }))}
                          placeholder="Escreva a resposta para o consumidor..."
                          className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-xs"
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={savingId === item.id}
                            onClick={() => void updateRequest(item.id, 'in_review')}
                          >
                            Em análise
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={savingId === item.id}
                            onClick={() => void updateRequest(item.id, 'resolved')}
                          >
                            Marcar resolvida
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={savingId === item.id}
                            onClick={() => void updateRequest(item.id, 'rejected')}
                          >
                            Recusar
                          </Button>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))
            )
          ) : reviews.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma avaliação registrada nesta unidade.</p>
          ) : (
            reviews.map((rev) => (
              <Card key={rev.id}>
                <CardContent className="space-y-1.5 p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold">
                      Pedido #{rev.orders?.order_number ?? '—'}
                    </span>
                    <span className="text-xs font-bold text-amber-600">{'★'.repeat(rev.rating)} ({rev.rating}/5)</span>
                  </div>
                  {rev.comment && <p className="text-xs text-muted-foreground">{rev.comment}</p>}
                  <p className="text-[11px] text-muted-foreground">
                    {new Date(rev.created_at).toLocaleString('pt-BR')}
                  </p>
                </CardContent>
              </Card>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

'use client';

import * as React from 'react';
import { Megaphone, Plus, Search, Users } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Input,
  Label,
  LoadingState,
  ModalForm,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { CouponRecord, CrmSegmentType } from '@saas/contracts';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

interface SegmentCustomerItem {
  customerId: string;
  name: string;
  phone: string;
  validOrders: number;
  totalSpentCents: number;
  avgTicketCents: number;
  firstOrderAt: string | null;
  lastOrderAt: string | null;
  daysSinceLastOrder: number | null;
  cashbackBalanceCents: number;
  pointsBalance: number;
}

interface CampaignRecord {
  id: string;
  name: string;
  description: string | null;
  segmentType: CrmSegmentType;
  couponId: string | null;
  couponCode: string | null;
  status: 'draft' | 'active' | 'paused' | 'ended';
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const SEGMENT_TABS: Array<{ id: CrmSegmentType; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'new', label: 'Novos' },
  { id: 'recurring', label: 'Recorrentes' },
  { id: 'inactive', label: 'Inativos' },
  { id: 'top_frequency', label: 'Maior Frequência' },
  { id: 'top_spend', label: 'Maior Gasto' },
  { id: 'near_reward', label: 'Perto de Recompensa' },
];

const STATUS_BADGE: Record<CampaignRecord['status'], 'secondary' | 'success' | 'outline' | 'destructive'> = {
  draft: 'secondary',
  active: 'success',
  paused: 'outline',
  ended: 'destructive',
};

const STATUS_LABEL: Record<CampaignRecord['status'], string> = {
  draft: 'Rascunho',
  active: 'Ativa',
  paused: 'Pausada',
  ended: 'Encerrada',
};

export default function MarketingSegmentsPage() {
  const { tenantId, storeId, crmLoyaltyEnabled, can, loading: shellLoading, error: shellError } =
    useMerchantAdmin();

  const [segment, setSegment] = React.useState<CrmSegmentType>('all');
  const [period, setPeriod] = React.useState<'7d' | '30d' | '90d' | '180d' | 'all'>('all');
  const [inactiveDays, setInactiveDays] = React.useState('30');
  const [search, setSearch] = React.useState('');
  const [offset, setOffset] = React.useState(0);
  const limit = 20;

  const [items, setItems] = React.useState<SegmentCustomerItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [campaigns, setCampaigns] = React.useState<CampaignRecord[]>([]);
  const [coupons, setCoupons] = React.useState<CouponRecord[]>([]);

  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');

  // Campaign modal
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingCampaign, setEditingCampaign] = React.useState<CampaignRecord | null>(null);
  const [campName, setCampName] = React.useState('');
  const [campDescription, setCampDescription] = React.useState('');
  const [campSegment, setCampSegment] = React.useState<CrmSegmentType>('inactive');
  const [campCouponId, setCampCouponId] = React.useState('');
  const [campStatus, setCampStatus] = React.useState<CampaignRecord['status']>('active');
  const [savingCamp, setSavingCamp] = React.useState(false);

  const canView = crmLoyaltyEnabled && can(Permissions.CRM_VIEW);
  const canManage = crmLoyaltyEnabled && can(Permissions.CRM_MANAGE);

  const loadSegments = React.useCallback(async () => {
    if (!tenantId || !storeId || !canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        segment,
        period,
        inactiveDays: String(Math.max(1, Number(inactiveDays) || 30)),
        limit: String(limit),
        offset: String(offset),
        ...(search.trim() ? { search: search.trim() } : {}),
      });
      const [segRes, campList, couponList] = await Promise.all([
        apiClient<{ items: SegmentCustomerItem[]; total: number }>(
          `/marketing/segments?${qs.toString()}`,
          { tenantId, storeId },
        ),
        apiClient<CampaignRecord[]>('/marketing/campaigns', { tenantId, storeId }),
        apiClient<CouponRecord[]>('/marketing/coupons', { tenantId, storeId }),
      ]);
      setItems(segRes.items);
      setTotal(segRes.total);
      setCampaigns(campList);
      setCoupons(couponList);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar segmentação e campanhas.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, canView, segment, period, inactiveDays, search, offset]);

  React.useEffect(() => {
    if (!shellLoading) void loadSegments();
  }, [shellLoading, loadSegments]);

  function openNewCampaign() {
    setEditingCampaign(null);
    setCampName('');
    setCampDescription('');
    setCampSegment(segment);
    setCampCouponId('');
    setCampStatus('active');
    setModalOpen(true);
  }

  function openEditCampaign(c: CampaignRecord) {
    setEditingCampaign(c);
    setCampName(c.name);
    setCampDescription(c.description ?? '');
    setCampSegment(c.segmentType);
    setCampCouponId(c.couponId ?? '');
    setCampStatus(c.status);
    setModalOpen(true);
  }

  async function handleSaveCampaign(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !storeId) return;
    setSavingCamp(true);
    setError('');
    setFeedback('');
    try {
      const payload = {
        name: campName.trim(),
        description: campDescription.trim() || null,
        segmentType: campSegment,
        couponId: campCouponId || null,
        status: campStatus,
      };
      if (editingCampaign) {
        await apiClient(`/marketing/campaigns/${editingCampaign.id}`, {
          method: 'PATCH',
          tenantId,
          storeId,
          body: JSON.stringify(payload),
        });
        setFeedback('Campanha atualizada.');
      } else {
        await apiClient('/marketing/campaigns', {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify(payload),
        });
        setFeedback('Campanha criada.');
      }
      setModalOpen(false);
      await loadSegments();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar campanha.');
    } finally {
      setSavingCamp(false);
    }
  }

  if (shellLoading || loading) {
    return <LoadingState message="Carregando segmentação de clientes..." />;
  }

  if (shellError) {
    return <ErrorState title="Erro de sessão" message={shellError} />;
  }

  if (!canView) {
    return (
      <EmptyState
        title="Acesso indisponível"
        description="Seu plano ou permissão atual não libera a visualização de CRM e segmentação."
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Segmentação CRM e Campanhas"
        description="Analise o comportamento de compra por segmento dinâmico e organize campanhas promocionais."
        action={
          canManage ? (
            <Button onClick={openNewCampaign}>
              <Plus className="mr-2 h-4 w-4" />
              Nova campanha
            </Button>
          ) : null
        }
      />

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      ) : null}

      {feedback ? (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-900 dark:text-emerald-200"
        >
          {feedback}
        </div>
      ) : null}

      {/* Segment Tabs & Filters */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Users className="h-4 w-4 text-muted-foreground" />
            Segmentos Dinâmicos ({total})
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {SEGMENT_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setOffset(0);
                  setSegment(tab.id);
                }}
                className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                  segment === tab.id
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[200px] flex-1">
              <Label htmlFor="seg-search">Buscar cliente</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  id="seg-search"
                  className="pl-8"
                  value={search}
                  onChange={(e) => {
                    setOffset(0);
                    setSearch(e.target.value);
                  }}
                  placeholder="Nome ou telefone..."
                />
              </div>
            </div>
            <div className="w-full sm:w-auto">
              <Label htmlFor="seg-period">Período</Label>
              <select
                id="seg-period"
                className="min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground sm:w-auto"
                value={period}
                onChange={(e) => {
                  setOffset(0);
                  setPeriod(e.target.value as typeof period);
                }}
              >
                <option value="all">Todo período</option>
                <option value="7d">Últimos 7 dias</option>
                <option value="30d">Últimos 30 dias</option>
                <option value="90d">Últimos 90 dias</option>
                <option value="180d">Últimos 180 dias</option>
              </select>
            </div>
            {segment === 'inactive' ? (
              <div className="w-full sm:w-32">
                <Label htmlFor="seg-inactive-days">Inativo há (dias)</Label>
                <Input
                  id="seg-inactive-days"
                  type="number"
                  min={1}
                  value={inactiveDays}
                  onChange={(e) => {
                    setOffset(0);
                    setInactiveDays(e.target.value);
                  }}
                />
              </div>
            ) : null}
          </div>

          {items.length === 0 ? (
            <EmptyState
              title="Nenhum cliente encontrado neste segmento"
              description="Ajuste os filtros ou o período para visualizar outros clientes."
            />
          ) : (
            <>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-border text-xs text-muted-foreground">
                    <tr>
                      <th className="py-2 pr-4">Cliente</th>
                      <th className="py-2 pr-4">Pedidos</th>
                      <th className="py-2 pr-4">Total Gasto</th>
                      <th className="py-2 pr-4">Ticket Médio</th>
                      <th className="py-2 pr-4">Último Pedido</th>
                      <th className="py-2 pr-4">Cashback / Pontos</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {items.map((c) => (
                      <tr key={c.customerId}>
                        <td className="py-2.5 pr-4">
                          <div className="font-medium text-foreground">{c.name}</div>
                          <div className="text-xs text-muted-foreground">{c.phone}</div>
                        </td>
                        <td className="py-2.5 pr-4 text-foreground">{c.validOrders}</td>
                        <td className="py-2.5 pr-4 text-foreground">
                          {formatCurrencyCentsBRL(c.totalSpentCents)}
                        </td>
                        <td className="py-2.5 pr-4 text-foreground">
                          {formatCurrencyCentsBRL(c.avgTicketCents)}
                        </td>
                        <td className="py-2.5 pr-4 text-xs text-muted-foreground">
                          {c.daysSinceLastOrder != null ? `há ${c.daysSinceLastOrder}d` : '—'}
                        </td>
                        <td className="py-2.5 pr-4 text-xs">
                          <span className="font-medium text-emerald-700 dark:text-emerald-400">
                            {formatCurrencyCentsBRL(c.cashbackBalanceCents)}
                          </span>{' '}
                          · <span className="text-primary">{c.pointsBalance} pts</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="space-y-3 md:hidden">
                {items.map((c) => (
                  <div
                    key={c.customerId}
                    className="space-y-2 rounded-lg border border-border bg-muted/20 p-3 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-medium text-foreground">{c.name}</div>
                        <div className="text-muted-foreground">{c.phone}</div>
                      </div>
                      <Badge variant="outline">{c.validOrders} pedido(s)</Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-muted-foreground">
                      <div>
                        <span className="block">Total gasto</span>
                        <strong className="text-foreground">
                          {formatCurrencyCentsBRL(c.totalSpentCents)}
                        </strong>
                      </div>
                      <div>
                        <span className="block">Ticket médio</span>
                        <strong className="text-foreground">
                          {formatCurrencyCentsBRL(c.avgTicketCents)}
                        </strong>
                      </div>
                      <div>
                        <span className="block">Último pedido</span>
                        <strong className="text-foreground">
                          {c.daysSinceLastOrder != null ? `há ${c.daysSinceLastOrder}d` : '—'}
                        </strong>
                      </div>
                      <div>
                        <span className="block">Cashback / Pontos</span>
                        <strong className="text-emerald-700 dark:text-emerald-400">
                          {formatCurrencyCentsBRL(c.cashbackBalanceCents)}
                        </strong>{' '}
                        · <span className="text-primary">{c.pointsBalance} pts</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {total > limit ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs text-muted-foreground">
              <span>
                Mostrando {offset + 1}–{Math.min(offset + limit, total)} de {total}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - limit))}
                >
                  Anterior
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset + limit >= total}
                  onClick={() => setOffset(offset + limit)}
                >
                  Próxima
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Promotional Campaigns */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Megaphone className="h-4 w-4 text-muted-foreground" />
            Campanhas Promocionais ({campaigns.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {campaigns.length === 0 ? (
            <EmptyState
              title="Nenhuma campanha cadastrada"
              description="Crie campanhas vinculadas a segmentos e cupons para acompanhar suas ações."
            />
          ) : (
            <div className="divide-y divide-border">
              {campaigns.map((camp) => (
                <div key={camp.id} className="flex flex-wrap items-center justify-between gap-4 py-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-foreground">{camp.name}</span>
                      <Badge variant={STATUS_BADGE[camp.status]}>
                        {STATUS_LABEL[camp.status]}
                      </Badge>
                    </div>
                    {camp.description ? (
                      <p className="text-xs text-muted-foreground">{camp.description}</p>
                    ) : null}
                    <p className="mt-1 text-xs text-muted-foreground">
                      Segmento: <strong className="text-foreground">{camp.segmentType}</strong>
                      {camp.couponCode ? (
                        <>
                          {' '}
                          · Cupom vinculado: <strong className="text-foreground">{camp.couponCode}</strong>
                        </>
                      ) : null}
                    </p>
                  </div>
                  {canManage ? (
                    <Button variant="outline" size="sm" onClick={() => openEditCampaign(camp)}>
                      Editar
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Campaign Modal */}
      <ModalForm
        open={modalOpen}
        onOpenChange={setModalOpen}
        title={editingCampaign ? 'Editar campanha' : 'Nova campanha promocional'}
        submitLabel="Salvar"
        isLoading={savingCamp}
        maxWidth="md"
        onSubmit={handleSaveCampaign}
      >
        <div className="space-y-4">
          <div>
            <Label htmlFor="camp-name">Nome da campanha</Label>
            <Input
              id="camp-name"
              required
              value={campName}
              onChange={(e) => setCampName(e.target.value)}
              placeholder="Ex.: Reativação 30 dias"
            />
          </div>
          <div>
            <Label htmlFor="camp-desc">Descrição (opcional)</Label>
            <Input
              id="camp-desc"
              value={campDescription}
              onChange={(e) => setCampDescription(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="camp-seg">Segmento alvo</Label>
            <select
              id="camp-seg"
              className="mt-1 min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              value={campSegment}
              onChange={(e) => setCampSegment(e.target.value as CrmSegmentType)}
            >
              {SEGMENT_TABS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="camp-coupon">Cupom associado (opcional)</Label>
            <select
              id="camp-coupon"
              className="mt-1 min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              value={campCouponId}
              onChange={(e) => setCampCouponId(e.target.value)}
            >
              <option value="">Sem cupom vinculado</option>
              {coupons.map((cp) => (
                <option key={cp.id} value={cp.id}>
                  {cp.code} — {cp.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="camp-status">Status</Label>
            <select
              id="camp-status"
              className="mt-1 min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              value={campStatus}
              onChange={(e) => setCampStatus(e.target.value as CampaignRecord['status'])}
            >
              <option value="draft">Rascunho</option>
              <option value="active">Ativa</option>
              <option value="paused">Pausada</option>
              <option value="ended">Encerrada</option>
            </select>
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

'use client';

import * as React from 'react';
import { Plus, TicketPercent } from 'lucide-react';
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
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { CouponRecord } from '@saas/contracts';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

function parseReaisToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/\./g, '').replace(',', '.');
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

export default function MarketingCouponsPage() {
  const { tenantId, storeId, crmLoyaltyEnabled, can, loading: shellLoading, error: shellError } =
    useMerchantAdmin();
  const [coupons, setCoupons] = React.useState<CouponRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [modalOpen, setModalOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  const [code, setCode] = React.useState('');
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [discountType, setDiscountType] = React.useState<'percentage' | 'fixed'>('percentage');
  const [discountValue, setDiscountValue] = React.useState('10');
  const [maxDiscountReais, setMaxDiscountReais] = React.useState('');
  const [minOrderReais, setMinOrderReais] = React.useState('0,00');
  const [fulfillmentScope, setFulfillmentScope] = React.useState<'both' | 'delivery' | 'pickup'>('both');
  const [firstOrderOnly, setFirstOrderOnly] = React.useState(false);
  const [maxTotalUses, setMaxTotalUses] = React.useState('');
  const [maxUsesPerCustomer, setMaxUsesPerCustomer] = React.useState('1');
  const [expiresAt, setExpiresAt] = React.useState('');

  const canView = crmLoyaltyEnabled && can(Permissions.CRM_VIEW);
  const canManage = crmLoyaltyEnabled && can(Permissions.CRM_MANAGE);

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId || !canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const list = await apiClient<CouponRecord[]>('/marketing/coupons', { tenantId, storeId });
      setCoupons(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao listar cupons.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, canView]);

  React.useEffect(() => {
    if (!shellLoading) void load();
  }, [shellLoading, load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage || saving) return;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const parsedVal =
        discountType === 'percentage'
          ? Math.round(Number(discountValue))
          : parseReaisToCents(discountValue) ?? 0;
      const maxDiscountCents =
        discountType === 'percentage' ? parseReaisToCents(maxDiscountReais) : null;
      const minOrderCents = parseReaisToCents(minOrderReais) ?? 0;

      await apiClient('/marketing/coupons', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          code: code.trim().toUpperCase(),
          name: name.trim(),
          description: description.trim() || null,
          discountType,
          discountValue: parsedVal,
          maxDiscountCents: maxDiscountCents && maxDiscountCents > 0 ? maxDiscountCents : null,
          minOrderCents,
          appliesToFulfillment: fulfillmentScope,
          firstOrderOnly,
          maxTotalUses: maxTotalUses.trim() ? Number(maxTotalUses) : null,
          maxUsesPerCustomer: maxUsesPerCustomer.trim() ? Number(maxUsesPerCustomer) : null,
          expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
          active: true,
        }),
      });
      setModalOpen(false);
      setCode('');
      setName('');
      setDescription('');
      setFeedback('Cupom criado com sucesso.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar cupom.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(coupon: CouponRecord) {
    if (!canManage) return;
    try {
      await apiClient(`/marketing/coupons/${coupon.id}`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({ active: !coupon.active }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar cupom.');
    }
  }

  if (shellLoading || loading) return <LoadingState message="Carregando cupons..." />;
  if (shellError) return <ErrorState message={shellError} />;
  if (!canView) return <ErrorState message="Módulo ou permissão indisponível para cupons." />;

  const filtered = coupons.filter((c) => {
    const term = search.trim().toLowerCase();
    if (!term) return true;
    return c.code.toLowerCase().includes(term) || c.name.toLowerCase().includes(term);
  });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Marketing & Fidelidade"
        title="Cupons de desconto"
        description="Gerencie códigos promocionais com regras de valor mínimo, teto, primeira compra e limite por cliente."
        action={
          canManage ? (
            <Button onClick={() => setModalOpen(true)}>
              <Plus className="mr-1.5 h-4 w-4" />
              Novo cupom
            </Button>
          ) : null
        }
      />

      {error && <ErrorState message={error} />}
      {feedback && (
        <p role="status" className="rounded-lg bg-emerald-500/10 px-4 py-2 text-sm text-emerald-700 dark:text-emerald-300">
          {feedback}
        </p>
      )}

      <div className="flex items-center gap-3">
        <Input
          placeholder="Buscar por código ou nome..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-sm"
        />
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={TicketPercent}
          title="Nenhum cupom encontrado"
          description="Crie seu primeiro cupom promocional para impulsionar pedidos."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {filtered.map((coupon) => (
            <Card key={coupon.id}>
              <CardContent className="space-y-3 p-5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-primary/10 px-2 py-0.5 font-mono text-sm font-bold text-primary">
                        {coupon.code}
                      </span>
                      <Badge variant={coupon.active ? 'default' : 'outline'}>
                        {coupon.active ? 'Ativo' : 'Inativo'}
                      </Badge>
                    </div>
                    <h3 className="mt-1.5 font-semibold">{coupon.name}</h3>
                    {coupon.description && (
                      <p className="text-xs text-muted-foreground">{coupon.description}</p>
                    )}
                  </div>
                  {canManage && (
                    <Button variant="outline" size="sm" onClick={() => void toggleActive(coupon)}>
                      {coupon.active ? 'Desativar' : 'Ativar'}
                    </Button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
                  <span>
                    Desconto:{' '}
                    <strong className="text-foreground">
                      {coupon.discountType === 'percentage'
                        ? `${coupon.discountValue}%`
                        : formatCurrencyCentsBRL(coupon.discountValue)}
                    </strong>
                    {coupon.maxDiscountCents
                      ? ` (teto ${formatCurrencyCentsBRL(coupon.maxDiscountCents)})`
                      : ''}
                  </span>
                  <span>
                    Mínimo:{' '}
                    <strong className="text-foreground">
                      {formatCurrencyCentsBRL(coupon.minOrderCents)}
                    </strong>
                  </span>
                  <span>
                    Usos:{' '}
                    <strong className="text-foreground">
                      {coupon.totalRedemptions}
                      {coupon.maxTotalUses ? ` / ${coupon.maxTotalUses}` : ''}
                    </strong>
                  </span>
                  <span>
                    Concedido:{' '}
                    <strong className="text-foreground">
                      {formatCurrencyCentsBRL(coupon.totalDiscountGrantedCents)}
                    </strong>
                  </span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <Card className="max-h-[90vh] w-full max-w-lg overflow-y-auto">
            <CardContent className="space-y-4 p-6">
              <h2 className="text-lg font-semibold">Novo cupom promocional</h2>
              <form onSubmit={(e) => void handleCreate(e)} className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="cp-code">Código</Label>
                    <Input
                      id="cp-code"
                      required
                      placeholder="BEMVINDO10"
                      value={code}
                      onChange={(e) => setCode(e.target.value.toUpperCase())}
                    />
                  </div>
                  <div>
                    <Label htmlFor="cp-name">Nome</Label>
                    <Input
                      id="cp-name"
                      required
                      placeholder="Boas-vindas"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <Label htmlFor="cp-desc">Descrição (opcional)</Label>
                  <Input
                    id="cp-desc"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <Label htmlFor="cp-type">Tipo</Label>
                    <select
                      id="cp-type"
                      className="min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                      value={discountType}
                      onChange={(e) => setDiscountType(e.target.value as 'percentage' | 'fixed')}
                    >
                      <option value="percentage">Percentual (%)</option>
                      <option value="fixed">Valor fixo (R$)</option>
                    </select>
                  </div>
                  <div>
                    <Label htmlFor="cp-val">
                      {discountType === 'percentage' ? 'Percentual (%)' : 'Valor (R$)'}
                    </Label>
                    <Input
                      id="cp-val"
                      required
                      value={discountValue}
                      onChange={(e) => setDiscountValue(e.target.value)}
                    />
                  </div>
                  {discountType === 'percentage' && (
                    <div>
                      <Label htmlFor="cp-cap">Teto (R$ opcional)</Label>
                      <Input
                        id="cp-cap"
                        placeholder="12,00"
                        value={maxDiscountReais}
                        onChange={(e) => setMaxDiscountReais(e.target.value)}
                      />
                    </div>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <Label htmlFor="cp-min">Pedido mínimo (R$)</Label>
                    <Input
                      id="cp-min"
                      value={minOrderReais}
                      onChange={(e) => setMinOrderReais(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="cp-total-uses">Limite global</Label>
                    <Input
                      id="cp-total-uses"
                      type="number"
                      min={1}
                      placeholder="Ilimitado"
                      value={maxTotalUses}
                      onChange={(e) => setMaxTotalUses(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="cp-cust-uses">Por cliente</Label>
                    <Input
                      id="cp-cust-uses"
                      type="number"
                      min={1}
                      value={maxUsesPerCustomer}
                      onChange={(e) => setMaxUsesPerCustomer(e.target.value)}
                    />
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="cp-scope">Aplicação</Label>
                    <select
                      id="cp-scope"
                      className="min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                      value={fulfillmentScope}
                      onChange={(e) =>
                        setFulfillmentScope(e.target.value as 'both' | 'delivery' | 'pickup')
                      }
                    >
                      <option value="both">Delivery e Retirada</option>
                      <option value="delivery">Somente Delivery</option>
                      <option value="pickup">Somente Retirada</option>
                    </select>
                  </div>
                  <div>
                    <Label htmlFor="cp-exp">Expiração (opcional)</Label>
                    <Input
                      id="cp-exp"
                      type="datetime-local"
                      value={expiresAt}
                      onChange={(e) => setExpiresAt(e.target.value)}
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={firstOrderOnly}
                    onChange={(e) => setFirstOrderOnly(e.target.checked)}
                  />
                  Válido apenas para primeira compra do cliente
                </label>
                <div className="flex justify-end gap-2 pt-2">
                  <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                    Cancelar
                  </Button>
                  <Button type="submit" disabled={saving}>
                    {saving ? 'Salvando...' : 'Salvar cupom'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

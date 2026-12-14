'use client';

import * as React from 'react';
import { Archive, Edit3, Plus, ShieldAlert } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input, ModalForm } from '@saas/ui';
import type { PricingChannel } from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import {
  CHANNEL_LABELS,
  DELIVERY_MODE_LABELS,
  PAYMENT_MODE_LABELS,
  formatBpsPercent,
  formatMoneyCents,
  type ChannelProfileDto,
} from './pricing-types';

type Props = {
  tenantId: string;
  storeId: string;
  profiles: ChannelProfileDto[];
  canManage: boolean;
  onChanged: () => Promise<void>;
  onFeedback: (msg: string) => void;
  onError: (msg: string) => void;
};

type FormState = {
  id: string | null;
  channel: PricingChannel;
  deliveryMode: string;
  paymentMode: string;
  name: string;
  commissionPct: string;
  commissionBase: 'gross_price' | 'net_after_merchant_discount' | 'gross_plus_delivery';
  paymentFeePct: string;
  paymentFeeBase: 'gross_price' | 'net_after_merchant_discount' | 'gross_plus_delivery';
  estimatedTaxPct: string;
  taxBase: 'gross_price' | 'net_after_merchant_discount';
  otherVariablePct: string;
  merchantDiscountPct: string;
  fixedFeeReais: string;
  deliverySubsidyReais: string;
  otherFixedReais: string;
  targetMarginPct: string;
  sourceNote: string;
  notes: string;
};

const EMPTY_FORM: FormState = {
  id: null,
  channel: 'storefront',
  deliveryMode: 'any',
  paymentMode: 'any',
  name: '',
  commissionPct: '',
  commissionBase: 'gross_price',
  paymentFeePct: '',
  paymentFeeBase: 'net_after_merchant_discount',
  estimatedTaxPct: '',
  taxBase: 'net_after_merchant_discount',
  otherVariablePct: '0',
  merchantDiscountPct: '0',
  fixedFeeReais: '',
  deliverySubsidyReais: '0',
  otherFixedReais: '0',
  targetMarginPct: '30',
  sourceNote: '',
  notes: '',
};

function parseNullableBps(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

function parseNullableCents(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

function bpsToInput(bps: number | null): string {
  if (bps === null || bps === undefined) return '';
  return String(bps / 100);
}

function centsToInput(cents: number | null): string {
  if (cents === null || cents === undefined) return '';
  return String(cents / 100);
}

export function PricingProfilesTab({
  tenantId,
  storeId,
  profiles,
  canManage,
  onChanged,
  onFeedback,
  onError,
}: Props) {
  const [modalOpen, setModalOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [form, setForm] = React.useState<FormState>(EMPTY_FORM);

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setModalOpen(true);
  };

  const openEdit = (p: ChannelProfileDto) => {
    setForm({
      id: p.id,
      channel: p.channel,
      deliveryMode: p.deliveryMode,
      paymentMode: p.paymentMode,
      name: p.name,
      commissionPct: bpsToInput(p.commissionBps),
      commissionBase: p.commissionBase,
      paymentFeePct: bpsToInput(p.paymentFeeBps),
      paymentFeeBase: p.paymentFeeBase,
      estimatedTaxPct: bpsToInput(p.estimatedTaxBps),
      taxBase: p.taxBase,
      otherVariablePct: bpsToInput(p.otherVariableBps ?? 0),
      merchantDiscountPct: bpsToInput(p.merchantDiscountBps ?? 0),
      fixedFeeReais: centsToInput(p.fixedFeePerOrderCents),
      deliverySubsidyReais: centsToInput(p.merchantDeliverySubsidyCents ?? 0),
      otherFixedReais: centsToInput(p.otherFixedPerOrderCents ?? 0),
      targetMarginPct: bpsToInput(p.targetContributionMarginBps),
      sourceNote: p.sourceNote ?? '',
      notes: p.notes ?? '',
    });
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      onError('Informe um nome para o perfil de taxas.');
      return;
    }
    setSaving(true);
    onError('');
    try {
      const payload = {
        channel: form.channel,
        deliveryMode: form.deliveryMode,
        paymentMode: form.paymentMode,
        name: form.name.trim(),
        commissionBps: parseNullableBps(form.commissionPct),
        commissionBase: form.commissionBase,
        paymentFeeBps: parseNullableBps(form.paymentFeePct),
        paymentFeeBase: form.paymentFeeBase,
        estimatedTaxBps: parseNullableBps(form.estimatedTaxPct),
        taxBase: form.taxBase,
        otherVariableBps: parseNullableBps(form.otherVariablePct) ?? 0,
        merchantDiscountBps: parseNullableBps(form.merchantDiscountPct) ?? 0,
        fixedFeePerOrderCents: parseNullableCents(form.fixedFeeReais),
        merchantDeliverySubsidyCents: parseNullableCents(form.deliverySubsidyReais) ?? 0,
        otherFixedPerOrderCents: parseNullableCents(form.otherFixedReais) ?? 0,
        targetContributionMarginBps: parseNullableBps(form.targetMarginPct),
        sourceNote: form.sourceNote.trim() || null,
        notes: form.notes.trim() || null,
      };
      if (form.id) {
        await apiClient(`/inventory/pricing/profiles/${form.id}`, {
          method: 'PUT',
          tenantId,
          storeId,
          body: JSON.stringify(payload),
        });
        onFeedback('Perfil de taxas atualizado (nova revisão registrada).');
      } else {
        await apiClient('/inventory/pricing/profiles', {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify(payload),
        });
        onFeedback('Perfil de taxas criado para a loja.');
      }
      setModalOpen(false);
      await onChanged();
    } catch (err: any) {
      onError(err?.message || 'Erro ao salvar perfil de taxas.');
    } finally {
      setSaving(false);
    }
  };

  const handleArchive = async (p: ChannelProfileDto) => {
    onError('');
    try {
      await apiClient(`/inventory/pricing/profiles/${p.id}`, {
        method: 'DELETE',
        tenantId,
        storeId,
      });
      onFeedback(`Perfil "${p.name}" arquivado.`);
      await onChanged();
    } catch (err: any) {
      onError(err?.message || 'Erro ao arquivar perfil.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-foreground">Perfis de taxas e custos por canal</h2>
          <p className="text-xs text-muted-foreground">
            Cada loja define explicitamente suas taxas contratuais. Deixar um campo vazio indica &quot;não informado&quot; (diferente de 0% conhecido).
          </p>
        </div>
        {canManage && (
          <Button variant="primary" onClick={openCreate} data-testid="pricing-new-profile-btn">
            <Plus className="mr-2 h-4 w-4" /> Novo perfil de canal
          </Button>
        )}
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          O PedeHub não define tarifas oficiais universais de marketplaces (iFood, 99Food). Informe as taxas vigentes do seu contrato para cada canal e modalidade.
        </span>
      </div>

      {profiles.length === 0 ? (
        <EmptyState
          title="Nenhum perfil de canal configurado"
          description="Cadastre perfis para Cardápio próprio, PDV, iFood ou 99Food para calcular preço de equilíbrio e preço sugerido."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {profiles.map((p) => (
            <Card key={p.id} className="space-y-3 p-4" data-testid={`pricing-profile-card-${p.channel}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold text-foreground">{p.name}</h3>
                    <Badge variant="secondary">{CHANNEL_LABELS[p.channel] ?? p.channel}</Badge>
                    <Badge variant="outline">Rev. {p.revision}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {DELIVERY_MODE_LABELS[p.deliveryMode] ?? p.deliveryMode} ·{' '}
                    {PAYMENT_MODE_LABELS[p.paymentMode] ?? p.paymentMode}
                  </p>
                </div>
                {canManage && (
                  <div className="flex gap-1">
                    <Button variant="ghost" size="sm" onClick={() => openEdit(p)} aria-label={`Editar ${p.name}`}>
                      <Edit3 className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => void handleArchive(p)} aria-label={`Arquivar ${p.name}`}>
                      <Archive className="h-4 w-4 text-muted-foreground" />
                    </Button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs sm:grid-cols-3">
                <div>
                  <span className="block text-muted-foreground">Comissão</span>
                  <strong className="text-foreground">
                    {p.commissionBps === null ? 'Não informada' : formatBpsPercent(p.commissionBps)}
                  </strong>
                </div>
                <div>
                  <span className="block text-muted-foreground">Taxa pagto.</span>
                  <strong className="text-foreground">
                    {p.paymentFeeBps === null ? 'Não informada' : formatBpsPercent(p.paymentFeeBps)}
                  </strong>
                </div>
                <div>
                  <span className="block text-muted-foreground">Imposto est.</span>
                  <strong className="text-foreground">
                    {p.estimatedTaxBps === null ? 'Não informado' : formatBpsPercent(p.estimatedTaxBps)}
                  </strong>
                </div>
                <div>
                  <span className="block text-muted-foreground">Taxa fixa/ped.</span>
                  <strong className="text-foreground">
                    {p.fixedFeePerOrderCents === null ? 'Não informada' : formatMoneyCents(p.fixedFeePerOrderCents)}
                  </strong>
                </div>
                <div>
                  <span className="block text-muted-foreground">Subsídio entrega</span>
                  <strong className="text-foreground">
                    {formatMoneyCents(p.merchantDeliverySubsidyCents ?? 0)}
                  </strong>
                </div>
                <div>
                  <span className="block text-muted-foreground">Margem meta</span>
                  <strong className="text-primary">
                    {p.targetContributionMarginBps === null ? 'Sem meta' : formatBpsPercent(p.targetContributionMarginBps)}
                  </strong>
                </div>
              </div>

              {p.sourceNote && (
                <p className="text-[11px] text-muted-foreground">Origem: {p.sourceNote}</p>
              )}
            </Card>
          ))}
        </div>
      )}

      <ModalForm
        open={modalOpen}
        onOpenChange={(o) => !o && setModalOpen(false)}
        title={form.id ? 'Editar perfil de canal' : 'Novo perfil de canal'}
        description="Configure taxas conhecidas (0 para isento; vazio para não informado)."
        onSubmit={handleSubmit}
        isLoading={saving}
        submitLabel={form.id ? 'Salvar revisão' : 'Criar perfil'}
      >
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Canal *</label>
              <select
                data-testid="profile-channel-select"
                className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                value={form.channel}
                onChange={(e) => setForm((f) => ({ ...f, channel: e.target.value as PricingChannel }))}
              >
                {Object.entries(CHANNEL_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Nome do perfil *</label>
              <Input
                data-testid="profile-name-input"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Ex.: iFood Entrega Parceira"
                required
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Modalidade de entrega</label>
              <select
                className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                value={form.deliveryMode}
                onChange={(e) => setForm((f) => ({ ...f, deliveryMode: e.target.value }))}
              >
                {Object.entries(DELIVERY_MODE_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Pagamento</label>
              <select
                className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                value={form.paymentMode}
                onChange={(e) => setForm((f) => ({ ...f, paymentMode: e.target.value }))}
              >
                {Object.entries(PAYMENT_MODE_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Comissão (%)</label>
              <Input
                data-testid="profile-commission-input"
                type="number"
                step="0.01"
                min="0"
                max="99"
                placeholder="Vazio = não inf."
                value={form.commissionPct}
                onChange={(e) => setForm((f) => ({ ...f, commissionPct: e.target.value }))}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Taxa pagto. (%)</label>
              <Input
                data-testid="profile-payment-fee-input"
                type="number"
                step="0.01"
                min="0"
                max="99"
                placeholder="Vazio = não inf."
                value={form.paymentFeePct}
                onChange={(e) => setForm((f) => ({ ...f, paymentFeePct: e.target.value }))}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Imposto est. (%)</label>
              <Input
                data-testid="profile-tax-input"
                type="number"
                step="0.01"
                min="0"
                max="99"
                placeholder="Vazio = não inf."
                value={form.estimatedTaxPct}
                onChange={(e) => setForm((f) => ({ ...f, estimatedTaxPct: e.target.value }))}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Taxa fixa/pedido (R$)</label>
              <Input
                data-testid="profile-fixed-fee-input"
                type="number"
                step="0.01"
                min="0"
                placeholder="0,00"
                value={form.fixedFeeReais}
                onChange={(e) => setForm((f) => ({ ...f, fixedFeeReais: e.target.value }))}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Subsídio entrega (R$)</label>
              <Input
                type="number"
                step="0.01"
                min="0"
                placeholder="0,00"
                value={form.deliverySubsidyReais}
                onChange={(e) => setForm((f) => ({ ...f, deliverySubsidyReais: e.target.value }))}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Margem desejada (%)</label>
              <Input
                data-testid="profile-target-margin-input"
                type="number"
                step="0.1"
                min="0"
                max="95"
                placeholder="Ex.: 30"
                value={form.targetMarginPct}
                onChange={(e) => setForm((f) => ({ ...f, targetMarginPct: e.target.value }))}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-foreground">Origem da informação</label>
            <Input
              value={form.sourceNote}
              onChange={(e) => setForm((f) => ({ ...f, sourceNote: e.target.value }))}
              placeholder="Ex.: Contrato iFood plano Entrega Parceira vigente"
            />
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

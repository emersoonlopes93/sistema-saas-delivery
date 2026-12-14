'use client';

import * as React from 'react';
import { Calculator, CheckCircle2, Layers, Save, ShieldAlert, Sparkles } from 'lucide-react';
import { Badge, Button, Card, Input } from '@saas/ui';
import type {
  CommercialRoundingMode,
  PricingChannel,
  PricingCostReferenceMode,
  SmartPricingResult,
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import {
  CHANNEL_LABELS,
  COST_REF_LABELS,
  ROUNDING_LABELS,
  formatBpsPercent,
  formatMoneyCents,
  type ChannelProfileDto,
  type PricingCatalogItemDto,
} from './pricing-types';

type Props = {
  tenantId: string;
  storeId: string;
  channel: PricingChannel;
  profiles: ChannelProfileDto[];
  catalogItems: PricingCatalogItemDto[];
  initialProductId?: string | null;
  initialVariantId?: string | null;
  canApplyPrice: boolean;
  onOpenApplyModal: (item: PricingCatalogItemDto, suggestedPriceCents: number) => void;
  onSimulationSaved: () => Promise<void>;
  onFeedback: (msg: string) => void;
  onError: (msg: string) => void;
};

type UnitSimResponse = {
  simulationId: string | null;
  channel: PricingChannel;
  profile: { id: string; name: string; revision: number } | null;
  cost: {
    directCostCents: number | null;
    costCoverage: 'complete' | 'partial' | 'unavailable';
    referenceSourceLabel: string;
    referenceDate: string | null;
    configurableWarning: string | null;
  };
  pricing: SmartPricingResult;
};

type BasketSimResponse = {
  simulationId: string | null;
  channel: PricingChannel;
  profile: { id: string; name: string; revision: number } | null;
  totalBasketPriceCents: number;
  totalDirectCostCents: number | null;
  totalSharedFixedCents: number;
  allComplete: boolean;
  lines: Array<{
    productName: string;
    quantity: number;
    unitPriceCents: number;
    grossLineCents: number;
    allocatedSharedFixedCents: number;
    lineDirectCostCents: number | null;
  }>;
  basketPricing: SmartPricingResult;
};

export function PricingSimulatorTab({
  tenantId,
  storeId,
  channel: defaultChannel,
  profiles,
  catalogItems,
  initialProductId,
  initialVariantId,
  canApplyPrice,
  onOpenApplyModal,
  onSimulationSaved,
  onFeedback,
  onError,
}: Props) {
  const [mode, setMode] = React.useState<'unit' | 'basket'>('unit');
  const [channel, setChannel] = React.useState<PricingChannel>(defaultChannel);
  const [selectedKey, setSelectedKey] = React.useState<string>('');
  const [costRefMode, setCostRefMode] = React.useState<PricingCostReferenceMode>('store_average_cost');
  const [manualCostReais, setManualCostReais] = React.useState('');
  const [sellingPriceReais, setSellingPriceReais] = React.useState('');
  const [targetMarginPct, setTargetMarginPct] = React.useState('30');
  const [roundingRule, setRoundingRule] = React.useState<CommercialRoundingMode>('ending_90');
  const [customerDeliveryReais, setCustomerDeliveryReais] = React.useState('0');
  const [running, setRunning] = React.useState(false);
  const [unitResult, setUnitResult] = React.useState<UnitSimResponse | null>(null);

  // Basket state
  const [basketLines, setBasketLines] = React.useState<Array<{ key: string; quantity: number }>>([]);
  const [basketResult, setBasketResult] = React.useState<BasketSimResponse | null>(null);

  React.useEffect(() => {
    setChannel(defaultChannel);
  }, [defaultChannel]);

  React.useEffect(() => {
    if (initialProductId) {
      const k = `${initialProductId}:${initialVariantId ?? ''}`;
      setSelectedKey(k);
      const found = catalogItems.find((i) => `${i.productId}:${i.variantId ?? ''}` === k);
      if (found && found.currentPriceCents !== null) {
        setSellingPriceReais((found.currentPriceCents / 100).toFixed(2));
      }
    } else if (!selectedKey && catalogItems.length > 0) {
      const first = catalogItems[0]!;
      setSelectedKey(`${first.productId}:${first.variantId ?? ''}`);
      if (first.currentPriceCents !== null) {
        setSellingPriceReais((first.currentPriceCents / 100).toFixed(2));
      }
    }
  }, [initialProductId, initialVariantId, catalogItems, selectedKey]);

  React.useEffect(() => {
    if (basketLines.length === 0 && catalogItems.length > 0) {
      setBasketLines(
        catalogItems.slice(0, Math.min(2, catalogItems.length)).map((i) => ({
          key: `${i.productId}:${i.variantId ?? ''}`,
          quantity: 1,
        })),
      );
    }
  }, [catalogItems, basketLines.length]);

  const selectedItem = React.useMemo(
    () => catalogItems.find((i) => `${i.productId}:${i.variantId ?? ''}` === selectedKey) ?? null,
    [catalogItems, selectedKey],
  );

  const activeProfile = React.useMemo(
    () => profiles.find((p) => p.channel === channel && p.active) ?? null,
    [profiles, channel],
  );

  const parseReaisToCents = (raw: string): number | null => {
    const trimmed = raw.trim().replace(',', '.');
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(n * 100);
  };

  const runUnitSimulation = async (persist: boolean) => {
    if (!selectedItem) {
      onError('Selecione um produto para simular.');
      return;
    }
    setRunning(true);
    onError('');
    try {
      const payload: Record<string, any> = {
        channel,
        channelProfileId: activeProfile?.id ?? null,
        productId: selectedItem.productId,
        variantId: selectedItem.variantId ?? null,
        costReferenceMode: costRefMode,
        manualDirectCostCents:
          costRefMode === 'manual_simulation' ? (parseReaisToCents(manualCostReais) ?? 0) : null,
        simulatedPriceCents: parseReaisToCents(sellingPriceReais) ?? null,
        targetMarginBps: targetMarginPct.trim()
          ? Math.round(Number(targetMarginPct.replace(',', '.')) * 100)
          : null,
        roundingMode: roundingRule,
        customerDeliveryFeeCents: parseReaisToCents(customerDeliveryReais) ?? 0,
        persistSimulation: persist,
      };
      const res = await apiClient<UnitSimResponse>('/inventory/pricing/simulate', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify(payload),
      });
      setUnitResult(res);
      if (persist) {
        onFeedback('Simulação salva no histórico auditável da loja (sem alterar estoque ou catálogo).');
        await onSimulationSaved();
      }
    } catch (err: any) {
      onError(err?.message || 'Erro ao executar simulação.');
    } finally {
      setRunning(false);
    }
  };

  const runBasketSimulation = async (persist: boolean) => {
    if (basketLines.length === 0) {
      onError('Adicione ao menos um item à cesta.');
      return;
    }
    setRunning(true);
    onError('');
    try {
      const itemsPayload = basketLines
        .map((line) => {
          const item = catalogItems.find((i) => `${i.productId}:${i.variantId ?? ''}` === line.key);
          if (!item) return null;
          return {
            productId: item.productId,
            variantId: item.variantId ?? undefined,
            quantity: Math.max(1, line.quantity),
            unitPriceCents: item.currentPriceCents ?? undefined,
          };
        })
        .filter(Boolean);

      const res = await apiClient<BasketSimResponse>('/inventory/pricing/simulate-basket', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          channel,
          channelProfileId: activeProfile?.id ?? null,
          costReferenceMode: costRefMode,
          customerDeliveryFeeCents: parseReaisToCents(customerDeliveryReais) ?? 0,
          items: itemsPayload,
          persistSimulation: persist,
        }),
      });
      setBasketResult(res);
      if (persist) {
        onFeedback('Simulação de cesta salva no histórico da loja.');
        await onSimulationSaved();
      }
    } catch (err: any) {
      onError(err?.message || 'Erro ao simular cesta.');
    } finally {
      setRunning(false);
    }
  };

  const activePricing = mode === 'unit' ? unitResult?.pricing ?? null : basketResult?.basketPricing ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant={mode === 'unit' ? 'primary' : 'outline'}
            onClick={() => setMode('unit')}
            data-testid="sim-mode-unit"
          >
            <Calculator className="mr-1.5 h-4 w-4" /> Simulação unitária
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === 'basket' ? 'primary' : 'outline'}
            onClick={() => setMode('basket')}
            data-testid="sim-mode-basket"
          >
            <Layers className="mr-1.5 h-4 w-4" /> Simulação de cesta / pedido
          </Button>
        </div>
        <span className="text-xs text-muted-foreground">
          Simulações são hipotéticas e nunca alteram estoque, financeiro ou preços automaticamente.
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Coluna de parâmetros */}
        <Card className="space-y-3 p-4 lg:col-span-5">
          <h3 className="text-sm font-semibold text-foreground">Parâmetros da simulação</h3>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Canal</label>
              <select
                data-testid="sim-channel-select"
                className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                value={channel}
                onChange={(e) => setChannel(e.target.value as PricingChannel)}
              >
                {Object.entries(CHANNEL_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground">Base de custo</label>
              <select
                data-testid="sim-cost-ref-select"
                className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                value={costRefMode}
                onChange={(e) => setCostRefMode(e.target.value as PricingCostReferenceMode)}
              >
                {Object.entries(COST_REF_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {!activeProfile && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
              Nenhum perfil ativo para {CHANNEL_LABELS[channel]}. Taxas serão tratadas como não informadas.
            </div>
          )}

          {mode === 'unit' ? (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-foreground">Produto / Variante</label>
                <select
                  data-testid="sim-product-select"
                  className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                  value={selectedKey}
                  onChange={(e) => {
                    const nextKey = e.target.value;
                    setSelectedKey(nextKey);
                    const found = catalogItems.find((i) => `${i.productId}:${i.variantId ?? ''}` === nextKey);
                    if (found && found.currentPriceCents !== null) {
                      setSellingPriceReais((found.currentPriceCents / 100).toFixed(2));
                    }
                  }}
                >
                  {catalogItems.map((i) => (
                    <option key={`${i.productId}:${i.variantId ?? ''}`} value={`${i.productId}:${i.variantId ?? ''}`}>
                      {i.productName}
                      {i.variantName ? ` — ${i.variantName}` : ''} (
                      {i.currentPriceCents !== null ? formatMoneyCents(i.currentPriceCents) : 'Sem preço'})
                    </option>
                  ))}
                </select>
              </div>

              {costRefMode === 'manual_simulation' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-foreground">Custo direto manual (R$)</label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    value={manualCostReais}
                    onChange={(e) => setManualCostReais(e.target.value)}
                    placeholder="Ex.: 12.50"
                  />
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-foreground">Preço de venda simulado (R$)</label>
                  <Input
                    data-testid="sim-price-input"
                    type="number"
                    step="0.01"
                    min="0"
                    value={sellingPriceReais}
                    onChange={(e) => setSellingPriceReais(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-foreground">Margem desejada (%)</label>
                  <Input
                    data-testid="sim-margin-input"
                    type="number"
                    step="0.5"
                    min="0"
                    max="95"
                    value={targetMarginPct}
                    onChange={(e) => setTargetMarginPct(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-foreground">Arredondamento</label>
                  <select
                    data-testid="sim-rounding-select"
                    className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                    value={roundingRule}
                    onChange={(e) => setRoundingRule(e.target.value as CommercialRoundingMode)}
                  >
                    {Object.entries(ROUNDING_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-foreground">Frete cliente (R$)</label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    value={customerDeliveryReais}
                    onChange={(e) => setCustomerDeliveryReais(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-2">
                <Button
                  type="button"
                  variant="primary"
                  disabled={running}
                  onClick={() => void runUnitSimulation(false)}
                  data-testid="sim-run-btn"
                >
                  <Sparkles className="mr-1.5 h-4 w-4" /> Simular agora
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={running}
                  onClick={() => void runUnitSimulation(true)}
                  data-testid="sim-persist-btn"
                >
                  <Save className="mr-1.5 h-4 w-4" /> Salvar simulação
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-2">
                <label className="block text-xs font-medium text-foreground">Itens da cesta (rateio de taxa fixa por valor)</label>
                {basketLines.map((line, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <select
                      className="h-9 flex-1 rounded-md border border-border bg-background px-2 text-xs"
                      value={line.key}
                      onChange={(e) =>
                        setBasketLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, key: e.target.value } : l)),
                        )
                      }
                    >
                      {catalogItems.map((i) => (
                        <option key={`${i.productId}:${i.variantId ?? ''}`} value={`${i.productId}:${i.variantId ?? ''}`}>
                          {i.productName} ({formatMoneyCents(i.currentPriceCents)})
                        </option>
                      ))}
                    </select>
                    <Input
                      type="number"
                      min={1}
                      max={99}
                      className="w-20"
                      value={line.quantity}
                      onChange={(e) =>
                        setBasketLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, quantity: Math.max(1, Number(e.target.value) || 1) } : l)),
                        )
                      }
                    />
                    {basketLines.length > 1 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setBasketLines((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        Remover
                      </Button>
                    )}
                  </div>
                ))}
                {catalogItems.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const first = catalogItems[0];
                      if (!first) return;
                      setBasketLines((prev) => [
                        ...prev,
                        { key: `${first.productId}:${first.variantId ?? ''}`, quantity: 1 },
                      ]);
                    }}
                  >
                    + Adicionar item à cesta
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap gap-2 pt-2">
                <Button
                  type="button"
                  variant="primary"
                  disabled={running}
                  onClick={() => void runBasketSimulation(false)}
                  data-testid="sim-basket-run-btn"
                >
                  <Layers className="mr-1.5 h-4 w-4" /> Simular cesta
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={running}
                  onClick={() => void runBasketSimulation(true)}
                >
                  <Save className="mr-1.5 h-4 w-4" /> Salvar cesta
                </Button>
              </div>
            </>
          )}
        </Card>

        {/* Coluna de resultados */}
        <Card className="space-y-4 p-4 lg:col-span-7" data-testid="sim-result-panel">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">Resultado econômico da simulação</h3>
            {activePricing && (
              <Badge variant={activePricing.valid ? 'secondary' : 'destructive'}>
                {activePricing.valid ? 'Cálculo viável' : `Indisponível (${activePricing.errorCode ?? 'revisar parâmetros'})`}
              </Badge>
            )}
          </div>

          {!activePricing ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Selecione um produto ou cesta e clique em &quot;Simular agora&quot; para ver preço de equilíbrio, preço sugerido, margem de contribuição e markup.
            </p>
          ) : (() => {
            const evalSnap = activePricing.currentEvaluation ?? activePricing.suggestedEvaluation;
            return (
              <div className="space-y-4">
                {activePricing.missingProfileFields.length > 0 && (
                  <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>Campos não informados no perfil: {activePricing.missingProfileFields.join(', ')}.</span>
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-lg border border-border bg-muted/30 p-3">
                    <span className="block text-[11px] text-muted-foreground">Custo direto total</span>
                    <strong className="text-base text-foreground" data-testid="sim-kpi-cost">
                      {formatMoneyCents(evalSnap?.directCostCents ?? unitResult?.cost?.directCostCents ?? basketResult?.totalDirectCostCents)}
                    </strong>
                  </div>
                  <div className="rounded-lg border border-border bg-muted/30 p-3">
                    <span className="block text-[11px] text-muted-foreground">Preço de equilíbrio</span>
                    <strong className="text-base text-foreground" data-testid="sim-kpi-breakeven">
                      {formatMoneyCents(activePricing.breakEvenPriceCents)}
                    </strong>
                  </div>
                  <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
                    <span className="block text-[11px] text-muted-foreground">Preço sugerido</span>
                    <strong className="text-base text-primary" data-testid="sim-kpi-suggested">
                      {formatMoneyCents(activePricing.suggestedPriceCents)}
                    </strong>
                    {activePricing.suggestedPriceRawCents !== null &&
                      activePricing.suggestedPriceCents !== activePricing.suggestedPriceRawCents && (
                        <span className="block text-[10px] text-muted-foreground">
                          Exato: {formatMoneyCents(activePricing.suggestedPriceRawCents)}
                        </span>
                      )}
                  </div>
                  <div className="rounded-lg border border-border bg-muted/30 p-3">
                    <span className="block text-[11px] text-muted-foreground">Margem / Markup</span>
                    <strong className="text-base text-foreground" data-testid="sim-kpi-margin">
                      {formatBpsPercent(evalSnap?.contributionMarginBps)}
                    </strong>
                    <span className="block text-[10px] text-muted-foreground">
                      Markup: {evalSnap?.markupPercent !== null && evalSnap?.markupPercent !== undefined ? `${evalSnap.markupPercent.toFixed(1).replace('.', ',')}%` : '—'} · Contrib.:{' '}
                      {formatMoneyCents(evalSnap?.contributionCents)}
                    </span>
                  </div>
                </div>

                {evalSnap && (
                  <div className="rounded-lg border border-border p-3 text-xs">
                    <p className="mb-2 font-medium text-foreground">Composição do preço analisado ({formatMoneyCents(evalSnap.priceCents)})</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div>
                        <span className="text-muted-foreground">Comissão:</span>{' '}
                        <strong>{formatMoneyCents(evalSnap.commissionCents)}</strong>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Taxa pagto.:</span>{' '}
                        <strong>{formatMoneyCents(evalSnap.paymentFeeCents)}</strong>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Imposto est.:</span>{' '}
                        <strong>{formatMoneyCents(evalSnap.estimatedTaxCents)}</strong>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Fixos/Subsídio:</span>{' '}
                        <strong>{formatMoneyCents(evalSnap.fixedOrderCostsCents)}</strong>
                      </div>
                    </div>
                    <p className="mt-2 text-[11px] text-muted-foreground">
                      Nota: Margem de contribuição (%) = Contribuição ÷ Preço de venda. Markup (%) = (Preço − Custo direto) ÷ Custo direto. Não inclui despesas operacionais fixas da loja.
                    </p>
                  </div>
                )}

                {mode === 'unit' && selectedItem && canApplyPrice && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 p-3">
                    <div className="text-xs text-muted-foreground">
                      {channel === 'ifood' || channel === '99food' ? (
                        <span>
                          <strong>Marketplace ({CHANNEL_LABELS[channel]}):</strong> o PedeHub não altera preços automaticamente em marketplaces externos. Atualize no portal do parceiro.
                        </span>
                      ) : (
                        <span>
                          Deseja aplicar o preço sugerido ao catálogo local ({CHANNEL_LABELS[channel]})? A ação é voluntária e auditada.
                        </span>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={channel === 'ifood' || channel === '99food' || !activePricing.suggestedPriceCents}
                      onClick={() =>
                        onOpenApplyModal(
                          selectedItem,
                          activePricing.suggestedPriceCents ?? 0,
                        )
                      }
                      data-testid="sim-apply-price-btn"
                    >
                      <CheckCircle2 className="mr-1.5 h-4 w-4" /> Aplicar preço no catálogo
                    </Button>
                  </div>
                )}

                {mode === 'basket' && basketResult && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-border text-muted-foreground">
                          <th className="py-1.5 pr-2">Item</th>
                          <th className="py-1.5 px-2">Qtd</th>
                          <th className="py-1.5 px-2">Receita</th>
                          <th className="py-1.5 px-2">Rateio custo fixo</th>
                          <th className="py-1.5 pl-2">Custo direto</th>
                        </tr>
                      </thead>
                      <tbody>
                        {basketResult.lines.map((it, idx) => (
                          <tr key={idx} className="border-b border-border/60">
                            <td className="py-1.5 pr-2 font-medium">{it.productName}</td>
                            <td className="py-1.5 px-2">{it.quantity}</td>
                            <td className="py-1.5 px-2">{formatMoneyCents(it.grossLineCents)}</td>
                            <td className="py-1.5 px-2">{formatMoneyCents(it.allocatedSharedFixedCents)}</td>
                            <td className="py-1.5 pl-2">{formatMoneyCents(it.lineDirectCostCents)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })()}
        </Card>
      </div>
    </div>
  );
}

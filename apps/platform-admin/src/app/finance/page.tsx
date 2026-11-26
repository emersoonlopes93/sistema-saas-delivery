'use client';

import * as React from 'react';
import { CheckCircle2, Plus, ShieldAlert, TrendingUp } from 'lucide-react';
import { PlatformPermissions } from '@saas/contracts';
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
import { formatCurrencyCentsBRL } from '@saas/utils';
import { PageHeader } from '@/components/page-header';
import { PlatformFood99FinancialSection } from '@/components/platform-food99-financial-section';
import { PlatformMercadoPagoSection } from '@/components/platform-mercadopago-section';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';

export default function PlatformFinancePage() {
  const { can } = usePlatformAdmin();
  const canManageCommissions = can(PlatformPermissions.COMMISSIONS_MANAGE);

  const [data, setData] = React.useState<any>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const [ruleOpen, setRuleOpen] = React.useState(false);
  const [ruleCode, setRuleCode] = React.useState('pix_default_fixed');
  const [scope, setScope] = React.useState<'global' | 'plan' | 'tenant'>('global');
  const [ruleType, setRuleType] = React.useState<'fixed' | 'percentage' | 'hybrid' | 'tiered'>('fixed');
  const [fixedCents, setFixedCents] = React.useState('20');
  const [bps, setBps] = React.useState('0');
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await platformApiClient<any>('/platform/finance/overview');
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar visão financeira da plataforma.');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function createRule(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await platformApiClient('/platform/finance/commission-rules', {
        method: 'POST',
        body: JSON.stringify({
          ruleCode: ruleCode.trim(),
          scope,
          ruleType,
          fixedCents: Number(fixedCents || 0),
          bps: Number(bps || 0),
          isActive: true,
          effectiveFrom: new Date().toISOString(),
          reason: reason.trim(),
        }),
      });
      setRuleOpen(false);
      setReason('');
      setNotice('Nova versão de tarifa Pix registrada e auditada.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao salvar regra de comissão Pix.');
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <LoadingState message="Carregando financeiro da plataforma..." />;
  if (error && !data) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return null;

  const rev = data.platformRevenue;
  const pix = data.pixCommissionLedger;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Control Plane Financeiro"
        title="Receita SaaS e Monetização Pix"
        description="Receita exclusiva da plataforma (assinaturas, add-ons e tarifas Pix). O faturamento dos restaurantes nunca compõe a receita da plataforma."
        action={
          canManageCommissions && (
            <Button onClick={() => setRuleOpen(true)}>
              <Plus className="mr-2 h-4 w-4" />
              Versionar Tarifa Pix
            </Button>
          )
        }
      />

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}
      {error && <ErrorState message={error} />}

      <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
        <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
        <div>
          <p className="font-semibold">
            Gate de Homologação Ativo — Cobrança Externa e Split Pix Desativados
          </p>
          <p className="text-xs text-muted-foreground">
            Provedor prioritário: {data.gatewayReadiness.preferredProvider} · nativeSplit: {data.gatewayReadiness.nativeSplitStatus} · externalBillingEnabled: {String(data.gatewayReadiness.externalBillingEnabled)} · pixSplitEnabled: {String(data.gatewayReadiness.pixSplitEnabled)}
          </p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="p-5">
            <p className="text-xs text-muted-foreground">Assinaturas (SaaS)</p>
            <p className="mt-2 text-2xl font-bold">{formatCurrencyCentsBRL(rev.subscription_fee)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-xs text-muted-foreground">Add-ons</p>
            <p className="mt-2 text-2xl font-bold">{formatCurrencyCentsBRL(rev.addon_fee)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-xs text-muted-foreground">Comissões Pix (Faturadas)</p>
            <p className="mt-2 text-2xl font-bold">{formatCurrencyCentsBRL(rev.pix_commission)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <p className="text-xs text-muted-foreground">Total Pago / Pendente</p>
            <p className="mt-2 text-lg font-bold">
              {formatCurrencyCentsBRL(rev.totalPaidCents)} / {formatCurrencyCentsBRL(rev.totalPendingCents)}
            </p>
            <p className="text-xs text-muted-foreground">Em atraso: {rev.overdueInvoicesCount}</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardContent className="space-y-3 p-6">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-primary" />
              <h2 className="text-base font-semibold">Ledger de Comissões Pix (Devida × Liquidada)</h2>
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-lg border border-border p-3">
                <p className="text-xs text-muted-foreground">Apurada (Accrued)</p>
                <p className="mt-1 font-semibold">{formatCurrencyCentsBRL(pix.accruedCents)}</p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <p className="text-xs text-muted-foreground">Processada</p>
                <p className="mt-1 font-semibold">{formatCurrencyCentsBRL(pix.processedCents)}</p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <p className="text-xs text-muted-foreground">Liquidada (Settled)</p>
                <p className="mt-1 font-semibold">{formatCurrencyCentsBRL(pix.settledCents)}</p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <p className="text-xs text-muted-foreground">Revertida (Estornos)</p>
                <p className="mt-1 font-semibold">{formatCurrencyCentsBRL(pix.reversedCents)}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-3 p-6">
            <h2 className="text-base font-semibold">Regras Configuráveis de Tarifa Pix</h2>
            <div className="divide-y divide-border">
              {(data.commissionRules ?? []).map((r: any) => (
                <div key={r.id} className="space-y-1 py-2.5 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{r.rule_code}</span>
                    <div className="flex gap-1.5">
                      <Badge variant="outline">{r.scope}</Badge>
                      <Badge variant={r.is_active ? 'success' : 'secondary'}>
                        {r.is_active ? 'Ativa' : 'Inativa'}
                      </Badge>
                    </div>
                  </div>
                  {(r.platform_commission_rule_versions ?? []).map((v: any) => (
                    <p key={v.id} className="text-xs text-muted-foreground">
                      v{v.version} · {v.rule_type} · Fixo: {formatCurrencyCentsBRL(v.fixed_cents)} · {v.bps} bps · Vigência: {new Date(v.effective_from).toLocaleDateString('pt-BR')}
                    </p>
                  ))}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <PlatformFood99FinancialSection />
      <PlatformMercadoPagoSection />

      <ModalForm
        open={ruleOpen}
        onOpenChange={setRuleOpen}
        title="Nova Versão de Regra de Tarifa Pix"
        description="Tarifas antigas são preservadas em snapshots imutáveis das cobranças."
        submitLabel="Publicar Versão"
        isLoading={busy}
        onSubmit={createRule}
      >
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="rule-code" required>Código da Regra</Label>
              <Input id="rule-code" required value={ruleCode} onChange={(e) => setRuleCode(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="rule-scope">Escopo</Label>
              <select
                id="rule-scope"
                value={scope}
                onChange={(e) => setScope(e.target.value as any)}
                className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="global">Global</option>
                <option value="plan">Por Plano</option>
                <option value="tenant">Exceção por Tenant</option>
              </select>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="rule-type">Tipo</Label>
              <select
                id="rule-type"
                value={ruleType}
                onChange={(e) => setRuleType(e.target.value as any)}
                className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="fixed">Fixo (centavos)</option>
                <option value="percentage">Percentual (bps)</option>
                <option value="hybrid">Híbrido (fixo + bps)</option>
              </select>
            </div>
            <div>
              <Label htmlFor="fixed-cents">Fixo (centavos)</Label>
              <Input id="fixed-cents" type="number" min="0" value={fixedCents} onChange={(e) => setFixedCents(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="bps">Percentual (bps, 100 = 1%)</Label>
              <Input id="bps" type="number" min="0" max="10000" value={bps} onChange={(e) => setBps(e.target.value)} />
            </div>
          </div>
          <div>
            <Label htmlFor="rule-reason" required>Motivo (Auditoria)</Label>
            <Input id="rule-reason" required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

'use client';

import * as React from 'react';
import { CheckCircle2, Layers, Plus } from 'lucide-react';
import {
  ALL_MODULE_KEYS,
  PlatformPermissions,
  type BillingModel,
  type ModuleKey,
} from '@saas/contracts';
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
import { formatCurrencyCentsBRL } from '@saas/utils';
import { PageHeader } from '@/components/page-header';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';

export default function PlatformPlansPage() {
  const { can } = usePlatformAdmin();
  const canManage = can(PlatformPermissions.PLANS_MANAGE);

  const [plans, setPlans] = React.useState<any[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  // Create plan / version modal
  const [modalMode, setModalMode] = React.useState<'new_plan' | 'new_version' | null>(null);
  const [targetPlanId, setTargetPlanId] = React.useState('');
  const [code, setCode] = React.useState('');
  const [name, setName] = React.useState('');
  const [model, setModel] = React.useState<BillingModel>('hybrid_composed');
  const [baseFeeReais, setBaseFeeReais] = React.useState('0');
  const [tierFeeReais, setTierFeeReais] = React.useState('0');
  const [maxStores, setMaxStores] = React.useState('');
  const [maxUsers, setMaxUsers] = React.useState('');
  const [selectedModules, setSelectedModules] = React.useState<ModuleKey[]>([
    'core_saas',
    'catalog',
    'orders',
    'storefront',
  ]);
  const [activationMode, setActivationMode] = React.useState<'active' | 'scheduled' | 'draft'>('active');
  const [effectiveFrom, setEffectiveFrom] = React.useState(
    () => new Date().toISOString().slice(0, 16),
  );
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await platformApiClient<{ plans: any[] }>('/platform/plans');
      setPlans(res.plans ?? []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar planos.');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  function toggleModule(mod: ModuleKey) {
    setSelectedModules((prev) =>
      prev.includes(mod) ? prev.filter((m) => m !== mod) : [...prev, mod],
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const baseFeeCents = Math.max(0, Math.round(Number(baseFeeReais || 0) * 100));
      const tierFeeCents = Math.max(0, Math.round(Number(tierFeeReais || 0) * 100));
      const tiers =
        model === 'free'
          ? []
          : [{ fromCents: 0, upToCents: null, monthlyFeeCents: tierFeeCents }];
      const limits: Record<string, number | null> = {
        stores: maxStores.trim() ? Number(maxStores) : null,
        users: maxUsers.trim() ? Number(maxUsers) : null,
      };
      const effIso = new Date(effectiveFrom).toISOString();

      if (modalMode === 'new_plan') {
        await platformApiClient('/platform/plans', {
          method: 'POST',
          body: JSON.stringify({
            code: code.trim().toLowerCase(),
            name: name.trim(),
            model,
            baseFeeCents,
            tiers,
            moduleKeys: selectedModules,
            limits,
            effectiveFrom: effIso,
            activateImmediately: activationMode === 'active',
            changeReason: reason.trim() || 'Criação inicial de plano',
          }),
        });
        setNotice('Plano comercial criado com versão inicial.');
      } else if (modalMode === 'new_version' && targetPlanId) {
        await platformApiClient(`/platform/plans/${targetPlanId}/versions`, {
          method: 'POST',
          body: JSON.stringify({
            model,
            baseFeeCents,
            tiers,
            moduleKeys: selectedModules,
            limits,
            effectiveFrom: effIso,
            activationMode,
            changeReason: reason.trim(),
          }),
        });
        setNotice('Nova versão de plano criada preservando contratos anteriores.');
      }

      setModalMode(null);
      setReason('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao salvar plano/versão.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Motor Comercial"
        title="Planos e Versões Comerciais"
        description="Configure planos gratuitos, fixos, por faixa de faturamento e híbridos compostos com versionamento sem retroatividade."
        action={
          canManage && (
            <Button
              onClick={() => {
                setCode('');
                setName('');
                setReason('Novo plano comercial');
                setModalMode('new_plan');
              }}
            >
              <Plus className="mr-2 h-4 w-4" />
              Novo Plano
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
      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {loading ? (
        <LoadingState message="Carregando planos e versões..." />
      ) : plans.length === 0 ? (
        <EmptyState
          title="Nenhum plano cadastrado"
          description="Crie o primeiro plano comercial da plataforma."
          icon={Layers}
        />
      ) : (
        <div className="space-y-4">
          {plans.map((plan) => (
            <Card key={plan.id}>
              <CardContent className="space-y-4 p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-semibold">{plan.name}</h2>
                      <Badge variant="outline">{plan.code}</Badge>
                      <Badge variant={plan.is_active ? 'success' : 'secondary'}>
                        {plan.is_active ? 'Comercialmente Ativo' : 'Desativado'}
                      </Badge>
                    </div>
                    {plan.description && (
                      <p className="mt-1 text-xs text-muted-foreground">{plan.description}</p>
                    )}
                  </div>
                  {canManage && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setTargetPlanId(plan.id);
                        const latest = plan.versions?.[0];
                        if (latest) {
                          setModel(latest.model);
                          setBaseFeeReais(String((latest.base_fee_cents ?? 0) / 100));
                          setTierFeeReais(String((latest.tiers?.[0]?.monthlyFeeCents ?? 0) / 100));
                          setSelectedModules(latest.module_keys ?? ['core_saas']);
                          setMaxStores(latest.limits?.stores != null ? String(latest.limits.stores) : '');
                          setMaxUsers(latest.limits?.users != null ? String(latest.limits.users) : '');
                        }
                        setReason('');
                        setModalMode('new_version');
                      }}
                    >
                      <Plus className="mr-1.5 h-3.5 w-3.5" />
                      Nova Versão
                    </Button>
                  )}
                </div>

                <div className="divide-y divide-border rounded-lg border border-border p-3">
                  {(plan.versions ?? []).map((v: any) => (
                    <div key={v.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">Versão v{v.version}</span>
                          <Badge variant="outline">{v.model}</Badge>
                          <Badge variant={v.status === 'active' ? 'success' : 'secondary'}>
                            {v.status}
                          </Badge>
                          <span className="text-xs text-muted-foreground">
                            Base: {formatCurrencyCentsBRL(Number(v.base_fee_cents ?? 0))} · Faixas: {v.tiers?.length ?? 0}
                          </span>
                        </div>
                        <span className="text-xs text-muted-foreground">
                          Vigência: {new Date(v.effective_from).toLocaleDateString('pt-BR')}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(v.module_keys ?? []).map((m: string) => (
                          <Badge key={m} variant="outline" className="text-[11px]">
                            {m}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <ModalForm
        open={modalMode !== null}
        onOpenChange={(open) => !open && setModalMode(null)}
        title={modalMode === 'new_plan' ? 'Criar Plano Comercial' : 'Publicar Nova Versão do Plano'}
        description="Alterações criam uma nova versão imutável; contratos vigentes não são alterados retroativamente."
        submitLabel={modalMode === 'new_plan' ? 'Criar Plano' : 'Publicar Versão'}
        isLoading={busy}
        onSubmit={handleSubmit}
      >
        <div className="space-y-3">
          {modalMode === 'new_plan' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="plan-code" required>Código</Label>
                <Input
                  id="plan-code"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="ex: growth_hybrid"
                />
              </div>
              <div>
                <Label htmlFor="plan-name" required>Nome</Label>
                <Input
                  id="plan-name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="ex: Plano Growth Híbrido"
                />
              </div>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="plan-model">Modelo Comercial</Label>
              <select
                id="plan-model"
                value={model}
                onChange={(e) => setModel(e.target.value as BillingModel)}
                className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="free">Gratuito (free)</option>
                <option value="fixed">Fixo (fixed)</option>
                <option value="revenue_tier_hybrid">Por Faixas (revenue_tier_hybrid)</option>
                <option value="hybrid_composed">Híbrido Composto (hybrid_composed)</option>
              </select>
            </div>
            <div>
              <Label htmlFor="plan-activation">Ativação</Label>
              <select
                id="plan-activation"
                value={activationMode}
                onChange={(e) => setActivationMode(e.target.value as any)}
                className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="active">Ativar imediatamente</option>
                <option value="scheduled">Agendar vigência</option>
                <option value="draft">Rascunho</option>
              </select>
            </div>
          </div>

          {model !== 'free' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="base-fee">Mensalidade Base (R$)</Label>
                <Input
                  id="base-fee"
                  type="number"
                  step="0.01"
                  min="0"
                  value={baseFeeReais}
                  onChange={(e) => setBaseFeeReais(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="tier-fee">Faixa Inicial [0, ∞) (R$)</Label>
                <Input
                  id="tier-fee"
                  type="number"
                  step="0.01"
                  min="0"
                  value={tierFeeReais}
                  onChange={(e) => setTierFeeReais(e.target.value)}
                />
              </div>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="limit-stores">Limite de Lojas (vazio = ilimitado)</Label>
              <Input
                id="limit-stores"
                type="number"
                min="0"
                value={maxStores}
                onChange={(e) => setMaxStores(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="limit-users">Limite de Usuários</Label>
              <Input
                id="limit-users"
                type="number"
                min="0"
                value={maxUsers}
                onChange={(e) => setMaxUsers(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="effective-from">Vigência</Label>
              <Input
                id="effective-from"
                type="datetime-local"
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
              />
            </div>
          </div>

          <div>
            <Label>Módulos Habilitados</Label>
            <div className="mt-1.5 grid grid-cols-2 gap-1.5 rounded-lg border border-border p-3 text-xs sm:grid-cols-3">
              {ALL_MODULE_KEYS.map((mod) => (
                <label key={mod} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={selectedModules.includes(mod)}
                    onChange={() => toggleModule(mod)}
                  />
                  <span>{mod}</span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <Label htmlFor="plan-reason" required>Motivo / Histórico</Label>
            <Input
              id="plan-reason"
              required
              minLength={5}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Descreva a alteração comercial..."
            />
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

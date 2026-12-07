'use client';

import * as React from 'react';
import type {
  ConversionActionMode,
  ConversionPlacement,
  ConversionRuleKind,
  ConversionRuleView,
} from '@saas/contracts';
import { BrandingContextGuard, formatCurrencyCentsBRL, parseBrlReaisToCents } from '@saas/utils';
import { Input, Label, ModalForm } from '@saas/ui';
import { apiClient } from '@/lib/api-client';
import {
  CommercialScheduleFields,
  fromApiSchedule,
  toApiSchedule,
  type ScheduleDraft,
} from '../catalog/commercial-schedule-fields';

interface ProductChoice {
  id: string;
  name: string;
  kind: 'simple' | 'combo' | 'pizza';
}
interface VariantChoice {
  id: string;
  name: string;
  price_cents: number;
}
interface CategoryChoice {
  id: string;
  name: string;
}

const selectClass = 'h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground';
const centsToInput = (c?: number | null) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));

export function ConversionRuleModal({
  open,
  onOpenChange,
  storeId,
  stores,
  rule,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  stores: { id: string; name: string }[];
  rule: ConversionRuleView | null;
  onSaved: () => void | Promise<void>;
}) {
  const [loadingRefs, setLoadingRefs] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [openingStoreId, setOpeningStoreId] = React.useState(storeId);
  const [openingEpoch, setOpeningEpoch] = React.useState(0);
  const guardRef = React.useRef(new BrandingContextGuard());
  const wasOpenRef = React.useRef(false);
  const inFlightRef = React.useRef(false);

  const [products, setProducts] = React.useState<ProductChoice[]>([]);
  const [categories, setCategories] = React.useState<CategoryChoice[]>([]);
  const [variantsMap, setVariantsMap] = React.useState<Record<string, VariantChoice[]>>({});

  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [headline, setHeadline] = React.useState('');
  const [kind, setKind] = React.useState<ConversionRuleKind>('cross_sell');
  const [placement, setPlacement] = React.useState<ConversionPlacement>('cart');
  const [priority, setPriority] = React.useState(100);
  const [actionMode, setActionMode] = React.useState<ConversionActionMode>('add');
  const [preserveModifiers, setPreserveModifiers] = React.useState(true);
  const [triggerProductId, setTriggerProductId] = React.useState('');
  const [triggerVariantId, setTriggerVariantId] = React.useState('');
  const [triggerCategoryId, setTriggerCategoryId] = React.useState('');
  const [triggerCartProductIds, setTriggerCartProductIds] = React.useState<string[]>([]);
  const [triggerMinCartReais, setTriggerMinCartReais] = React.useState('');
  const [triggerMaxCartReais, setTriggerMaxCartReais] = React.useState('');
  const [targetProductId, setTargetProductId] = React.useState('');
  const [targetVariantId, setTargetVariantId] = React.useState('');
  const [storeIds, setStoreIds] = React.useState<string[]>([]);
  const [schedule, setSchedule] = React.useState<ScheduleDraft>(() => fromApiSchedule(null));

  const ensureVariants = React.useCallback(async (productId: string) => {
    if (!productId || variantsMap[productId]) return;
    const item = products.find((p) => p.id === productId);
    if (item?.kind === 'combo' || item?.kind === 'pizza') return;
    try {
      const res = await apiClient<{ items: VariantChoice[] }>(`/catalog/products/${productId}/variants?limit=100`);
      setVariantsMap((prev) => ({ ...prev, [productId]: res.items ?? [] }));
    } catch {
      // ignora silenciosamente se for combo sem endpoint simples
    }
  }, [products, variantsMap]);

  React.useEffect(() => {
    if (!open) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        guardRef.current.switchContext('', '');
      }
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      const ep = guardRef.current.switchContext('tenant', storeId);
      setOpeningStoreId(storeId);
      setOpeningEpoch(ep);
    } else {
      if (openingStoreId !== storeId) {
        guardRef.current.switchContext('tenant', storeId);
      }
      return;
    }
    const op = guardRef.current.beginOperation('tenant', storeId);
    setError('');
    setLoadingRefs(true);
    Promise.all([
      apiClient<{ items: { id: string; name: string }[] }>('/catalog/products?limit=100'),
      apiClient<{ items: { productId: string; name: string }[] }>('/catalog/combos?limit=100'),
      apiClient<{ items: CategoryChoice[] }>('/catalog/categories?limit=100'),
      apiClient<{items:Array<{product_id:string;status:string;product:{name:string}}>}>('/catalog/pizzas'),
    ])
      .then(([prods, combos, cats, pizzas]) => {
        if (!guardRef.current.isOperationActive(op)) return;
        const allProds: ProductChoice[] = [
          ...(prods.items ?? []).map((p) => ({ id: p.id, name: p.name, kind: 'simple' as const })),
          ...(combos.items ?? []).map((c) => ({ id: c.productId, name: `${c.name} (Combo)`, kind: 'combo' as const })),
          ...(pizzas.items??[]).filter((p)=>p.status==='published').map((p)=>({id:p.product_id,name:`${p.product.name} (Pizza)`,kind:'pizza' as const})),
        ];
        setProducts(allProds);
        setCategories(cats.items ?? []);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Falha ao carregar produtos e categorias.'))
      .finally(() => setLoadingRefs(false));

    if (rule) {
      setName(rule.name);
      setDescription(rule.description ?? '');
      setHeadline(rule.headline ?? '');
      setKind(rule.kind);
      setPlacement(rule.placement);
      setPriority(rule.priority);
      setActionMode(rule.actionMode);
      setPreserveModifiers(rule.preserveModifiers);
      setTriggerProductId(rule.triggerProductId ?? '');
      setTriggerVariantId(rule.triggerVariantId ?? '');
      setTriggerCategoryId(rule.triggerCategoryId ?? '');
      setTriggerCartProductIds(rule.triggerCartProductIds ?? []);
      setTriggerMinCartReais(centsToInput(rule.triggerMinCartCents));
      setTriggerMaxCartReais(centsToInput(rule.triggerMaxCartCents));
      setTargetProductId(rule.targetProductId);
      setTargetVariantId(rule.targetVariantId ?? '');
      setStoreIds(rule.storeIds.length ? rule.storeIds : [storeId]);
      setSchedule(fromApiSchedule(rule.schedule));
    } else {
      setName('');
      setDescription('');
      setHeadline('');
      setKind('cross_sell');
      setPlacement('cart');
      setPriority(100);
      setActionMode('add');
      setPreserveModifiers(true);
      setTriggerProductId('');
      setTriggerVariantId('');
      setTriggerCategoryId('');
      setTriggerCartProductIds([]);
      setTriggerMinCartReais('');
      setTriggerMaxCartReais('');
      setTargetProductId('');
      setTargetVariantId('');
      setStoreIds(storeId ? [storeId] : []);
      setSchedule(fromApiSchedule(null));
    }
  }, [open, storeId, rule, openingStoreId]);

  const storeMismatch = open && !guardRef.current.isContextActive(openingEpoch, `tenant:${openingStoreId}`);

  React.useEffect(() => {
    if (open && triggerProductId) void ensureVariants(triggerProductId);
  }, [open, triggerProductId, ensureVariants]);

  React.useEffect(() => {
    if (open && targetProductId) void ensureVariants(targetProductId);
  }, [open, targetProductId, ensureVariants]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || inFlightRef.current) return;
    if (storeMismatch) {
      setError('A loja ativa mudou. Feche este modal e abra novamente.');
      return;
    }
    const op = guardRef.current.beginOperation('tenant', openingStoreId);
    inFlightRef.current = true;
    setSaving(true);
    setError('');
    try {
      const parseOptionalCents = (raw: string, label: string): number | null => {
        if (!raw.trim()) return null;
        const parsed = parseBrlReaisToCents(raw);
        if (!parsed.ok || parsed.cents == null) throw new Error(`${label}: ${!parsed.ok ? parsed.error : 'informe um valor válido.'}`);
        return parsed.cents;
      };
      const payload = {
        name: name.trim(),
        description: description.trim() || null,
        headline: headline.trim() || null,
        kind,
        placement,
        priority: Number(priority),
        actionMode: kind === 'cross_sell' ? 'add' : actionMode,
        preserveModifiers,
        triggerProductId: triggerProductId || null,
        triggerVariantId: triggerProductId && triggerVariantId ? triggerVariantId : null,
        triggerCategoryId: triggerCategoryId || null,
        triggerCartProductIds,
        triggerMinCartCents: parseOptionalCents(triggerMinCartReais, 'Valor mínimo do carrinho'),
        triggerMaxCartCents: parseOptionalCents(triggerMaxCartReais, 'Valor máximo do carrinho'),
        targetProductId,
        targetVariantId: targetVariantId || null,
        schedule: toApiSchedule(schedule),
        storeIds,
        ...(rule ? { expectedRevision: rule.revision } : {}),
      };
      await apiClient(rule ? `/conversion/rules/${rule.id}` : '/conversion/rules', {
        method: rule ? 'PATCH' : 'POST',
        body: JSON.stringify(payload),
      });
      if (!guardRef.current.isOperationActive(op)) return;
      onOpenChange(false);
      await onSaved();
    } catch (err) {
      if (guardRef.current.isOperationActive(op)) {
        setError(err instanceof Error ? err.message : 'Falha ao salvar regra.');
      }
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  }

  const triggerVars = triggerProductId ? variantsMap[triggerProductId] ?? [] : [];
  const targetVars = targetProductId ? variantsMap[targetProductId] ?? [] : [];

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      onBeforeClose={() => !saving}
      title={rule ? `Editar regra: ${rule.name}` : 'Nova regra de upsell ou cross-sell'}
      description="Sugestões determinísticas com consentimento explícito do cliente e atribuição sem dupla contagem."
      submitLabel={rule ? 'Salvar alterações' : 'Criar regra'}
      maxWidth="2xl"
      isLoading={saving}
      onSubmit={handleSubmit}
    >
      {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {loadingRefs ? (
        <p className="py-8 text-center text-sm text-muted-foreground">Carregando catálogo...</p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="cr-name" required>Nome interno da regra</Label>
              <Input id="cr-name" value={name} required minLength={2} maxLength={140} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Bebida gelada no carrinho" />
            </div>
            <div>
              <Label htmlFor="cr-headline">Chamada no cardápio (opcional)</Label>
              <Input id="cr-headline" value={headline} maxLength={120} onChange={(e) => setHeadline(e.target.value)} placeholder="Ex.: Que tal turbinar com batata?" />
            </div>
          </div>

          <div>
            <Label htmlFor="cr-desc">Descrição</Label>
            <Input id="cr-desc" value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} placeholder="Contexto interno desta estratégia" />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="cr-kind" required>Estratégia</Label>
              <select
                id="cr-kind"
                className={selectClass}
                value={kind}
                onChange={(e) => {
                  const nextKind = e.target.value as ConversionRuleKind;
                  setKind(nextKind);
                  if (nextKind === 'cross_sell') setActionMode('add');
                }}
              >
                <option value="cross_sell">Cross-sell (complementar)</option>
                <option value="upsell">Upsell (upgrade / versão maior)</option>
              </select>
            </div>
            <div>
              <Label htmlFor="cr-placement" required>Momento no funil</Label>
              <select id="cr-placement" className={selectClass} value={placement} onChange={(e) => setPlacement(e.target.value as ConversionPlacement)}>
                <option value="product_detail">Detalhe do produto</option>
                <option value="post_add">Pós-adição ao carrinho</option>
                <option value="cart">Carrinho antes do checkout</option>
              </select>
            </div>
            <div>
              <Label htmlFor="cr-priority">Prioridade (menor vem antes)</Label>
              <Input id="cr-priority" type="number" min={0} max={10000} value={priority} onChange={(e) => setPriority(Number(e.target.value))} />
            </div>
          </div>

          {kind === 'upsell' && (
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-muted/20 p-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="cr-action">Comportamento no carrinho/produto</Label>
                <select id="cr-action" className={selectClass} value={actionMode} onChange={(e) => setActionMode(e.target.value as ConversionActionMode)}>
                  <option value="add">Adicionar item sugerido</option>
                  <option value="replace">Substituir item atual (upgrade)</option>
                </select>
              </div>
              {actionMode === 'replace' && (
                <label className="flex items-center gap-2 self-end pb-2 text-sm">
                  <input type="checkbox" checked={preserveModifiers} onChange={(e) => setPreserveModifiers(e.target.checked)} />
                  <span>Preservar complementos compatíveis na troca</span>
                </label>
              )}
            </div>
          )}

          {/* Gatilhos */}
          <div className="space-y-3 rounded-xl border border-border p-4">
            <p className="text-sm font-semibold">Gatilhos (deixe em branco os critérios opcionais)</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <Label htmlFor="cr-trig-prod">Produto gatilho</Label>
                <select
                  id="cr-trig-prod"
                  className={selectClass}
                  value={triggerProductId}
                  onChange={(e) => { setTriggerProductId(e.target.value); setTriggerVariantId(''); }}
                >
                  <option value="">Qualquer produto</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="cr-trig-var">Variante gatilho</Label>
                <select
                  id="cr-trig-var"
                  className={selectClass}
                  disabled={!triggerProductId || triggerVars.length === 0}
                  value={triggerVariantId}
                  onChange={(e) => setTriggerVariantId(e.target.value)}
                >
                  <option value="">Qualquer variante</option>
                  {triggerVars.map((v) => (
                    <option key={v.id} value={v.id}>{v.name} ({formatCurrencyCentsBRL(v.price_cents)})</option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="cr-trig-cat">Categoria gatilho</Label>
                <select id="cr-trig-cat" className={selectClass} value={triggerCategoryId} onChange={(e) => setTriggerCategoryId(e.target.value)}>
                  <option value="">Qualquer categoria</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="cr-min-cart">Subtotal mínimo do carrinho (R$)</Label>
                <Input id="cr-min-cart" inputMode="decimal" value={triggerMinCartReais} onChange={(e) => setTriggerMinCartReais(e.target.value)} placeholder="Opcional" />
              </div>
              <div>
                <Label htmlFor="cr-max-cart">Subtotal máximo do carrinho (R$)</Label>
                <Input id="cr-max-cart" inputMode="decimal" value={triggerMaxCartReais} onChange={(e) => setTriggerMaxCartReais(e.target.value)} placeholder="Opcional" />
              </div>
            </div>

            <div>
              <span className="mb-1 block text-xs font-medium text-foreground">Exigir ao menos um destes produtos no carrinho (opcional)</span>
              <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-border p-2">
                {products.map((p) => {
                  const checked = triggerCartProductIds.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() =>
                        setTriggerCartProductIds((prev) =>
                          checked ? prev.filter((id) => id !== p.id) : [...prev, p.id],
                        )
                      }
                      className={`rounded-md border px-2 py-1 text-xs ${
                        checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background hover:bg-muted'
                      }`}
                    >
                      {p.name}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Alvo */}
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-border p-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="cr-target-prod" required>Produto ou combo sugerido (alvo)</Label>
              <select
                id="cr-target-prod"
                className={selectClass}
                required
                value={targetProductId}
                onChange={(e) => { setTargetProductId(e.target.value); setTargetVariantId(''); }}
              >
                <option value="">Selecione o item recomendado</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="cr-target-var">Variante alvo (opcional)</Label>
              <select
                id="cr-target-var"
                className={selectClass}
                disabled={!targetProductId || targetVars.length === 0}
                value={targetVariantId}
                onChange={(e) => setTargetVariantId(e.target.value)}
              >
                <option value="">Menor preço disponível automaticamente</option>
                {targetVars.map((v) => (
                  <option key={v.id} value={v.id}>{v.name} ({formatCurrencyCentsBRL(v.price_cents)})</option>
                ))}
              </select>
            </div>
          </div>

          <CommercialScheduleFields idPrefix="cr-sched" value={schedule} onChange={setSchedule} />

          <div className="space-y-2 rounded-xl border border-border p-4">
            <span className="block text-sm font-semibold">Unidades em que esta regra se aplica</span>
            <div className="flex flex-wrap gap-3">
              {stores.map((s) => {
                const checked = storeIds.includes(s.id);
                return (
                  <label key={s.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setStoreIds((prev) => (e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id)))
                      }
                    />
                    <span>{s.name}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </ModalForm>
  );
}

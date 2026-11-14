'use client';

import * as React from 'react';
import Link from 'next/link';
import { GitMerge, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Card, CardContent, EmptyState, ErrorState, LoadingState } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { IntegrationMappingRecord } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

type CatalogProductSummary = {
  id: string;
  name: string;
};

type CatalogVariantSummary = {
  id: string;
  name: string;
};

export default function IntegrationsMappingsPage() {
  const {
    tenantId,
    storeId,
    integrationsEnabled,
    can,
    loading: shellLoading,
    error: shellError,
  } = useMerchantAdmin();

  const [mappings, setMappings] = React.useState<IntegrationMappingRecord[]>([]);
  const [products, setProducts] = React.useState<CatalogProductSummary[]>([]);
  const [variants, setVariants] = React.useState<CatalogVariantSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');

  // Form
  const [externalProductId, setExternalProductId] = React.useState('');
  const [externalProductName, setExternalProductName] = React.useState('');
  const [externalVariantId, setExternalVariantId] = React.useState('');
  const [productId, setProductId] = React.useState('');
  const [variantId, setVariantId] = React.useState('');

  const canView = integrationsEnabled && can(Permissions.INTEGRATIONS_VIEW);
  const canManage = integrationsEnabled && can(Permissions.INTEGRATIONS_MANAGE);

  const loadVariantsForProduct = React.useCallback(
    async (targetProductId: string) => {
      if (!tenantId || !storeId || !targetProductId) {
        setVariants([]);
        setVariantId('');
        return;
      }
      try {
        const res = await apiClient<{ items?: CatalogVariantSummary[] } | CatalogVariantSummary[]>(
          `/catalog/products/${targetProductId}/variants?limit=100`,
          { tenantId, storeId },
        );
        const list = Array.isArray(res) ? res : res?.items ?? [];
        setVariants(list);
        setVariantId(list[0]?.id ?? '');
      } catch {
        setVariants([]);
        setVariantId('');
      }
    },
    [tenantId, storeId],
  );

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId || !canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [mapRes, prodRes] = await Promise.all([
        apiClient<IntegrationMappingRecord[]>('/integrations/mappings?provider=99food', {
          tenantId,
          storeId,
        }),
        apiClient<{ items?: CatalogProductSummary[] } | CatalogProductSummary[]>(
          '/catalog/products?limit=100',
          { tenantId, storeId },
        ).catch(() => []),
      ]);
      const prodList = Array.isArray(prodRes) ? prodRes : prodRes?.items ?? [];
      setMappings(mapRes ?? []);
      setProducts(prodList);
      if (!productId && prodList[0]) {
        setProductId(prodList[0].id);
        await loadVariantsForProduct(prodList[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar mapeamentos.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, canView, productId, loadVariantsForProduct]);

  React.useEffect(() => {
    if (!shellLoading) void load();
  }, [shellLoading, load]);

  React.useEffect(() => {
    const onStoreChange = () => void load();
    window.addEventListener('saas:store-change', onStoreChange);
    return () => window.removeEventListener('saas:store-change', onStoreChange);
  }, [load]);

  function handleSelectProduct(nextProdId: string) {
    setProductId(nextProdId);
    void loadVariantsForProduct(nextProdId);
  }

  async function handleAddMapping(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage || !productId || !variantId) return;
    setSaving(true);
    setError('');
    try {
      await apiClient('/integrations/mappings', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          provider: '99food',
          externalProductId: externalProductId.trim(),
          externalProductName: externalProductName.trim(),
          externalVariantId: externalVariantId.trim() || null,
          productId,
          variantId,
          active: true,
        }),
      });
      setExternalProductId('');
      setExternalProductName('');
      setExternalVariantId('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar mapeamento.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    if (!canManage) return;
    setError('');
    try {
      await apiClient(`/integrations/mappings/${id}`, {
        method: 'DELETE',
        tenantId,
        storeId,
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao remover mapeamento.');
    }
  }

  if (shellLoading || loading) return <LoadingState message="Carregando mapeamento de produtos..." />;
  if (shellError) return <ErrorState message={shellError} />;
  if (!integrationsEnabled) {
    return (
      <EmptyState
        icon={GitMerge}
        title="Módulo Integrações não habilitado"
        description="Habilite integrations para gerenciar vínculos entre 99Food e catálogo."
      />
    );
  }
  if (!canView) return <ErrorState message="Sem permissão para visualizar mapeamentos." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Mapeamento de Produtos (99Food ↔ Catálogo)"
        description="Vincule códigos/SKUs da 99Food aos produtos e variações internos para garantir baixa automática de ficha técnica e estoque correto."
        action={
          <Link href="/integrations/99food">
            <Button variant="outline" size="sm">Conector 99Food</Button>
          </Link>
        }
      />

      {error && (
        <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {canManage && (
        <Card>
          <CardContent className="p-5">
            <form onSubmit={(e) => void handleAddMapping(e)} className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              <label className="space-y-1 text-sm">
                <span className="font-medium">Código externo 99Food *</span>
                <input
                  required
                  value={externalProductId}
                  onChange={(e) => setExternalProductId(e.target.value)}
                  placeholder="ex.: 99F-SKU-001"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </label>

              <label className="space-y-1 text-sm">
                <span className="font-medium">Nome do item na 99Food *</span>
                <input
                  required
                  value={externalProductName}
                  onChange={(e) => setExternalProductName(e.target.value)}
                  placeholder="ex.: X-Burger Clássico"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </label>

              <label className="space-y-1 text-sm">
                <span className="font-medium">Variação externa (opcional)</span>
                <input
                  value={externalVariantId}
                  onChange={(e) => setExternalVariantId(e.target.value)}
                  placeholder="ex.: TAM-G"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </label>

              <label className="space-y-1 text-sm">
                <span className="font-medium">Produto interno *</span>
                <select
                  required
                  value={productId}
                  onChange={(e) => handleSelectProduct(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                >
                  <option value="" disabled>Selecione um produto</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-sm">
                <span className="font-medium">Variação interna *</span>
                <select
                  required
                  value={variantId}
                  onChange={(e) => setVariantId(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                >
                  <option value="" disabled>Selecione uma variação</option>
                  {variants.map((v) => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
              </label>

              <div className="flex items-end">
                <Button type="submit" disabled={saving || !productId || !variantId} className="w-full">
                  <Plus className="mr-1.5 h-4 w-4" />
                  {saving ? 'Vinculando...' : 'Salvar vínculo'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {mappings.length === 0 ? (
        <EmptyState
          icon={GitMerge}
          title="Nenhum produto mapeado"
          description="Cadastre o vínculo entre os códigos 99Food e seus produtos internos. Itens sem vínculo serão sinalizados claramente nos pedidos."
        />
      ) : (
        <div className="space-y-3">
          {mappings.map((m) => (
            <Card key={m.id}>
              <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge className="bg-amber-400 text-slate-950 font-bold">{m.provider}</Badge>
                    <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{m.externalProductId}</code>
                    <span className="text-sm font-semibold">{m.externalProductName}</span>
                    {m.externalVariantId && (
                      <Badge variant="outline">Var ext: {m.externalVariantId}</Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Mapeado para: <strong>{m.productName || m.productId}</strong> ·{' '}
                    {m.variantName || m.variantId}
                  </p>
                </div>
                {canManage && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleDelete(m.id)}
                  >
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                    Remover
                  </Button>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

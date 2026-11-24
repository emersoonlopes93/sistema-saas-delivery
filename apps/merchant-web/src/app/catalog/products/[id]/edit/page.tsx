'use client';

import * as React from 'react';
import { useParams } from 'next/navigation';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { ProductEditor } from '@/components/product-editor/product-editor';

export default function EditProductPage() {
  const params = useParams();
  const productId = typeof params?.id === 'string' ? params.id : Array.isArray(params?.id) ? params.id[0] : '';
  const { tenantId, storeId, userId, stores, loading, catalogEnabled, assistedEdit } = useMerchantAdmin();
  const currentStore = stores.find(s => s.id === storeId);

  if (loading) {
    return <p className="text-sm text-muted-foreground">Carregando...</p>;
  }

  if (!catalogEnabled) {
    return (
      <p role="status" className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
        O módulo de catálogo não está disponível para esta empresa.
      </p>
    );
  }

  if (!storeId) {
    return (
      <p role="alert" className="rounded-xl border border-border bg-card p-6 text-sm">
        Selecione uma loja para continuar.
      </p>
    );
  }

  return (
    <ProductEditor
      tenantId={tenantId}
      storeId={storeId}
      storeName={currentStore?.name || 'Loja Selecionada'}
      productId={productId}
      userId={userId}
      isAssistedEdit={!!assistedEdit}
    />
  );
}


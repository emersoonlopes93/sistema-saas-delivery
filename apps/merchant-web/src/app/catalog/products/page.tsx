'use client';

import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import { UnifiedCatalogView } from '@/components/catalog/unified-catalog-view';

function ProductsCatalogContent() {
  const searchParams = useSearchParams();
  const rawKind = searchParams?.get('kind') ?? '';
  const initialKind =
    rawKind === 'simple' || rawKind === 'pizza' || rawKind === 'combo' ? rawKind : '';
  return <UnifiedCatalogView initialKind={initialKind} />;
}

export default function ProductsPage() {
  return (
    <React.Suspense fallback={<p className="text-sm text-muted-foreground">Carregando catálogo...</p>}>
      <ProductsCatalogContent />
    </React.Suspense>
  );
}

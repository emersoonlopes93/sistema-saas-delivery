'use client';

import * as React from 'react';
import { useParams } from 'next/navigation';
import { UnifiedCatalogView } from '@/components/catalog/unified-catalog-view';

export default function EditProductPage() {
  const params = useParams();
  const productId =
    typeof params?.id === 'string'
      ? params.id
      : Array.isArray(params?.id)
        ? params.id[0]
        : '';

  return (
    <UnifiedCatalogView
      initialProductModal={productId ? { mode: 'edit', productId } : undefined}
    />
  );
}

'use client';

import { UnifiedCatalogView } from '@/components/catalog/unified-catalog-view';

export default function NewProductPage() {
  return <UnifiedCatalogView initialProductModal={{ mode: 'new' }} />;
}

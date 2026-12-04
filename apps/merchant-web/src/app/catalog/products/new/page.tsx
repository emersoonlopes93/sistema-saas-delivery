'use client';

import { CatalogView } from '../../catalog-view';

export default function NewProductPage() {
  return <CatalogView section="products" initialProductModal={{ mode: 'new' }} />;
}

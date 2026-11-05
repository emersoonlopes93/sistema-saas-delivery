'use client';

import { Permissions } from '@saas/permissions';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { CatalogManagement } from '../management';

export default function MaintenancePage() {
  const { can, catalogEnabled, loading, storeId } = useMerchantAdmin();
  return <div className="mx-auto max-w-3xl space-y-6"><div><p className="mb-2 text-xs font-semibold uppercase tracking-widest text-primary">Administração</p><h1 className="text-3xl font-semibold tracking-tight">Manutenção</h1><p className="mt-2 text-sm text-muted-foreground">Acompanhe e processe a limpeza de imagens do catálogo.</p></div>{loading ? <p>Carregando...</p> : !catalogEnabled || !can(Permissions.CATALOG_STORAGE_MAINTAIN) ? <p role="alert">Você não tem acesso a esta área.</p> : <CatalogManagement key={storeId} mode="maintenance" revision={0} onChanged={async () => {}} />}</div>;
}

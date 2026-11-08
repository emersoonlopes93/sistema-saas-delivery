'use client';

import { Permissions } from '@saas/permissions';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { CatalogManagement } from '../management';

export default function MaintenancePage() {
  const { can, catalogEnabled, loading, storeId } = useMerchantAdmin();
  return <div className="mx-auto max-w-3xl space-y-6"><PageHeader eyebrow="Ferramentas avançadas" title="Manutenção" description="Acompanhe e processe a limpeza de imagens do catálogo." />{loading ? <p>Carregando...</p> : !catalogEnabled || !can(Permissions.CATALOG_STORAGE_MAINTAIN) ? <p role="alert">Você não tem acesso a esta área.</p> : <CatalogManagement key={storeId} mode="maintenance" revision={0} onChanged={async () => {}} />}</div>;
}

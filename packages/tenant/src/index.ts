import type { RoleCode } from '@saas/contracts';

export const TENANT_HEADER = 'x-tenant-id';
export const STORE_HEADER = 'x-store-id';

export interface ActiveTenantContext {
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  role: RoleCode;
  storeId?: string;
  storeSlug?: string;
  storeName?: string;
}

export interface UserTenantsSummary {
  userId: string;
  tenants: Array<{
    tenantId: string;
    tenantName: string;
    tenantSlug: string;
    role: RoleCode;
    stores: Array<{
      storeId: string;
      storeName: string;
      storeSlug: string;
    }>;
  }>;
}

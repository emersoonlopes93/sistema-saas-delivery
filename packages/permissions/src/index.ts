import type { RoleCode } from '@saas/contracts';

export const Permissions = {
  // Tenant & Organização
  TENANT_VIEW: 'tenant:view',
  TENANT_UPDATE: 'tenant:update',
  TENANT_DELETE: 'tenant:delete',
  TENANT_MEMBERS_MANAGE: 'tenant:members_manage',

  // Lojas
  STORE_VIEW: 'store:view',
  STORE_CREATE: 'store:create',
  STORE_UPDATE: 'store:update',
  STORE_DELETE: 'store:delete',
  STORE_SETTINGS_MANAGE: 'store:settings_manage',

  // Cardápio & Produtos
  CATALOG_VIEW: 'catalog:view',
  CATALOG_MANAGE: 'catalog:manage',
  CATALOG_CREATE: 'catalog:create',
  CATALOG_UPDATE: 'catalog:update',
  CATALOG_MANAGE_MODIFIERS: 'catalog:manage_modifiers',
  CATALOG_STORAGE_MAINTAIN: 'catalog:storage_maintain',
  // MVP-17: definições GLOBAIS do tenant (combos, vitrines, etiquetas) exigem escopo tenant-wide (owner/admin ou todas as lojas).
  CATALOG_COMMERCIAL_MANAGE: 'catalog:commercial_manage',
  // MVP-17: configuração comercial da UNIDADE ativa (disponibilidade, preço da loja, aplicabilidade de vitrines).
  CATALOG_STORE_COMMERCIAL_MANAGE: 'catalog:store_commercial_manage',

  // Pedidos
  ORDERS_VIEW: 'orders:view',
  ORDERS_CREATE: 'orders:create',
  ORDERS_UPDATE_STATUS: 'orders:update_status',
  ORDERS_CANCEL: 'orders:cancel',
  /** Edição comercial de pedidos próprios já criados (itens, quantidades, observações); exige revisão e auditoria. */
  ORDERS_EDIT: 'orders:edit',

  // PDV (Ponto de Venda)
  POS_ACCESS: 'pos:access',
  POS_CREATE_ORDER: 'pos:create_order',

  // KDS (Monitor de Cozinha)
  KDS_VIEW: 'kds:view',
  KDS_UPDATE_STATUS: 'kds:update_status',

  // Caixa & Operações
  CASH_VIEW: 'cash:view',
  CASH_MANAGE: 'cash:manage',

  // Financeiro
  FINANCE_VIEW: 'finance:view',
  FINANCE_MANAGE: 'finance:manage',

  // Entregas
  DELIVERIES_VIEW: 'deliveries:view',
  DELIVERIES_DISPATCH: 'deliveries:dispatch',
  DELIVERIES_COMPLETE: 'deliveries:complete',
  DELIVERIES_DRIVERS_MANAGE: 'deliveries:drivers_manage',
  DELIVERIES_PAY_MANAGE: 'deliveries:pay_manage',
  /** App do entregador: jornada, corridas próprias, GPS e notificações da própria corrida (papel driver). */
  DELIVERIES_DRIVER_APP: 'deliveries:driver_app',

  // Clientes
  CUSTOMERS_VIEW: 'customers:view',

  // Marketing, CRM & Fidelidade
  CRM_VIEW: 'crm:view',
  CRM_MANAGE: 'crm:manage',
  LOYALTY_VIEW: 'loyalty:view',
  LOYALTY_MANAGE: 'loyalty:manage',

  // Estoque & Ficha Técnica
  INVENTORY_VIEW: 'inventory:view',
  INVENTORY_MANAGE: 'inventory:manage',
  INVENTORY_ADJUST: 'inventory:adjust',

  // Hub de Integrações Externas
  INTEGRATIONS_VIEW: 'integrations:view',
  INTEGRATIONS_MANAGE: 'integrations:manage',
  INTEGRATIONS_SYNC: 'integrations:sync',

  // Impressão Térmica (MVP-14)
  PRINTING_VIEW: 'printing:view',
  PRINTING_PRINT: 'printing:print',
  PRINTING_MANAGE: 'printing:manage',

  // Funcionários (MVP-27A)
  EMPLOYEES_VIEW: 'employees:view',
  EMPLOYEES_MANAGE: 'employees:manage',
  EMPLOYEES_COMPENSATION_VIEW: 'employees:compensation_view',
  EMPLOYEES_ENTRIES_MANAGE: 'employees:entries_manage',
  EMPLOYEES_SETTLEMENTS_APPROVE: 'employees:settlements_approve',
  EMPLOYEES_PAYMENTS_MANAGE: 'employees:payments_manage',
  EMPLOYEES_REPORTS_VIEW: 'employees:reports_view',

  // Auditoria
  AUDIT_VIEW: 'audit:view',
} as const;

export type PermissionCode = (typeof Permissions)[keyof typeof Permissions];

/**
 * Matriz de Permissões por Papel
 */
export const ROLE_PERMISSIONS: Record<RoleCode, readonly PermissionCode[]> = {
  super_admin: Object.values(Permissions),
  owner: [
    Permissions.TENANT_VIEW,
    Permissions.TENANT_UPDATE,
    Permissions.TENANT_DELETE,
    Permissions.TENANT_MEMBERS_MANAGE,
    Permissions.STORE_VIEW,
    Permissions.STORE_CREATE,
    Permissions.STORE_UPDATE,
    Permissions.STORE_DELETE,
    Permissions.STORE_SETTINGS_MANAGE,
    Permissions.CATALOG_VIEW,
    Permissions.CATALOG_MANAGE,
    Permissions.CATALOG_CREATE,
    Permissions.CATALOG_UPDATE,
    Permissions.CATALOG_MANAGE_MODIFIERS,
    Permissions.CATALOG_STORAGE_MAINTAIN,
    Permissions.CATALOG_COMMERCIAL_MANAGE,
    Permissions.CATALOG_STORE_COMMERCIAL_MANAGE,
    Permissions.ORDERS_VIEW,
    Permissions.ORDERS_CREATE,
    Permissions.ORDERS_UPDATE_STATUS,
    Permissions.ORDERS_CANCEL,
    Permissions.ORDERS_EDIT,
    Permissions.POS_ACCESS,
    Permissions.POS_CREATE_ORDER,
    Permissions.KDS_VIEW,
    Permissions.KDS_UPDATE_STATUS,
    Permissions.CASH_VIEW,
    Permissions.CASH_MANAGE,
    Permissions.FINANCE_VIEW,
    Permissions.FINANCE_MANAGE,
    Permissions.DELIVERIES_VIEW,
    Permissions.DELIVERIES_DISPATCH,
    Permissions.DELIVERIES_COMPLETE,
    Permissions.DELIVERIES_DRIVERS_MANAGE,
    Permissions.DELIVERIES_PAY_MANAGE,
    Permissions.CUSTOMERS_VIEW,
    Permissions.CRM_VIEW,
    Permissions.CRM_MANAGE,
    Permissions.LOYALTY_VIEW,
    Permissions.LOYALTY_MANAGE,
    Permissions.INVENTORY_VIEW,
    Permissions.INVENTORY_MANAGE,
    Permissions.INVENTORY_ADJUST,
    Permissions.INTEGRATIONS_VIEW,
    Permissions.INTEGRATIONS_MANAGE,
    Permissions.INTEGRATIONS_SYNC,
    Permissions.PRINTING_VIEW,
    Permissions.PRINTING_PRINT,
    Permissions.PRINTING_MANAGE,
    Permissions.EMPLOYEES_VIEW,
    Permissions.EMPLOYEES_MANAGE,
    Permissions.EMPLOYEES_COMPENSATION_VIEW,
    Permissions.EMPLOYEES_ENTRIES_MANAGE,
    Permissions.EMPLOYEES_SETTLEMENTS_APPROVE,
    Permissions.EMPLOYEES_PAYMENTS_MANAGE,
    Permissions.EMPLOYEES_REPORTS_VIEW,
    Permissions.AUDIT_VIEW,
  ],
  admin: [
    Permissions.TENANT_VIEW,
    Permissions.TENANT_MEMBERS_MANAGE,
    Permissions.STORE_VIEW,
    Permissions.STORE_CREATE,
    Permissions.STORE_UPDATE,
    Permissions.STORE_SETTINGS_MANAGE,
    Permissions.CATALOG_VIEW,
    Permissions.CATALOG_MANAGE,
    Permissions.CATALOG_CREATE,
    Permissions.CATALOG_UPDATE,
    Permissions.CATALOG_MANAGE_MODIFIERS,
    Permissions.CATALOG_STORAGE_MAINTAIN,
    Permissions.CATALOG_COMMERCIAL_MANAGE,
    Permissions.CATALOG_STORE_COMMERCIAL_MANAGE,
    Permissions.ORDERS_VIEW,
    Permissions.ORDERS_CREATE,
    Permissions.ORDERS_UPDATE_STATUS,
    Permissions.ORDERS_CANCEL,
    Permissions.ORDERS_EDIT,
    Permissions.POS_ACCESS,
    Permissions.POS_CREATE_ORDER,
    Permissions.KDS_VIEW,
    Permissions.KDS_UPDATE_STATUS,
    Permissions.CASH_VIEW,
    Permissions.CASH_MANAGE,
    Permissions.FINANCE_VIEW,
    Permissions.FINANCE_MANAGE,
    Permissions.DELIVERIES_VIEW,
    Permissions.DELIVERIES_DISPATCH,
    Permissions.DELIVERIES_DRIVERS_MANAGE,
    Permissions.DELIVERIES_PAY_MANAGE,
    Permissions.CUSTOMERS_VIEW,
    Permissions.CRM_VIEW,
    Permissions.CRM_MANAGE,
    Permissions.LOYALTY_VIEW,
    Permissions.LOYALTY_MANAGE,
    Permissions.INVENTORY_VIEW,
    Permissions.INVENTORY_MANAGE,
    Permissions.INVENTORY_ADJUST,
    Permissions.INTEGRATIONS_VIEW,
    Permissions.INTEGRATIONS_MANAGE,
    Permissions.INTEGRATIONS_SYNC,
    Permissions.PRINTING_VIEW,
    Permissions.PRINTING_PRINT,
    Permissions.PRINTING_MANAGE,
    Permissions.EMPLOYEES_VIEW,
    Permissions.AUDIT_VIEW,
  ],
  manager: [
    Permissions.STORE_VIEW,
    Permissions.STORE_SETTINGS_MANAGE,
    Permissions.CATALOG_VIEW,
    Permissions.CATALOG_MANAGE,
    Permissions.CATALOG_CREATE,
    Permissions.CATALOG_UPDATE,
    Permissions.CATALOG_MANAGE_MODIFIERS,
    Permissions.CATALOG_STORE_COMMERCIAL_MANAGE,
    Permissions.ORDERS_VIEW,
    Permissions.ORDERS_CREATE,
    Permissions.ORDERS_UPDATE_STATUS,
    Permissions.ORDERS_CANCEL,
    Permissions.ORDERS_EDIT,
    Permissions.POS_ACCESS,
    Permissions.POS_CREATE_ORDER,
    Permissions.KDS_VIEW,
    Permissions.KDS_UPDATE_STATUS,
    Permissions.CASH_VIEW,
    Permissions.CASH_MANAGE,
    Permissions.FINANCE_VIEW,
    Permissions.FINANCE_MANAGE,
    Permissions.DELIVERIES_VIEW,
    Permissions.DELIVERIES_DISPATCH,
    Permissions.DELIVERIES_DRIVERS_MANAGE,
    Permissions.DELIVERIES_PAY_MANAGE,
    Permissions.CUSTOMERS_VIEW,
    Permissions.CRM_VIEW,
    Permissions.CRM_MANAGE,
    Permissions.LOYALTY_VIEW,
    Permissions.LOYALTY_MANAGE,
    Permissions.INVENTORY_VIEW,
    Permissions.INVENTORY_MANAGE,
    Permissions.INVENTORY_ADJUST,
    Permissions.INTEGRATIONS_VIEW,
    Permissions.INTEGRATIONS_MANAGE,
    Permissions.INTEGRATIONS_SYNC,
    Permissions.PRINTING_VIEW,
    Permissions.PRINTING_PRINT,
    Permissions.PRINTING_MANAGE,
    Permissions.EMPLOYEES_VIEW,
  ],
  cashier: [
    Permissions.STORE_VIEW,
    Permissions.CATALOG_VIEW,
    Permissions.ORDERS_VIEW,
    Permissions.ORDERS_CREATE,
    Permissions.ORDERS_UPDATE_STATUS,
    Permissions.POS_ACCESS,
    Permissions.POS_CREATE_ORDER,
    Permissions.CASH_VIEW,
    Permissions.CASH_MANAGE,
    Permissions.PRINTING_VIEW,
    Permissions.PRINTING_PRINT,
  ],
  attendant: [
    Permissions.STORE_VIEW,
    Permissions.CATALOG_VIEW,
    Permissions.ORDERS_VIEW,
    Permissions.ORDERS_CREATE,
    Permissions.ORDERS_UPDATE_STATUS,
    Permissions.PRINTING_VIEW,
    Permissions.PRINTING_PRINT,
  ],
  kitchen: [
    Permissions.ORDERS_VIEW,
    Permissions.ORDERS_UPDATE_STATUS,
    Permissions.KDS_VIEW,
    Permissions.KDS_UPDATE_STATUS,
    Permissions.PRINTING_VIEW,
    Permissions.PRINTING_PRINT,
  ],
  // MVP-20/22: o entregador NÃO recebe ORDERS_VIEW (listagem administrativa, pós-venda e avaliações).
  // Notificações e corridas próprias usam DELIVERIES_DRIVER_APP / DELIVERIES_VIEW, filtradas por atribuição.
  driver: [
    Permissions.DELIVERIES_VIEW,
    Permissions.DELIVERIES_COMPLETE,
    Permissions.DELIVERIES_DRIVER_APP,
  ],
};

/**
 * Valida se um papel possui determinada permissão
 */
export function hasPermission(role: RoleCode, permission: PermissionCode): boolean {
  const allowed = ROLE_PERMISSIONS[role];
  if (!allowed) return false;
  return allowed.includes(permission);
}

/**
 * Papéis que podem receber/consultar notificações operacionais (a política por evento continua em notification-policy).
 * O entregador acessa apenas eventos da própria corrida; não herda ORDERS_VIEW.
 */
export function canUseOperationalNotifications(role: RoleCode): boolean {
  return hasPermission(role, Permissions.ORDERS_VIEW) || hasPermission(role, Permissions.DELIVERIES_DRIVER_APP);
}

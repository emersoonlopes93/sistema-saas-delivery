import test from 'node:test';
import assert from 'node:assert/strict';
import { canUseOperationalNotifications, hasPermission, Permissions } from './index.js';

test('RBAC - Owner permissions', () => {
  assert.equal(hasPermission('owner', Permissions.TENANT_VIEW), true);
  assert.equal(hasPermission('owner', Permissions.TENANT_UPDATE), true);
  assert.equal(hasPermission('owner', Permissions.STORE_CREATE), true);
  assert.equal(hasPermission('owner', Permissions.FINANCE_MANAGE), true);
  assert.equal(hasPermission('owner', Permissions.ORDERS_CANCEL), true);
});

test('RBAC - Kitchen permissions isolation', () => {
  assert.equal(hasPermission('kitchen', Permissions.ORDERS_VIEW), true);
  assert.equal(hasPermission('kitchen', Permissions.ORDERS_UPDATE_STATUS), true);

  // Deve rejeitar operações financeiras e de administração
  assert.equal(hasPermission('kitchen', Permissions.FINANCE_MANAGE), false);
  assert.equal(hasPermission('kitchen', Permissions.FINANCE_VIEW), false);
  assert.equal(hasPermission('kitchen', Permissions.TENANT_UPDATE), false);
  assert.equal(hasPermission('kitchen', Permissions.STORE_CREATE), false);
});

test('RBAC - Cashier permissions isolation', () => {
  assert.equal(hasPermission('cashier', Permissions.CASH_VIEW), true);
  assert.equal(hasPermission('cashier', Permissions.CASH_MANAGE), true);
  assert.equal(hasPermission('cashier', Permissions.ORDERS_CREATE), true);

  // Não pode alterar configurações de tenant ou excluir lojas
  assert.equal(hasPermission('cashier', Permissions.TENANT_UPDATE), false);
  assert.equal(hasPermission('cashier', Permissions.STORE_DELETE), false);
});

test('RBAC - Driver permissions isolation', () => {
  assert.equal(hasPermission('driver', Permissions.DELIVERIES_VIEW), true);
  assert.equal(hasPermission('driver', Permissions.DELIVERIES_COMPLETE), true);

  // Não tem acesso a catálogo ou financeiro
  assert.equal(hasPermission('driver', Permissions.CATALOG_MANAGE), false);
  assert.equal(hasPermission('driver', Permissions.FINANCE_MANAGE), false);
});

test('RBAC - technical image maintenance is restricted to administrators', () => {
  assert.equal(hasPermission('owner', Permissions.CATALOG_STORAGE_MAINTAIN), true);
  assert.equal(hasPermission('admin', Permissions.CATALOG_STORAGE_MAINTAIN), true);
  assert.equal(hasPermission('manager', Permissions.CATALOG_UPDATE), true);
  assert.equal(hasPermission('manager', Permissions.CATALOG_STORAGE_MAINTAIN), false);
  assert.equal(hasPermission('cashier', Permissions.CATALOG_STORAGE_MAINTAIN), false);
});

test('RBAC - Customers view is restricted to managers and administrators, blocking drivers and operations', () => {
  assert.equal(hasPermission('super_admin', Permissions.CUSTOMERS_VIEW), true);
  assert.equal(hasPermission('owner', Permissions.CUSTOMERS_VIEW), true);
  assert.equal(hasPermission('admin', Permissions.CUSTOMERS_VIEW), true);
  assert.equal(hasPermission('manager', Permissions.CUSTOMERS_VIEW), true);

  assert.equal(hasPermission('cashier', Permissions.CUSTOMERS_VIEW), false);
  assert.equal(hasPermission('attendant', Permissions.CUSTOMERS_VIEW), false);
  assert.equal(hasPermission('kitchen', Permissions.CUSTOMERS_VIEW), false);
  assert.equal(hasPermission('driver', Permissions.CUSTOMERS_VIEW), false);
});

test('RBAC - POS and KDS operational permissions isolation', () => {
  for (const role of ['super_admin', 'owner', 'admin', 'manager'] as const) {
    assert.equal(hasPermission(role, Permissions.POS_ACCESS), true);
    assert.equal(hasPermission(role, Permissions.POS_CREATE_ORDER), true);
    assert.equal(hasPermission(role, Permissions.KDS_VIEW), true);
    assert.equal(hasPermission(role, Permissions.KDS_UPDATE_STATUS), true);
  }

  assert.equal(hasPermission('cashier', Permissions.POS_ACCESS), true);
  assert.equal(hasPermission('cashier', Permissions.POS_CREATE_ORDER), true);
  assert.equal(hasPermission('cashier', Permissions.KDS_VIEW), false);
  assert.equal(hasPermission('cashier', Permissions.KDS_UPDATE_STATUS), false);

  assert.equal(hasPermission('kitchen', Permissions.KDS_VIEW), true);
  assert.equal(hasPermission('kitchen', Permissions.KDS_UPDATE_STATUS), true);
  assert.equal(hasPermission('kitchen', Permissions.POS_ACCESS), false);
  assert.equal(hasPermission('kitchen', Permissions.POS_CREATE_ORDER), false);

  assert.equal(hasPermission('driver', Permissions.POS_ACCESS), false);
  assert.equal(hasPermission('driver', Permissions.POS_CREATE_ORDER), false);
  assert.equal(hasPermission('driver', Permissions.KDS_VIEW), false);
  assert.equal(hasPermission('driver', Permissions.KDS_UPDATE_STATUS), false);
});

test('RBAC - Inventory and recipes permissions isolation', () => {
  for (const role of ['super_admin', 'owner', 'admin', 'manager'] as const) {
    assert.equal(hasPermission(role, Permissions.INVENTORY_VIEW), true);
    assert.equal(hasPermission(role, Permissions.INVENTORY_MANAGE), true);
    assert.equal(hasPermission(role, Permissions.INVENTORY_ADJUST), true);
  }

  for (const role of ['cashier', 'attendant', 'kitchen', 'driver'] as const) {
    assert.equal(hasPermission(role, Permissions.INVENTORY_VIEW), false);
    assert.equal(hasPermission(role, Permissions.INVENTORY_MANAGE), false);
    assert.equal(hasPermission(role, Permissions.INVENTORY_ADJUST), false);
  }
});

test('RBAC - Finance permissions isolation', () => {
  for (const role of ['super_admin', 'owner', 'admin', 'manager'] as const) {
    assert.equal(hasPermission(role, Permissions.FINANCE_VIEW), true);
    assert.equal(hasPermission(role, Permissions.FINANCE_MANAGE), true);
  }

  for (const role of ['cashier', 'attendant', 'kitchen', 'driver'] as const) {
    assert.equal(hasPermission(role, Permissions.FINANCE_VIEW), false);
    assert.equal(hasPermission(role, Permissions.FINANCE_MANAGE), false);
  }
});

test('RBAC - CRM and Loyalty permissions isolation', () => {
  for (const role of ['super_admin', 'owner', 'admin', 'manager'] as const) {
    assert.equal(hasPermission(role, Permissions.CRM_VIEW), true);
    assert.equal(hasPermission(role, Permissions.CRM_MANAGE), true);
    assert.equal(hasPermission(role, Permissions.LOYALTY_VIEW), true);
    assert.equal(hasPermission(role, Permissions.LOYALTY_MANAGE), true);
  }

  for (const role of ['cashier', 'attendant', 'kitchen', 'driver'] as const) {
    assert.equal(hasPermission(role, Permissions.CRM_VIEW), false);
    assert.equal(hasPermission(role, Permissions.CRM_MANAGE), false);
    assert.equal(hasPermission(role, Permissions.LOYALTY_VIEW), false);
    assert.equal(hasPermission(role, Permissions.LOYALTY_MANAGE), false);
  }
});

test('RBAC - Integrations hub permissions isolation', () => {
  for (const role of ['super_admin', 'owner', 'admin', 'manager'] as const) {
    assert.equal(hasPermission(role, Permissions.INTEGRATIONS_VIEW), true);
    assert.equal(hasPermission(role, Permissions.INTEGRATIONS_MANAGE), true);
    assert.equal(hasPermission(role, Permissions.INTEGRATIONS_SYNC), true);
  }

  for (const role of ['cashier', 'attendant', 'kitchen', 'driver'] as const) {
    assert.equal(hasPermission(role, Permissions.INTEGRATIONS_VIEW), false);
    assert.equal(hasPermission(role, Permissions.INTEGRATIONS_MANAGE), false);
    assert.equal(hasPermission(role, Permissions.INTEGRATIONS_SYNC), false);
  }
});

test('RBAC - Thermal printing permissions isolation', () => {
  for (const role of ['super_admin', 'owner', 'admin', 'manager'] as const) {
    assert.equal(hasPermission(role, Permissions.PRINTING_VIEW), true);
    assert.equal(hasPermission(role, Permissions.PRINTING_PRINT), true);
    assert.equal(hasPermission(role, Permissions.PRINTING_MANAGE), true);
  }

  for (const role of ['cashier', 'attendant', 'kitchen'] as const) {
    assert.equal(hasPermission(role, Permissions.PRINTING_VIEW), true);
    assert.equal(hasPermission(role, Permissions.PRINTING_PRINT), true);
    assert.equal(hasPermission(role, Permissions.PRINTING_MANAGE), false);
  }

  assert.equal(hasPermission('driver', Permissions.PRINTING_VIEW), false);
  assert.equal(hasPermission('driver', Permissions.PRINTING_PRINT), false);
  assert.equal(hasPermission('driver', Permissions.PRINTING_MANAGE), false);
});

test('RBAC - Commercial multi-store permissions separate tenant-wide vs active-store management', () => {
  for (const role of ['super_admin', 'owner', 'admin'] as const) {
    assert.equal(hasPermission(role, Permissions.CATALOG_COMMERCIAL_MANAGE), true);
    assert.equal(hasPermission(role, Permissions.CATALOG_STORE_COMMERCIAL_MANAGE), true);
  }

  // Manager can configure active store commercial settings, never tenant-wide definitions
  assert.equal(hasPermission('manager', Permissions.CATALOG_COMMERCIAL_MANAGE), false);
  assert.equal(hasPermission('manager', Permissions.CATALOG_STORE_COMMERCIAL_MANAGE), true);

  for (const role of ['cashier', 'attendant', 'kitchen', 'driver'] as const) {
    assert.equal(hasPermission(role, Permissions.CATALOG_COMMERCIAL_MANAGE), false);
    assert.equal(hasPermission(role, Permissions.CATALOG_STORE_COMMERCIAL_MANAGE), false);
  }
});

test('RBAC MVP-20/22 - driver não herda ORDERS_VIEW (pedidos gerais, pós-venda, avaliações) e mantém app/notificações próprias', () => {
  assert.equal(hasPermission('driver', Permissions.ORDERS_VIEW), false);
  assert.equal(hasPermission('driver', Permissions.DELIVERIES_DRIVER_APP), true);
  assert.equal(canUseOperationalNotifications('driver'), true);
  for (const role of ['owner', 'admin', 'manager', 'attendant', 'kitchen', 'cashier'] as const) {
    assert.equal(hasPermission(role, Permissions.DELIVERIES_DRIVER_APP), false);
    assert.equal(canUseOperationalNotifications(role), true);
  }
});

test('RBAC - ORDERS_EDIT restrito a owner/admin/manager', () => {
  assert.equal(hasPermission('owner', Permissions.ORDERS_EDIT), true);
  assert.equal(hasPermission('admin', Permissions.ORDERS_EDIT), true);
  assert.equal(hasPermission('manager', Permissions.ORDERS_EDIT), true);
  assert.equal(hasPermission('cashier', Permissions.ORDERS_EDIT), false);
  assert.equal(hasPermission('attendant', Permissions.ORDERS_EDIT), false);
  assert.equal(hasPermission('kitchen', Permissions.ORDERS_EDIT), false);
  assert.equal(hasPermission('driver', Permissions.ORDERS_EDIT), false);
});

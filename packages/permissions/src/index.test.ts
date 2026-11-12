import test from 'node:test';
import assert from 'node:assert/strict';
import { hasPermission, Permissions } from './index.js';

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

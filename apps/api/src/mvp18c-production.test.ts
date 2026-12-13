import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ProductionController } from './modules/inventory/production.controller.js';
import { ProductionService } from './modules/inventory/production.service.js';
import { Permissions } from '@saas/permissions';
import { collectRouteGuards } from './route-guard-inventory.js';

test('production routes retain tenant/store, module and permission guards', () => {
  const routes = collectRouteGuards().filter(r => r.basePath === 'inventory/production');
  assert.equal(routes.length, 5);
  for (const route of routes) for (const guard of ['AuthGuard','TenantGuard','StoreGuard','PermissionsGuard','EntitlementsGuard']) assert.ok(route.guards.includes(guard));
  assert.deepEqual(Reflect.getMetadata('required_permissions', ProductionController.prototype.confirm) ?? Reflect.getMetadata('permissions', ProductionController.prototype.confirm), [Permissions.INVENTORY_ADJUST]);
});
test('confirm derives scope and actor exclusively from guarded request', () => {
  const id='11111111-1111-4111-8111-111111111111'; let args: unknown[]=[];
  const controller = new ProductionController({ confirm: (...input: unknown[]) => { args=input; return {}; } } as unknown as ProductionService);
  const production={preparationId:id,expectedVersion:1,batches:1,actualYield:1};
  controller.confirm({tenant:{id:'tenant'},store:{id:'store'},user:{id:'actor'}},{idempotencyKey:id,production});
  assert.deepEqual(args,['tenant','store','actor',id,production]);
  assert.throws(()=>controller.confirm({tenant:{id:'tenant'},store:{id:'store'},user:{id:'actor'}},{idempotencyKey:id,production:{...production,tenantId:id}}));
});

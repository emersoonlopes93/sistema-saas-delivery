import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './core/guards/permissions.guard.js';
import { CatalogController } from './modules/catalog/catalog.controller.js';
import { PizzasController } from './modules/catalog/pizzas.controller.js';
import { mapPizzaDomainError } from './modules/catalog/pizzas.service.js';
import { comboCommercialComparison } from './modules/catalog/combo-commercial-comparison.js';

const tenant = '11111111-1111-4111-8111-111111111111';
const source = '22222222-2222-4222-8222-222222222222';
const originalPath = `${tenant}/${source}/33333333-3333-4333-8333-333333333333.png`;
function fixture({ downloadError = false, rpcError = false, replay = false } = {}) {
  const calls: any[] = [];
  const db: any = {
    from(table: string) {
      const filters: Record<string, any> = {};
      return {
        select() { return this; }, eq(key: string, value: any) { filters[key] = value; return this; },
        async maybeSingle() {
          assert.equal(filters.tenant_id, tenant, 'every read stays in the tenant');
          return { data: table === 'catalog_product_copies' ? replay ? { source_id: source, product_id: 'existing-copy', store_id: 'store' } : null : { id: source, product_kind: 'simple', image_path: originalPath }, error: null };
        },
      };
    },
    storage: { from(bucket: string) {
      assert.equal(bucket, 'catalog-images');
      return { async download(path: string) {
        assert.equal(path, originalPath); calls.push(['download']);
        return { data: new Blob([new Uint8Array([137,80,78,71,13,10,26,10])]), error: downloadError ? {} : null };
      } };
    } },
    async rpc(name: string, args: any) { calls.push(['rpc', name, args]); return { data: { id: args.p_product_id }, error: rpcError ? { code: 'XX000' } : null }; },
  };
  const service = new CatalogService({ getAdminClient: () => db } as any);
  service.stageCatalogImage = async (t, id) => {
    const stagedPath = `${t}/${id}/44444444-4444-4444-8444-444444444444.png`;
    calls.push(['stage', stagedPath]); return { stagedPath };
  };
  service.runCleanupForPath = async (t, path) => { calls.push(['cleanup', t, path]); return { cleanupPending: false }; };
  return { service, calls };
}
test('MVP17.1 duplication copies a private image independently and retains compensation', async () => {
  const { service, calls } = fixture();
  const copy = await service.duplicateProduct(tenant, 'store', 'actor', source, 'request');
  const rpc = calls.find(c => c[0] === 'rpc')[2];
  assert.equal(rpc.p_product_id, copy.id);
  assert.ok(rpc.p_image_path.startsWith(`${tenant}/${copy.id}/`));
  assert.notEqual(rpc.p_image_path, originalPath);
  assert.deepEqual(calls.at(-1), ['cleanup', tenant, rpc.p_image_path]);
});
test('MVP17.1 unavailable Storage creates no partial product', async () => {
  const { service, calls } = fixture({ downloadError: true });
  await assert.rejects(service.duplicateProduct(tenant, 'store', 'actor', source, 'request'), ServiceUnavailableException);
  assert.equal(calls.some(c => c[0] === 'rpc'), false);
});
test('MVP17.1 SQL failure still compensates the staged image', async () => {
  const { service, calls } = fixture({ rpcError: true });
  await assert.rejects(service.duplicateProduct(tenant, 'store', 'actor', source, 'request'));
  assert.equal(calls.at(-1)[0], 'cleanup');
  assert.notEqual(calls.at(-1)[2], originalPath);
});
test('MVP17.1 duplicate retry avoids Storage, and changed source conflicts', async () => {
  const { service, calls } = fixture({ replay: true });
  assert.deepEqual(await service.duplicateProduct(tenant, 'store', 'actor', source, 'request'), { id: 'existing-copy' });
  assert.equal(calls.length, 0);
  await assert.rejects(service.duplicateProduct(tenant, 'store', 'actor', 'other-source', 'request'), ConflictException);
  await assert.rejects(service.duplicateProduct(tenant, 'other-store', 'actor', source, 'request'), ConflictException);
});
test('MVP17.1 single store is derived from all active tenant stores', async () => {
  for (const ids of [['store'], ['store','other'], [], ['other']]) {
    const db: any = { from(table: string) { assert.equal(table, 'stores'); return { select() { return this; }, eq() { return this; }, limit: async () => ({ data: ids.map(id => ({ id })), error: null }) }; } };
    assert.deepEqual(await new CatalogService({ getAdminClient: () => db } as any).creationContext(tenant, 'store'), { singleStore: ids.length === 1 && ids[0] === 'store' });
  }
});
test('MVP17.1 duplication and sales-mode routes enforce every required permission', () => {
  const guard = new PermissionsGuard(new Reflector());
  for (const handler of [CatalogController.prototype.duplicateProduct, CatalogController.prototype.salesMode]) {
    const context = (role: string): any => ({ getHandler: () => handler, getClass: () => CatalogController, switchToHttp: () => ({ getRequest: () => ({ tenant: { role } }) }) });
    assert.equal(guard.canActivate(context('owner')), true);
    assert.throws(() => guard.canActivate(context('cashier')), /Permissão insuficiente/);
    assert.throws(() => guard.canActivate(context('kitchen')), /Permissão insuficiente/);
  }
});
test('MVP17.1 commercial comparison uses the same selected paid or waived modifiers as the authoritative quote', () => {
  assert.deepEqual(comboCommercialComparison({ referenceCents: 4000, extrasCents: 500, waivedModifiersCents: 0, unitTotalCents: 3500 }), { referenceCents: 4500, savingsCents: 1000 });
  assert.deepEqual(comboCommercialComparison({ referenceCents: 4000, extrasCents: 0, waivedModifiersCents: 500, unitTotalCents: 3000 }), { referenceCents: 4500, savingsCents: 1500 });
  assert.deepEqual(comboCommercialComparison({ referenceCents: 3000, extrasCents: 500, waivedModifiersCents: 0, unitTotalCents: 4000 }), { referenceCents: 3500, savingsCents: 0 });
});
test('MVP17.1 incomplete or unsafe reference amounts never invent commercial savings', () => {
  assert.equal(comboCommercialComparison({ unitTotalCents: 0 }), null);
  assert.equal(comboCommercialComparison({ referenceCents: NaN, extrasCents: 0, waivedModifiersCents: 0, unitTotalCents: 0 }), null);
  assert.equal(comboCommercialComparison({ referenceCents: Number.MAX_SAFE_INTEGER, extrasCents: 1, waivedModifiersCents: 0, unitTotalCents: 0 }), null);
});
test('MVP17.3 mapPizzaDomainError produces actionable size/field messages and preserves HTTP status codes', () => {
  const sizeErr = mapPizzaDomainError({ message: 'pizza_invalid_flavors:Grande' });
  assert.ok(sizeErr instanceof BadRequestException);
  assert.match(sizeErr.message, /Grande/);
  assert.doesNotMatch(sizeErr.message, /^Configuração de pizza inválida/);

  const groupErr = mapPizzaDomainError({ message: 'pizza_invalid_modifier_groups:Broto' });
  assert.ok(groupErr instanceof BadRequestException);
  assert.match(groupErr.message, /Broto/);

  const revErr = mapPizzaDomainError({ message: 'pizza_revision_changed' });
  assert.ok(revErr instanceof ConflictException);
  assert.match(revErr.message, /preservado/);

  const storeErr = mapPizzaDomainError({ message: 'pizza_store_changed' });
  assert.ok(storeErr instanceof ConflictException);

  const modUnavail = mapPizzaDomainError({ message: 'pizza_modifier_group_unavailable' });
  assert.ok(modUnavail instanceof NotFoundException);
  assert.match(modUnavail.message, /obrigatório/);
});
test('MVP17.3 searchUnified batch-signs tenant-owned images once and never leaks raw image_path', async () => {
  let signedBatchCount = 0;
  const prodOk = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const prodForeign = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const validPath = `${tenant}/${prodOk}/img.png`;
  const foreignPath = `99999999-9999-4999-8999-999999999999/${prodForeign}/img.png`;
  const db: any = {
    async rpc(name: string, args: any) {
      assert.equal(name, 'catalog_unified_search');
      assert.equal(args.p_tenant_id, tenant);
      assert.equal(args.p_product_kind, 'pizza');
      return {
        data: {
          items: [
            { id: prodOk, name: 'Pizza Margherita', product_kind: 'pizza', image_path: validPath },
            { id: prodForeign, name: 'Pizza Sem Foto Valida', product_kind: 'pizza', image_path: foreignPath },
          ],
          total: 2,
          limit: 20,
          offset: 0,
        },
        error: null,
      };
    },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, 'catalog-images');
        return {
          async createSignedUrls(paths: string[]) {
            signedBatchCount += 1;
            assert.deepEqual(paths, [validPath]);
            return { data: [{ path: validPath, signedUrl: 'https://signed.local/img.png', error: null }], error: null };
          },
        };
      },
    },
  };
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const res = await service.searchUnified(tenant, 'store', { limit: 20, offset: 0, search: '', productKind: 'pizza' });
  assert.equal(signedBatchCount, 1);
  assert.equal(res.items[0]?.image_url, 'https://signed.local/img.png');
  assert.equal((res.items[0] as any).image_path, undefined);
  assert.equal(res.items[1]?.image_url, null);
  assert.equal((res.items[1] as any).image_path, undefined);
});
test('MVP17.3 unified catalog and pizza detail routes enforce CATALOG_VIEW permission', () => {
  const guard = new PermissionsGuard(new Reflector());
  for (const [cls, handler] of [
    [CatalogController, CatalogController.prototype.unified],
    [CatalogController, CatalogController.prototype.categoriesOverview],
    [CatalogController, CatalogController.prototype.groupsOverview],
    [CatalogController, CatalogController.prototype.productComplements],
    [PizzasController, PizzasController.prototype.one],
  ] as const) {
    const context = (role: string): any => ({ getHandler: () => handler, getClass: () => cls, switchToHttp: () => ({ getRequest: () => ({ tenant: { role } }) }) });
    assert.equal(guard.canActivate(context('owner')), true);
    assert.equal(guard.canActivate(context('cashier')), true);
    assert.throws(() => guard.canActivate(context('kitchen')), /Permissão insuficiente/);
    assert.throws(() => guard.canActivate(context('driver')), /Permissão insuficiente/);
  }
});

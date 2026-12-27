import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { PublicCatalogService } from './modules/catalog/public-catalog.service.js';
import { checkPublicSlugAvailability } from './modules/stores/public-link.helper.js';
import { OnboardingController, OnboardingPublicLinkRateGuard } from './modules/onboarding/onboarding.controller.js';
import { OnboardingService } from './modules/onboarding/onboarding.service.js';

function createMockDb(options: {
  active?: Record<string, string>;
  history?: Record<string, string>;
  reservations?: Record<string, string | null>;
  resolveRow?: Record<string, unknown> | null;
}) {
  const active = options.active ?? {};
  const history = options.history ?? {};
  return {
    from(table: string) {
      let col = '';
      let val = '';
      const builder = {
        select() { return builder; },
        eq(c: string, v: string) { col = c; val = v; return builder; },
        async maybeSingle() {
          if (table === 'stores' && col === 'public_slug') {
            return { data: active[val] ? { id: active[val] } : null, error: null };
          }
          if (table === 'store_public_slug_history' && col === 'slug') {
            return { data: history[val] ? { store_id: history[val] } : null, error: null };
          }
          if (table === 'store_public_slug_reservations' && col === 'slug' && Object.hasOwn(options.reservations ?? {}, val)) {
            return { data: { owner_store_id: options.reservations![val] }, error: null };
          }
          return { data: null, error: null };
        },
      };
      return builder;
    },
    async rpc() {
      return { data: options.resolveRow ? [options.resolveRow] : [], error: null };
    },
  } as any;
}

describe('short-menu-links API', () => {
  it('checks availability across active and historical slugs without leaking tenant info', async () => {
    const db = createMockDb({
      active: { xequemate: 'store-1' },
      history: { 'xequemate-antigo': 'store-1', 'outra-antiga': 'store-2' },
    });

    const free = await checkPublicSlugAvailability(db, 'nova-pizzaria', 'store-1');
    assert.equal(free.available, true);

    const reserved = await checkPublicSlugAvailability(db, 'admin', 'store-1');
    assert.equal(reserved.available, false);
    assert.equal(reserved.reason, 'reserved');

    const ownActive = await checkPublicSlugAvailability(db, 'xequemate', 'store-1');
    assert.equal(ownActive.available, true);
    assert.equal(ownActive.reason, 'current');

    const takenByOther = await checkPublicSlugAvailability(db, 'xequemate', 'store-2');
    assert.equal(takenByOther.available, false);
    assert.equal(takenByOther.reason, 'taken');
    assert.ok(takenByOther.suggestions.length > 0);

    const ownHistory = await checkPublicSlugAvailability(db, 'xequemate-antigo', 'store-1');
    assert.equal(ownHistory.available, true);

    const otherHistory = await checkPublicSlugAvailability(db, 'outra-antiga', 'store-1');
    assert.equal(otherHistory.available, false);
    assert.equal(otherHistory.reason, 'historical_reserved');
  });

  it('never advertises retired addresses as available, even to the original store', async () => {
    const db = createMockDb({ reservations: { 'loja-excluida': null, 'alias-protegido': 'store-2' } });
    for (const currentStoreId of [null, 'store-1', 'store-2']) {
      const retired = await checkPublicSlugAvailability(db, 'loja-excluida', currentStoreId);
      assert.equal(retired.available, false);
      assert.equal(retired.reason, 'historical_reserved');
    }
    assert.equal((await checkPublicSlugAvailability(db, 'alias-protegido', 'store-1')).available, false);
    assert.equal((await checkPublicSlugAvailability(db, 'alias-protegido', 'store-2')).available, true);
  });

  it('rejects inactive or blocked stores even via historical aliases', async () => {
    const entitlements = {
      async getEntitlements() {
        return { activeModules: ['catalog'] };
      },
    } as any;

    const inactiveStoreSvc = new PublicCatalogService(
      {
        getAdminClient: () =>
          createMockDb({
            resolveRow: {
              tenant_id: 't1',
              tenant_slug: 'xeque-mate',
              tenant_status: 'active',
              store_id: 's1',
              store_slug: 'matriz',
              store_status: 'inactive',
              canonical_public_slug: 'xequemate',
              is_historical_alias: true,
            },
          }),
      } as any,
      entitlements,
      {} as any,
    );

    await assert.rejects(() => inactiveStoreSvc.resolvePublicSlug('xequemate-old'), NotFoundException);

    const activeHistSvc = new PublicCatalogService(
      {
        getAdminClient: () =>
          createMockDb({
            resolveRow: {
              tenant_id: 't1',
              tenant_slug: 'xeque-mate',
              tenant_status: 'active',
              store_id: 's1',
              store_slug: 'matriz',
              store_status: 'active',
              canonical_public_slug: 'xequemate',
              is_historical_alias: true,
            },
          }),
      } as any,
      entitlements,
      {} as any,
    );

    const resolved = await activeHistSvc.resolvePublicSlug('xequemate-old');
    assert.deepEqual(resolved, {
      tenantSlug: 'xeque-mate',
      storeSlug: 'matriz',
      publicSlug: 'xequemate',
      canonicalPath: '/xequemate',
      isHistoricalAlias: true,
    });

    await assert.rejects(() => activeHistSvc.resolvePublicSlug('login'), NotFoundException);
    await assert.rejects(() => activeHistSvc.resolvePublicSlug('ab'), NotFoundException);
  });

  it('throttles abusive onboarding availability lookups and validates query strictly', async () => {
    const guard = new OnboardingPublicLinkRateGuard();
    const ctxFor = (userId: string) =>
      ({ switchToHttp: () => ({ getRequest: () => ({ user: { id: userId } }) }) }) as any;

    for (let i = 0; i < 60; i += 1) {
      assert.equal(guard.canActivate(ctxFor('user-a')), true);
    }
    assert.throws(
      () => guard.canActivate(ctxFor('user-a')),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 429,
    );
    // Isolated bucket per user
    assert.equal(guard.canActivate(ctxFor('user-b')), true);

    const calls: string[] = [];
    const controller = new OnboardingController({
      async checkPublicLinkAvailability(_userId: string, slug: string) {
        calls.push(slug);
        return { slug, available: true, message: 'Endereço disponível!', suggestions: [] };
      },
    } as any);

    const ok = await controller.checkPublicLinkAvailability({ id: 'user-a' }, { slug: 'xequemate' });
    assert.equal(ok.available, true);
    assert.deepEqual(calls, ['xequemate']);

    // Oversized slug rejected
    await assert.rejects(
      () => controller.checkPublicLinkAvailability({ id: 'user-a' }, { slug: 'a'.repeat(121) }),
      BadRequestException,
    );

    // Extra unexpected parameter rejected (strict schema)
    await assert.rejects(
      () => controller.checkPublicLinkAvailability({ id: 'user-a' }, { slug: 'abc', tenantId: 't1' }),
      BadRequestException,
    );
  });

  it('uses the canonical address returned by the transactional onboarding RPC, without a second claim', async () => {
    const calls: string[] = [];
    const service = new OnboardingService({
      getClientForUser: () => ({
        async rpc(name: string, args: { payload: { store: { publicSlug?: string } } }) {
          calls.push(name);
          assert.equal(args.payload.store.publicSlug, 'preferido');
          return { data: { tenant: { id: 't1' }, store: { id: 's1', publicSlug: 'preferido-2' }, role: 'owner' }, error: null };
        },
      }),
      getAdminClient: () => { throw new Error('Unexpected second claim or availability lookup'); },
    } as any);
    const response = await service.executeOnboarding('test-token', { tenant: { name: 'Loja', slug: 'loja' }, store: { name: 'Loja', slug: 'loja', phone: '11999999999', publicSlug: 'preferido' } });
    assert.equal(response.store.publicSlug, 'preferido-2');
    assert.deepEqual(calls, ['complete_onboarding']);
  });

  it('returns the store canonical slug in the merchant membership context', async () => {
    const eligible = {
      async rpc() { return { data: true, error: null }; },
      from() {
        const builder = { select() { return builder; }, eq() { return builder; }, neq() { return builder; }, async maybeSingle() { return { data: null, error: null }; } };
        return builder;
      },
    };
    const client = {
      from() {
        const builder = {
          select(columns: string) { assert.match(columns, /public_slug/); return builder; },
          eq(column: string) {
            if (column === 'status') return Promise.resolve({ data: [{ tenants: { id: 't1', name: 'Loja', slug: 'loja', status: 'active', stores: [{ id: 's1', name: 'Matriz', slug: 'matriz', status: 'active', public_slug: 'loja-curta' }, { id: 's2', name: 'Legada', slug: 'legada', status: 'active' }] }, roles: { code: 'owner' } }], error: null });
            return builder;
          },
        };
        return builder;
      },
    };
    const service = new OnboardingService({ getAdminClient: () => eligible, getClientForUser: () => client } as any);
    const [membership] = await service.getUserTenants('user-1', 'test-token');
    assert.equal(membership.stores[0].storePublicSlug, 'loja-curta');
    assert.equal(membership.stores[1].storePublicSlug, null);
  });

  it('blocks ineligible identities from checking onboarding public link availability', async () => {
    const rpcCalls: string[] = [];
    const mockSupabase = {
      getAdminClient: () => ({
        async rpc(name: string) {
          rpcCalls.push(name);
          return { data: false, error: null };
        },
        from() {
          const b = {
            select() { return b; },
            eq() { return b; },
            neq() { return b; },
            async maybeSingle() { return { data: null, error: null }; },
          };
          return b;
        },
      }),
    } as any;

    const svc = new OnboardingService(mockSupabase);
    await assert.rejects(
      () => svc.checkPublicLinkAvailability('consumer-user-id', 'xequemate'),
      ForbiddenException,
    );
    assert.deepEqual(rpcCalls, ['is_operational_user_eligible']);
  });
});


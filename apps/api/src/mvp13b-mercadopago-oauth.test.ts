import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { MercadoPagoPixProvider } from './modules/payments/mercado-pago.pix.provider.js';
import { PaymentProviderRegistry } from './modules/payments/payment-provider.registry.js';
import { PixPaymentsService } from './modules/payments/pix-payments.service.js';

function createOAuthFakeDb(options?: {
  memberships?: Array<{
    tenant_id: string;
    user_id: string;
    status: string;
    roleCode: string;
    tenantStatus?: string;
  }>;
  storeMemberships?: Array<{ store_id: string; user_id: string; status: string }>;
}) {
  const attempts: Array<Record<string, any>> = [];
  const accounts: Array<Record<string, any>> = [];
  let seq = 1;

  const memberships = options?.memberships ?? [
    { tenant_id: 't1', user_id: 'u1', status: 'active', roleCode: 'owner', tenantStatus: 'active' },
    { tenant_id: 't2', user_id: 'u2', status: 'active', roleCode: 'owner', tenantStatus: 'active' },
  ];
  const storeMemberships = options?.storeMemberships ?? [];

  const matchFilters = (row: Record<string, any>, filters: Array<{ op: string; col: string; val: any }>) =>
    filters.every((f) => {
      if (f.op === 'eq') return row[f.col] === f.val;
      if (f.op === 'is') return row[f.col] === f.val;
      return true;
    });

  const makeTableQuery = (table: string) => {
    const filters: Array<{ op: string; col: string; val: any }> = [];
    let pendingUpdate: Record<string, any> | null = null;
    let pendingInsert: Record<string, any> | null = null;
    let isOrderDesc = false;
    let limitCount: number | null = null;

    const getCollection = () => {
      if (table === 'payment_oauth_attempts') return attempts;
      if (table === 'payment_provider_accounts') return accounts;
      return [];
    };

    const execute = async () => {
      if (table === 'tenant_memberships') {
        const tenantId = filters.find((f) => f.col === 'tenant_id')?.val;
        const userId = filters.find((f) => f.col === 'user_id')?.val;
        const status = filters.find((f) => f.col === 'status')?.val;
        const found = memberships.find(
          (m) => m.tenant_id === tenantId && m.user_id === userId && m.status === status,
        );
        return {
          data: found
            ? {
                tenant_id: found.tenant_id,
                status: found.status,
                roles: { code: found.roleCode },
                tenants: {
                  id: found.tenant_id,
                  name: `Tenant ${found.tenant_id}`,
                  slug: found.tenant_id,
                  status: found.tenantStatus ?? 'active',
                },
              }
            : null,
          error: null,
        };
      }

      if (table === 'stores') {
        const storeId = filters.find((f) => f.col === 'id')?.val;
        const tenantId = filters.find((f) => f.col === 'tenant_id')?.val;
        return {
          data: { id: storeId, tenant_id: tenantId, name: `Store ${storeId}`, slug: storeId, status: 'active' },
          error: null,
        };
      }

      if (table === 'store_memberships') {
        const storeId = filters.find((f) => f.col === 'store_id')?.val;
        const userId = filters.find((f) => f.col === 'user_id')?.val;
        const status = filters.find((f) => f.col === 'status')?.val;
        const found = storeMemberships.find(
          (m) => m.store_id === storeId && m.user_id === userId && m.status === status,
        );
        return { data: found ? { id: 'sm-1' } : null, error: null };
      }

      if (table === 'subscriptions') {
        return {
          data: {
            id: 'sub-1',
            status: 'active',
            trial_ends_at: null,
            grace_ends_at: null,
            plans: { code: 'pro', plan_entitlements: [{ modules: { key: 'catalog' } }] },
            plan_versions: { module_keys: ['catalog', 'orders', 'integrations', 'finance'] },
          },
          error: null,
        };
      }

      const col = getCollection();

      if (pendingInsert) {
        const row = {
          id: `${table === 'payment_oauth_attempts' ? 'att' : 'acc'}-${seq++}`,
          pix_enabled: false,
          split_enabled: false,
          tenant_enabled: false,
          provider_enabled: false,
          emergency_blocked: false,
          verified_capabilities: {},
          revoked_at: null,
          ...pendingInsert,
        };
        col.push(row);
        pendingInsert = null;
        return { data: row, error: null };
      }

      if (pendingUpdate) {
        const matched = col.filter((r) => matchFilters(r, filters));
        for (const r of matched) {
          Object.assign(r, pendingUpdate);
        }
        pendingUpdate = null;
        return { data: matched[0] ?? null, error: null };
      }

      let rows = col.filter((r) => matchFilters(r, filters));
      if (isOrderDesc) rows = [...rows].reverse();
      if (limitCount !== null) rows = rows.slice(0, limitCount);
      return { data: rows, error: null };
    };

    const q: any = {
      select: () => q,
      eq: (col: string, val: any) => {
        filters.push({ op: 'eq', col, val });
        return q;
      },
      neq: () => q,
      is: (col: string, val: any) => {
        filters.push({ op: 'is', col, val });
        return q;
      },
      order: (_col: string, opts?: { ascending?: boolean }) => {
        isOrderDesc = opts?.ascending === false;
        return q;
      },
      limit: (n: number) => {
        limitCount = n;
        return q;
      },
      insert: (row: Record<string, any>) => {
        pendingInsert = row;
        return q;
      },
      update: (vals: Record<string, any>) => {
        pendingUpdate = vals;
        return q;
      },
      maybeSingle: async () => {
        const res = await execute();
        const data = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
        return { data, error: res.error };
      },
      single: async () => {
        const res = await execute();
        const data = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
        return { data, error: res.error };
      },
      then: (resolve: any, reject: any) => execute().then(resolve, reject),
    };
    return q;
  };

  return {
    attempts,
    accounts,
    db: {
      from: (table: string) => makeTableQuery(table),
      rpc: async (fn: string, params: Record<string, any>) => {
        if (fn === 'start_mercado_pago_oauth_attempt') {
          let acc = accounts.find(
            (a) =>
              a.tenant_id === params.p_tenant_id &&
              a.store_id === params.p_store_id &&
              a.provider_code === params.p_provider_code &&
              a.environment === params.p_environment,
          );
          if (acc?.emergency_blocked) {
            return { data: null, error: { message: 'emergency_blocked' } };
          }
          const gen = (acc?.oauth_generation ?? 0) + 1;
          if (acc) {
            Object.assign(acc, {
              auth_status: acc.auth_status === 'authorized' ? 'authorized' : 'pending',
              oauth_state_hash: params.p_state_hash,
              oauth_code_verifier_enc: params.p_code_verifier_enc,
              oauth_state_expires_at: params.p_expires_at,
              oauth_generation: gen,
            });
          } else {
            acc = {
              id: `acc-${seq++}`,
              tenant_id: params.p_tenant_id,
              store_id: params.p_store_id,
              provider_code: params.p_provider_code,
              environment: params.p_environment,
              auth_status: 'pending',
              oauth_state_hash: params.p_state_hash,
              oauth_code_verifier_enc: params.p_code_verifier_enc,
              oauth_state_expires_at: params.p_expires_at,
              oauth_generation: gen,
              pix_enabled: false,
              split_enabled: false,
              tenant_enabled: false,
              provider_enabled: false,
              emergency_blocked: false,
              verified_capabilities: {},
              revoked_at: null,
            };
            accounts.push(acc);
          }
          for (const prev of attempts) {
            if (
              prev.tenant_id === params.p_tenant_id &&
              prev.store_id === params.p_store_id &&
              prev.provider_code === params.p_provider_code &&
              prev.environment === params.p_environment &&
              prev.status === 'pending'
            ) {
              prev.status = 'superseded';
              prev.code_verifier_enc = null;
            }
          }
          const att = {
            id: `att-${seq++}`,
            tenant_id: params.p_tenant_id,
            store_id: params.p_store_id,
            actor_user_id: params.p_actor_user_id,
            provider_code: params.p_provider_code,
            environment: params.p_environment,
            attempt_generation: gen,
            state_hash: params.p_state_hash,
            code_verifier_enc: params.p_code_verifier_enc,
            status: 'pending',
            expires_at: params.p_expires_at,
            created_at: new Date().toISOString(),
          };
          attempts.push(att);
          return { data: { attemptId: att.id, generation: gen }, error: null };
        }
        if (fn === 'fail_mercado_pago_oauth_attempt') {
          const attempt = attempts.find((a) => a.id === params.p_attempt_id);
          if (!attempt) return { data: null, error: { message: 'oauth_attempt_not_found' } };
          if (['succeeded', 'failed', 'expired', 'superseded'].includes(attempt.status)) {
            attempt.code_verifier_enc = null;
            return { data: { updated: false, status: attempt.status }, error: null };
          }
          attempt.status = 'failed';
          attempt.code_verifier_enc = null;
          attempt.error_category = params.p_error_category;
          attempt.error_code = params.p_error_code;
          attempt.error_message = params.p_error_message;
          const newerExists = attempts.some(
            (a) =>
              a.tenant_id === attempt.tenant_id &&
              a.store_id === attempt.store_id &&
              a.provider_code === attempt.provider_code &&
              a.environment === attempt.environment &&
              a.attempt_generation > attempt.attempt_generation,
          );
          const acc = accounts.find(
            (a) =>
              a.tenant_id === attempt.tenant_id &&
              a.store_id === attempt.store_id &&
              a.provider_code === attempt.provider_code &&
              a.environment === attempt.environment,
          );
          if (acc) {
            if (acc.oauth_state_hash === attempt.state_hash) {
              acc.oauth_state_hash = null;
              acc.oauth_code_verifier_enc = null;
              acc.oauth_state_expires_at = null;
            }
            if (!newerExists && acc.oauth_generation <= attempt.attempt_generation && acc.auth_status !== 'revoked') {
              acc.auth_status = acc.auth_status === 'authorized' ? 'authorized' : 'error';
              acc.last_error_code = params.p_error_code;
              acc.last_error_message = params.p_error_message;
            }
          }
          return { data: { updated: true, status: 'failed' }, error: null };
        }
        if (fn === 'expire_mercado_pago_oauth_attempt') {
          const attempt = attempts.find((a) => a.id === params.p_attempt_id);
          if (!attempt) return { data: null, error: { message: 'oauth_attempt_not_found' } };
          if (attempt.status !== 'pending') return { data: { expired: false, status: attempt.status }, error: null };
          attempt.status = 'expired';
          attempt.code_verifier_enc = null;
          const acc = accounts.find(
            (a) =>
              a.tenant_id === attempt.tenant_id &&
              a.store_id === attempt.store_id &&
              a.provider_code === attempt.provider_code &&
              a.environment === attempt.environment &&
              a.oauth_state_hash === attempt.state_hash,
          );
          if (acc) {
            acc.oauth_state_hash = null;
            acc.oauth_code_verifier_enc = null;
            acc.oauth_state_expires_at = null;
          }
          return { data: { expired: true, status: 'expired' }, error: null };
        }
        if (fn !== 'complete_mercado_pago_oauth_attempt') {
          return { data: null, error: { message: `Unexpected RPC ${fn}` } };
        }
        const attempt = attempts.find((a) => a.id === params.p_attempt_id);
        if (!attempt) return { data: null, error: { message: 'oauth_attempt_not_found' } };
        if (attempt.status !== 'processing') {
          return { data: { ok: false, reason: attempt.status }, error: null };
        }
        const acc = accounts.find(
          (a) =>
            a.tenant_id === attempt.tenant_id &&
            a.store_id === attempt.store_id &&
            a.provider_code === attempt.provider_code &&
            a.environment === attempt.environment,
        );
        const newer = attempts.find(
          (a) =>
            a.tenant_id === attempt.tenant_id &&
            a.store_id === attempt.store_id &&
            a.provider_code === attempt.provider_code &&
            a.environment === attempt.environment &&
            a.id !== attempt.id &&
            a.attempt_generation > attempt.attempt_generation,
        );
        if (newer || (acc && acc.oauth_generation > attempt.attempt_generation)) {
          attempt.status = 'superseded';
          attempt.code_verifier_enc = null;
          if (acc && acc.oauth_state_hash === attempt.state_hash) {
            acc.oauth_state_hash = null;
            acc.oauth_code_verifier_enc = null;
            acc.oauth_state_expires_at = null;
          }
          return { data: { ok: false, reason: 'superseded' }, error: null };
        }
        if (acc?.emergency_blocked) {
          attempt.status = 'failed';
          attempt.code_verifier_enc = null;
          return { data: { ok: false, reason: 'blocked' }, error: null };
        }
        if (acc && acc.auth_status === 'revoked') {
          attempt.status = 'failed';
          attempt.code_verifier_enc = null;
          return { data: { ok: false, reason: 'revoked' }, error: null };
        }
        if (acc) {
          Object.assign(acc, {
            auth_status: 'authorized',
            external_account_id: params.p_external_account_id,
            verified_live_mode: params.p_verified_live_mode,
            oauth_access_token_enc: params.p_oauth_access_token_enc,
            oauth_refresh_token_enc: params.p_oauth_refresh_token_enc,
            oauth_state_hash: null,
            oauth_code_verifier_enc: null,
            oauth_state_expires_at: null,
            revoked_at: null,
            last_error_code: null,
            last_error_message: null,
          });
        }
        attempt.status = 'succeeded';
        attempt.code_verifier_enc = null;
        attempt.external_account_id = params.p_external_account_id;
        return { data: { ok: true, attemptId: attempt.id }, error: null };
      },
    },
  };
}

function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    process.env[k] = v;
  }
  return fn().finally(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

const TEST_ENV = {
  PAYMENTS_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  MERCADO_PAGO_CLIENT_ID: 'mp-client-1',
  MERCADO_PAGO_CLIENT_SECRET: 'mp-secret-1',
  MERCADO_PAGO_REDIRECT_URI: 'https://pedehub.vercel.app/integrations/mercadopago/callback',
};

test('MVP-13B H1: callback de produção sem parâmetro environment resolve produção via backend e não ativa Pix/split', async () => {
  await withEnv(TEST_ENV, async () => {
    const tokenRequests: string[] = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes('/oauth/token')) {
        tokenRequests.push(String(init?.body ?? ''));
        return new Response(
          JSON.stringify({
            access_token: 'APP_USR-prod-tok',
            refresh_token: 'TG-prod-ref',
            expires_in: 21600,
            scope: 'read write offline_access',
            user_id: 998877,
            public_key: 'APP_USR-pub',
            live_mode: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (String(url).includes('/users/me')) {
        return new Response(JSON.stringify({ id: 998877, tags: [] }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const fake = createOAuthFakeDb();
    const registry = new PaymentProviderRegistry();
    const mp = new MercadoPagoPixProvider({ fetchImpl: mockFetch });
    (registry as any).getMercadoPagoProvider = () => mp;
    const svc = new PixPaymentsService({ getAdminClient: () => fake.db } as any, registry);

    const started = await svc.startMercadoPagoAuthorization('t1', 's1', {
      actorUserId: 'u1',
      // sem environment explícito -> padrão production
    });
    assert.equal(started.environment, 'production');
    assert.ok(started.diagnosticId);

    // Callback sem parâmetro environment (como o Mercado Pago retorna na vida real)
    const completed = await svc.completeMercadoPagoAuthorizationFromCallback('u1', {
      code: 'TG-AUTH-CODE-1',
      state: started.state,
    });
    assert.equal(completed.ok, true);
    assert.equal(completed.environment, 'production');
    assert.equal(completed.externalAccountId, '998877');
    assert.equal(tokenRequests.length, 1);
    assert.equal(tokenRequests[0].includes('test_token=true'), false);
    assert.equal(fake.accounts[0]?.environment, 'production');
    assert.equal(fake.accounts[0]?.auth_status, 'authorized');
    assert.equal(fake.accounts[0]?.pix_enabled, false);
    assert.equal(fake.accounts[0]?.split_enabled, false);
    assert.equal(fake.accounts[0]?.tenant_enabled, false);
  });
});

test('MVP-13B H1: callback sandbox envia test_token=true e valida test_user', async () => {
  await withEnv(TEST_ENV, async () => {
    const tokenRequests: string[] = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes('/oauth/token')) {
        tokenRequests.push(String(init?.body ?? ''));
        return new Response(
          JSON.stringify({
            access_token: 'TEST-tok-1',
            refresh_token: 'TEST-ref-1',
            expires_in: 21600,
            scope: 'read write',
            user_id: 112233,
            live_mode: false,
          }),
          { status: 200 },
        );
      }
      if (String(url).includes('/users/me')) {
        return new Response(JSON.stringify({ id: 112233, tags: ['test_user'] }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const fake = createOAuthFakeDb();
    const registry = new PaymentProviderRegistry();
    (registry as any).getMercadoPagoProvider = () => new MercadoPagoPixProvider({ fetchImpl: mockFetch });
    const svc = new PixPaymentsService({ getAdminClient: () => fake.db } as any, registry);

    const started = await svc.startMercadoPagoAuthorization('t1', 's1', {
      environment: 'sandbox',
      actorUserId: 'u1',
    });
    const completed = await svc.completeMercadoPagoAuthorizationFromCallback('u1', {
      code: 'TG-SB-CODE',
      state: started.state,
    });
    assert.equal(completed.environment, 'sandbox');
    assert.equal(tokenRequests[0].includes('test_token=true'), true);
    assert.equal(fake.accounts[0]?.verified_live_mode, false);
  });
});

test('MVP-13B H1: callback duplicado e concorrente não repetem troca de token', async () => {
  await withEnv(TEST_ENV, async () => {
    let tokenCalls = 0;
    const mockFetch = (async (url: string) => {
      if (String(url).includes('/oauth/token')) {
        tokenCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return new Response(
          JSON.stringify({
            access_token: 'APP_USR-tok',
            expires_in: 21600,
            scope: 'read write',
            user_id: 5566,
            live_mode: true,
          }),
          { status: 200 },
        );
      }
      if (String(url).includes('/users/me')) {
        return new Response(JSON.stringify({ id: 5566, tags: [] }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const fake = createOAuthFakeDb();
    const registry = new PaymentProviderRegistry();
    (registry as any).getMercadoPagoProvider = () => new MercadoPagoPixProvider({ fetchImpl: mockFetch });
    const svc = new PixPaymentsService({ getAdminClient: () => fake.db } as any, registry);

    const started = await svc.startMercadoPagoAuthorization('t1', 's1', {
      environment: 'production',
      actorUserId: 'u1',
    });

    const [r1, r2] = await Promise.allSettled([
      svc.completeMercadoPagoAuthorizationFromCallback('u1', { code: 'CODE-1', state: started.state }),
      svc.completeMercadoPagoAuthorizationFromCallback('u1', { code: 'CODE-1', state: started.state }),
    ]);

    assert.equal(tokenCalls, 1);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok((rejected[0] as PromiseRejectedResult).reason instanceof ConflictException);

    // Refresh após sucesso retorna idempotentReplay sem nova chamada a /oauth/token
    const replay = await svc.completeMercadoPagoAuthorizationFromCallback('u1', {
      code: 'CODE-1',
      state: started.state,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(tokenCalls, 1);
  });
});

test('MVP-13B H1: falha na troca de token registra diagnóstico sanitizado, não mascara no refresh e permite nova tentativa', async () => {
  await withEnv(TEST_ENV, async () => {
    let failNext = true;
    const mockFetch = (async (url: string) => {
      if (String(url).includes('/oauth/token')) {
        if (failNext) {
          return new Response(
            JSON.stringify({ error: 'invalid_grant', message: 'redirect_uri mismatch for code=SECRET_CODE' }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            access_token: 'APP_USR-recovered',
            expires_in: 21600,
            scope: 'read write',
            user_id: 7788,
            live_mode: true,
          }),
          { status: 200 },
        );
      }
      if (String(url).includes('/users/me')) {
        return new Response(JSON.stringify({ id: 7788, tags: [] }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const fake = createOAuthFakeDb();
    const registry = new PaymentProviderRegistry();
    (registry as any).getMercadoPagoProvider = () => new MercadoPagoPixProvider({ fetchImpl: mockFetch });
    const svc = new PixPaymentsService({ getAdminClient: () => fake.db } as any, registry);

    const attempt1 = await svc.startMercadoPagoAuthorization('t1', 's1', {
      environment: 'production',
      actorUserId: 'u1',
    });

    await assert.rejects(
      () => svc.completeMercadoPagoAuthorizationFromCallback('u1', { code: 'BAD-CODE', state: attempt1.state }),
      (err: any) => {
        assert.ok(err instanceof BadRequestException);
        const resp = err.getResponse() as Record<string, any>;
        assert.equal(resp.errorCategory, 'redirect_uri');
        assert.equal(resp.diagnosticId, attempt1.diagnosticId);
        assert.equal(String(resp.message).includes('SECRET_CODE'), false);
        return true;
      },
    );

    // Segunda execução do mesmo callback NÃO mascara erro como "Nenhuma autorização OAuth pendente"
    await assert.rejects(
      () => svc.completeMercadoPagoAuthorizationFromCallback('u1', { code: 'BAD-CODE', state: attempt1.state }),
      (err: any) => {
        assert.ok(err instanceof BadRequestException);
        const resp = err.getResponse() as Record<string, any>;
        assert.equal(resp.errorCategory, 'redirect_uri');
        assert.equal(resp.diagnosticId, attempt1.diagnosticId);
        return true;
      },
    );

    // Nova tentativa gera novo state e conclui normalmente
    failNext = false;
    const attempt2 = await svc.startMercadoPagoAuthorization('t1', 's1', {
      environment: 'production',
      actorUserId: 'u1',
    });
    assert.notEqual(attempt2.state, attempt1.state);
    const ok = await svc.completeMercadoPagoAuthorizationFromCallback('u1', {
      code: 'GOOD-CODE',
      state: attempt2.state,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.externalAccountId, '7788');
  });
});

test('MVP-13B H1: isolamento entre tenants, lojas, usuários e tentativa expirada', async () => {
  await withEnv(TEST_ENV, async () => {
    const fake = createOAuthFakeDb();
    const registry = new PaymentProviderRegistry();
    const svc = new PixPaymentsService({ getAdminClient: () => fake.db } as any, registry);

    const started = await svc.startMercadoPagoAuthorization('t1', 's1', {
      environment: 'production',
      actorUserId: 'u1',
    });

    // Outro usuário/tenant tentando completar callback
    await assert.rejects(
      () => svc.completeMercadoPagoAuthorizationFromCallback('u2', { code: 'CODE', state: started.state }),
      (err: unknown) => err instanceof ForbiddenException,
    );

    // Escopo direto com tenant errado
    await assert.rejects(
      () => svc.completeMercadoPagoAuthorization('t2', 's2', { code: 'CODE', state: started.state }, 'u1'),
      (err: unknown) => err instanceof ForbiddenException,
    );

    // Expirar tentativa e limpar PKCE
    fake.attempts[0].expires_at = new Date(Date.now() - 60_000).toISOString();
    await assert.rejects(
      () => svc.completeMercadoPagoAuthorizationFromCallback('u1', { code: 'CODE', state: started.state }),
      (err: unknown) => err instanceof BadRequestException,
    );
    assert.equal(fake.attempts[0].status, 'expired');
    assert.equal(fake.attempts[0].code_verifier_enc, null);

    // Usuário não-owner/admin sem store_memberships é bloqueado pelo StoreGuard
    const fakeStoreRestricted = createOAuthFakeDb({
      memberships: [
        { tenant_id: 't1', user_id: 'u-mgr', status: 'active', roleCode: 'manager', tenantStatus: 'active' },
      ],
      storeMemberships: [],
    });
    const svcRestricted = new PixPaymentsService({ getAdminClient: () => fakeStoreRestricted.db } as any, registry);
    const mgrAttempt = await svcRestricted.startMercadoPagoAuthorization('t1', 's1', {
      environment: 'production',
      actorUserId: 'u-mgr',
    });
    await assert.rejects(
      () => svcRestricted.completeMercadoPagoAuthorizationFromCallback('u-mgr', { code: 'CODE', state: mgrAttempt.state }),
      (err: unknown) => err instanceof ForbiddenException,
    );

    // Tenant suspenso é bloqueado pelo TenantGuard
    const fakeSuspended = createOAuthFakeDb({
      memberships: [
        { tenant_id: 't1', user_id: 'u-susp', status: 'active', roleCode: 'owner', tenantStatus: 'suspended' },
      ],
    });
    const svcSuspended = new PixPaymentsService({ getAdminClient: () => fakeSuspended.db } as any, registry);
    const suspAttempt = await svcSuspended.startMercadoPagoAuthorization('t1', 's1', {
      environment: 'production',
      actorUserId: 'u-susp',
    });
    await assert.rejects(
      () => svcSuspended.completeMercadoPagoAuthorizationFromCallback('u-susp', { code: 'CODE', state: suspAttempt.state }),
      (err: unknown) => err instanceof ForbiddenException,
    );

    // Fencing de falha tardia: erro da tentativa antiga não sobrescreve tentativa mais recente nem conta revogada
    let failAttemptId = '';
    const fakeFence = createOAuthFakeDb();
    const svcFence = new PixPaymentsService(
      { getAdminClient: () => fakeFence.db } as any,
      {
        getMercadoPagoProvider: () =>
          new MercadoPagoPixProvider({
            fetchImpl: (async (url: string) => {
              if (String(url).includes('/oauth/token')) {
                // Enquanto tentativa 1 falha no provedor, tentativa 2 já foi iniciada
                await svcFence.startMercadoPagoAuthorization('t1', 's1', {
                  environment: 'production',
                  actorUserId: 'u1',
                });
                return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
              }
              return new Response(JSON.stringify({ id: 1 }), { status: 200 });
            }) as typeof fetch,
          }),
      } as any,
    );
    const oldAtt = await svcFence.startMercadoPagoAuthorization('t1', 's1', {
      environment: 'production',
      actorUserId: 'u1',
    });
    failAttemptId = String(oldAtt.diagnosticId);
    await assert.rejects(
      () => svcFence.completeMercadoPagoAuthorizationFromCallback('u1', { code: 'OLD', state: oldAtt.state }),
      (err: unknown) => err instanceof BadRequestException,
    );
    // Conta continua 'pending' com o state/PKCE da tentativa 2 (não foi apagado nem marcado 'error')
    assert.equal(fakeFence.accounts[0]?.auth_status, 'pending');
    assert.ok(fakeFence.accounts[0]?.oauth_state_hash);
    assert.ok(fakeFence.accounts[0]?.oauth_code_verifier_enc);
    assert.equal(fakeFence.accounts[0]?.last_error_code, undefined);
    // Tentativa antiga foi marcada 'failed' e não pode ser sobrescrita posteriormente
    const oldRow = fakeFence.attempts.find((a) => a.id === failAttemptId);
    assert.equal(oldRow?.status, 'failed');
    assert.equal(oldRow?.code_verifier_enc, null);
  });
});

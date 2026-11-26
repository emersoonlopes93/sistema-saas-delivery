import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { MercadoPagoPixProvider } from './modules/payments/mercado-pago.pix.provider.js';
import { PaymentProviderRegistry } from './modules/payments/payment-provider.registry.js';
import { encryptPaymentSecret } from './modules/payments/payment-secrets.crypto.js';
import {
  resolveOnlinePixPilotEnvironment,
} from './modules/payments/online-pix-pilot.policy.js';
import { PixPaymentsService } from './modules/payments/pix-payments.service.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { PlatformBillingService } from './modules/platform-admin/platform-billing.service.js';

const KIGULA_TENANT = 'bcef8278-6f97-4771-9aca-eca443e956c7';
const KIGULA_STORE = '0fb3ab67-2203-46b8-96d6-4b066506bfcc';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
const OTHER_STORE = '88888888-8888-4888-8888-888888888888';
const PILOT_ENV = {
  ONLINE_PIX_CHECKOUT_ENABLED: 'true',
  ONLINE_PIX_ENVIRONMENT: 'production',
  ONLINE_PIX_CHECKOUT_ALLOWED_TENANT_IDS: KIGULA_TENANT,
  ONLINE_PIX_CHECKOUT_ALLOWED_STORE_IDS: KIGULA_STORE,
};

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

test('H2 exige ambiente explícito, loja e tenant permitidos e chave global ligada', async () => {
  const service = new PixPaymentsService(
    { getAdminClient: () => assert.fail('Criação fora do piloto consultou o banco') } as any,
    new PaymentProviderRegistry(),
  );
  await withEnv(PILOT_ENV, async () => {
    assert.equal(resolveOnlinePixPilotEnvironment(KIGULA_TENANT, KIGULA_STORE), 'production');
    assert.equal(resolveOnlinePixPilotEnvironment(OTHER_TENANT, KIGULA_STORE), null);
    assert.equal(resolveOnlinePixPilotEnvironment(KIGULA_TENANT, OTHER_STORE), null);

    for (const env of [
      { ONLINE_PIX_CHECKOUT_ENABLED: 'false' },
      { ONLINE_PIX_ENVIRONMENT: undefined },
      { ONLINE_PIX_ENVIRONMENT: 'invalid_env' },
      { ONLINE_PIX_CHECKOUT_ALLOWED_TENANT_IDS: '' },
      { ONLINE_PIX_CHECKOUT_ALLOWED_STORE_IDS: ' , ' },
    ]) {
      await withEnv(env, async () => {
        assert.equal(resolveOnlinePixPilotEnvironment(KIGULA_TENANT, KIGULA_STORE), null);
        await assert.rejects(
          () => service.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, { orderId: 'order-1' }),
          ForbiddenException,
        );
      });
    }
    await withEnv({ ONLINE_PIX_ENVIRONMENT: 'sandbox' }, () => {
      assert.equal(resolveOnlinePixPilotEnvironment(KIGULA_TENANT, KIGULA_STORE), 'sandbox');
    });
  });
});

test('H2–H6: conta production autorizada coexiste com sandbox pendente, cria Pix sem split, rejeita outras lojas e bloqueia sandbox em produção', async () => {
  await withEnv(
    {
      PAYMENTS_ENCRYPTION_KEY: `hex:${'ab'.repeat(32)}`,
      ...PILOT_ENV,
    },
    async () => {
      const prodTokenEnc = encryptPaymentSecret('APP_USR-prod-token', {
        tenantId: KIGULA_TENANT,
        storeId: KIGULA_STORE,
        providerCode: 'mercado_pago',
        field: 'oauth_access_token_enc',
      }).ciphertext;

      const tables: Record<string, any[]> = {
        payment_provider_accounts: [
          {
            id: 'acc-sb-pending',
            tenant_id: KIGULA_TENANT,
            store_id: KIGULA_STORE,
            provider_code: 'mercado_pago',
            environment: 'sandbox',
            auth_status: 'pending',
            verified_live_mode: false,
            provider_enabled: false,
            tenant_enabled: false,
            pix_enabled: false,
            split_enabled: false,
            emergency_blocked: false,
          },
          {
            id: 'acc-prod-kigula',
            tenant_id: KIGULA_TENANT,
            store_id: KIGULA_STORE,
            provider_code: 'mercado_pago',
            environment: 'production',
            auth_status: 'authorized',
            verified_live_mode: true,
            external_account_id: 'seller-kigula-prod',
            refresh_state: 'idle',
            provider_enabled: true,
            tenant_enabled: true,
            pix_enabled: true,
            split_enabled: false,
            allow_ledger_receivable: false,
            emergency_blocked: false,
            token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
            oauth_access_token_enc: prodTokenEnc,
            verified_capabilities: { pixCharge: true, nativeSplit: 'unknown' },
          },
        ],
        store_order_settings: [{
          tenant_id: KIGULA_TENANT,
          store_id: KIGULA_STORE,
          pix_enabled: true,
        }],
        orders: [
          {
            id: 'ord-kigula-1',
            public_token: 'public-kigula',
            tenant_id: KIGULA_TENANT,
            store_id: KIGULA_STORE,
            order_number: 101,
            total_cents: 5000,
            payment_method: 'pix',
            payment_status: 'pending',
            operational_status: 'pending',
          },
        ],
        payment_records: [
          {
            id: 'pr-kigula-1',
            tenant_id: KIGULA_TENANT,
            order_id: 'ord-kigula-1',
            method: 'pix',
            status: 'pending',
            amount_cents: 5000,
          },
        ],
        payment_charges: [],
        payment_refund_operations: [],
        platform_commission_rules: [
          {
            id: 'rule-1',
            rule_code: 'global_20c',
            scope: 'global',
            tenant_id: null,
            is_active: true,
            platform_commission_rule_versions: [
              {
                version: 1,
                rule_type: 'fixed',
                fixed_cents: 20,
                bps: 0,
                currency: 'BRL',
                effective_from: '2026-01-01T00:00:00Z',
                effective_to: null,
              },
            ],
          },
        ],
      };

      const db: any = {
        from: (table: string) => {
          const filters: Array<(r: any) => boolean> = [];
          let patch: any = null;
          let insertion: any = null;
          const execute = async () => {
            const col = tables[table] ?? [];
            if (insertion) {
              const row = { id: 'chg-kigula-1', ...insertion };
              col.push(row);
              insertion = null;
              return { data: row, error: null };
            }
            const matched = col.filter((r) => filters.every((f) => f(r)));
            if (patch) {
              for (const r of matched) Object.assign(r, patch);
              patch = null;
              return { data: matched[0] ?? null, error: null };
            }
            return { data: matched, error: null };
          };
          const q: any = {
            select: () => q,
            insert: (r: any) => {
              insertion = r;
              return q;
            },
            update: (r: any) => {
              patch = r;
              return q;
            },
            eq: (k: string, v: any) => {
              filters.push((r) => r[k] === v);
              return q;
            },
            neq: (k: string, v: unknown) => {
              filters.push((r) => r[k] != null && r[k] !== v);
              return q;
            },
            not: (k: string, op: string, v: unknown) => {
              assert.equal(op, 'is');
              assert.equal(v, null);
              filters.push((r) => r[k] != null);
              return q;
            },
            is: (k: string, v: any) => {
              filters.push((r) => (v === null ? r[k] == null : r[k] === v));
              return q;
            },
            in: (k: string, v: any[]) => {
              filters.push((r) => v.includes(r[k]));
              return q;
            },
            lt: (k: string, v: any) => {
              filters.push((r) => r[k] != null && r[k] < v);
              return q;
            },
            order: () => q,
            limit: () => q,
            or: () => q,
            single: async () => {
              const res = await execute();
              const data = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
              return { data, error: data ? null : { message: 'not found' } };
            },
            maybeSingle: async () => {
              const res = await execute();
              const data = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
              return { data, error: null };
            },
            then: (resolve: any, reject: any) => execute().then(resolve, reject),
          };
          return q;
        },
        rpc: async (fn: string, params: Record<string, any>) => {
          if (fn === 'finish_online_pix_creation') {
            const chg = tables.payment_charges.find((c) => c.id === params.p_charge_id);
            if (chg) {
              Object.assign(chg, {
                status: params.p_status,
                provider_charge_id: params.p_payload.providerChargeId,
                qr_code: params.p_payload.qrCode,
                expires_at: params.p_payload.expiresAt,
              });
            }
            return { data: chg, error: null };
          }
          return { data: null, error: null };
        },
      };

      let mpCalls = 0;
      let pauseDuringIdentityCheck = false;
      const mockFetch = (async (url: string) => {
        if (String(url).includes('/users/me')) {
          if (pauseDuringIdentityCheck) tables.payment_provider_accounts[1].pix_enabled = false;
          return new Response(JSON.stringify({ id: 'seller-kigula-prod', tags: [] }), { status: 200 });
        }
        if (String(url).includes('/v1/payments')) {
          mpCalls += 1;
          return new Response(
            JSON.stringify({
              id: 9001001,
              status: 'pending',
              status_detail: 'pending_waiting_transfer',
              transaction_amount: 50,
              currency_id: 'BRL',
              payment_method_id: 'pix',
              external_reference: 'ord-kigula-1',
              collector_id: 'seller-kigula-prod',
              live_mode: true,
              point_of_interaction: {
                transaction_data: {
                  qr_code: '000201010212...',
                  qr_code_base64: 'iVBORw0KGgo=',
                  ticket_url: 'https://mp.test/ticket',
                },
              },
            }),
            { status: 201 },
          );
        }
        throw new Error(`Unexpected URL ${url}`);
      }) as typeof fetch;

      const registry = new PaymentProviderRegistry();
      (registry as any).getMercadoPagoProvider = () => new MercadoPagoPixProvider({ fetchImpl: mockFetch });
      const svc = new PixPaymentsService({ getAdminClient: () => db } as any, registry);

      // 1) Cria cobrança Pix em produção sem split usando conta 'acc-prod-kigula'
      const created = await svc.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, {
        orderId: 'ord-kigula-1',
        payerEmail: 'cliente.piloto@kigula.com.br',
      });
      assert.equal(created.provider_account_id, 'acc-prod-kigula');
      assert.equal(created.split_strategy, 'none');
      assert.equal(created.commission_cents, 0);
      assert.equal(created.merchant_net_cents, 5000);
      assert.equal(mpCalls, 1);

      // 2) Replay idempotente retorna cobrança existente sem nova chamada ao MP
      const replay = await svc.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, {
        orderId: 'ord-kigula-1',
        payerEmail: 'cliente.piloto@kigula.com.br',
      });
      assert.equal(replay.id, created.id);
      assert.equal(mpCalls, 1);

      // 3) Solicitar sandbox em ambiente production falha fechado (sem fallback silencioso)
      await assert.rejects(
        () => svc.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, {
          orderId: 'ord-kigula-1',
          payerEmail: 'cliente.piloto@kigula.com.br',
          environment: 'sandbox',
        }),
        (err: unknown) => err instanceof ForbiddenException,
      );

      // 4) Outra loja/tenant fora do piloto é bloqueada
      await assert.rejects(
        () => svc.createOnlinePixCharge(OTHER_TENANT, OTHER_STORE, {
          orderId: 'ord-other',
          payerEmail: 'cliente@outra.com.br',
        }),
        (err: unknown) => err instanceof ForbiddenException,
      );

      // 5) Desativação emergencial imediata bloqueia novas cobranças
      tables.payment_provider_accounts[1].emergency_blocked = true;
      await assert.rejects(
        () => svc.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, {
          orderId: 'ord-kigula-1',
          payerEmail: 'cliente.piloto@kigula.com.br',
          idempotencyKey: 'new-k',
        }),
        (err: unknown) => err instanceof ForbiddenException,
      );

      // 6) checkoutConfig só expõe onlinePixEnabled=true para Kigula quando elegível e bloqueia outras lojas
      const makeOrdersDb = () => ({
        from: (table: string) => {
          const filters: Array<(r: any) => boolean> = [];
          const q: any = {
            select: () => q,
            eq: (k: string, v: any) => {
              filters.push((r) => r[k] === v);
              return q;
            },
            neq: (k: string, v: unknown) => {
              filters.push((r) => r[k] != null && r[k] !== v);
              return q;
            },
            not: (k: string, op: string, v: unknown) => {
              assert.equal(op, 'is');
              assert.equal(v, null);
              filters.push((r) => r[k] != null);
              return q;
            },
            order: () => q,
            limit: () => q,
            maybeSingle: async () => {
              if (table === 'store_order_settings') {
                return { data: { delivery_enabled: true, pickup_enabled: true, cash_enabled: true, card_enabled: true, pix_enabled: true }, error: null };
              }
              if (table === 'payment_provider_accounts') {
                const match = tables.payment_provider_accounts.find((r) => filters.every((f) => f(r)));
                return { data: match ?? null, error: null };
              }
              return { data: null, error: null };
            },
            then: (resolve: any) =>
              Promise.resolve({
                data: table === 'delivery_zones' ? [] : null,
                error: null,
              }).then(resolve),
          };
          return q;
        },
        rpc: async () => ({ data: { isOpen: true }, error: null }),
      });

      tables.payment_provider_accounts[1].emergency_blocked = false;
      const ordersKigula = new OrdersService(
        { getAdminClient: makeOrdersDb } as any,
        {} as any,
        { resolve: async () => ({ tenant: { id: KIGULA_TENANT }, store: { id: KIGULA_STORE } }) } as any,
      );
      const cfgKigula = await ordersKigula.checkoutConfig('kigula', 'matriz');
      assert.equal(cfgKigula.onlinePixEnabled, true);

      const ordersOther = new OrdersService(
        { getAdminClient: makeOrdersDb } as any,
        {} as any,
        { resolve: async () => ({ tenant: { id: OTHER_TENANT }, store: { id: OTHER_STORE } }) } as any,
      );
      const cfgOther = await ordersOther.checkoutConfig('outra', 'loja');
      assert.equal(cfgOther.onlinePixEnabled, false);

      await withEnv({ ONLINE_PIX_ENVIRONMENT: 'invalid' }, async () => {
        const config = await ordersKigula.checkoutConfig('kigula', 'matriz');
        assert.equal(config.onlinePixEnabled, false);
        assert.equal(config.payments.pix, true);
      });

      const productionAccount = tables.payment_provider_accounts[1];
      productionAccount.store_id = null;
      await assert.rejects(
        () => svc.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, { orderId: 'ord-kigula-1' }),
        ForbiddenException,
      );
      productionAccount.store_id = KIGULA_STORE;

      const persistedCharge = tables.payment_charges[0];
      await withEnv({ ONLINE_PIX_CHECKOUT_ENABLED: 'false' }, async () => {
        const existing = await svc.getPublicOnlinePixCharge('public-kigula');
        assert.equal(existing.charge?.chargeId, persistedCharge.id);
        await assert.rejects(() => svc.createPublicOnlinePixCharge('public-kigula'), ForbiddenException);
      });
      persistedCharge.status = 'confirmed';
      persistedCharge.refunded_cents = 0;
      productionAccount.external_account_id = 'another-seller';
      await assert.rejects(
        () => svc.refundOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, persistedCharge.id, 'actor', { amountCents: 1000 }),
        ConflictException,
      );
      assert.equal(tables.payment_refund_operations.length, 0);

      persistedCharge.status = 'unknown';
      const retry = () => svc.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, {
        orderId: 'ord-kigula-1',
        idempotencyKey: persistedCharge.idempotency_key,
      });
      await assert.rejects(retry, ConflictException);
      productionAccount.external_account_id = 'seller-kigula-prod';
      persistedCharge.creation_lease_until = null;
      pauseDuringIdentityCheck = true;
      await assert.rejects(retry, ForbiddenException);
      assert.equal(mpCalls, 1);
    },
  );
});

test('Super Admin limita o piloto à conta Mercado Pago autorizada e rejeita atualização concorrente', async () => {
  const initialAccount = {
    id: 'pilot-account',
    tenant_id: KIGULA_TENANT,
    store_id: KIGULA_STORE,
    provider_code: 'mercado_pago',
    environment: 'production',
    auth_status: 'authorized',
    verified_live_mode: true,
    emergency_blocked: false,
    provider_enabled: false,
    tenant_enabled: false,
    pix_enabled: false,
    refresh_state: 'idle',
    external_account_id: 'seller',
    oauth_access_token_enc: 'fixture',
    updated_at: '2026-11-26T18:00:00.000Z',
  };
  let account = { ...initialAccount };
  let auditRecorded = true;
  let revokeBeforeUpdate = false;
  let writeCount = 0;
  const actions: string[] = [];
  const db = {
    from(table: string) {
      assert.equal(table, 'payment_provider_accounts');
      let patch: Partial<typeof account> | undefined;
      const matches: Array<() => boolean> = [];
      const query = {
        select: () => query,
        eq: (key: keyof typeof account, value: unknown) => {
          matches.push(() => account[key] === value);
          return query;
        },
        neq: (key: keyof typeof account, value: unknown) => {
          matches.push(() => account[key] !== value);
          return query;
        },
        not: (key: keyof typeof account, op: string, value: unknown) => {
          assert.equal(op, 'is');
          assert.equal(value, null);
          matches.push(() => account[key] != null);
          return query;
        },
        update: (values: Partial<typeof account>) => {
          patch = values;
          return query;
        },
        async maybeSingle() {
          if (!matches.every((match) => match())) return { data: null, error: null };
          if (patch) {
            Object.assign(account, patch);
            writeCount++;
          }
          return { data: { ...account }, error: null };
        },
      };
      return query;
    },
  };
  const service = new PlatformBillingService(
    { getAdminClient: () => db } as any,
    { record: async (entry: { action: string; storeId: string; correlationId?: string }) => {
      assert.equal(entry.storeId, KIGULA_STORE);
      actions.push(entry.action);
      if (revokeBeforeUpdate) {
        account.auth_status = 'revoked';
        account.updated_at = '2026-11-26T18:00:01.000Z';
      }
      return { recorded: auditRecorded, correlationId: entry.correlationId ?? 'audit-id' };
    } } as any,
  );
  const actor = { platformUserId: 'operator', userId: 'operator', role: 'platform_owner' } as const;
  const enable = { providerEnabled: true, tenantEnabled: true, reason: 'Piloto autorizado' };
  const setActivation = (input: unknown) => service.setMercadoPagoPilotActivation(actor as any, account.id, input);

  await withEnv(PILOT_ENV, async () => {
    for (const input of [
      { ...enable, providerEnabled: 'false' },
      { providerEnabled: false, reason: enable.reason },
      { ...enable, reason: 123 },
    ]) {
      await assert.rejects(() => setActivation(input), BadRequestException);
    }
    for (const override of [
      { store_id: OTHER_STORE },
      { tenant_id: OTHER_TENANT },
      { store_id: null },
      { environment: 'sandbox' },
      { provider_code: 'other_gateway' },
    ]) {
      account = { ...initialAccount, ...override } as typeof account;
      await assert.rejects(() => setActivation(enable), NotFoundException);
    }
    assert.equal(writeCount, 0);
    assert.deepEqual(actions, []);

    account = { ...initialAccount };
    auditRecorded = false;
    await assert.rejects(() => setActivation(enable), ServiceUnavailableException);
    auditRecorded = true;
    revokeBeforeUpdate = true;
    await assert.rejects(() => setActivation(enable), ConflictException);
    assert.equal(account.provider_enabled, false);
    assert.equal(writeCount, 0);

    revokeBeforeUpdate = false;
    account = { ...initialAccount };
    const activated = await setActivation(enable);
    assert.equal(activated.provider_enabled, true);
    assert.equal(activated.tenant_enabled, true);
    assert.equal(activated.pix_enabled, false);
    assert.deepEqual(actions.slice(-2), [
      'MERCADO_PAGO_PILOT_ACTIVATION_REQUESTED',
      'MERCADO_PAGO_PILOT_ACTIVATION_UPDATED',
    ]);

    account.pix_enabled = true;
    auditRecorded = false;
    await withEnv({ ONLINE_PIX_CHECKOUT_ENABLED: 'false' }, async () => {
      await assert.rejects(() => setActivation(enable), ForbiddenException);
      const paused = await setActivation({ ...enable, providerEnabled: false, tenantEnabled: false });
      assert.equal(paused.provider_enabled, false);
      assert.equal(paused.tenant_enabled, false);
      assert.equal(paused.pix_enabled, false);
      assert.equal(paused.auditRecorded, false);
    });
  });
});

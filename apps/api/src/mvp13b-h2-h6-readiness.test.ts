import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import { MercadoPagoPixProvider } from './modules/payments/mercado-pago.pix.provider.js';
import { PaymentProviderRegistry } from './modules/payments/payment-provider.registry.js';
import { encryptPaymentSecret } from './modules/payments/payment-secrets.crypto.js';
import {
  isStoreEligibleForOnlinePixPilot,
  PixPaymentsService,
  resolveConfiguredOnlinePixEnvironment,
} from './modules/payments/pix-payments.service.js';
import { OrdersService } from './modules/orders/orders.service.js';

const KIGULA_TENANT = 'bcef8278-6f97-4771-9aca-eca443e956c7';
const KIGULA_STORE = '0fb3ab67-2203-46b8-96d6-4b066506bfcc';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
const OTHER_STORE = '88888888-8888-4888-8888-888888888888';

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

test('H2–H6: resolução canônica de ambiente e política de piloto Kigula Delivery', async () => {
  await withEnv(
    {
      ONLINE_PIX_ENVIRONMENT: undefined,
      ONLINE_PIX_CHECKOUT_ALLOWED_TENANT_IDS: KIGULA_TENANT,
      ONLINE_PIX_CHECKOUT_ALLOWED_STORE_IDS: KIGULA_STORE,
    },
    () => {
      assert.equal(resolveConfiguredOnlinePixEnvironment(), 'production');
      assert.equal(isStoreEligibleForOnlinePixPilot(KIGULA_TENANT, KIGULA_STORE), true);
      assert.equal(isStoreEligibleForOnlinePixPilot(OTHER_TENANT, KIGULA_STORE), false);
      assert.equal(isStoreEligibleForOnlinePixPilot(KIGULA_TENANT, OTHER_STORE), false);
    },
  );

  await withEnv({ ONLINE_PIX_ENVIRONMENT: 'invalid_env' }, () => {
    assert.throws(() => resolveConfiguredOnlinePixEnvironment(), (err) => err instanceof ForbiddenException);
  });
});

test('H2–H6: conta production autorizada coexiste com sandbox pendente, cria Pix sem split, rejeita outras lojas e bloqueia sandbox em produção', async () => {
  await withEnv(
    {
      PAYMENTS_ENCRYPTION_KEY: `hex:${'ab'.repeat(32)}`,
      ONLINE_PIX_CHECKOUT_ENABLED: 'true',
      ONLINE_PIX_ENVIRONMENT: 'production',
      ONLINE_PIX_CHECKOUT_ALLOWED_TENANT_IDS: KIGULA_TENANT,
      ONLINE_PIX_CHECKOUT_ALLOWED_STORE_IDS: KIGULA_STORE,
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
        orders: [
          {
            id: 'ord-kigula-1',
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
      const mockFetch = (async (url: string) => {
        if (String(url).includes('/users/me')) {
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
      const makeOrdersDb = (tId: string, sId: string) => ({
        from: (table: string) => {
          const filters: Array<(r: any) => boolean> = [];
          const q: any = {
            select: () => q,
            eq: (k: string, v: any) => {
              filters.push((r) => r[k] === v);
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
        { getAdminClient: () => makeOrdersDb(KIGULA_TENANT, KIGULA_STORE) } as any,
        {} as any,
        { resolve: async () => ({ tenant: { id: KIGULA_TENANT }, store: { id: KIGULA_STORE } }) } as any,
      );
      const cfgKigula = await ordersKigula.checkoutConfig('kigula', 'matriz');
      assert.equal(cfgKigula.onlinePixEnabled, true);

      const ordersOther = new OrdersService(
        { getAdminClient: () => makeOrdersDb(OTHER_TENANT, OTHER_STORE) } as any,
        {} as any,
        { resolve: async () => ({ tenant: { id: OTHER_TENANT }, store: { id: OTHER_STORE } }) } as any,
      );
      const cfgOther = await ordersOther.checkoutConfig('outra', 'loja');
      assert.equal(cfgOther.onlinePixEnabled, false);
    },
  );
});

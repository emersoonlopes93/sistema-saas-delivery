import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MercadoPagoPixProvider } from './modules/payments/mercado-pago.pix.provider.js';
import { PaymentProviderRegistry } from './modules/payments/payment-provider.registry.js';
import { encryptPaymentSecret } from './modules/payments/payment-secrets.crypto.js';
import { resolveOnlinePixCheckoutEnvironment } from './modules/payments/online-pix-checkout.policy.js';
import { PixPaymentsService } from './modules/payments/pix-payments.service.js';
import { OrdersService } from './modules/orders/orders.service.js';

const KIGULA_TENANT = 'bcef8278-6f97-4771-9aca-eca443e956c7';
const KIGULA_STORE = '0fb3ab67-2203-46b8-96d6-4b066506bfcc';
const OTHER_TENANT = '99999999-9999-4999-8999-999999999999';
const OTHER_STORE = '88888888-8888-4888-8888-888888888888';
const CHECKOUT_ENV = {
  ONLINE_PIX_CHECKOUT_ENABLED: 'true',
  ONLINE_PIX_ENVIRONMENT: 'production',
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

test('H2 exige ambiente explícito e chave global ligada', async () => {
  const service = new PixPaymentsService(
    { getAdminClient: () => assert.fail('Criação com PIX indisponível consultou o banco') } as any,
    new PaymentProviderRegistry(),
  );
  await withEnv(CHECKOUT_ENV, async () => {
    assert.equal(resolveOnlinePixCheckoutEnvironment(), 'production');

    for (const env of [
      { ONLINE_PIX_CHECKOUT_ENABLED: 'false' },
      { ONLINE_PIX_ENVIRONMENT: undefined },
      { ONLINE_PIX_ENVIRONMENT: 'invalid_env' },
    ]) {
      await withEnv(env, async () => {
        assert.equal(resolveOnlinePixCheckoutEnvironment(), null);
        await assert.rejects(
          () => service.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, { orderId: 'order-1' }),
          ForbiddenException,
        );
      });
    }
    await withEnv({ ONLINE_PIX_ENVIRONMENT: 'sandbox' }, () => {
      assert.equal(resolveOnlinePixCheckoutEnvironment(), 'sandbox');
    });
  });
});

test('H2: lojas autorizadas habilitam Pix no próprio painel e preservam marketplace e isolamento', async () => {
  await withEnv(
    {
      PAYMENTS_ENCRYPTION_KEY: `hex:${'ab'.repeat(32)}`,
      ...CHECKOUT_ENV,
    },
    async () => {
      const productionAccount = {
        id: 'acc-prod-kigula',
        tenant_id: KIGULA_TENANT,
        store_id: KIGULA_STORE,
        provider_code: 'mercado_pago',
        environment: 'production',
        auth_status: 'authorized',
        verified_live_mode: true,
        external_account_id: 'seller-kigula-prod',
        refresh_state: 'idle',
        provider_enabled: false,
        tenant_enabled: false,
        pix_enabled: false,
        split_enabled: false,
        allow_ledger_receivable: false,
        emergency_blocked: false,
        token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
        updated_at: new Date().toISOString(),
        oauth_access_token_enc: encryptPaymentSecret('APP_USR-prod-token', {
          tenantId: KIGULA_TENANT,
          storeId: KIGULA_STORE,
          providerCode: 'mercado_pago',
          field: 'oauth_access_token_enc',
        }).ciphertext,
        verified_capabilities: { pixCharge: true, nativeSplit: 'unknown' },
      };
      const otherAccount = {
        ...productionAccount,
        id: 'acc-prod-other',
        tenant_id: OTHER_TENANT,
        store_id: OTHER_STORE,
        external_account_id: 'seller-other',
        oauth_access_token_enc: encryptPaymentSecret('APP_USR-other-token', {
          tenantId: OTHER_TENANT,
          storeId: OTHER_STORE,
          providerCode: 'mercado_pago',
          field: 'oauth_access_token_enc',
        }).ciphertext,
      };
      const storeOrderSettings = {
        delivery_enabled: true,
        pickup_enabled: true,
        cash_enabled: true,
        card_enabled: true,
        pix_enabled: true,
      };
      const kigulaOrder = {
        id: 'ord-kigula-1',
        public_token: 'public-kigula',
        tenant_id: KIGULA_TENANT,
        store_id: KIGULA_STORE,
        order_number: 101,
        total_cents: 5000,
        payment_method: 'pix',
        payment_status: 'pending',
        operational_status: 'pending',
        source: 'storefront',
        external_provider: null,
        order_items: [{
          id: 'item-1',
          product_id: 'product-1',
          product_name: 'Açaí com complemento',
          quantity: 2,
          unit_price_cents: 2200,
          extras_cents: 300,
        }],
      };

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
          productionAccount,
          otherAccount,
        ],
        store_order_settings: [
          { ...storeOrderSettings, tenant_id: KIGULA_TENANT, store_id: KIGULA_STORE },
          { ...storeOrderSettings, tenant_id: OTHER_TENANT, store_id: OTHER_STORE },
        ],
        orders: [
          kigulaOrder,
          { ...kigulaOrder, id: 'ord-other', public_token: 'public-other', tenant_id: OTHER_TENANT, store_id: OTHER_STORE },
          { ...kigulaOrder, id: 'ord-99food', public_token: 'public-99food', source: '99food', external_provider: '99food' },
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

      let blockBeforeEnable = false;
      const db: any = {
        from: (table: string) => {
          const filters: Array<(r: any) => boolean> = [];
          let patch: any = null;
          let insertion: any = null;
          const execute = async () => {
            const col = tables[table] ?? [];
            if (insertion) {
              const row = { id: `${table}-${col.length + 1}`, ...insertion };
              col.push(row);
              insertion = null;
              return { data: row, error: null };
            }
            if (patch?.pix_enabled === true && table === 'payment_provider_accounts' && blockBeforeEnable) {
              otherAccount.emergency_blocked = true;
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
          if (fn === 'evaluate_store_operating_state') {
            return { data: { isOpen: true }, error: null };
          }
          if (fn === 'finish_online_pix_creation') {
            const chg = tables.payment_charges.find((c) => c.id === params.p_charge_id);
            if (chg) {
              Object.assign(chg, {
                status: params.p_status,
                provider_charge_id: params.p_payload.providerChargeId,
                qr_code: params.p_payload.qrCode,
                qr_code_base64: params.p_payload.qrCodeBase64,
                ticket_url: params.p_payload.ticketUrl,
                expires_at: params.p_payload.expiresAt,
                last_provider_status: params.p_payload.rawStatus,
              });
            }
            return { data: chg, error: null };
          }
          return { data: null, error: null };
        },
      };

      let mpCalls = 0;
      const providerRequests: Array<{ body: string; idempotencyKey: string; deviceSessionId: string | null }> = [];
      let pauseDuringIdentityCheck = false;
      const mockFetch = (async (url: string, init?: RequestInit) => {
        if (String(url).includes('/users/me')) {
          if (pauseDuringIdentityCheck) productionAccount.pix_enabled = false;
          return new Response(JSON.stringify({ id: 'seller-kigula-prod', tags: [] }), { status: 200 });
        }
        if (String(url).includes('/v1/payments')) {
          const body = String(init?.body);
          const payload = JSON.parse(body);
          const isRejected = payload.external_reference === 'ord-kigula-rejected';
          const idempotencyKey = new Headers(init?.headers).get('x-idempotency-key') ?? '';
          assert.equal(payload.payer.email, 'buyer@example.com');
          assert.ok(Date.parse(payload.date_of_expiration) > Date.now() + 30 * 60_000);
          assert.match(idempotencyKey, /^[\da-f-]{36}$/i);
          assert.equal(payload.application_fee, undefined);
          const deviceSessionId = new Headers(init?.headers).get('x-meli-session-id');
          assert.equal(deviceSessionId, isRejected ? null : 'browser-device-original');
          providerRequests.push({ body, idempotencyKey, deviceSessionId });
          mpCalls += 1;
          return new Response(
            JSON.stringify({
              id: isRejected ? 9001002 : 9001001,
              status: isRejected ? 'rejected' : 'pending',
              status_detail: isRejected ? 'rejected_high_risk' : 'pending_waiting_transfer',
              transaction_amount: 50,
              currency_id: 'BRL',
              payment_method_id: 'pix',
              external_reference: isRejected ? 'ord-kigula-rejected' : 'ord-kigula-1',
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
      const orders = new OrdersService(
        { getAdminClient: () => db } as any,
        {} as any,
        { resolve: async (tenant: string) => ({
          tenant: { id: tenant === 'kigula' ? KIGULA_TENANT : OTHER_TENANT },
          store: { id: tenant === 'kigula' ? KIGULA_STORE : OTHER_STORE },
        }) } as any,
      );

      assert.equal((await orders.checkoutConfig('kigula', 'matriz')).onlinePixEnabled, false);
      assert.equal((await orders.checkoutConfig('outra', 'loja')).onlinePixEnabled, false);
      const initial = await svc.getProviderAccountStatus(KIGULA_TENANT, KIGULA_STORE);
      assert.equal(initial.canEnablePix, true);
      assert.equal(initial.activation.providerEnabled, false);
      const activated = await svc.configureSelfServicePix(KIGULA_TENANT, KIGULA_STORE, 'mercado_pago', { pixEnabled: true });
      assert.equal(activated.activation.pixEnabled, true);
      assert.equal((await orders.checkoutConfig('kigula', 'matriz')).onlinePixEnabled, true);
      assert.equal((await orders.checkoutConfig('outra', 'loja')).onlinePixEnabled, false);

      const activateOther = () => svc.configureSelfServicePix(OTHER_TENANT, OTHER_STORE, 'mercado_pago', { pixEnabled: true });
      blockBeforeEnable = true;
      await assert.rejects(activateOther, ConflictException);
      assert.equal(otherAccount.pix_enabled, false);
      blockBeforeEnable = false;
      otherAccount.emergency_blocked = false;
      assert.equal((await activateOther()).activation.pixEnabled, true);
      assert.equal((await orders.checkoutConfig('outra', 'loja')).onlinePixEnabled, true);

      await assert.rejects(
        () => svc.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, { orderId: 'ord-other' }),
        NotFoundException,
      );
      await assert.rejects(
        () => svc.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, { orderId: 'ord-99food' }),
        BadRequestException,
      );
      await assert.rejects(() => svc.createPublicOnlinePixCharge('public-99food'), BadRequestException);
      for (const payerEmail of [undefined, 'invalid', 'pedido.101@clientes.pedehub.local']) {
        await assert.rejects(
          () => svc.createPublicOnlinePixCharge('public-kigula', { payerEmail }),
          /Informe um e-mail válido/,
        );
      }
      assert.equal(tables.payment_charges.length, 0);
      assert.equal(mpCalls, 0);

      await assert.rejects(
        () => svc.createPublicOnlinePixCharge('public-kigula', { payerEmail: 'buyer@example.com', deviceSessionId: 'bad\r\nheader' }),
        BadRequestException,
      );
      assert.equal(tables.payment_charges.length, 0);
      const checkoutPix = await svc.createPublicOnlinePixCharge('public-kigula', {
        payerEmail: ' buyer@example.com ', deviceSessionId: 'browser-device-original',
      });
      assert.equal(checkoutPix.charge?.qrCodePayload, '000201010212...');
      const created = tables.payment_charges[0];
      assert.equal(checkoutPix.charge?.chargeId, created.id);
      assert.equal(created.provider_account_id, 'acc-prod-kigula');
      assert.equal(created.split_strategy, 'none');
      assert.equal(created.commission_cents, 0);
      assert.equal(created.merchant_net_cents, 5000);
      assert.equal(created.provider_request.deviceSessionId, 'browser-device-original');
      assert.equal(mpCalls, 1);
      assert.deepEqual(JSON.parse(providerRequests[0].body).additional_info.items, [
        { id: 'product-1', title: 'Açaí com complemento', quantity: 2, unit_price: 25 },
      ]);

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

      productionAccount.emergency_blocked = true;
      await assert.rejects(
        () => svc.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, { orderId: 'ord-kigula-1' }),
        ForbiddenException,
      );
      productionAccount.emergency_blocked = false;

      await withEnv({ ONLINE_PIX_ENVIRONMENT: 'invalid' }, async () => {
        const config = await orders.checkoutConfig('kigula', 'matriz');
        assert.equal(config.onlinePixEnabled, false);
        assert.equal(config.payments.pix, true);
      });

      tables.payment_provider_accounts[1] = { ...productionAccount, store_id: null };
      await assert.rejects(
        () => svc.createOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, { orderId: 'ord-kigula-1' }),
        ForbiddenException,
      );
      tables.payment_provider_accounts[1] = productionAccount;

      const persistedCharge = tables.payment_charges[0];
      await withEnv({ ONLINE_PIX_CHECKOUT_ENABLED: 'false' }, async () => {
        const paused = await svc.configureSelfServicePix(KIGULA_TENANT, KIGULA_STORE, 'mercado_pago', { pixEnabled: false });
        assert.equal(paused.activation.pixEnabled, false);
        assert.equal(paused.canEnablePix, false);
        const existing = await svc.getPublicOnlinePixCharge('public-kigula');
        assert.equal(existing.charge?.chargeId, persistedCharge.id);
        await assert.rejects(() => svc.createPublicOnlinePixCharge('public-kigula'), ForbiddenException);
      });
      assert.equal((await orders.checkoutConfig('kigula', 'matriz')).onlinePixEnabled, false);
      assert.equal((await orders.checkoutConfig('outra', 'loja')).onlinePixEnabled, true);
      await svc.configureSelfServicePix(KIGULA_TENANT, KIGULA_STORE, 'mercado_pago', { pixEnabled: true });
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
        deviceSessionId: 'browser-device-changed',
      });
      await assert.rejects(retry, ConflictException);
      productionAccount.external_account_id = 'seller-kigula-prod';
      persistedCharge.creation_lease_until = null;
      pauseDuringIdentityCheck = true;
      await assert.rejects(retry, ForbiddenException);
      assert.equal(mpCalls, 1);

      pauseDuringIdentityCheck = false;
      await svc.configureSelfServicePix(KIGULA_TENANT, KIGULA_STORE, 'mercado_pago', { pixEnabled: true });
      persistedCharge.creation_lease_until = null;
      kigulaOrder.order_items[0].product_name = 'Nome alterado após a primeira tentativa';
      await retry();
      assert.deepEqual(providerRequests[1], providerRequests[0]);

      // A successful provider HTTP response can still contain a rejected payment and QR fields.
      const rejectedOrder = { ...kigulaOrder, id: 'ord-kigula-rejected', public_token: 'public-kigula-rejected' };
      tables.orders.push(rejectedOrder);
      const createRejectedPix = () => svc.createPublicOnlinePixCharge(rejectedOrder.public_token, { payerEmail: 'buyer@example.com' });
      await assert.rejects(createRejectedPix, BadRequestException);
      const rejectedCharge = tables.payment_charges.find((charge) => charge.order_id === rejectedOrder.id)!;
      assert.equal(rejectedCharge.provider_charge_id, '9001002');
      assert.equal(rejectedCharge.status, 'failed');
      assert.equal(rejectedCharge.last_provider_status, 'rejected');
      assert.equal(rejectedCharge.last_provider_status_detail, 'rejected_high_risk');
      assert.equal(rejectedCharge.qr_code, null);
      assert.equal(rejectedOrder.payment_status, 'pending');
      assert.equal(tables.payment_records.find((payment) => payment.order_id === rejectedOrder.id)?.status, 'pending');

      const publicRejection = await svc.getPublicOnlinePixCharge(rejectedOrder.public_token);
      assert.equal(publicRejection.charge?.status, 'failed');
      assert.equal(publicRejection.charge?.qrCodePayload, null);
      assert.equal(publicRejection.charge?.qrCodeBase64, null);
      assert.equal(publicRejection.charge?.ticketUrl, null);
      assert.ok(!JSON.stringify(publicRejection).includes('rejected_high_risk'));
      await assert.rejects(createRejectedPix, ConflictException);

      // Hide a QR previously saved alongside a rejected response.
      Object.assign(rejectedCharge, {
        status: 'pending',
        qr_code: 'legacy-qr',
        qr_code_base64: 'legacy-base64',
        ticket_url: 'https://mp.test/legacy-ticket',
        expires_at: new Date(Date.now() + 300_000).toISOString(),
      });
      assert.deepEqual(
        (await svc.getPublicOnlinePixCharge(rejectedOrder.public_token)).charge,
        { ...publicRejection.charge, expiresAt: rejectedCharge.expires_at },
      );
      await assert.rejects(createRejectedPix, ConflictException);
      await assert.rejects(
        () => svc.refundOnlinePixCharge(KIGULA_TENANT, KIGULA_STORE, rejectedCharge.id, 'actor', {}),
        /cobrança Pix recusada não pode ser estornada/,
      );
      assert.equal(mpCalls, 3);
    },
  );
});

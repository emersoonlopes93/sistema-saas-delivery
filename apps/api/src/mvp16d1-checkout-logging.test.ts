import test from 'node:test';
import assert from 'node:assert/strict';
import { Logger } from '@nestjs/common';
import { requestContextMiddleware, getRequestContext } from './core/observability/request-context.js';
import { PublicOrdersController } from './modules/orders/orders.controller.js';
import { OrdersService } from './modules/orders/orders.service.js';

test('MVP-16D.1 RequestContext + PublicOrdersController: ignores malicious x-request-id/x-correlation-id headers in logs', async () => {
  const warnMessages: string[] = [];
  const origWarn = Logger.prototype.warn;
  Logger.prototype.warn = function (msg: unknown) {
    warnMessages.push(String(msg));
  };

  try {
    const req: any = {
      headers: {
        'x-request-id': 'evil\nFAKE_ADMIN_LOGIN',
        'x-correlation-id': 'bad\r\n<script>alert(1)</script>',
      },
    };
    const headersSet: Record<string, string> = {};
    const res: any = {
      setHeader: (k: string, v: string) => {
        headersSet[k] = v;
      },
    };

    const controller = new PublicOrdersController({
      createPublicOrder: async () => ({}),
    } as any);

    await new Promise<void>((resolve) => {
      requestContextMiddleware(req, res, () => {
        const ctx = getRequestContext();
        assert.ok(ctx?.requestId);
        assert.equal(ctx.correlationId, ctx.requestId, 'malicious correlation header must be discarded');
        assert.throws(() => controller.create('t', 's', { invalid: true }));
        resolve();
      });
    });

    assert.equal(warnMessages.length, 1);
    assert.ok(!warnMessages[0].includes('FAKE_ADMIN_LOGIN'));
    assert.ok(!warnMessages[0].includes('<script>'));
    assert.ok(!warnMessages[0].includes('\n'));
    assert.ok(warnMessages[0].includes(`requestId=${headersSet['X-Request-Id']}`));
  } finally {
    Logger.prototype.warn = origWarn;
  }
});

test('MVP-16D.1 OrdersService.createPublicOrder: never logs raw PostgreSQL error.message containing PII', async () => {
  const errorMessages: string[] = [];
  const origError = Logger.prototype.error;
  Logger.prototype.error = function (msg: unknown) {
    errorMessages.push(String(msg));
  };

  const fakeDb: any = {
    from: (table: string) => {
      if (table === 'tenants') {
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { id: 't1', slug: 't', name: 'T', status: 'active' }, error: null }) };
        return q;
      }
      if (table === 'stores') {
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { id: 's1', tenant_id: 't1', slug: 's', name: 'S', active: true }, error: null }) };
        return q;
      }
      if (table === 'store_order_settings') {
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { delivery_enabled: false, pickup_enabled: true, cash_enabled: true, card_enabled: true, pix_enabled: true }, error: null }) };
        return q;
      }
      if (table === 'catalog_products') {
        const q: any = { select: () => q, eq: () => q, in: async () => ({ data: [{ id: 'p1', name: 'Item', status: 'active' }], error: null }) };
        return q;
      }
      if (table === 'catalog_variants') {
        const q: any = { select: () => q, eq: () => q, in: async () => ({ data: [{ id: 'v1', product_id: 'p1', name: 'Padrão', price_cents: 1000, active: true }], error: null }) };
        return q;
      }
      if (table === 'catalog_store_variants') {
        const q: any = { select: () => q, eq: () => q, in: async () => ({ data: [{ product_id: 'p1', variant_id: 'v1', available: true }], error: null }) };
        return q;
      }
      if (table === 'catalog_product_groups') {
        const q: any = { select: () => q, eq: () => q, in: async () => ({ data: [], error: null }) };
        return q;
      }
      const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: null }) };
      return q;
    },
    rpc: async (fn: string) => {
      if (fn === 'find_public_order_replay') return { data: null, error: null };
      if (fn === 'create_public_order') {
        return {
          data: null,
          error: {
            code: '23505',
            message: 'duplicate key value violates unique constraint (phone=11999998888, email=pii@example.com, name=João Silva)',
          },
        };
      }
      return { data: null, error: null };
    },
  };

  try {
    const svc = new OrdersService(
      { getAdminClient: () => fakeDb } as any,
      {
        get: async () => ({ id: 'p1', name: 'Item', status: 'active' }),
        variantsForStore: async () => ({
          items: [{ id: 'v1', name: 'Padrão', price_cents: 1000, active: true, availability: { available: true } }],
        }),
        price: async () => ({ baseCents: 1000, extrasCents: 0, totalCents: 1000, modifiers: [] }),
      } as any,
      {
        resolve: async () => ({
          tenant: { id: 't1', slug: 't', name: 'T' },
          store: { id: 's1', tenant_id: 't1', slug: 's', name: 'S' },
        }),
      } as any,
      { isAvailable: () => false } as any,
    );

    await assert.rejects(
      () =>
        svc.createPublicOrder(
          't',
          's',
          {
            idempotencyKey: '00000000-0000-4000-8000-000000000001',
            expectedSubtotalCents: 1000,
            customer: { name: 'João Silva', phone: '11999998888' },
            fulfillmentType: 'pickup',
            paymentMethod: 'cash',
            items: [{ productId: 'p1', variantId: 'v1', quantity: 1, selections: [] }],
          } as any,
          undefined,
          'req-safe-123',
        ),
      /Não foi possível confirmar o pedido/,
    );

    assert.equal(errorMessages.length, 1);
    assert.ok(errorMessages[0].includes('code=23505'));
    assert.ok(errorMessages[0].includes('requestId=req-safe-123'));
    assert.ok(!errorMessages[0].includes('11999998888'));
    assert.ok(!errorMessages[0].includes('pii@example.com'));
    assert.ok(!errorMessages[0].includes('João Silva'));
  } finally {
    Logger.prototype.error = origError;
  }
});

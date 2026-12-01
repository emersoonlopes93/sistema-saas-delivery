import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { consumerAddressInputSchema, storeBrandingUpdateSchema } from '@saas/contracts';
import sharp from 'sharp';
import {
  decodeAndSanitizeBrandingImage,
  generatePwaIconVariants,
  validateBrandingImageUpload,
} from './core/security/image-upload.validator.js';
import { AuthGuard } from './core/guards/auth.guard.js';
import { OnboardingService } from './modules/onboarding/onboarding.service.js';
import { BrandingService } from './modules/stores/branding.service.js';
import { ConsumerAuthGuard } from './modules/consumer-portal/consumer-auth.guard.js';
import { ConsumerAuthService } from './modules/consumer-portal/consumer-auth.service.js';
import { ConsumerPortalService } from './modules/consumer-portal/consumer-portal.service.js';
import { UnconfiguredGeocodingProvider } from './modules/orders/geocoding.provider.js';
import { OrdersService } from './modules/orders/orders.service.js';

function makeJwtWithSession(sessionId?: string): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(sessionId ? { session_id: sessionId } : { sub: 'u1' })).toString('base64url');
  return `${h}.${p}.sig`;
}

function makePngBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32);
  // PNG signature
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  return buf;
}

function makeJpegBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  buf[0] = 0xff;
  buf[1] = 0xd8; // SOI
  buf[2] = 0xff;
  buf[3] = 0xc0; // SOF0
  buf.writeUInt16BE(11, 4);
  buf[6] = 8;
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  buf[11] = 3;
  return buf;
}

function makeWebpVp8xBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(24, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

test('validateBrandingImageUpload: accepts valid PNG/JPEG/WebP and rejects SVG, executables, fake MIME, tiny or non-square app_icon', () => {
  const validIcon = validateBrandingImageUpload('app_icon', {
    originalname: 'icon.png',
    mimetype: 'image/png',
    buffer: makePngBuffer(512, 512),
  });
  assert.equal(validIcon.format, 'png');
  assert.equal(validIcon.width, 512);

  const validCover = validateBrandingImageUpload('cover', {
    originalname: 'cover.jpg',
    mimetype: 'image/jpeg',
    buffer: makeJpegBuffer(1200, 400),
  });
  assert.equal(validCover.format, 'jpeg');

  const validWebp = validateBrandingImageUpload('logo', {
    originalname: 'logo.webp',
    mimetype: 'image/webp',
    buffer: makeWebpVp8xBuffer(256, 256),
  });
  assert.equal(validWebp.format, 'webp');

  assert.throws(
    () =>
      validateBrandingImageUpload('logo', {
        originalname: 'xss.svg',
        mimetype: 'image/svg+xml',
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      }),
    BadRequestException,
  );

  assert.throws(
    () =>
      validateBrandingImageUpload('logo', {
        originalname: 'malware.png',
        mimetype: 'image/png',
        buffer: Buffer.from('MZ\x90\x00\x03\x00\x00\x00notapng'),
      }),
    BadRequestException,
  );

  assert.throws(
    () =>
      validateBrandingImageUpload('app_icon', {
        originalname: 'tiny.png',
        mimetype: 'image/png',
        buffer: makePngBuffer(64, 64),
      }),
    BadRequestException,
  );

  assert.throws(
    () =>
      validateBrandingImageUpload('app_icon', {
        originalname: 'wide.png',
        mimetype: 'image/png',
        buffer: makePngBuffer(600, 200),
      }),
    BadRequestException,
  );
});

test('storeBrandingUpdateSchema rejects arbitrary CSS/JS injection and invalid hex colors', () => {
  const badColor = storeBrandingUpdateSchema.safeParse({
    primaryColor: 'red; background-image: url(javascript:alert(1))',
  });
  assert.equal(badColor.success, false);

  const extraField = storeBrandingUpdateSchema.safeParse({
    displayName: 'Loja Teste',
    customCss: 'body { display: none }',
  });
  assert.equal(extraField.success, false);

  const ok = storeBrandingUpdateSchema.safeParse({
    displayName: 'Kigula Delivery',
    primaryColor: '#E11D48',
  });
  assert.equal(ok.success, true);
  if (ok.success) {
    assert.equal(ok.data.primaryColor, '#e11d48');
  }
});

test('BrandingService isolates asset URLs by tenantId/storeId and provides deterministic fallback', () => {
  const fakeDb = {
    storage: {
      from: (bucket: string) => ({
        getPublicUrl: (path: string) => ({
          data: { publicUrl: `https://cdn.test/${bucket}/${path}` },
        }),
      }),
    },
  };
  const service = new BrandingService({ getAdminClient: () => fakeDb } as never);

  const fallback = service.buildPublicBranding('t1', 's1', 'Loja Padrão', null);
  assert.equal(fallback.hasCustomBranding, false);
  assert.equal(fallback.displayName, 'Loja Padrão');
  assert.equal(fallback.logoUrl, null);

  // Path belonging to another store (s2) MUST NOT leak into s1
  const crossStore = service.buildPublicBranding('t1', 's1', 'Loja 1', {
    display_name: 'Loja 1 Custom',
    logo_path: 't1/s2/logo/foreign.png',
    cover_path: 't1/s1/cover/valid.jpg',
    primary_color: '#112233',
  });
  assert.equal(crossStore.logoUrl, null);
  assert.equal(crossStore.coverUrl, 'https://cdn.test/store-branding/t1/s1/cover/valid.jpg');
  assert.equal(crossStore.primaryColor, '#112233');
});

test('ConsumerAuthGuard blocks missing token, platform users, revoked sessions and never sets staff tenant context', async () => {
  const makeContext = (headers: Record<string, string>) => {
    const req: any = { headers };
    return {
      req,
      ctx: {
        switchToHttp: () => ({ getRequest: () => req }),
      } as any,
    };
  };

  const guardNoToken = new ConsumerAuthGuard({} as never);
  await assert.rejects(
    () => guardNoToken.canActivate(makeContext({}).ctx),
    UnauthorizedException,
  );

  const tokenWithSession = makeJwtWithSession('11111111-1111-4111-8111-111111111111');
  const tokenWithoutSession = makeJwtWithSession(undefined);

  // Token without session_id claim is rejected fail-closed before RPC
  const guardMissingSid = new ConsumerAuthGuard({
    validateUserToken: async () => ({ id: 'u1', email: 'c@test.local' }),
    getAdminClient: () => {
      throw new Error('should reject missing session_id before querying DB');
    },
  } as never);
  await assert.rejects(
    () => guardMissingSid.canActivate(makeContext({ authorization: `Bearer ${tokenWithoutSession}` }).ctx),
    UnauthorizedException,
  );

  // Revoked session via RPC returns false -> UnauthorizedException
  const revokedAdmin = {
    rpc: async () => ({ data: false, error: null }),
    from: () => {
      throw new Error('should not query table when session RPC fails');
    },
  };
  const guardRevoked = new ConsumerAuthGuard({
    validateUserToken: async () => ({ id: 'u1', email: 'c@test.local' }),
    getAdminClient: () => revokedAdmin,
  } as never);
  await assert.rejects(
    () => guardRevoked.canActivate(makeContext({ authorization: `Bearer ${tokenWithSession}` }).ctx),
    UnauthorizedException,
  );

  // RPC error also rejects fail-closed
  const errorAdmin = {
    rpc: async () => ({ data: null, error: { message: 'db unavailable' } }),
    from: () => ({}),
  };
  const guardRpcErr = new ConsumerAuthGuard({
    validateUserToken: async () => ({ id: 'u1', email: 'c@test.local' }),
    getAdminClient: () => errorAdmin,
  } as never);
  await assert.rejects(
    () => guardRpcErr.canActivate(makeContext({ authorization: `Bearer ${tokenWithSession}` }).ctx),
    UnauthorizedException,
  );

  // Valid consumer session sets req.consumer ONLY (never req.tenant / req.store / req.user)
  const validAdmin = {
    rpc: async () => ({ data: true, error: null }),
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: 'ca-1',
                auth_user_id: 'u1',
                full_name: 'Maria Cliente',
                email: 'maria@test.local',
                phone: '11999998888',
                status: 'active',
              },
              error: null,
            }),
          }),
        }),
      }),
    }),
  };
  const guardOk = new ConsumerAuthGuard({
    validateUserToken: async () => ({ id: 'u1', email: 'maria@test.local' }),
    getAdminClient: () => validAdmin,
  } as never);
  const { req, ctx } = makeContext({ authorization: `Bearer ${tokenWithSession}` });
  assert.equal(await guardOk.canActivate(ctx), true);
  assert.equal(req.consumer.id, 'ca-1');
  assert.equal(req.tenant, undefined);
  assert.equal(req.store, undefined);
  assert.equal(req.user, undefined);
});

test('AuthGuard and OnboardingService fail-closed against consumer identities and RPC errors', async () => {
  const makeContext = (headers: Record<string, string>) => {
    const req: any = { headers };
    return { req, ctx: { switchToHttp: () => ({ getRequest: () => req }) } as any };
  };

  // Consumer token denied by operational AuthGuard (ForbiddenException)
  const consumerBlockedGuard = new AuthGuard({
    validateUserToken: async () => ({ id: 'consumer-auth-u1', email: 'c@test.local' }),
    getAdminClient: () => ({
      rpc: async () => ({ data: false, error: null }),
    }),
  } as never);
  await assert.rejects(
    () => consumerBlockedGuard.canActivate(makeContext({ authorization: 'Bearer tok' }).ctx),
    ForbiddenException,
  );

  // RPC failure denied by operational AuthGuard (fail-closed)
  const rpcErrorGuard = new AuthGuard({
    validateUserToken: async () => ({ id: 'staff-u1', email: 's@test.local' }),
    getAdminClient: () => ({
      rpc: async () => ({ data: null, error: { message: 'rpc failed' } }),
    }),
  } as never);
  await assert.rejects(
    () => rpcErrorGuard.canActivate(makeContext({ authorization: 'Bearer tok' }).ctx),
    ForbiddenException,
  );

  // OnboardingService blocks consumer HTTP onboarding BEFORE touching complete_onboarding RPC
  const onboardingSvc = new OnboardingService({
    getAdminClient: () => ({
      rpc: async () => ({ data: false, error: null }),
      from: () => ({
        select: () => ({ eq: () => ({ neq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
      }),
    }),
    getClientForUser: () => {
      throw new Error('complete_onboarding must not execute for ineligible consumer');
    },
  } as never);
  await assert.rejects(
    () =>
      onboardingSvc.executeOnboarding(
        'tok',
        { tenant: { name: 'A', slug: 'a-b' }, store: { name: 'S', slug: 's-b', phone: '11999999999' } } as any,
        'consumer-auth-u1',
      ),
    ForbiddenException,
  );
});

test('decodeAndSanitizeBrandingImage rejects truncated PNG, strips metadata, and generates real PWA sizes', async () => {
  // Valid non-square logo 400x200 with fake EXIF metadata chunk
  const realPng = await sharp({
    create: { width: 400, height: 200, channels: 4, background: { r: 200, g: 75, b: 49, alpha: 1 } },
  })
    .withMetadata({ exif: { IFD0: { Software: 'SecretDevice123' } } })
    .png()
    .toBuffer();

  const sanitized = await decodeAndSanitizeBrandingImage('logo', {
    originalname: 'logo.png',
    mimetype: 'image/png',
    buffer: realPng,
  });
  assert.equal(sanitized.width, 400);
  assert.equal(sanitized.height, 200);
  const metaOut = await sharp(sanitized.buffer).metadata();
  assert.equal(metaOut.exif, undefined);

  // Truncated PNG (has valid IHDR header but missing IDAT/IEND) must fail full decode
  await assert.rejects(
    () =>
      decodeAndSanitizeBrandingImage('logo', {
        originalname: 'truncated.png',
        mimetype: 'image/png',
        buffer: makePngBuffer(256, 256),
      }),
    BadRequestException,
  );

  // Generated PWA icons match exact 192x192, 512x512, 512x512 maskable, 180x180 apple
  const variants = await generatePwaIconVariants(sanitized.buffer, {
    backgroundColor: '#ffffff',
    primaryColor: '#c84b31',
  });
  const m192 = await sharp(variants['192']).metadata();
  const m512 = await sharp(variants['512']).metadata();
  const mMask = await sharp(variants.maskable).metadata();
  const mApple = await sharp(variants.apple).metadata();
  assert.equal(`${m192.width}x${m192.height}:${m192.format}`, '192x192:png');
  assert.equal(`${m512.width}x${m512.height}:${m512.format}`, '512x512:png');
  assert.equal(`${mMask.width}x${mMask.height}:${mMask.format}`, '512x512:png');
  assert.equal(`${mApple.width}x${mApple.height}:${mApple.format}`, '180x180:png');
});

test('ConsumerAuthService prevents open redirects (including CORS_ORIGINS) and account enumeration on forgotPassword', async () => {
  const config = {
    get: (k: string) => {
      if (k === 'STOREFRONT_URL') return 'https://cardapio-pedehub.vercel.app';
      if (k === 'CORS_ORIGINS') return 'https://pedehub.vercel.app,https://pedehub-admin.vercel.app';
      if (k === 'NODE_ENV') return 'production';
      if (k === 'APP_ENV') return 'production';
      return '';
    },
  };
  const anon = {
    auth: {
      resetPasswordForEmail: async () => {
        throw new Error('User not found');
      },
    },
  };
  const svc = new ConsumerAuthService({ createStatelessAnonClient: () => anon, getAdminClient: () => ({}) } as never, config as never);

  assert.throws(
    () => svc.validateSafeRedirectTo('https://evil.example.com/phish'),
    BadRequestException,
  );
  // Merchant operational origin from CORS_ORIGINS MUST NOT be allowed for consumer recovery
  assert.throws(
    () => svc.validateSafeRedirectTo('https://pedehub.vercel.app/menu/kigula-delivery/kigula-delivery'),
    BadRequestException,
  );
  assert.throws(
    () => svc.validateSafeRedirectTo('https://cardapio-pedehub.vercel.app/admin'),
    BadRequestException,
  );
  assert.equal(
    svc.validateSafeRedirectTo('/menu/kigula-delivery/kigula-delivery'),
    'https://cardapio-pedehub.vercel.app/menu/kigula-delivery/kigula-delivery',
  );

  // Missing STOREFRONT_URL in production must fail-closed (never fall back to localhost)
  const svcNoUrl = new ConsumerAuthService(
    { createStatelessAnonClient: () => anon, getAdminClient: () => ({}) } as never,
    { get: (k: string) => (k === 'NODE_ENV' ? 'production' : '') } as never,
  );
  assert.throws(
    () => svcNoUrl.validateSafeRedirectTo('/menu/kigula-delivery/kigula-delivery'),
    BadRequestException,
  );

  // Uniform neutral response even when resetPasswordForEmail errors
  const res = await svc.forgotPassword({
    email: 'naoexiste@test.local',
    redirectTo: '/menu/kigula-delivery/kigula-delivery',
  });
  assert.equal(res.ok, true);
});

test('ConsumerPortalService enforces order ownership, live rebuy revalidation, review non-duplicity and store-isolated benefits', async () => {
  const builder = (result: unknown) => {
    const b: any = new Proxy(
      {},
      {
        get: (_t, prop) => {
          if (prop === 'then') return (resolve: (v: unknown) => void) => resolve(result);
          if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(result);
          return () => b;
        },
      },
    );
    return b;
  };

  // Consumer B trying to read Consumer A's order -> NotFoundException
  const dbMissingOrder = {
    from: () => builder({ data: null, error: null }),
  };
  const publicCatalog = {
    resolve: async () => ({
      tenant: { id: 't1', name: 'Biz' },
      store: { id: 's1', name: 'Store 1' },
    }),
    product: async () => ({
      id: 'prod-1',
      name: 'X-Burguer',
      variants: [{ id: 'var-1', name: 'Tradicional', priceCents: 2500 }],
      groups: [{ id: 'g1', options: [{ id: 'opt-1', name: 'Bacon' }] }],
    }),
  };
  const portalMissing = new ConsumerPortalService(
    { getAdminClient: () => dbMissingOrder } as never,
    publicCatalog as never,
    {} as never,
    {} as never,
  );
  await assert.rejects(
    () => portalMissing.getOrderDetail('consumer-b', 'biz', 's1', 'order-a'),
    NotFoundException,
  );

  // Rebuy revalidates against live catalog pricing & flags price changes / unavailable items
  const dbOrderForRebuy = {
    from: () =>
      builder({
        data: {
          id: 'ord-1',
          order_items: [
            {
              id: 'oi-1',
              product_id: 'prod-1',
              product_name: 'X-Burguer',
              variant_id: 'var-1',
              variant_name: 'Tradicional',
              quantity: 2,
              total_cents: 4400, // old unit 2200
              order_item_modifiers: [{ option_id: 'opt-1', option_name: 'Bacon', quantity: 1 }],
            },
            {
              id: 'oi-2',
              product_id: 'prod-removed',
              product_name: 'Refri Lata',
              variant_id: 'var-removed',
              variant_name: '350ml',
              quantity: 1,
              total_cents: 700,
              order_item_modifiers: [],
            },
          ],
        },
        error: null,
      }),
  };
  const catalogMock = {
    price: async (_t: string, _s: string, pid: string) => {
      if (pid === 'prod-1') return { totalCents: 2900 };
      throw new NotFoundException();
    },
  };
  const publicCatalogRebuy = {
    resolve: publicCatalog.resolve,
    product: async (_t: string, _s: string, pid: string) => {
      if (pid === 'prod-1') return publicCatalog.product();
      throw new NotFoundException('Produto indisponível');
    },
  };
  const portalRebuy = new ConsumerPortalService(
    { getAdminClient: () => dbOrderForRebuy } as never,
    publicCatalogRebuy as never,
    catalogMock as never,
    {} as never,
  );
  const rebuy = await portalRebuy.rebuyOrder('consumer-a', 'biz', 's1', 'ord-1');
  assert.equal(rebuy.items.length, 1);
  assert.equal(rebuy.items[0]!.price, 2900);
  assert.equal(rebuy.items[0]!.priceChanged, true);
  assert.equal(rebuy.unavailableItems.length, 1);
  assert.equal(rebuy.priceChangedCount, 1);

  // Duplicate review rejected with ConflictException
  const dbDupReview = {
    from: (table: string) => {
      if (table === 'orders') return builder({ data: { id: 'ord-1', operational_status: 'delivered' }, error: null });
      return builder({ data: null, error: { code: '23505', message: 'duplicate' } });
    },
  };
  const portalReview = new ConsumerPortalService(
    { getAdminClient: () => dbDupReview } as never,
    publicCatalog as never,
    {} as never,
    {} as never,
  );
  await assert.rejects(
    () => portalReview.createReview('consumer-a', 'biz', 's1', 'ord-1', { rating: 5, comment: 'Top' }),
    ConflictException,
  );

  // Benefits policy always keeps branches & tenants isolated
  const dbBenefits = {
    from: () => builder({ data: [], error: null }),
  };
  const portalBenefits = new ConsumerPortalService(
    { getAdminClient: () => dbBenefits } as never,
    publicCatalog as never,
    {} as never,
    {} as never,
    undefined,
    { getEntitlements: async () => ({ activeModules: ['catalog', 'orders', 'crm_loyalty'] }) } as never,
  );
  const benefits = await portalBenefits.getBenefits('consumer-a', 'biz', 's1');
  assert.equal(benefits.policy.sharedAcrossBranches, false);
  assert.equal(benefits.policy.sharedAcrossTenants, false);
});

test('MVP-16D OrdersService: public idempotency hash binds authenticated consumer identity separately from guest', async () => {
  const capturedCalls: Array<{
    consumerAccountId: string | null;
    requestHash: string;
  }> = [];

  const queryResult = (result: any) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      is: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => result,
      single: async () => result,
      then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject),
    };
    return chain;
  };

  const mockDb: any = {
    from(table: string) {
      if (table === 'catalog_product_groups') {
        return queryResult({ data: [], error: null });
      }
      if (table === 'store_order_settings') {
        return queryResult({ data: { pickup_enabled: true, delivery_enabled: true }, error: null });
      }
      if (table === 'delivery_zones') {
        return queryResult({ data: null, error: null });
      }
      return queryResult({ data: null, error: null });
    },
    rpc: async (fn: string, args: Record<string, any>) => {
      if (fn !== 'create_public_order') {
        return { data: null, error: null };
      }
      const consumerAccountId = args.p_payload?.consumerAccountId ?? null;
      const requestHash = String(args.p_request_hash ?? '');
      capturedCalls.push({ consumerAccountId, requestHash });

      if (consumerAccountId === '00000000-0000-4000-8000-000000000099') {
        return { data: null, error: { message: 'idempotency_key_reused' } };
      }

      return {
        data: {
          id: '90000000-0000-4000-8000-000000000101',
          publicToken: '90000000-0000-4000-8000-000000000102',
          orderNumber: 777,
          totalCents: 2500,
          deliveryFeeCents: 0,
          operationalStatus: 'pending',
          paymentStatus: 'pending',
          replayed: false,
        },
        error: null,
      };
    },
  };

  const mockCatalog: any = {
    get: async () => ({ id: '33333333-3333-4333-8333-333333333333', name: 'Hambúrguer' }),
    variantsForStore: async () => ({
      items: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          name: 'Padrão',
          active: true,
          availability: { available: true },
        },
      ],
    }),
    price: async () => ({ baseCents: 2500, extrasCents: 0, totalCents: 2500 }),
  };

  const mockPublicCatalog: any = {
    resolve: async () => ({
      tenant: { id: '20000000-0000-4000-8000-000000000001', slug: 'biz' },
      store: { id: '30000000-0000-4000-8000-000000000001', slug: 's1' },
    }),
  };

  const ordersService = new OrdersService(
    { getAdminClient: () => mockDb } as any,
    mockCatalog,
    mockPublicCatalog,
    new UnconfiguredGeocodingProvider(),
  );

  const sharedInput = {
    idempotencyKey: '11111111-1111-4111-8111-111111111111',
    expectedSubtotalCents: 2500,
    expectedDeliveryFeeCents: 0,
    customer: { name: 'Ana Cliente', phone: '11999990000' },
    fulfillmentType: 'pickup' as const,
    paymentMethod: 'pix' as const,
    items: [
      {
        productId: '33333333-3333-4333-8333-333333333333',
        variantId: '44444444-4444-4444-8444-444444444444',
        quantity: 1,
        selections: [],
      },
    ],
  };

  const consumerAId = '00000000-0000-4000-8000-00000000000a';
  const consumerBId = '00000000-0000-4000-8000-00000000000b';

  // 1) Guest checkout
  await ordersService.createPublicOrder('biz', 's1', sharedInput);
  // 2) Consumer A checkout with identical payload & idempotency key
  await ordersService.createPublicOrder('biz', 's1', sharedInput, {
    consumerAccountId: consumerAId,
  });
  // 3) Consumer A exact retry produces the exact same hash (legitimate replay)
  await ordersService.createPublicOrder('biz', 's1', sharedInput, {
    consumerAccountId: consumerAId,
  });
  // 4) Consumer B checkout with identical payload & idempotency key
  await ordersService.createPublicOrder('biz', 's1', sharedInput, {
    consumerAccountId: consumerBId,
  });

  assert.equal(capturedCalls.length, 4);
  const [guestCall, consumerACall1, consumerACall2, consumerBCall] = capturedCalls;
  assert.equal(guestCall!.consumerAccountId, null);
  assert.equal(consumerACall1!.consumerAccountId, consumerAId);
  assert.equal(consumerACall1!.requestHash, consumerACall2!.requestHash);
  assert.notEqual(guestCall!.requestHash, consumerACall1!.requestHash);
  assert.notEqual(guestCall!.requestHash, consumerBCall!.requestHash);
  assert.notEqual(consumerACall1!.requestHash, consumerBCall!.requestHash);

  // 5) Divergent identity/payload conflict mapped safely to ConflictException
  await assert.rejects(
    () =>
      ordersService.createPublicOrder('biz', 's1', sharedInput, {
        consumerAccountId: '00000000-0000-4000-8000-000000000099',
      }),
    ConflictException,
  );

  // 6) Consumer saved address schema accepts formatted and unformatted 8-digit CEP and normalizes to digits
  const parsedFormattedCep = consumerAddressInputSchema.parse({
    label: 'Casa',
    zipCode: '01310-100',
    street: 'Av. Paulista',
    number: '1000',
    neighborhood: 'Bela Vista',
    city: 'São Paulo',
    state: 'sp',
  });
  assert.equal(parsedFormattedCep.zipCode, '01310100');
  assert.equal(parsedFormattedCep.state, 'SP');
  const parsedPlainCep = consumerAddressInputSchema.parse({
    label: 'Casa',
    zipCode: '01310100',
    street: 'Av. Paulista',
    number: '1000',
    neighborhood: 'Bela Vista',
    city: 'São Paulo',
    state: 'SP',
  });
  assert.equal(parsedPlainCep.zipCode, '01310100');
  assert.equal(
    consumerAddressInputSchema.safeParse({
      label: 'Casa',
      zipCode: '123',
      street: 'Av. Paulista',
      number: '1000',
      neighborhood: 'Bela Vista',
      city: 'São Paulo',
      state: 'SP',
    }).success,
    false,
  );
});

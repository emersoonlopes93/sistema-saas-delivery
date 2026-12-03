import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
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

test('MVP-16D Residual Hardening: retrocompatible guest hash & replay bypass on mutable price/coupon changes', async () => {
  const normalize = (v: any): any =>
    Array.isArray(v)
      ? v.map(normalize)
      : v && typeof v === 'object'
        ? Object.keys(v)
            .sort()
            .reduce((o: Record<string, unknown>, k) => ({ ...o, [k]: normalize(v[k]) }), {})
        : v;
  const legacyFingerprint = (v: unknown) =>
    createHash('sha256').update(JSON.stringify(normalize(v))).digest('hex');

  const input = {
    idempotencyKey: '11111111-1111-4111-8111-111111111222',
    expectedSubtotalCents: 2500,
    expectedDeliveryFeeCents: 0,
    customer: { name: 'Visitante Antigo', phone: '11999990000' },
    fulfillmentType: 'pickup' as const,
    paymentMethod: 'pix' as const,
    couponCode: 'PRIMEIRA10',
    items: [
      {
        productId: '33333333-3333-4333-8333-333333333333',
        variantId: '44444444-4444-4444-8444-444444444444',
        quantity: 1,
        selections: [],
      },
    ],
  };

  let createRpcCalled = 0;
  let replayCallHash = '';
  const mockDb: any = {
    from: () => ({
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { pickup_enabled: true }, error: null }) }) }) }),
    }),
    rpc: async (fn: string, args: Record<string, any>) => {
      if (fn === 'find_public_order_replay') {
        replayCallHash = String(args.p_request_hash ?? '');
        return {
          data: {
            id: 'ord-retro-1',
            publicToken: 'tok-retro-1',
            orderNumber: 901,
            totalCents: 2250,
            deliveryFeeCents: 0,
            operationalStatus: 'pending',
            paymentStatus: 'pending',
            replayed: true,
          },
          error: null,
        };
      }
      createRpcCalled += 1;
      return { data: null, error: null };
    },
  };

  // Catalog intentionally returns changed price (9999) + unavailable + coupon error to prove replay returns before mutable validation!
  const mockCatalog: any = {
    get: async () => ({ id: '33333333-3333-4333-8333-333333333333', name: 'Burger' }),
    variantsForStore: async () => ({ items: [] }),
    price: async () => ({ baseCents: 9999, extrasCents: 0, totalCents: 9999 }),
  };
  const mockMarketing: any = {
    validateCouponForStore: async () => ({ valid: false, reason: 'Cupom já utilizado' }),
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
    undefined,
    mockMarketing,
  );

  const replayed = await ordersService.createPublicOrder('biz', 's1', input);
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.orderNumber, 901);
  assert.equal(replayCallHash, legacyFingerprint(input), 'Guest requestHash must stay bit-exact with legacy fingerprint(input)');
  assert.equal(createRpcCalled, 0, 'Authorized replay must bypass mutable pricing/coupon checks without touching create_public_order');
});

test('MVP-16D Residual Hardening: explicit GoTrue error checks on logout, password update authz & durable deletion retry', async () => {
  const sid1 = '11111111-1111-4111-8111-111111111111';
  const sid2 = '22222222-2222-4222-8222-222222222222';
  const makeJwt = (sub: string, sessionId: string) => {
    const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    return `${b64({ alg: 'HS256' })}.${b64({ sub, session_id: sessionId, amr: [{ method: 'password' }] })}.sig`;
  };

  const queryChain = (res: any) => {
    const c: any = {
      select: () => c,
      eq: () => c,
      neq: () => c,
      is: () => c,
      limit: () => c,
      maybeSingle: async () => res,
    };
    return c;
  };

  // 1) Logout must throw BadGatewayException if GoTrue signOut returns SDK { error }
  const authAdminErr = {
    rpc: async () => ({ data: { revoked: true }, error: null }),
    auth: {
      admin: {
        signOut: async () => ({ data: null, error: { message: 'gotrue timeout' } }),
      },
    },
  };
  const authSvcErr = new ConsumerAuthService(
    { getAdminClient: () => authAdminErr, createStatelessAnonClient: () => ({ auth: {} }) } as never,
    { get: (k: string) => (k === 'SUPABASE_SECRET_KEY' ? 'test-secret' : '') } as never,
  );
  await assert.rejects(
    () =>
      authSvcErr.logout(
        {
          id: 'ca-1',
          authUserId: 'u-1',
          email: 'c@test.local',
          fullName: 'C',
          phone: null,
          accessToken: makeJwt('u-1', sid1),
          sessionId: sid1,
        },
        { scope: 'global' },
      ),
    BadGatewayException,
  );

  // 2) updatePassword rejects non-recovery session missing currentPassword (403) and wrong currentPassword (401)
  let revokedAtomicCalls = 0;
  const authAdminPwd = {
    from: (t: string) => {
      if (t === 'consumer_accounts') {
        return queryChain({
          data: {
            id: 'ca-1',
            email: 'c@test.local',
            recovery_session_id: null,
            recovery_authorized_until: null,
            status: 'active',
            anonymized_at: null,
          },
          error: null,
        });
      }
      return queryChain({ data: null, error: null });
    },
    rpc: async (fn: string, args?: any) => {
      if (fn === 'prepare_consumer_password_change') {
        revokedAtomicCalls += 1;
        return { data: { authorized: !args?.p_use_recovery }, error: null };
      }
      return { data: null, error: null };
    },
    auth: {
      admin: {
        updateUserById: async () => ({ data: { user: { id: 'u-1' } }, error: null }),
        signOut: async () => ({ data: {}, error: null }),
      },
    },
  };
  const anonWrongPwd = {
    auth: {
      signInWithPassword: async ({ password }: any) =>
        password === 'ValidOld!123'
          ? { data: { user: { id: 'u-1' } }, error: null }
          : { data: { user: null }, error: { message: 'invalid credentials' } },
    },
  };
  const authSvcPwd = new ConsumerAuthService(
    { getAdminClient: () => authAdminPwd, createStatelessAnonClient: () => anonWrongPwd } as never,
    { get: (k: string) => (k === 'SUPABASE_SECRET_KEY' ? 'test-secret' : '') } as never,
  );
  const ctx = {
    id: 'ca-1',
    authUserId: 'u-1',
    email: 'c@test.local',
    fullName: 'C',
    phone: null,
    accessToken: makeJwt('u-1', sid1),
    sessionId: sid1,
  };
  await assert.rejects(() => authSvcPwd.updatePassword(ctx, { password: 'NewStrong!123' }), ForbiddenException);
  await assert.rejects(
    () => authSvcPwd.updatePassword(ctx, { password: 'NewStrong!123', currentPassword: 'Wrong!123' }),
    UnauthorizedException,
  );
  const pwdRes = await authSvcPwd.updatePassword(ctx, { password: 'NewStrong!123', currentPassword: 'ValidOld!123' });
  assert.equal(pwdRes.sessionsRevoked, true);
  assert.equal(pwdRes.remoteSignOutConfirmed, true);
  assert.equal(revokedAtomicCalls, 1);

  // 3) verifyCallback rejects mismatched session_id between accessToken and rotated refreshToken
  const anonMismatched = {
    auth: {
      refreshSession: async () => ({
        data: { user: { id: 'u-1' }, session: { access_token: makeJwt('u-1', sid2), refresh_token: 'rt-2' } },
        error: null,
      }),
    },
  };
  const authSvcVerify = new ConsumerAuthService(
    {
      validateUserToken: async () => ({ id: 'u-1', email: 'c@test.local' }),
      createStatelessAnonClient: () => anonMismatched,
      getAdminClient: () => authAdminPwd,
    } as never,
    { get: (k: string) => (k === 'SUPABASE_SECRET_KEY' ? 'test-secret' : '') } as never,
  );
  await assert.rejects(
    () => authSvcVerify.verifyCallback({ accessToken: makeJwt('u-1', sid1), refreshToken: 'rt-other-session' }),
    UnauthorizedException,
  );

  // 4) deactivateAccount surfaces pendingAuthDeletion when deleteUser errors, and retryPendingConsumerAuthDeletion recovers cleanly
  let deleteShouldFail = true;
  let confirmedDeleted = false;
  const portalAdmin = {
    from: () =>
      queryChain({
        data: { auth_user_id: 'u-del-1', identity_kind: 'consumer', status: 'pending_deletion' },
        error: null,
      }),
    rpc: async (fn: string) => {
      if (fn === 'deactivate_or_delete_consumer_account') {
        return { data: { consumerAccountId: 'ca-del', authUserId: 'u-del-1', status: 'deleted' }, error: null };
      }
      if (fn === 'confirm_consumer_auth_deleted') {
        confirmedDeleted = true;
        return { data: { confirmed: true }, error: null };
      }
      return { data: null, error: null };
    },
    auth: {
      admin: {
        signOut: async () => ({ data: {}, error: null }),
        deleteUser: async () =>
          deleteShouldFail ? { data: null, error: { message: 'upstream 500', status: 500 } } : { data: {}, error: null },
      },
    },
  };
  const portalSvc = new ConsumerPortalService(
    { getAdminClient: () => portalAdmin } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const deactPending = await portalSvc.deactivateAccount('ca-del', 'u-del-1', 'tok', true);
  assert.equal(deactPending.pendingAuthDeletion, true);
  assert.equal(deactPending.authDeleted, false);
  assert.equal(confirmedDeleted, false);

  deleteShouldFail = false;
  const recovered = await portalSvc.retryPendingConsumerAuthDeletion('u-del-1');
  assert.equal(recovered.authDeleted, true);
  assert.equal(confirmedDeleted, true);

  // 5) verifyCallback recovery authorization: rejects ordinary OTP even with recovery_sent_at, accepts GoTrue recovery verifyOtp & recovery AMR
  const nowSec = Math.floor(Date.now() / 1000);
  const recoverySentAt = new Date((nowSec - 10) * 1000).toISOString();
  const makeAmrJwt = (sub: string, sessionId: string, amr: { method: string; timestamp: number }[]) =>
    `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(
      JSON.stringify({ sub, session_id: sessionId, amr, role: 'authenticated', exp: 9999999999 }),
    ).toString('base64url')}.sig`;

  let recordedRecoveryCalls = 0;
  let partialRecovered = false;
  let consumerRowExists = true;
  let hasSignupIntent = true;
  let jarFenceShouldFail = false;
  const uRecUuid = '00000000-0000-4000-8000-000000000777';
  const recoveryAdmin = {
    from: (table: string) =>
      table === 'consumer_accounts'
        ? queryChain({
            data: consumerRowExists
              ? {
                  id: 'ca-rec',
                  auth_user_id: uRecUuid,
                  full_name: 'Maria Rec',
                  email: 'rec@test.local',
                  phone: null,
                  phone_verified: false,
                  email_verified: true,
                  marketing_opt_in: false,
                  whatsapp_opt_in: false,
                  push_opt_in: false,
                  privacy_accepted_at: recoverySentAt,
                  created_at: recoverySentAt,
                  status: 'active',
                  anonymized_at: null,
                }
              : null,
            error: null,
          })
        : queryChain({ data: null, error: null }),
    rpc: async (fn: string) => {
      if (fn === 'has_operational_or_platform_identity') return { data: false, error: null };
      if (fn === 'is_consumer_session_active') return { data: true, error: null };
      if (fn === 'record_consumer_recovery_authorization') {
        recordedRecoveryCalls += 1;
        return { data: { authorized: true }, error: null };
      }
      if (fn === 'bump_consumer_jar_fence') {
        if (jarFenceShouldFail) return { data: null, error: { message: 'jar_db_down' } };
        return { data: { jarId: '00000000-0000-4000-8000-000000000999', jarGen: 1 }, error: null };
      }
      if (fn === 'recover_consumer_from_signup_intent') {
        if (!hasSignupIntent) {
          return { data: { outcome: 'no_signup_intent' }, error: null };
        }
        partialRecovered = true;
        return {
          data: {
            outcome: 'recovered',
            consumer: {
              id: 'ca-rec',
              auth_user_id: uRecUuid,
              full_name: 'Maria Rec',
              email: 'rec@test.local',
              phone: null,
              phone_verified: false,
              email_verified: true,
              marketing_opt_in: false,
              whatsapp_opt_in: false,
              push_opt_in: false,
              privacy_accepted_at: recoverySentAt,
              created_at: recoverySentAt,
            },
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: { id: uRecUuid, recovery_sent_at: recoverySentAt } }, error: null }),
      },
    },
  };
  let nextAnonJwt = makeAmrJwt(uRecUuid, sid1, [{ method: 'otp', timestamp: nowSec }]);
  const recSvc = new ConsumerAuthService(
    {
      validateUserToken: async () => ({
        id: uRecUuid,
        email: 'rec@test.local',
        email_confirmed_at: recoverySentAt,
        recovery_sent_at: recoverySentAt,
      }),
      createStatelessAnonClient: () => ({
        auth: {
          signInWithPassword: async () => ({
            data: { user: { id: uRecUuid, email_confirmed_at: recoverySentAt }, session: { access_token: nextAnonJwt, refresh_token: 'rt-login' } },
            error: null,
          }),
          verifyOtp: async ({ type }: any) => ({
            data: {
              user: { id: uRecUuid, email: 'rec@test.local', email_confirmed_at: recoverySentAt },
              session: { access_token: nextAnonJwt, refresh_token: 'rt-otp' },
            },
            error: type === 'recovery' ? null : { message: 'invalid_type' },
          }),
          refreshSession: async () => ({
            data: { user: { id: uRecUuid, email_confirmed_at: recoverySentAt }, session: { access_token: nextAnonJwt, refresh_token: 'rt-new' } },
            error: null,
          }),
        },
      }),
      getAdminClient: () => recoveryAdmin,
    } as never,
    { get: (k: string) => (k === 'SUPABASE_SECRET_KEY' ? 'test-secret' : '') } as never,
  );
  // Ordinary OTP with recovery_sent_at + type='recovery' MUST NOT grant recovery authorization
  const ordinaryOtp = await recSvc.verifyCallback({
    accessToken: makeAmrJwt(uRecUuid, sid1, [{ method: 'otp', timestamp: nowSec }]),
    refreshToken: 'rt-1',
    type: 'recovery',
  });
  assert.equal(ordinaryOtp.isRecovery, false);
  assert.equal(recordedRecoveryCalls, 0);

  // Server-side GoTrue verifyOtp({ token_hash, type: 'recovery' }) DOES authorize recovery
  const verifiedTokenHashRec = await recSvc.verifyCallback({
    tokenHash: 'recovery-token-hash-123456',
    type: 'recovery',
  });
  assert.equal(verifiedTokenHashRec.isRecovery, true);
  assert.equal(recordedRecoveryCalls, 1);

  // Partial signup recovery requires proven signup intent: without intent, reject 403; with intent, recover cleanly
  consumerRowExists = false;
  hasSignupIntent = false;
  nextAnonJwt = makeAmrJwt(uRecUuid, sid1, [{ method: 'recovery', timestamp: nowSec }]);
  await assert.rejects(
    () =>
      recSvc.verifyCallback({
        accessToken: makeAmrJwt(uRecUuid, sid1, [{ method: 'recovery', timestamp: nowSec }]),
        refreshToken: 'rt-1',
        type: 'recovery',
      }),
    ForbiddenException,
  );

  hasSignupIntent = true;
  const recoveredViaCallback = await recSvc.verifyCallback({
    accessToken: makeAmrJwt(uRecUuid, sid1, [{ method: 'recovery', timestamp: nowSec }]),
    refreshToken: 'rt-1',
    type: 'recovery',
  });
  assert.equal(partialRecovered, true);
  assert.equal(recoveredViaCallback.consumer.id, 'ca-rec');

  // bumpJarFence failure MUST block emitting authenticated session on login & verifyCallback
  consumerRowExists = true;
  jarFenceShouldFail = true;
  await assert.rejects(() => recSvc.login({ email: 'rec@test.local', password: 'Password!123' }), ServiceUnavailableException);
  await assert.rejects(
    () =>
      recSvc.verifyCallback({
        tokenHash: 'recovery-token-hash-123456',
        type: 'recovery',
      }),
    ServiceUnavailableException,
  );
  jarFenceShouldFail = false;

  // 6) Refresh lease fencing: updated=false and ambiguous action MUST reject without emitting tokens; register failure never calls deleteUser
  const leaseFencedAdmin = {
    from: () => queryChain({ data: null, error: null }),
    rpc: async (fn: string) => {
      if (fn === 'claim_consumer_refresh_slot') return { data: { action: 'acquired', generation: 1 }, error: null };
      if (fn === 'has_operational_or_platform_identity') return { data: false, error: null };
      if (fn === 'is_consumer_session_active') return { data: true, error: null };
      if (fn === 'complete_consumer_refresh_slot') return { data: { updated: false, revoked: false }, error: null };
      return { data: null, error: null };
    },
  };
  const leaseSvc = new ConsumerAuthService(
    {
      createStatelessAnonClient: () => ({
        auth: {
          refreshSession: async () => ({
            data: { user: { id: 'u-1', email_confirmed_at: recoverySentAt }, session: { access_token: makeJwt('u-1', sid1), refresh_token: 'rt-rot' } },
            error: null,
          }),
        },
      }),
      getAdminClient: () => leaseFencedAdmin,
    } as never,
    { get: (k: string) => (k === 'SUPABASE_SECRET_KEY' ? 'test-secret' : '') } as never,
  );
  // Load consumer_accounts for loadVerifiedActiveConsumer
  leaseFencedAdmin.from = (table?: string) =>
    table === 'consumer_accounts'
      ? queryChain({
          data: {
            id: 'ca-1',
            auth_user_id: 'u-1',
            full_name: 'C',
            email: 'c@test.local',
            phone: null,
            phone_verified: false,
            email_verified: true,
            marketing_opt_in: false,
            whatsapp_opt_in: false,
            push_opt_in: false,
            privacy_accepted_at: recoverySentAt,
            created_at: recoverySentAt,
            status: 'active',
            anonymized_at: null,
          },
          error: null,
        })
      : queryChain({ data: null, error: null });
  await assert.rejects(() => leaseSvc.refresh({ refreshToken: 'refresh-token-12345' }), UnauthorizedException);

  let deleteUserCalled = 0;
  let refreshSessionCalledOnAmbiguous = 0;
  const ambiguousSvc = new ConsumerAuthService(
    {
      createStatelessAnonClient: () => ({
        auth: {
          signUp: async () => ({ data: { user: { id: 'u-recent', created_at: new Date().toISOString() }, session: null }, error: null }),
          refreshSession: async () => {
            refreshSessionCalledOnAmbiguous += 1;
            return { data: null, error: { message: 'should_not_run' } };
          },
        },
      }),
      getAdminClient: () => ({
        from: () => queryChain({ data: null, error: null }),
        rpc: async (fn: string) => {
          if (fn === 'claim_consumer_refresh_slot') return { data: { action: 'ambiguous', generation: 1 }, error: null };
          if (fn === 'has_operational_or_platform_identity') return { data: false, error: null };
          if (fn === 'record_consumer_signup_intent') return { data: { outcome: 'recorded' }, error: null };
          return { data: null, error: { message: 'db_transient_failure' } };
        },
        auth: {
          admin: {
            deleteUser: async () => {
              deleteUserCalled += 1;
              return { data: {}, error: null };
            },
          },
        },
      }),
    } as never,
    { get: (k: string) => (k === 'SUPABASE_SECRET_KEY' ? 'test-secret' : '') } as never,
  );
  await assert.rejects(() => ambiguousSvc.refresh({ refreshToken: 'refresh-token-12345' }), UnauthorizedException);
  assert.equal(refreshSessionCalledOnAmbiguous, 0);
  await assert.rejects(
    () =>
      ambiguousSvc.register({
        fullName: 'Recent User',
        email: 'recent@test.local',
        password: 'Password!123',
        acceptPrivacy: true,
        marketingOptIn: false,
        whatsappOptIn: false,
        pushOptIn: false,
      }),
    ServiceUnavailableException,
  );
  assert.equal(deleteUserCalled, 0, 'register persistence failure must NEVER delete GoTrue user');
});

test('MVP-16D.1 image upload validator preserves PNG/WebP transparency, accepts JPEG, and returns specific errors', async () => {
  const transparentPng = await sharp({
    create: { width: 160, height: 160, channels: 4, background: { r: 180, g: 35, b: 24, alpha: 0 } },
  })
    .png()
    .toBuffer();
  const sanitizedPng = await decodeAndSanitizeBrandingImage('logo', {
    buffer: transparentPng,
    originalname: 'logo-transparent.png',
    mimetype: 'image/png',
  });
  assert.equal(sanitizedPng.format, 'png');
  const pngMeta = await sharp(sanitizedPng.buffer).metadata();
  assert.equal(pngMeta.hasAlpha, true, 'PNG alpha transparency must be preserved');

  const transparentWebp = await sharp({
    create: { width: 160, height: 160, channels: 4, background: { r: 2, g: 122, b: 72, alpha: 0.5 } },
  })
    .webp()
    .toBuffer();
  const sanitizedWebp = await decodeAndSanitizeBrandingImage('logo', {
    buffer: transparentWebp,
    originalname: 'logo.webp',
    mimetype: 'image/webp',
  });
  assert.equal(sanitizedWebp.format, 'webp');
  const webpMeta = await sharp(sanitizedWebp.buffer).metadata();
  assert.equal(webpMeta.hasAlpha, true, 'WebP alpha transparency must be preserved');

  const validJpeg = await sharp({
    create: { width: 640, height: 240, channels: 3, background: { r: 20, g: 20, b: 20 } },
  })
    .jpeg()
    .toBuffer();
  const sanitizedJpeg = await decodeAndSanitizeBrandingImage('cover', {
    buffer: validJpeg,
    originalname: 'banner.jpg',
    mimetype: 'image/jpeg',
  });
  assert.equal(sanitizedJpeg.format, 'jpeg');

  assert.throws(
    () =>
      validateBrandingImageUpload('logo', {
        buffer: transparentPng,
        originalname: 'logo.png',
        mimetype: 'image/jpeg',
      }),
    /divergente/i,
  );
  assert.throws(
    () =>
      validateBrandingImageUpload('logo', {
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
        originalname: 'logo.svg',
        mimetype: 'image/svg+xml',
      }),
    /conteúdo não permitido/i,
  );
  await assert.rejects(
    () =>
      decodeAndSanitizeBrandingImage('logo', {
        buffer: transparentPng.subarray(0, 40),
        originalname: 'truncated.png',
        mimetype: 'image/png',
      }),
    BadRequestException,
  );
});

test('MVP-16D.1 removing app_icon regenerates PWA variants from main logo; replacing logo preserves app_icon override', async () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const storeId = '22222222-2222-4222-8222-222222222222';
  const logoBuffer = await sharp({
    create: { width: 160, height: 160, channels: 4, background: { r: 180, g: 35, b: 24, alpha: 1 } },
  })
    .png()
    .toBuffer();

  const uploadedPaths: string[] = [];
  const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];
  let currentRow: Record<string, unknown> = {
    tenant_id: tenantId,
    store_id: storeId,
    logo_path: `${tenantId}/${storeId}/logo/main-logo.png`,
    app_icon_path: `${tenantId}/${storeId}/app_icon/custom-icon.png`,
    background_color: '#FFFBF7',
    surface_color: '#FFFFFF',
    primary_color: '#B42318',
    updated_at: '2026-12-02T00:00:00.000Z',
  };

  const chain = (res: unknown) => {
    const q: any = {
      select: () => q,
      eq: () => q,
      is: () => q,
      or: () => q,
      limit: () => q,
      upsert: async () => res,
      insert: async () => res,
      update: () => q,
      maybeSingle: async () => res,
      then: (resolve: (v: unknown) => void) => Promise.resolve(res).then(resolve),
    };
    return q;
  };

  const service = new BrandingService({
    getAdminClient: () => ({
      storage: {
        from: () => ({
          download: async () => ({
            data: new Blob([new Uint8Array(logoBuffer)], { type: 'image/png' }),
            error: null,
          }),
          upload: async (path: string) => {
            uploadedPaths.push(path);
            return { error: null };
          },
          remove: async () => ({ error: null }),
          getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn.example/${p}` } }),
        }),
      },
      from: (table: string) => {
        if (table === 'tenants') {
          return chain({ data: { id: tenantId, name: 'Biz', slug: 'biz', status: 'active' }, error: null });
        }
        if (table === 'stores') {
          return chain({ data: { id: storeId, tenant_id: tenantId, name: 'Store', slug: 'store', status: 'active' }, error: null });
        }
        if (table === 'store_branding') {
          return chain({ data: currentRow, error: null });
        }
        return chain({ data: null, error: null });
      },
      rpc: async (fn: string, params: Record<string, unknown>) => {
        rpcCalls.push({ fn, params });
        if (fn === 'set_store_branding_asset_atomic' || fn === 'set_store_branding_asset_cas') {
          const slot = params.p_slot as string;
          if (slot === 'app_icon' && params.p_object_path === null) {
            currentRow = { ...currentRow, app_icon_path: null };
          }
          return { data: { obsoletePaths: [] }, error: null };
        }
        return { data: null, error: null };
      },
    }),
  } as never);

  // 1) Replacing logo while app_icon override exists MUST NOT regenerate PWA paths (p_pwa_paths === null)
  await service.uploadAsset(tenantId, storeId, 'u-1', 'logo', {
    buffer: logoBuffer,
    originalname: 'new-logo.png',
    mimetype: 'image/png',
  });
  const logoRpc = rpcCalls.find((c) => (c.fn === 'set_store_branding_asset_cas' || c.fn === 'set_store_branding_asset_atomic') && c.params.p_slot === 'logo');
  assert.ok(logoRpc);
  assert.equal(logoRpc.params.p_pwa_paths, null, 'Replacing logo must preserve existing app_icon override');

  // 2) Removing app_icon while logo_path exists MUST regenerate all 4 PWA variants from logo_path
  uploadedPaths.length = 0;
  await service.removeAsset(tenantId, storeId, 'u-1', 'app_icon');
  const removeRpc = rpcCalls.find((c) => (c.fn === 'set_store_branding_asset_cas' || c.fn === 'set_store_branding_asset_atomic') && c.params.p_slot === 'app_icon');
  assert.ok(removeRpc);
  const pwaPaths = removeRpc.params.p_pwa_paths as Record<string, string>;
  assert.ok(pwaPaths && pwaPaths['192'] && pwaPaths['512'] && pwaPaths.maskable && pwaPaths.apple);
  assert.equal(uploadedPaths.length, 4, 'Must upload 4 regenerated PNG PWA variants from main logo');
});

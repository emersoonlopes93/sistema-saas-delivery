import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { storeBrandingUpdateSchema } from '@saas/contracts';
import { validateBrandingImageUpload } from './core/security/image-upload.validator.js';
import { BrandingService } from './modules/stores/branding.service.js';
import { ConsumerAuthGuard } from './modules/consumer-portal/consumer-auth.guard.js';
import { ConsumerAuthService } from './modules/consumer-portal/consumer-auth.service.js';
import { ConsumerPortalService } from './modules/consumer-portal/consumer-portal.service.js';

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
    () => guardRevoked.canActivate(makeContext({ authorization: 'Bearer tok.en.1' }).ctx),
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
  const { req, ctx } = makeContext({ authorization: 'Bearer tok.en.1' });
  assert.equal(await guardOk.canActivate(ctx), true);
  assert.equal(req.consumer.id, 'ca-1');
  assert.equal(req.tenant, undefined);
  assert.equal(req.store, undefined);
  assert.equal(req.user, undefined);
});

test('ConsumerAuthService prevents open redirects and account enumeration on forgotPassword', async () => {
  const config = {
    get: (k: string) => {
      if (k === 'STOREFRONT_URL') return 'https://cardapio-pedehub.vercel.app';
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
  const svc = new ConsumerAuthService({ getAnonClient: () => anon, getAdminClient: () => ({}) } as never, config as never);

  assert.throws(
    () => svc.validateSafeRedirectTo('https://evil.example.com/phish'),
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

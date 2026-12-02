import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { BrandingService } from './modules/stores/branding.service.js';
import {
  decodeAndSanitizeBrandingImage,
} from './core/security/image-upload.validator.js';

async function makePng(r: number, g: number, b: number, alpha = 1, w = 128, h = 128): Promise<Buffer> {
  return sharp({
    create: { width: w, height: h, channels: 4, background: { r, g, b, alpha } },
  })
    .png()
    .toBuffer();
}

function createFakeSupabase(initialRow: Record<string, any>, initialFiles: Record<string, Buffer>) {
  const row: Record<string, any> = { ...initialRow };
  const files = new Map<string, Buffer>(Object.entries(initialFiles));
  const removedPaths: string[] = [];
  let onBeforeRemoveRpc: (() => Promise<void>) | null = null;

  const db = {
    storage: {
      from: (_bucket: string) => ({
        download: async (path: string) => {
          const buf = files.get(path);
          if (!buf) return { data: null, error: { message: 'not_found' } };
          return { data: new Blob([new Uint8Array(buf)]), error: null };
        },
        upload: async (path: string, buf: Buffer) => {
          files.set(path, Buffer.from(buf));
          return { data: { path }, error: null };
        },
        remove: async (paths: string[]) => {
          for (const p of paths) {
            removedPaths.push(p);
            files.delete(p);
          }
          return { data: [], error: null };
        },
        getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn.local/${p}` } }),
      }),
    },
    from: (table: string) => {
      if (table === 'store_branding') {
        const filters: Record<string, any> = {};
        const query: any = {
          select: () => query,
          eq: (k: string, v: any) => {
            filters[k] = v;
            return query;
          },
          maybeSingle: async () => {
            if (filters.tenant_id && filters.tenant_id !== row.tenant_id) return { data: null, error: null };
            if (filters.store_id && filters.store_id !== row.store_id) return { data: null, error: null };
            return { data: { ...row }, error: null };
          },
        };
        return query;
      }
      if (table === 'stores') {
        const query: any = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () => ({
            data: { id: row.store_id, tenant_id: row.tenant_id, name: 'Loja Oficial', slug: 'loja-oficial' },
            error: null,
          }),
        };
        return query;
      }
      if (table === 'tenants') {
        const query: any = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () => ({ data: { name: 'Tenant Oficial', slug: 'tenant-oficial' }, error: null }),
        };
        return query;
      }
      if (table === 'store_branding_cleanup') {
        return {
          upsert: async () => ({ error: null }),
          insert: async () => ({ error: null }),
          delete: () => ({ eq: () => ({ eq: () => ({ in: async () => ({ error: null }) }) }) }),
        };
      }
      return {
        insert: () => ({ then: (cb: () => void) => cb() }),
      };
    },
    rpc: async (fn: string, params: Record<string, any>) => {
      if (fn !== 'set_store_branding_asset_atomic') return { data: null, error: { message: 'unknown_rpc' } };
      if (params.p_slot === 'app_icon' && params.p_object_path === null && onBeforeRemoveRpc) {
        const hook = onBeforeRemoveRpc;
        onBeforeRemoveRpc = null;
        await hook();
      }
      const obsoletePaths: string[] = [];
      const col = params.p_slot === 'logo' ? 'logo_path' : `${params.p_slot}_path`;
      if (row[col] && row[col] !== params.p_object_path) {
        obsoletePaths.push(row[col]);
      }
      row[col] = params.p_object_path;
      if (params.p_pwa_paths) {
        for (const [k, field] of [
          ['192', 'pwa_icon_192_path'],
          ['512', 'pwa_icon_512_path'],
          ['maskable', 'pwa_icon_maskable_path'],
          ['apple', 'pwa_icon_apple_path'],
        ] as const) {
          if (row[field] && row[field] !== params.p_pwa_paths[k]) {
            obsoletePaths.push(row[field]);
          }
          row[field] = params.p_pwa_paths[k] || null;
        }
      }
      return { data: { obsoletePaths: obsoletePaths.filter(Boolean) }, error: null };
    },
  };

  return {
    db,
    row,
    files,
    removedPaths,
    setBeforeRemoveRpc(fn: () => Promise<void>) {
      onBeforeRemoveRpc = fn;
    },
  };
}

test('MVP-16D.1 BrandingService.removeAsset: pre/post-commit CAS prevents stale PWA variants when logo changes concurrently', async () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const storeId = '22222222-2222-4222-8222-222222222222';
  const actorId = '33333333-3333-4333-8333-333333333333';

  const logo1 = await makePng(220, 40, 40);
  const logo2 = await makePng(20, 180, 70);
  const appIcon = await makePng(30, 30, 220);

  const logo1Path = `${tenantId}/${storeId}/logo/logo-1.png`;
  const appIconPath = `${tenantId}/${storeId}/app_icon/icon-1.png`;

  const fake = createFakeSupabase(
    {
      tenant_id: tenantId,
      store_id: storeId,
      logo_path: logo1Path,
      app_icon_path: appIconPath,
      surface_color: '#FFFFFF',
      primary_color: '#111111',
    },
    {
      [logo1Path]: logo1,
      [appIconPath]: appIcon,
    },
  );

  const svcA = new BrandingService({ getAdminClient: () => fake.db } as any);
  const svcB = new BrandingService({ getAdminClient: () => fake.db } as any);

  fake.setBeforeRemoveRpc(async () => {
    await svcB.uploadAsset(tenantId, storeId, actorId, 'logo', {
      buffer: logo2,
      originalname: 'logo2.png',
      mimetype: 'image/png',
    });
  });

  await svcA.removeAsset(tenantId, storeId, actorId, 'app_icon');

  assert.equal(fake.row.app_icon_path, null);
  assert.ok(fake.row.logo_path && fake.row.logo_path !== logo1Path);
  assert.ok(fake.row.pwa_icon_192_path);

  const pwaBuf = fake.files.get(fake.row.pwa_icon_192_path);
  assert.ok(pwaBuf);
  const stats = await sharp(pwaBuf).stats();
  const [r, g] = stats.channels.map((c) => c.mean);
  assert.ok(g > r, `Expected green-dominant PWA icon from logo-2, got r=${r}, g=${g}`);
});

test('MVP-16D.1 Image Sanitizer: preserves transparency & aspect ratio for PNG/WebP and handles JPEG', async () => {
  // Transparent PNG 300x150 (2:1)
  const pngTransparent = await makePng(10, 20, 30, 0, 300, 150);
  const resPng = await decodeAndSanitizeBrandingImage('logo', {
    buffer: pngTransparent,
    originalname: 'logo.png',
    mimetype: 'image/png',
  });
  const metaPng = await sharp(resPng.buffer).metadata();
  assert.equal(metaPng.hasAlpha, true);
  assert.equal(resPng.width / resPng.height, 2);

  // Transparent WebP 400x200 (2:1)
  const webpTransparent = await sharp({
    create: { width: 400, height: 200, channels: 4, background: { r: 0, g: 100, b: 200, alpha: 0 } },
  })
    .webp()
    .toBuffer();
  const resWebp = await decodeAndSanitizeBrandingImage('logo', {
    buffer: webpTransparent,
    originalname: 'logo.webp',
    mimetype: 'image/webp',
  });
  const metaWebp = await sharp(resWebp.buffer).metadata();
  assert.equal(metaWebp.hasAlpha, true);
  assert.equal(resWebp.width / resWebp.height, 2);

  // JPEG cover image 800x600
  const jpgBuf = await sharp({
    create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 120, b: 40 } },
  })
    .jpeg()
    .toBuffer();
  const resJpg = await decodeAndSanitizeBrandingImage('cover', {
    buffer: jpgBuf,
    originalname: 'burger.jpg',
    mimetype: 'image/jpeg',
  });
  assert.equal(resJpg.mimeType, 'image/jpeg');
  assert.equal(resJpg.width, 800);
  assert.equal(resJpg.height, 600);
});

test('MVP-16D.1 BrandingService: identity fallback when no custom branding vs override when customized', async () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const storeId = '22222222-2222-4222-8222-222222222222';
  const fake = createFakeSupabase(
    { tenant_id: tenantId, store_id: storeId, display_name: null },
    {},
  );
  const svc = new BrandingService({ getAdminClient: () => fake.db } as any);
  const fallbackRes = await svc.getStoreIdentityAndBrandingByIds(tenantId, storeId);
  assert.equal(fallbackRes.branding.hasCustomBranding, false);
  assert.equal(fallbackRes.branding.displayName, 'Loja Oficial');

  fake.row.display_name = 'Nome Customizado';
  const overrideRes = await svc.getStoreIdentityAndBrandingByIds(tenantId, storeId);
  assert.equal(overrideRes.branding.hasCustomBranding, true);
  assert.equal(overrideRes.branding.displayName, 'Nome Customizado');
});

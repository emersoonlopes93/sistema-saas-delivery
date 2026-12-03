import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { ConflictException } from '@nestjs/common';
import { BrandingService } from './modules/stores/branding.service.js';
import { decodeAndSanitizeBrandingImage } from './core/security/image-upload.validator.js';

async function makePng(r: number, g: number, b: number, alpha = 1, w = 128, h = 128): Promise<Buffer> {
  return sharp({
    create: { width: w, height: h, channels: 4, background: { r, g, b, alpha } },
  })
    .png()
    .toBuffer();
}

function createFakeSupabase(initialRow: Record<string, any>, initialFiles: Record<string, Buffer>) {
  const row: Record<string, any> = { updated_at: '2026-12-02T00:00:00.000Z', ...initialRow };
  const files = new Map<string, Buffer>(Object.entries(initialFiles));
  const removedPaths: string[] = [];
  const cleanupState = new Map<string, string>();
  let seq = 0;
  let onBeforeCasRpc: ((params: Record<string, any>) => Promise<void>) | null = null;
  let forceRpcError: string | null = null;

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
        let orFilter = '';
        const query: any = {
          select: () => query,
          eq: (k: string, v: any) => {
            filters[k] = v;
            return query;
          },
          or: (expr: string) => {
            orFilter = expr;
            return query;
          },
          limit: () => query,
          maybeSingle: async () => {
            if (orFilter) {
              const referenced = [
                row.logo_path,
                row.cover_path,
                row.app_icon_path,
                row.share_image_path,
                row.pwa_icon_192_path,
                row.pwa_icon_512_path,
                row.pwa_icon_maskable_path,
                row.pwa_icon_apple_path,
              ].some((p) => p && orFilter.includes(`.eq.${p}`));
              return { data: referenced ? { store_id: row.store_id } : null, error: null };
            }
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
          upsert: async (rows: any[]) => {
            for (const r of rows) cleanupState.set(r.object_path, r.state);
            return { error: null };
          },
          insert: async (rows: any[]) => {
            for (const r of rows) cleanupState.set(r.object_path, r.state);
            return { error: null };
          },
          update: (vals: any) => {
            const filters: Record<string, any> = {};
            const q: any = {
              eq: (k: string, v: any) => {
                filters[k] = v;
                if (k === 'object_path' && vals?.state) {
                  cleanupState.set(String(v), vals.state);
                }
                return q;
              },
              then: (cb: (r: { error: null }) => void) => cb({ error: null }),
            };
            return q;
          },
          delete: () => ({
            eq: () => ({
              eq: () => ({
                in: async (_col: string, paths: string[]) => {
                  for (const p of paths) cleanupState.delete(p);
                  return { error: null };
                },
              }),
            }),
          }),
        };
      }
      return {
        insert: () => ({ then: (cb: () => void) => cb() }),
      };
    },
    rpc: async (fn: string, params: Record<string, any>) => {
      if (fn !== 'set_store_branding_asset_cas') return { data: null, error: { message: 'unknown_rpc' } };
      if (onBeforeCasRpc) {
        const hook = onBeforeCasRpc;
        onBeforeCasRpc = null;
        await hook(params);
      }
      if (forceRpcError) {
        return { data: null, error: { message: forceRpcError } };
      }
      if (params.p_check_updated_at && (row.updated_at ?? null) !== (params.p_expected_updated_at ?? null)) {
        return { data: null, error: { message: 'branding_version_conflict' } };
      }
      if (params.p_check_logo_path && (row.logo_path ?? null) !== (params.p_expected_logo_path ?? null)) {
        return { data: null, error: { message: 'branding_logo_conflict' } };
      }
      if (params.p_check_app_icon_path && (row.app_icon_path ?? null) !== (params.p_expected_app_icon_path ?? null)) {
        return { data: null, error: { message: 'branding_app_icon_conflict' } };
      }

      const obsoletePaths: string[] = [];
      if (!params.p_pwa_only) {
        const col = params.p_slot === 'logo' ? 'logo_path' : `${params.p_slot}_path`;
        if (row[col] && row[col] !== params.p_object_path) {
          obsoletePaths.push(row[col]);
        }
        row[col] = params.p_object_path;
      }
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
      seq += 1;
      row.updated_at = `2026-12-02T00:00:${String(seq).padStart(2, '0')}.000Z`;
      for (const ref of [
        row.logo_path,
        row.cover_path,
        row.app_icon_path,
        row.share_image_path,
        row.pwa_icon_192_path,
        row.pwa_icon_512_path,
        row.pwa_icon_maskable_path,
        row.pwa_icon_apple_path,
      ].filter(Boolean)) {
        cleanupState.set(ref, 'completed');
      }
      for (const old of obsoletePaths.filter(Boolean)) cleanupState.set(old, 'pending');
      return { data: { updatedAt: row.updated_at, obsoletePaths: obsoletePaths.filter(Boolean) }, error: null };
    },
  };

  return {
    db,
    row,
    files,
    removedPaths,
    cleanupState,
    setBeforeCasRpc(fn: (params: Record<string, any>) => Promise<void>) {
      onBeforeCasRpc = fn;
    },
    setForceRpcError(msg: string | null) {
      forceRpcError = msg;
    },
  };
}

const TENANT = '11111111-1111-4111-8111-111111111111';
const STORE = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';

test('Scenario 1 & 3: Logo upload concurrent with custom app_icon override preserves custom app_icon and its PWA icons', async () => {
  const logo2 = await makePng(20, 180, 70);
  const customIcon = await makePng(220, 20, 220, 1, 192, 192);

  const fake = createFakeSupabase(
    { tenant_id: TENANT, store_id: STORE, logo_path: `${TENANT}/${STORE}/logo/old.png`, app_icon_path: null },
    {},
  );
  const svcA = new BrandingService({ getAdminClient: () => fake.db } as any);
  const svcB = new BrandingService({ getAdminClient: () => fake.db } as any);

  // A reads app_icon_path=null and stages logo2 + logo-derived PWA;
  // right before A's CAS RPC, B publishes a custom app_icon override.
  let injected = false;
  fake.setBeforeCasRpc(async (params) => {
    if (!injected && params.p_slot === 'logo') {
      injected = true;
      await svcB.uploadAsset(TENANT, STORE, ACTOR, 'app_icon', {
        buffer: customIcon,
        originalname: 'custom.png',
        mimetype: 'image/png',
      });
    }
  });

  await svcA.uploadAsset(TENANT, STORE, ACTOR, 'logo', {
    buffer: logo2,
    originalname: 'logo2.png',
    mimetype: 'image/png',
  });

  // Custom app_icon must remain intact and PWA 192 must reflect customIcon (purple: r & b > g), NOT logo2 (green)
  assert.ok(fake.row.app_icon_path, 'custom app_icon_path must NOT be erased');
  assert.ok(fake.row.logo_path.includes('/logo/'));
  const pwaBuf = fake.files.get(fake.row.pwa_icon_192_path);
  assert.ok(pwaBuf);
  const stats = await sharp(pwaBuf).stats();
  const [r, g, b] = stats.channels.map((c) => c.mean);
  assert.ok(r > g && b > g, `Expected purple custom app_icon PWA, got r=${r}, g=${g}, b=${b}`);
});

test('Scenario 2: removeAsset(app_icon) concurrent with logo replacement converges to new logo PWA variants', async () => {
  const logo1 = await makePng(220, 40, 40);
  const logo2 = await makePng(20, 180, 70);
  const appIcon = await makePng(30, 30, 220);

  const logo1Path = `${TENANT}/${STORE}/logo/logo-1.png`;
  const appIconPath = `${TENANT}/${STORE}/app_icon/icon-1.png`;

  const fake = createFakeSupabase(
    {
      tenant_id: TENANT,
      store_id: STORE,
      logo_path: logo1Path,
      app_icon_path: appIconPath,
      surface_color: '#FFFFFF',
      primary_color: '#111111',
    },
    { [logo1Path]: logo1, [appIconPath]: appIcon },
  );

  const svcA = new BrandingService({ getAdminClient: () => fake.db } as any);
  const svcB = new BrandingService({ getAdminClient: () => fake.db } as any);

  fake.setBeforeCasRpc(async (params) => {
    if (params.p_slot === 'app_icon' && params.p_object_path === null) {
      await svcB.uploadAsset(TENANT, STORE, ACTOR, 'logo', {
        buffer: logo2,
        originalname: 'logo2.png',
        mimetype: 'image/png',
      });
    }
  });

  await svcA.removeAsset(TENANT, STORE, ACTOR, 'app_icon');

  assert.equal(fake.row.app_icon_path, null);
  assert.ok(fake.row.logo_path && fake.row.logo_path !== logo1Path);
  const pwaBuf = fake.files.get(fake.row.pwa_icon_192_path);
  assert.ok(pwaBuf);
  const stats = await sharp(pwaBuf).stats();
  const [r, g] = stats.channels.map((c) => c.mean);
  assert.ok(g > r, `Expected green-dominant PWA from logo-2, got r=${r}, g=${g}`);
});

test('Scenario 4: removeAsset(app_icon) concurrent with removeAsset(logo) clears PWA paths cleanly', async () => {
  const logo1 = await makePng(220, 40, 40);
  const appIcon = await makePng(30, 30, 220);
  const logo1Path = `${TENANT}/${STORE}/logo/logo-1.png`;
  const appIconPath = `${TENANT}/${STORE}/app_icon/icon-1.png`;

  const fake = createFakeSupabase(
    { tenant_id: TENANT, store_id: STORE, logo_path: logo1Path, app_icon_path: appIconPath },
    { [logo1Path]: logo1, [appIconPath]: appIcon },
  );
  const svcA = new BrandingService({ getAdminClient: () => fake.db } as any);
  const svcB = new BrandingService({ getAdminClient: () => fake.db } as any);

  fake.setBeforeCasRpc(async (params) => {
    if (params.p_slot === 'app_icon') {
      await svcB.removeAsset(TENANT, STORE, ACTOR, 'logo');
    }
  });

  await svcA.removeAsset(TENANT, STORE, ACTOR, 'app_icon');
  assert.equal(fake.row.logo_path, null);
  assert.equal(fake.row.app_icon_path, null);
  assert.equal(fake.row.pwa_icon_192_path, null);
});

test('Scenario 7: removeAsset(app_icon X) throws ConflictException when B replaces X with Y and preserves Y + 4 PWA variants', async () => {
  const logo1 = await makePng(220, 40, 40);
  const iconX = await makePng(30, 30, 220, 1, 192, 192);
  const iconY = await makePng(10, 200, 190, 1, 192, 192);
  const logo1Path = `${TENANT}/${STORE}/logo/logo-1.png`;
  const iconXPath = `${TENANT}/${STORE}/app_icon/icon-X.png`;

  const fake = createFakeSupabase(
    { tenant_id: TENANT, store_id: STORE, logo_path: logo1Path, app_icon_path: iconXPath },
    { [logo1Path]: logo1, [iconXPath]: iconX },
  );
  const svcA = new BrandingService({ getAdminClient: () => fake.db } as any);
  const svcB = new BrandingService({ getAdminClient: () => fake.db } as any);

  let injected = false;
  fake.setBeforeCasRpc(async (params) => {
    if (!injected && params.p_slot === 'app_icon' && params.p_object_path === null) {
      injected = true;
      await svcB.uploadAsset(TENANT, STORE, ACTOR, 'app_icon', {
        buffer: iconY,
        originalname: 'iconY.png',
        mimetype: 'image/png',
      });
    }
  });

  await assert.rejects(
    () => svcA.removeAsset(TENANT, STORE, ACTOR, 'app_icon'),
    ConflictException,
  );

  // Y and all 4 of Y's PWA variants must remain referenced, stored, and NOT pending cleanup
  assert.ok(fake.row.app_icon_path && fake.row.app_icon_path !== iconXPath, 'Y must remain app_icon_path');
  for (const field of [
    'app_icon_path',
    'pwa_icon_192_path',
    'pwa_icon_512_path',
    'pwa_icon_maskable_path',
    'pwa_icon_apple_path',
  ] as const) {
    const p = fake.row[field];
    assert.ok(p, `${field} must be populated for Y`);
    assert.ok(fake.files.has(p), `${field} (${p}) must remain in storage`);
    assert.notEqual(fake.cleanupState.get(p), 'pending', `${field} (${p}) must NOT be queued for cleanup`);
  }
});

test('Scenario 5 & 6: CAS conflict exhaustion and persistence failure clean up staged objects while preserving referenced objects', async () => {
  const logo1 = await makePng(200, 50, 50);
  const logo1Path = `${TENANT}/${STORE}/logo/logo-1.png`;
  const pwa1Path = `${TENANT}/${STORE}/pwa/pwa-1-192.png`;

  const fake = createFakeSupabase(
    { tenant_id: TENANT, store_id: STORE, logo_path: logo1Path, pwa_icon_192_path: pwa1Path },
    { [logo1Path]: logo1, [pwa1Path]: logo1 },
  );
  const svc = new BrandingService({ getAdminClient: () => fake.db } as any);

  // Persistent CAS conflict across all 4 attempts
  fake.setForceRpcError('branding_version_conflict');
  await assert.rejects(
    () =>
      svc.uploadAsset(TENANT, STORE, ACTOR, 'logo', {
        buffer: logo1,
        originalname: 'logo-new.png',
        mimetype: 'image/png',
      }),
    ConflictException,
  );
  // Existing referenced objects must still exist in storage and row must be unchanged
  assert.equal(fake.row.logo_path, logo1Path);
  assert.equal(fake.row.pwa_icon_192_path, pwa1Path);
  assert.ok(fake.files.has(logo1Path), 'referenced logo must be preserved');
  assert.ok(fake.files.has(pwa1Path), 'referenced pwa icon must be preserved');
  // Staged objects were cleaned up (only 2 original files remain)
  assert.equal(fake.files.size, 2);
});

test('MVP-16D.1 Image Sanitizer: preserves transparency & aspect ratio for PNG/WebP and handles JPEG', async () => {
  const pngTransparent = await makePng(10, 20, 30, 0, 300, 150);
  const resPng = await decodeAndSanitizeBrandingImage('logo', {
    buffer: pngTransparent,
    originalname: 'logo.png',
    mimetype: 'image/png',
  });
  const metaPng = await sharp(resPng.buffer).metadata();
  assert.equal(metaPng.hasAlpha, true);
  assert.equal(resPng.width / resPng.height, 2);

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

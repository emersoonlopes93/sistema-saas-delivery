import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STORE_BRANDING_COLORS, type StoreBrandingPublic } from '@saas/contracts';
import {
  buildStoreBasePath,
  isAuthorizedBrandingAssetUrl,
  resolveBrandingIconCandidates,
  resolveBrandingVersionParam,
} from './pwa-branding.ts';

function makeBranding(overrides: Partial<StoreBrandingPublic> = {}): StoreBrandingPublic {
  return {
    displayName: 'Loja Teste',
    description: null,
    primaryColor: DEFAULT_STORE_BRANDING_COLORS.primaryColor,
    accentColor: DEFAULT_STORE_BRANDING_COLORS.accentColor,
    backgroundColor: DEFAULT_STORE_BRANDING_COLORS.backgroundColor,
    surfaceColor: DEFAULT_STORE_BRANDING_COLORS.surfaceColor,
    textColor: DEFAULT_STORE_BRANDING_COLORS.textColor,
    logoUrl: null,
    coverUrl: null,
    appIconUrl: null,
    appIconMime: null,
    pwaIconUrls: { '192': null, '512': null, maskable: null, apple: null },
    shareImageUrl: null,
    hasCustomBranding: false,
    updatedAt: null,
    ...overrides,
  };
}

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const STORE_A = '22222222-2222-4222-8222-222222222222';
const STORE_B = '33333333-3333-4333-8333-333333333333';

test('isAuthorizedBrandingAssetUrl allows trusted API self-hosted storage URL even when NEXT_PUBLIC_SUPABASE_URL differs or is unset', () => {
  const selfHostedUrl = `https://supabase.kigula.dpdns.org/storage/v1/object/public/store-branding/${TENANT_A}/${STORE_A}/pwa/icon-192.png`;

  // Without NEXT_PUBLIC_SUPABASE_URL, untrusted source is rejected, trusted API source is allowed
  assert.equal(
    isAuthorizedBrandingAssetUrl(selfHostedUrl, {
      expectedStoreId: STORE_A,
      trustedFromApi: false,
      nodeEnv: 'production',
      allowedOrigins: new Set(),
    }),
    false,
  );
  assert.equal(
    isAuthorizedBrandingAssetUrl(selfHostedUrl, {
      expectedStoreId: STORE_A,
      trustedFromApi: true,
      nodeEnv: 'production',
      allowedOrigins: new Set(['https://old-cloud-project.supabase.co']),
    }),
    true,
  );
});

test('isAuthorizedBrandingAssetUrl enforces HTTPS, public host, bucket path, and storeId isolation in production', () => {
  const validPath = `/storage/v1/object/public/store-branding/${TENANT_A}/${STORE_A}/app_icon/icon.png`;

  assert.equal(
    isAuthorizedBrandingAssetUrl(`http://supabase.kigula.dpdns.org${validPath}`, {
      expectedStoreId: STORE_A,
      trustedFromApi: true,
      nodeEnv: 'production',
    }),
    false,
  );
  assert.equal(
    isAuthorizedBrandingAssetUrl(`https://127.0.0.1${validPath}`, {
      expectedStoreId: STORE_A,
      trustedFromApi: true,
      nodeEnv: 'production',
    }),
    false,
  );
  assert.equal(
    isAuthorizedBrandingAssetUrl(`https://10.0.0.5${validPath}`, {
      expectedStoreId: STORE_A,
      trustedFromApi: true,
      nodeEnv: 'production',
    }),
    false,
  );
  assert.equal(
    isAuthorizedBrandingAssetUrl(`https://supabase.kigula.dpdns.org${validPath}`, {
      expectedStoreId: STORE_B,
      trustedFromApi: true,
      nodeEnv: 'production',
    }),
    false,
  );
  assert.equal(
    isAuthorizedBrandingAssetUrl(
      `https://supabase.kigula.dpdns.org/storage/v1/object/public/catalog-images/${TENANT_A}/${STORE_A}/logo/x.png`,
      {
        expectedStoreId: STORE_A,
        trustedFromApi: true,
        nodeEnv: 'production',
      },
    ),
    false,
  );
});

test('resolveBrandingVersionParam derives stable version from updatedAt or icon URLs', () => {
  assert.equal(resolveBrandingVersionParam(makeBranding()), '');
  assert.equal(
    resolveBrandingVersionParam(makeBranding({ updatedAt: '2026-12-11T04:00:00.000Z' })),
    '?v=2026-12-11T04%3A00%3A00.000Z',
  );

  const v1 = resolveBrandingVersionParam(
    makeBranding({ logoUrl: 'https://cdn.example/storage/v1/object/public/store-branding/a/b/logo/1.png' }),
  );
  const v2 = resolveBrandingVersionParam(
    makeBranding({ logoUrl: 'https://cdn.example/storage/v1/object/public/store-branding/a/b/logo/2.png' }),
  );
  assert.match(v1, /^\?v=[a-f0-9]{12}$/);
  assert.notEqual(v1, v2);
});

test('resolveBrandingIconCandidates orders pre-generated -> appIconUrl -> logoUrl without duplicates', () => {
  const candidates = resolveBrandingIconCandidates(
    makeBranding({
      pwaIconUrls: {
        '192': 'https://cdn.example/192.png',
        '512': null,
        maskable: null,
        apple: null,
      },
      appIconUrl: 'https://cdn.example/app.png',
      logoUrl: 'https://cdn.example/logo.png',
    }),
    '192',
  );

  assert.deepEqual(candidates, [
    { url: 'https://cdn.example/192.png', isPreGenerated: true },
    { url: 'https://cdn.example/app.png', isPreGenerated: false },
    { url: 'https://cdn.example/logo.png', isPreGenerated: false },
  ]);
  assert.equal(buildStoreBasePath('loja alfa', 'unidade 1'), '/menu/loja%20alfa/unidade%201');
});

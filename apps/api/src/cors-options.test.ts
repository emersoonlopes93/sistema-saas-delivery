import assert from 'node:assert/strict';
import test from 'node:test';
import { Controller, Get, Headers, Module, Param, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createCorsOptions } from './core/cors-options.js';

@Controller()
class CorsProbeHealthController {
  @Get('health')
  check() {
    return { status: 'ok' };
  }

  @Post('catalog/products/:productId/image')
  uploadProbe(
    @Param('productId') productId: string,
    @Headers('x-expected-updated-at') expectedUpdatedAt?: string,
  ) {
    return { ok: true, productId, expectedUpdatedAt: expectedUpdatedAt ?? null };
  }
}

@Module({ controllers: [CorsProbeHealthController] })
class CorsProbeModule {}

function checkOrigin(options: ReturnType<typeof createCorsOptions>, origin?: string): Promise<boolean> {
  const validator = options.origin;
  if (typeof validator !== 'function') throw new Error('Expected dynamic CORS origin validator.');
  return new Promise((resolve, reject) =>
    validator(origin ?? '', (error, allowed) => (error ? reject(error) : resolve(allowed === true))),
  );
}

test('CORS rejects arbitrary credentialed origins, suffix lookalikes and null, permitting local development only', async () => {
  const options = createCorsOptions({ NODE_ENV: 'development' });
  assert.equal(await checkOrigin(options, 'http://localhost:3000'), true);
  assert.equal(await checkOrigin(options, 'http://127.0.0.1:3000'), true);
  assert.equal(await checkOrigin(options, undefined), true);
  assert.equal(await checkOrigin(options, 'null'), false);
  assert.equal(await checkOrigin(options, 'https://attacker.example'), false);
  assert.equal(await checkOrigin(options, 'http://localhost:3000.attacker.example'), false);
  assert.equal(await checkOrigin(options, 'http://localhost:3002'), false);
});

test('CORS requires and enforces a strict production allowlist without wildcards or paths', async () => {
  assert.throws(() => createCorsOptions({ NODE_ENV: 'production' }), /CORS_ORIGINS/);
  assert.throws(() => createCorsOptions({ APP_ENV: 'production' }), /CORS_ORIGINS/);
  assert.throws(() => createCorsOptions({ NODE_ENV: 'production', CORS_ORIGINS: '   ' }), /CORS_ORIGINS/);
  assert.throws(() => createCorsOptions({ CORS_ORIGINS: '*' }), /CORS_ORIGINS/);
  assert.throws(() => createCorsOptions({ CORS_ORIGINS: 'https://*.dev.example' }), /wildcards/);
  assert.throws(() => createCorsOptions({ CORS_ORIGINS: 'https://user:pass@merchant.dev.example' }), /credentials/);
  assert.throws(() => createCorsOptions({ CORS_ORIGINS: 'https://merchant.dev.example/path' }), /origins only/);

  const options = createCorsOptions({
    NODE_ENV: 'production',
    CORS_ORIGINS: 'https://merchant.dev.example, https://backoffice.dev.example',
  });
  assert.equal(await checkOrigin(options, 'https://merchant.dev.example'), true);
  assert.equal(await checkOrigin(options, 'https://backoffice.dev.example'), true);
  assert.equal(await checkOrigin(options, 'https://merchant.dev.example.attacker.example'), false);
  assert.equal(await checkOrigin(options, 'https://evil-merchant.dev.example'), false);
  assert.equal(await checkOrigin(options, 'null'), false);
  assert.equal(await checkOrigin(options, 'https://other.example'), false);
});

test('HTTP runtime enforces CORS preflight, credentials, custom headers and clean shutdown', async () => {
  const moduleRef = await Test.createTestingModule({ imports: [CorsProbeModule] }).compile();
  const app = moduleRef.createNestApplication();
  app.enableShutdownHooks();
  app.setGlobalPrefix('api');
  app.enableCors(
    createCorsOptions({
      NODE_ENV: 'production',
      CORS_ORIGINS: 'https://merchant.dev.example',
    }),
  );
  await app.listen(0, '127.0.0.1');

  try {
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}/api`;

    const preflightAllowed = await fetch(`${baseUrl}/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://merchant.dev.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers':
          'Content-Type, Authorization, x-tenant-id, x-store-id, Idempotency-Key, x-idempotency-key, x-correlation-id, x-expected-updated-at',
      },
    });
    assert.equal(preflightAllowed.status, 204);
    assert.equal(preflightAllowed.headers.get('access-control-allow-origin'), 'https://merchant.dev.example');
    assert.equal(preflightAllowed.headers.get('access-control-allow-credentials'), 'true');
    const allowedHeaders = (preflightAllowed.headers.get('access-control-allow-headers') || '').toLowerCase();
    for (const expectedHeader of [
      'content-type',
      'authorization',
      'x-tenant-id',
      'x-store-id',
      'idempotency-key',
      'x-idempotency-key',
      'x-correlation-id',
      'x-expected-updated-at',
    ]) {
      assert.ok(allowedHeaders.includes(expectedHeader), `Missing header ${expectedHeader} in preflight`);
    }

    for (const deniedOrigin of ['https://merchant.dev.example.evil.com', 'https://attacker.example', 'null']) {
      const deniedPreflight = await fetch(`${baseUrl}/health`, {
        method: 'OPTIONS',
        headers: {
          Origin: deniedOrigin,
          'Access-Control-Request-Method': 'GET',
        },
      });
      assert.equal(deniedPreflight.headers.get('access-control-allow-origin'), null);

      const deniedGet = await fetch(`${baseUrl}/health`, {
        headers: { Origin: deniedOrigin },
      });
      assert.equal(deniedGet.headers.get('access-control-allow-origin'), null);
    }

    const noOriginHealth = await fetch(`${baseUrl}/health`);
    assert.equal(noOriginHealth.status, 200);
    assert.deepEqual(await noOriginHealth.json(), { status: 'ok' });
    assert.equal(noOriginHealth.headers.get('access-control-allow-origin'), null);

    // Product image upload preflight + POST with x-expected-updated-at from https://pedehub.vercel.app
    const productPreflight = await fetch(`${baseUrl}/catalog/products/11111111-1111-4111-8111-111111111111/image`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://merchant.dev.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,x-tenant-id,x-store-id,x-expected-updated-at',
      },
    });
    assert.equal(productPreflight.status, 204);
    assert.ok(
      (productPreflight.headers.get('access-control-allow-headers') || '')
        .toLowerCase()
        .includes('x-expected-updated-at'),
    );

    const form = new FormData();
    form.append('image', new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }), 'test.png');
    const productPost = await fetch(`${baseUrl}/catalog/products/11111111-1111-4111-8111-111111111111/image`, {
      method: 'POST',
      headers: {
        Origin: 'https://merchant.dev.example',
        Authorization: 'Bearer test-token',
        'x-tenant-id': '22222222-2222-4222-8222-222222222222',
        'x-store-id': '33333333-3333-4333-8333-333333333333',
        'x-expected-updated-at': '2026-12-02T00:00:00.000Z',
      },
      body: form,
    });
    assert.equal(productPost.status, 201);
    assert.equal(productPost.headers.get('access-control-allow-origin'), 'https://merchant.dev.example');
    assert.deepEqual(await productPost.json(), {
      ok: true,
      productId: '11111111-1111-4111-8111-111111111111',
      expectedUpdatedAt: '2026-12-02T00:00:00.000Z',
    });
  } finally {
    await app.close();
  }
});

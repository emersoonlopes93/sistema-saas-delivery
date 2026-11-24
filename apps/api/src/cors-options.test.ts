import assert from 'node:assert/strict';
import test from 'node:test';
import { Controller, Get, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createCorsOptions } from './core/cors-options.js';

@Controller('health')
class CorsProbeHealthController {
  @Get()
  check() {
    return { status: 'ok' };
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
        'Access-Control-Request-Headers': 'Content-Type, Authorization, x-tenant-id, x-store-id, Idempotency-Key, x-idempotency-key',
      },
    });
    assert.equal(preflightAllowed.status, 204);
    assert.equal(preflightAllowed.headers.get('access-control-allow-origin'), 'https://merchant.dev.example');
    assert.equal(preflightAllowed.headers.get('access-control-allow-credentials'), 'true');
    const allowedHeaders = (preflightAllowed.headers.get('access-control-allow-headers') || '').toLowerCase();
    for (const expectedHeader of ['content-type', 'authorization', 'x-tenant-id', 'x-store-id', 'idempotency-key', 'x-idempotency-key']) {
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
  } finally {
    await app.close();
  }
});

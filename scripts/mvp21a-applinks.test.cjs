const test = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

test('Android association and callback headers are scoped to the approved DEV app', async () => {
  const web = resolve(__dirname, '../apps/merchant-web');
  const association = JSON.parse(await readFile(resolve(web, 'public/.well-known/assetlinks.json'), 'utf8'));
  assert.deepEqual(association[0].relation, ['delegate_permission/common.handle_all_urls']);
  assert.equal(association[0].target.package_name, 'com.pedehub.gestor.dev');
  assert.deepEqual(association[0].target.sha256_cert_fingerprints, ['D2:A8:72:9C:9C:55:B7:C0:04:F3:91:2E:2B:32:30:B1:74:4D:3D:EB:33:A9:CD:48:02:2B:27:E4:EC:C6:FD:8F']);
  const { default: config } = await import(pathToFileURL(resolve(web, 'next.config.mjs')).href);
  const rules = await config.headers();
  const rule = rules.at(-1);
  assert.equal(rule.source, '/mobile/auth/callback');
  const headers = Object.fromEntries(rule.headers.map(h => [h.key.toLowerCase(), h.value]));
  assert.equal(headers['referrer-policy'], 'no-referrer');
  assert.match(headers['cache-control'], /no-store/);
  assert.match(headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(headers['content-security-policy'], /script-src 'sha256-/);
});

const { defineConfig } = require('@playwright/test');
const path = require('node:path');

const root = __dirname;

throw new Error('Remote-backed merchant E2E is disabled during local MVP P0. Use the disposable local harness configs until its local replacement is implemented.');

module.exports = defineConfig({
  testDir: './apps/merchant-web/e2e',
  workers: 1,
  timeout: 180000,
  expect: { timeout: 15000 },
  reporter: 'list',
  use: { browserName: 'chromium', channel: 'msedge', headless: true },
  webServer: [
    {
      command: 'node dist/main.js',
      cwd: path.join(root, 'apps/api'),
      url: 'http://127.0.0.1:3001/api/health',
      // Real database transactional RPC (publish_catalog_product) on DEV PostgreSQL.
      // Strict fail-closed: ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH is explicitly set to 'false'
      // to override any inherited environment variable and ensure zero fallback.
      env: { ...process.env, NODE_ENV: 'test', ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'false' },
      timeout: 60000,
      reuseExistingServer: false,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      command: 'node node_modules/next/dist/bin/next start -p 3000',
      cwd: path.join(root, 'apps/merchant-web'),
      url: 'http://127.0.0.1:3000/login',
      timeout: 60000,
      reuseExistingServer: false,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});

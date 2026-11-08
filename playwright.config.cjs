const { defineConfig } = require('@playwright/test');
const path = require('node:path');

const root = __dirname;
const reuseServer = process.env.PLAYWRIGHT_REUSE_SERVER === 'true';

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
      // E2E run with REAL database transactional RPC (publish_catalog_product).
      // Fallback is disabled: publication runs 100% atomically against DEV PostgreSQL.
      env: { NODE_ENV: 'test', ...process.env },
      timeout: 60000,
      reuseExistingServer: reuseServer,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      command: 'node node_modules/next/dist/bin/next start -p 3000',
      cwd: path.join(root, 'apps/merchant-web'),
      url: 'http://127.0.0.1:3000/login',
      timeout: 60000,
      reuseExistingServer: reuseServer,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});

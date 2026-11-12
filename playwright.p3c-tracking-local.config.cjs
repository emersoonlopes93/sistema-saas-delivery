const { defineConfig } = require('@playwright/test');
const path = require('node:path');

module.exports = defineConfig({
  testDir: './apps/storefront/e2e',
  testMatch: 'p3c-customer-tracking.spec.cjs',
  workers: 1,
  timeout: 240000,
  expect: { timeout: 30000 },
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel: 'msedge',
    headless: true,
    actionTimeout: 20000,
  },
  webServer: [
    {
      command: 'node node_modules/next/dist/bin/next dev -p 3002',
      cwd: path.join(__dirname, 'apps/storefront'),
      url: 'http://127.0.0.1:3002/api/health',
      timeout: 90000,
      reuseExistingServer: false,
    },
  ],
});


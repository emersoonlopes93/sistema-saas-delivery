const { defineConfig } = require('@playwright/test');
const path = require('node:path');

module.exports = defineConfig({
  testDir: './apps/merchant-web/e2e',
  testMatch: 'mvp09-marketing-crm-loyalty.spec.cjs',
  workers: 1,
  timeout: 240000,
  expect: { timeout: 30000 },
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel: 'msedge',
    headless: true,
    actionTimeout: 60000,
  },
  webServer: [
    {
      command: 'node node_modules/next/dist/bin/next dev -p 3000',
      cwd: path.join(__dirname, 'apps/merchant-web'),
      url: 'http://127.0.0.1:3000/login',
      timeout: 180000,
      reuseExistingServer: false,
    },
  ],
});


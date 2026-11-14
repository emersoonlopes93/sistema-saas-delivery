const { defineConfig } = require('@playwright/test');
const path = require('node:path');

module.exports = defineConfig({
  testDir: './apps/merchant-web/e2e',
  testMatch: 'mvp10-integrations-99food.spec.cjs',
  workers: 1,
  timeout: 600000,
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


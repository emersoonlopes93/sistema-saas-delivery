const { defineConfig } = require('@playwright/test');
const path = require('node:path');

module.exports = defineConfig({
  testDir: './apps/merchant-web/e2e',
  testMatch: 'mvp13c-pix-panel-disabled.spec.cjs',
  workers: 1,
  timeout: 60000,
  expect: { timeout: 10000 },
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel: 'msedge',
    headless: true,
    baseURL: 'http://127.0.0.1:3014',
  },
  webServer: [
    {
      command: 'node node_modules/next/dist/bin/next start -p 3014 -H 127.0.0.1',
      cwd: path.join(__dirname, 'apps/merchant-web'),
      url: 'http://127.0.0.1:3014/login',
      timeout: 60000,
      reuseExistingServer: false,
    },
  ],
});

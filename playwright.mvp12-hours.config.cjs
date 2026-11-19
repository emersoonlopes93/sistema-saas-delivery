const { defineConfig } = require('@playwright/test');
const path = require('node:path');
module.exports = defineConfig({
  testDir: './apps/merchant-web/e2e',
  testMatch: 'mvp12-operating-hours.spec.cjs',
  workers: 1,
  timeout: 180000,
  expect: { timeout: 30000 },
  reporter: 'list',
  use: { browserName: 'chromium', channel: 'msedge', headless: true, actionTimeout: 20000 },
  webServer: [
    { command: 'node node_modules/next/dist/bin/next dev -p 3000', cwd: path.join(__dirname, 'apps/merchant-web'), url: 'http://127.0.0.1:3000/login', timeout: 90000, reuseExistingServer: false },
    { command: 'node node_modules/next/dist/bin/next dev -p 3002', cwd: path.join(__dirname, 'apps/storefront'), url: 'http://127.0.0.1:3002/api/health', timeout: 90000, reuseExistingServer: false },
  ],
});

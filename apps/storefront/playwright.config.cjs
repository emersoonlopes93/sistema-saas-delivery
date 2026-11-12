const { defineConfig } = require('@playwright/test');

const root = require('node:path').resolve(__dirname, '../..');

throw new Error('Remote-backed storefront E2E is disabled during local MVP P0. Use the disposable local harness configs until its local replacement is implemented.');

module.exports = defineConfig({
  testDir: './e2e',
  workers: 1,
  reporter: [
    ['list'],
    ['json', { outputFile: '../../test-results/phase-03b/reports/playwright-results.json' }],
    ['html', { open: 'never', outputFolder: '../../test-results/phase-03b/reports/html' }],
  ],
  timeout: 180000,
  use: { browserName: 'chromium', channel: 'msedge', headless: true },
  webServer: [
    { command: 'node dist/main.js', cwd: `${root}/apps/api`, url: 'http://127.0.0.1:3001/api/health', timeout: 30000, reuseExistingServer: true },
    { command: 'node node_modules/next/dist/bin/next start -p 3000', cwd: `${root}/apps/merchant-web`, url: 'http://127.0.0.1:3000/orders', timeout: 30000, reuseExistingServer: true },
    { command: 'node node_modules/next/dist/bin/next start -p 3002', cwd: `${root}/apps/storefront`, url: 'http://127.0.0.1:3002/api/health', timeout: 30000, reuseExistingServer: true },
  ],
});

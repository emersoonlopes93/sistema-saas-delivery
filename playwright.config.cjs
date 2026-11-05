const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: './apps/merchant-web/e2e',
  workers: 1,
  reporter: 'list',
  use: { browserName: 'chromium', channel: 'msedge', headless: true },
});

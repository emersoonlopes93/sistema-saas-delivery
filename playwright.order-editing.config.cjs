const { defineConfig } = require('@playwright/test');
const path = require('node:path');

module.exports = defineConfig({
  testDir: './apps/merchant-web/e2e',
  testMatch: 'order-editing-marketplace-ops.spec.cjs',
  workers: 1,
  timeout: 120000,
  expect: { timeout: 15000 },
  reporter: 'list',
  use: {
    browserName: 'chromium',
    serviceWorkers: 'block',
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } }
      : process.env.CI
        ? {}
        : { channel: 'msedge' }),
    headless: true,
    baseURL: 'http://127.0.0.1:3018',
  },
  webServer: [
    {
      command: 'node scripts/h6-ui-auth-stub.cjs',
      url: 'http://127.0.0.1:3998/health',
      reuseExistingServer: true,
    },
    {
      command: 'node node_modules/next/dist/bin/next dev -p 3018 -H 127.0.0.1',
      cwd: path.join(__dirname, 'apps/merchant-web'),
      url: 'http://127.0.0.1:3018/login',
      timeout: 180000,
      reuseExistingServer: false,
      env: {
        NEXT_PUBLIC_API_URL: 'http://127.0.0.1:3999/api',
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:3998',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'isolated-ui-test-key',
        NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
      },
    },
  ],
});
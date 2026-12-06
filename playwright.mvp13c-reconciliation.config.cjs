const { defineConfig } = require('@playwright/test');
const path = require('node:path');

module.exports = defineConfig({
  testDir: './apps/merchant-web/e2e',
  testMatch: 'mvp13c-pix-reconciliation.spec.cjs',
  workers: 1,
  timeout: 90000,
  expect: { timeout: 15000 },
  reporter: 'list',
  use: {
    browserName: 'chromium',
    // This suite owns every HTTP response via page.route. PWA/SW behavior has a
    // separate browser suite; a controller-change reload would escape the held requests here.
    serviceWorkers: 'block',
    ...(process.env.CI ? {} : { channel: 'msedge' }),
    headless: true,
    baseURL: 'http://127.0.0.1:3013',
  },
  webServer: [
    {
      command: 'node scripts/h6-ui-auth-stub.cjs',
      url: 'http://127.0.0.1:3998/health',
      reuseExistingServer: false,
    },
    {
      command: 'node node_modules/next/dist/bin/next start -p 3013 -H 127.0.0.1',
      cwd: path.join(__dirname, 'apps/merchant-web'),
      url: 'http://127.0.0.1:3013/login',
      timeout: 180000,
      reuseExistingServer: false,
      env: {
        NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED: 'true',
        NEXT_PUBLIC_API_URL: 'http://127.0.0.1:3999/api',
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:3998',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'isolated-ui-test-key',
        NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
      },
    },
  ],
});

const { defineConfig } = require('@playwright/test');
const path = require('node:path');

module.exports = defineConfig({
  testDir: './apps/merchant-web/e2e',
  testMatch: 'mvp10-5-99food-financial.spec.cjs',
  workers: 1,
  timeout: 90000,
  expect: { timeout: 15000 },
  reporter: 'list',
  use: {
    browserName: 'chromium',
    serviceWorkers: 'block',
    ...(process.env.CI ? {} : { channel: 'msedge' }),
    headless: true,
    baseURL: 'http://127.0.0.1:3014',
  },
  webServer: [
    {
      command: 'node node_modules/next/dist/bin/next dev -p 3014 -H 127.0.0.1',
      cwd: path.join(__dirname, 'apps/merchant-web'),
      url: 'http://127.0.0.1:3014/login',
      timeout: 180000,
      reuseExistingServer: false,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: '',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
        NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
        NEXT_PUBLIC_API_URL: 'http://127.0.0.1:3014/api',
      },
    },
  ],
});


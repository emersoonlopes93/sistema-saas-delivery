const { defineConfig } = require('@playwright/test');
const path = require('node:path');

module.exports = defineConfig({
  testDir: './apps/platform-admin/e2e',
  testMatch: 'mvp15-control-plane.spec.cjs',
  workers: 1,
  timeout: 180000,
  expect: { timeout: 30000 },
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel: 'msedge',
    headless: true,
    baseURL: 'http://127.0.0.1:3015',
  },
  webServer: [
    {
      command: 'node node_modules/next/dist/bin/next dev -p 3015 -H 127.0.0.1',
      cwd: path.join(__dirname, 'apps/platform-admin'),
      url: 'http://127.0.0.1:3015/login',
      timeout: 180000,
      reuseExistingServer: false,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: '',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
        NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
        NEXT_PUBLIC_API_URL: 'http://127.0.0.1:3015/api',
      },
    },
    {
      command: 'node node_modules/next/dist/bin/next dev -p 3016 -H 127.0.0.1',
      cwd: path.join(__dirname, 'apps/merchant-web'),
      url: 'http://127.0.0.1:3016/login',
      timeout: 180000,
      reuseExistingServer: false,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: '',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
        NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
        NEXT_PUBLIC_API_URL: 'http://127.0.0.1:3016/api',
      },
    },
  ],
});

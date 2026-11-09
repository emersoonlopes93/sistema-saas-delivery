const { defineConfig } = require('@playwright/test');
module.exports=defineConfig({
  testDir:'./apps/merchant-web/e2e',testMatch:'delivery-areas-ui.spec.cjs',workers:1,
  timeout:90000,expect:{timeout:15000},reporter:'list',
  use:{browserName:'chromium',channel:'msedge',headless:true},
  webServer:{command:'node node_modules/next/dist/bin/next start -p 3000',cwd:require('node:path').join(__dirname,'apps/merchant-web'),url:'http://127.0.0.1:3000/login',timeout:60000,reuseExistingServer:false},
});

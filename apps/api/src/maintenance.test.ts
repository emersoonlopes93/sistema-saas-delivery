import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertMaintenanceConfiguration, createMaintenanceMiddleware, maintenanceWorkerFlags } from './core/security/maintenance.js';

function safe() {
  return { NODE_ENV: 'production', APP_ENV: 'dev', ONLINE_PIX_ENVIRONMENT: 'sandbox', MAINTENANCE_MODE: 'true', EXTERNAL_OPERATIONS_BLOCKED: 'true',
    ...Object.fromEntries(maintenanceWorkerFlags.map(name => [name, 'false'])) };
}
test('maintenance fails startup with unsafe or unspecified worker configuration', () => {
  assert.doesNotThrow(() => assertMaintenanceConfiguration(safe()));
  for (const flag of maintenanceWorkerFlags) {
    assert.throws(() => assertMaintenanceConfiguration({ ...safe(), [flag]: 'true' }));
    assert.throws(() => assertMaintenanceConfiguration({ ...safe(), [flag]: undefined }));
  }
  assert.throws(() => assertMaintenanceConfiguration({ ...safe(), APP_ENV: 'production' }));
  assert.throws(() => assertMaintenanceConfiguration({ MAINTENANCE_MODE: 'yes' }));
});
test('maintenance blocks direct requests, OAuth GET and webhooks without acknowledging discarded events', () => {
  const middleware = createMaintenanceMiddleware(safe());
  for (const path of ['/api/public/payments/webhooks/mercado-pago', '/api/public/integrations/99food/webhook', '/api/payments/oauth/callback', '/api/health/ready/extra']) {
    for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'HEAD']) {
      let next = false, status = 0;
      const res = { setHeader() {}, status(n: number) { status = n; return this; }, json(body: any) { assert.equal(body.code, 'MAINTENANCE_MODE'); } };
      middleware({ path, method } as any, res as any, () => { next = true; });
      assert.equal(next, false); assert.equal(status, 503);
    }
  }
});
test('health GET remains available and default mode preserves previous routing', () => {
  for (const path of ['/api/health', '/api/health/live', '/api/health/ready', '/api/orders']) {
    let called = false;
    createMaintenanceMiddleware(safe())({ path, method: 'GET' } as any, {} as any, () => { called = true; });
    assert.equal(called, true);
  }
  let called = false;
  createMaintenanceMiddleware({})({ path: '/api/orders', method: 'POST' } as any, {} as any, () => { called = true; });
  assert.equal(called, true);
});
test('local read exception never authorizes order mutations',()=>{
  for(const method of ['POST','PUT','DELETE','PATCH']){
    let code=0;createMaintenanceMiddleware(safe())({path:'/api/orders',method} as any,{setHeader(){},status(n:number){code=n;return this},json(){}} as any,()=>assert.fail('write escaped'));
    assert.equal(code,503);
  }
});
test('external block persists after maintenance ends, including browser OAuth redirects',()=>{
 const env={...safe(),MAINTENANCE_MODE:'false'},middleware=createMaintenanceMiddleware(env);
 for(const path of ['/api/integrations/mercado-pago/oauth/authorize','/api/payments/online/pix/charges','/api/public/payments/webhooks/mercado-pago','/api/finance/marketplaces/99food','/api/public/orders/test-token/pix-charge','/api/platform/integrations/99food/financial']){
  let status=0;middleware({path,method:'GET'} as any,{setHeader(){},status(n:number){status=n;return this},json(body:any){assert.equal(body.code,'EXTERNAL_OPERATIONS_BLOCKED')}} as any,()=>assert.fail('external route escaped'));
  assert.equal(status,503);
 }
 let called=false;middleware({path:'/api/orders',method:'GET'} as any,{} as any,()=>{called=true});assert.equal(called,true);
});

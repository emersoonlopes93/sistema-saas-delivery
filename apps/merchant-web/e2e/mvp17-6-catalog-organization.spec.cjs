const { test, expect } = require('@playwright/test');

const MOCK_TENANT_ID = '11111111-1111-4111-8111-111111111111';
const MOCK_STORE_ID = '22222222-2222-4222-8222-222222222222';
const MOCK_USER_ID = '33333333-3333-4333-8333-333333333333';

async function setupMockMerchantSession(page, { role = 'owner' } = {}) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const mockToken = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub: MOCK_USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.local-only-signature`;

  const sessionObj = {
    access_token: mockToken,
    refresh_token: 'mock-refresh-token',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id: MOCK_USER_ID, email: 'gestor@pedehub.local' },
  };

  await page.context().addCookies([
    {
      name: 'sb-127-auth-token',
      value: 'base64-' + Buffer.from(JSON.stringify(sessionObj)).toString('base64url'),
      domain: '127.0.0.1',
      path: '/',
    },
  ]);

  await page.addInitScript(
    ({ tenantId, storeId, sessionJson }) => {
      localStorage.setItem('saas_tenant_id', tenantId);
      localStorage.setItem('saas_tenant_name', 'Hamburgueria Teste');
      localStorage.setItem('saas_tenant_slug', 'hamburgueria-teste');
      localStorage.setItem('saas_store_id', storeId);
      localStorage.setItem('saas_store_name', 'Unidade Centro');
      localStorage.setItem('saas_store_slug', 'unidade-centro');
      localStorage.setItem('sb-127-auth-token', sessionJson);
    },
    { tenantId: MOCK_TENANT_ID, storeId: MOCK_STORE_ID, sessionJson: JSON.stringify(sessionObj) },
  );

  await page.route('**/api/assistance/{session,context,edit-context}', (route) =>
    route.fulfill({ status: 204, body: '' }),
  );
  await page.route('**/auth/v1/user**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: MOCK_USER_ID, email: 'gestor@pedehub.local' }),
    }),
  );
  await page.route('**/api/onboarding/user-tenants', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        {
          tenantId: MOCK_TENANT_ID,
          tenantName: 'Hamburgueria Teste',
          tenantSlug: 'hamburgueria-teste',
          tenantStatus: 'active',
          role,
          stores: [
            {
              storeId: MOCK_STORE_ID,
              storeName: 'Unidade Centro',
              storeSlug: 'unidade-centro',
            },
          ],
        },
      ]),
    }),
  );
  await page.route('**/api/entitlements**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        activeModules: ['catalog', 'orders'],
      }),
    }),
  );
  await page.route('**/api/operating-hours/status**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'open', isPaused: false, manualOverride: 'none' }),
    }),
  );
  await page.route('**/api/notifications**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [], unreadCount: 0 }),
    }),
  );
  await page.route('**/api/catalog/import/capabilities**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        formats: { csv: true, xlsx: true, photoPdf: false },
        limits: {
          maxCsvBytes: 2097152,
          maxXlsxBytes: 5242880,
          maxMediaBytes: 10485760,
          maxMediaPdfPages: 10,
          maxRows: 500,
          maxColumns: 40,
        },
        mediaNotice:
          'A leitura automática por foto ou PDF ainda não está ativada neste ambiente.',
      }),
    }),
  );
  await page.route('**/api/catalog/import/history**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    }),
  );
}


test('organize categories with pointer, keyboard alternative and bulk archive on narrow screen', async({page})=>{
  await setupMockMerchantSession(page);
  const A='44444444-4444-4444-8444-444444444441',B='44444444-4444-4444-8444-444444444442';
  const row=(id,name,position)=>({id,name,position,status:'active',kind:'category',updated_at:'2026-12-26T12:00:00Z',item_count:2,category_name:null});
  let rows=[row(A,'Bebidas',0),row(B,'Lanches',0)];
  const changes=[];
  await page.route('**/api/catalog/categories/overview',r=>r.fulfill({json:{items:rows.map((x)=>({...x,active:x.status==='active',slug:x.name.toLowerCase(),description:null,default_product_kind:'simple',product_count:2})),counts:{total:4}}}));
  await page.route('**/api/catalog/organization?**',r=>r.fulfill({json:{items:rows,complete:true,canReorder:true,canManage:true,canCommercial:true}}));
  await page.route('**/api/catalog/organization/reorder',async r=>{
    const data=r.request().postDataJSON();changes.push(data);
    expect(data.expected).toEqual(rows.map(x=>x.id));
    rows=data.order.map((id,position)=>({...rows.find(x=>x.id===id),position}));
    await r.fulfill({json:{changed:2}});
  });
  let archived=0;
  await page.route('**/api/catalog/organization/actions',async r=>{
    const data=r.request().postDataJSON();
    for(const item of data.items){
      expect(item.action).toBe('archive');
      rows=rows.map(x=>x.id===item.id?{...x,status:'archived'}:x);
      archived++;
    }
    await r.fulfill({json:{results:data.items.map(item=>({id:item.id,ok:true}))}});
  });
  await page.setViewportSize({width:1280,height:900});
  await page.goto('/catalog/categories');
  await expect(page.getByRole('heading',{name:'Categorias',exact:true}).first()).toBeVisible();
  const source=page.getByRole('button',{name:'Arrastar Bebidas'});
  const target=page.locator(`[data-org-item="${B}"]`);
  await expect(source).toBeVisible();
  const s=await source.boundingBox(),t=await target.boundingBox();
  await page.mouse.move(s.x+s.width/2,s.y+s.height/2);
  await page.mouse.down();await page.mouse.move(t.x+t.width/2,t.y+t.height/2,{steps:8});await page.mouse.up();
  await expect.poll(()=>changes.length).toBe(1);
  await expect(page.getByText('Ordem salva no cardápio.')).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'Mover Bebidas para cima'}).click();
  await expect.poll(()=>changes.length).toBe(2);
  await expect(page.getByRole('checkbox',{name:'Selecionar 2 exibidos'})).toBeEnabled();
  await page.getByRole('checkbox',{name:'Selecionar 2 exibidos'}).check();
  await page.getByRole('button',{name:'Arquivar',exact:true}).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button',{name:'Confirmar',exact:true}).click();
  await expect.poll(()=>archived).toBe(2);
  await expect(page.getByText('2 de 2 itens alterados.')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
});

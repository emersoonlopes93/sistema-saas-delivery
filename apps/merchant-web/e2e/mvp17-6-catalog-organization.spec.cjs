const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIAG_DIR = process.env.MVP17_6_DIAG_DIR || path.join(os.tmpdir(), 'mvp17-6-catalog-diagnostics');

async function stabilizeResponsiveViewport(page, width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForFunction(
    ({ expectedWidth }) => {
      if (window.innerWidth !== expectedWidth) return false;
      const smMatches = window.matchMedia('(min-width: 640px)').matches;
      if (smMatches !== (expectedWidth >= 640)) return false;
      const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));
      if (links.length === 0 || links.some((l) => !l.sheet)) return false;
      if (document.fonts && document.fonts.status !== 'loaded') return false;
      const toolbar = document.querySelector('[data-testid="product-toolbar"]');
      if (toolbar) {
        const cs = window.getComputedStyle(toolbar);
        if (cs.display !== 'flex') return false;
        const expectedDir = expectedWidth < 640 ? 'column' : 'row';
        if (cs.flexDirection !== expectedDir) return false;
        const orderBtn = toolbar.querySelector(
          'button[aria-label="Ordenar categorias"], button[aria-label="Concluir ordenação"]',
        );
        if (orderBtn && orderBtn.parentElement && orderBtn.parentElement !== toolbar) {
          const rowCs = window.getComputedStyle(orderBtn.parentElement);
          if (expectedWidth < 640) {
            if (rowCs.display !== 'flex' || rowCs.flexWrap !== 'nowrap') return false;
          } else if (rowCs.display !== 'contents') {
            return false;
          }
        }
      }
      return true;
    },
    { expectedWidth: width },
    { timeout: 15000 },
  );
  // Wait until two consecutive animation frames produce identical bounding rects (layout & reflow settled)
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const snapshot = () => {
          const toolbar = document.querySelector('[data-testid="product-toolbar"]');
          if (!toolbar) return String(window.innerWidth);
          return Array.from(toolbar.querySelectorAll('button, summary, a'))
            .map((el) => {
              const r = el.getBoundingClientRect();
              return `${Math.round(r.x * 100)}:${Math.round(r.y * 100)}:${Math.round(r.width * 100)}:${Math.round(r.height * 100)}`;
            })
            .join('|');
        };
        let prev = snapshot();
        let stableFrames = 0;
        const step = () => {
          requestAnimationFrame(() => {
            const cur = snapshot();
            if (cur === prev) {
              stableFrames += 1;
              if (stableFrames >= 2) {
                resolve(true);
                return;
              }
            } else {
              prev = cur;
              stableFrames = 0;
            }
            step();
          });
        };
        step();
      }),
  );
}

async function captureCatalogLayoutDiagnostics(page, testInfo, tag) {
  try {
    fs.mkdirSync(DIAG_DIR, { recursive: true });
    const safeName = `${testInfo.title.replace(/[^a-z0-9]+/gi, '_').slice(0, 50)}_${tag}`;
    const pngPath = path.join(DIAG_DIR, `${safeName}.png`);
    const jsonPath = path.join(DIAG_DIR, `${safeName}.json`);
    await page.screenshot({ path: pngPath, fullPage: true }).catch(() => {});
    const dump = await page
      .evaluate(() => {
        const pickStyle = (el) => {
          if (!el) return null;
          const cs = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return {
            tag: el.tagName,
            ariaLabel: el.getAttribute('aria-label'),
            className: el.className,
            rect: { x: r.x, y: r.y, width: r.width, height: r.height, top: r.top, bottom: r.bottom },
            computed: {
              display: cs.display,
              flexDirection: cs.flexDirection,
              flexWrap: cs.flexWrap,
              order: cs.order,
              gap: cs.gap,
              rowGap: cs.rowGap,
              columnGap: cs.columnGap,
              height: cs.height,
              minHeight: cs.minHeight,
              width: cs.width,
              padding: cs.padding,
              fontSize: cs.fontSize,
            },
          };
        };
        const toolbar = document.querySelector('[data-testid="product-toolbar"]');
        const orderBtn = toolbar?.querySelector('button[aria-label="Ordenar categorias"], button[aria-label="Concluir ordenação"]');
        const selectBtn = toolbar?.querySelector('button[aria-label="Selecionar produtos"], button[aria-label="Concluir seleção"]');
        const moreSum = toolbar?.querySelector('summary[aria-label="Mais ações do cardápio"]');
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          smMediaMatches: window.matchMedia('(min-width: 640px)').matches,
          fontsStatus: document.fonts ? document.fonts.status : 'unsupported',
          stylesheets: Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map((l) => ({
            loaded: Boolean(l.sheet),
            href: l.getAttribute('href'),
          })),
          toolbar: pickStyle(toolbar),
          secondaryRow: pickStyle(orderBtn?.parentElement),
          orderButton: pickStyle(orderBtn),
          selectButton: pickStyle(selectBtn),
          moreSummary: pickStyle(moreSum),
        };
      })
      .catch((e) => ({ evalError: String(e) }));
    fs.writeFileSync(jsonPath, JSON.stringify(dump, null, 2));
    await testInfo.attach(`diagnostics-${tag}.json`, {
      body: Buffer.from(JSON.stringify(dump, null, 2), 'utf8'),
      contentType: 'application/json',
    });
  } catch {
    // Diagnostic helper must never mask the original test error
  }
}

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) {
    await captureCatalogLayoutDiagnostics(page, testInfo, 'afterEach-failure');
  }
});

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
  await stabilizeResponsiveViewport(page, 1280, 900);
  const source=page.getByRole('button',{name:'Arrastar Bebidas'});
  const target=page.locator(`[data-org-item="${B}"]`);
  await expect(source).toBeVisible();
  const s=await source.boundingBox(),t=await target.boundingBox();
  await page.mouse.move(s.x+s.width/2,s.y+s.height/2);
  await page.mouse.down();await page.mouse.move(t.x+t.width/2,t.y+t.height/2,{steps:8});await page.mouse.up();
  await expect.poll(()=>changes.length).toBe(1);
  await expect(page.getByText('Ordem salva no cardápio.')).toBeVisible();
  await stabilizeResponsiveViewport(page, 390, 844);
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

test('Products: reorder categories and perform selection per row, page and complete category without leaving Products', async ({page}, testInfo)=>{
  await setupMockMerchantSession(page);
  const a='44444444-4444-4444-8444-444444444451',b='44444444-4444-4444-8444-444444444452';
  const row=(id,name,position)=>({id,name,position,status:'active',kind:'category',updated_at:'2026-12-26T12:00:00Z',item_count:3,category_name:null});
  let cats=[row(a,'Bebidas',0),row(b,'Pizzas Salgadas Especiais da Casa',1)];
  const product=(id,name,status,kind='simple',categoryId=a)=>({id,name,position:0,status,kind,updated_at:'2026-12-26T12:00:00Z',item_count:0,category_name:'Bebidas',categoryId});
  let products=[
    product('55555555-5555-4555-8555-555555555551','Suco', 'active'),
    product('55555555-5555-4555-8555-555555555552','Refrigerante','paused'),
    product('55555555-5555-4555-8555-555555555553','Combo bebida','active','combo'),
    product('55555555-5555-4555-8555-555555555554','Pizza especial','draft','pizza',b),
  ];
  const changes=[],actions=[];
  await page.route('**/api/catalog/categories/overview',r=>r.fulfill({json:{items:cats.map(x=>({...x,active:true,slug:x.name.toLowerCase(),description:null,default_product_kind:'simple',product_count:products.filter(p=>p.categoryId===x.id).length})),counts:{total:products.length,simple:2,combo:1,pizza:1}}}));
  await page.route('**/api/catalog/unified?**',r=>{
    const params=new URL(r.request().url()).searchParams;
    const values=products.filter(p=>!params.get('categoryId')||p.categoryId===params.get('categoryId')).filter(p=>!params.get('status')||p.status===params.get('status'));
    return r.fulfill({json:{items:values.filter(p=>p.name!=='Combo bebida').map(p=>({id:p.id,name:p.name,updated_at:p.updated_at,product_kind:p.kind,category_id:p.categoryId,category_name:cats.find(c=>c.id===p.categoryId).name,category_active:true,category_position:cats.find(c=>c.id===p.categoryId).position,category_default_kind:'simple',position:p.position,commercial_status:p.status,raw_status:p.status,available_in_store:true,sellable_now:p.status==='active',min_price_cents:1000,max_price_cents:1000,variants_count:1,modifier_groups_count:0,combo_groups_count:1,sizes_count:1,flavors_count:1,active_flavors_count:1})),total:values.length,limit:40,offset:0}});
  });
  await page.route('**/api/catalog/organization?**',r=>{
    const params=new URL(r.request().url()).searchParams;
    return r.fulfill({json:{items:params.get('section')==='categories'?cats:products.filter(p=>p.categoryId===params.get('parentId')),complete:true,canManage:true,canCommercial:true,canReorder:true}});
  });
  await page.route('**/api/catalog/organization/reorder',async r=>{
    const data=r.request().postDataJSON();changes.push(data);
    expect(data.section).toBe('categories');expect(data.expected).toEqual(cats.map(x=>x.id));
    cats=data.order.map((id,position)=>({...cats.find(x=>x.id===id),position}));
    await r.fulfill({json:{changed:2}});
  });
  await page.route('**/api/catalog/organization/actions',async r=>{
    const data=r.request().postDataJSON();
    for(const item of data.items){
      const p=products.find(p=>p.id===item.id);
      expect(item.section).toBe('products');expect(item.expectedUpdatedAt).toBe(p.updated_at);expect(item.expectedStatus).toBe(p.status);
      actions.push({id:item.id,action:item.action});
      p.status=item.action==='pause'?'paused':item.action==='archive'?'archived':item.action==='restore'?'paused':'active';
    }
    await r.fulfill({json:{results:data.items.map(item=>({id:item.id,ok:true}))}});
  });
  await page.setViewportSize({width:1280,height:900});
  await page.goto('/catalog/products');
  await expect(page.getByRole('heading',{name:'Produtos',exact:true})).toBeVisible();
  await stabilizeResponsiveViewport(page, 1280, 900);
  for (const width of [320,390]) {
    await stabilizeResponsiveViewport(page, width, 844);
    const toolbar=page.getByTestId('product-toolbar');
    const order=toolbar.getByRole('button',{name:'Ordenar categorias',exact:true});
    const select=toolbar.getByRole('button',{name:'Selecionar produtos',exact:true});
    const more=toolbar.locator('summary[aria-label="Mais ações do cardápio"]');
    await expect(order).toBeVisible();
    await expect(select).toBeVisible();
    await expect(more).toBeVisible();
    const boxes = await toolbar.evaluate((root) => {
      const o = root.querySelector('button[aria-label="Ordenar categorias"]');
      const s = root.querySelector('button[aria-label="Selecionar produtos"]');
      const m = root.querySelector('summary[aria-label="Mais ações do cardápio"]');
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      return { orderBox: rect(o), selectBox: rect(s), moreBox: rect(m) };
    });
    const { orderBox, selectBox, moreBox } = boxes;
    try {
      expect(orderBox).not.toBeNull();
      expect(selectBox).not.toBeNull();
      expect(moreBox).not.toBeNull();
      expect(Math.abs(orderBox.y-selectBox.y)).toBeLessThan(2);
      expect(orderBox.height).toBeGreaterThanOrEqual(44);
      expect(Math.abs(orderBox.y-moreBox.y)).toBeLessThan(2);
      expect(moreBox.height).toBeGreaterThanOrEqual(44);
    } catch (err) {
      await captureCatalogLayoutDiagnostics(page, testInfo, `width-${width}`);
      throw err;
    }
    await more.click();
    await expect(toolbar.getByRole('link',{name:'Importar cardápio',exact:true})).toBeVisible();
    await expect(toolbar.getByRole('button',{name:/Sabores de pizza/})).toBeVisible();
    await more.click();
    const filters=page.getByRole('button',{name:/^Filtros/});
    await expect(page.locator('#filter-status')).toBeHidden();
    await filters.click();
    await expect(page.locator('#filter-status')).toBeVisible();
    await filters.click();
    const category=page.getByRole('heading',{name:'Pizzas Salgadas Especiais da Casa',exact:true});
    await expect(category).toBeVisible();
    await expect.poll(()=>category.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  }
  await stabilizeResponsiveViewport(page, 1280, 900);
  await page.getByRole('button',{name:'Ordenar categorias',exact:true}).click();
  const source=page.getByRole('button',{name:'Arrastar Bebidas'}),target=page.locator(`[data-org-item="${b}"]`);
  await expect(source).toBeVisible();
  const s=await source.boundingBox(),t=await target.boundingBox();
  await page.mouse.move(s.x+s.width/2,s.y+s.height/2);await page.mouse.down();await page.mouse.move(t.x+t.width/2,t.y+t.height/2,{steps:8});await page.mouse.up();
  await expect.poll(()=>changes.length).toBe(1);
  await page.getByRole('button',{name:'Concluir ordenação'}).click();
  await page.getByRole('button',{name:'Selecionar produtos',exact:true}).click();
  await page.getByRole('checkbox',{name:'Selecionar Suco',exact:true}).check();
  await page.getByRole('checkbox',{name:'Selecionar Refrigerante',exact:true}).check();
  await expect(page.getByText('2 selecionados',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Pausar (1)',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Ativar / publicar (1)',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Selecionar todos os itens de Bebidas',exact:true}).click();
  await expect(page.getByText('3 selecionados',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Pausar (2)',exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText('1 item não elegível');
  await page.getByRole('button',{name:'Confirmar',exact:true}).click();
  await expect.poll(()=>actions.length).toBe(2);
  expect(actions.map(x=>x.id)).toEqual([products[0].id,products[2].id]);
  await expect(page.getByText('2 de 2 itens alterados.')).toBeVisible();
  await stabilizeResponsiveViewport(page, 390, 844);
  await page.getByRole('button',{name:'Selecionar todos os itens de Bebidas',exact:true}).click();
  await page.getByRole('button',{name:'Ativar / publicar (3)',exact:true}).click();
  await page.getByRole('button',{name:'Confirmar',exact:true}).click();
  await expect.poll(()=>actions.length).toBe(5);
  await expect(page.getByText('3 de 3 itens alterados.')).toBeVisible();
  await page.getByRole('checkbox',{name:'Selecionar itens desta página',exact:true}).check();
  await expect(page.getByText('3 selecionados',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Arquivar (3)',exact:true}).click();
  await page.getByRole('button',{name:'Confirmar',exact:true}).click();
  await expect.poll(()=>actions.length).toBe(8);
  await expect(page.getByText('3 de 3 itens alterados.')).toBeVisible();
  await expect(page).toHaveURL(/\/catalog\/products$/);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
});


test('Products and Combos open without client exceptions and offer a semantic import link at desktop and mobile widths', async ({page})=>{
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await setupMockMerchantSession(page);
  await page.route('**/api/catalog/categories/overview',r=>r.fulfill({json:{items:[],counts:{total:0,simple:0,combo:0,pizza:0}}}));
  await page.route('**/api/catalog/unified?**',r=>r.fulfill({json:{items:[],total:0,limit:40,offset:0}}));
  await page.route('**/api/catalog/organization?**',r=>r.fulfill({json:{items:[],complete:true,canManage:true,canCommercial:true,canReorder:true}}));
  for(const [route,title] of [['products','Produtos'],['combos','Combos']]){
    await page.setViewportSize({width:1280,height:900});
    await page.goto('/catalog/'+route);
    await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
    const toolbar=page.getByTestId('product-toolbar');
    const importLink=toolbar.getByRole('link',{name:'Importar cardápio',exact:true});
    await expect(importLink).toBeVisible();
    await expect(importLink).toHaveAttribute('href','/catalog/import');
    for(const width of [320,390]){
      await stabilizeResponsiveViewport(page, width, 844);
      await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
      const menu=page.getByRole('button',{name:'Abrir navegação',exact:true});
      const store=page.locator('#shell-store');
      const status=page.getByTestId('shell-operating-status');
      await expect(menu).toBeVisible();
      await expect(store).toBeVisible();
      await expect(status).toBeVisible();
      await expect.poll(async()=>{
        const [m,s,t]=await Promise.all([menu.boundingBox(),store.boundingBox(),status.boundingBox()]);
        return !!(m&&s&&t&&s.x>=m.x+m.width-1&&s.x-(m.x+m.width)<=16&&t.x-(s.x+s.width)>=8);
      }).toBe(true);
      await expect(page.getByRole('button',{name:'Menu do usuário',exact:true})).toBeInViewport();
      const more=toolbar.locator('summary[aria-label="Mais ações do cardápio"]');
      await more.click();
      await expect(importLink).toBeVisible();
      await expect(importLink).toHaveAttribute('href','/catalog/import');
      await more.click();
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
    }
    expect(errors).toEqual([]);
  }
});

const { test, expect } = require('@playwright/test');

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const STORE_A1 = '11111111-aaaa-4111-8111-000000000001';
const STORE_A2 = '11111111-aaaa-4111-8111-000000000002';

function makeOverview(storeId, status = 'all') {
  if (storeId === STORE_A2) {
    return {
      summary: {
        pendingCount: 0,
        reconciledCount: 0,
        divergentCount: 0,
        refundedCount: 0,
        totalGrossCents: 0,
        totalCommissionCents: 0,
        totalGatewayFeeCents: 0,
        totalEstimatedNetCents: 0,
        totalSettledNetCents: 0,
        totalRefundedCents: 0,
        totalDivergenceCents: 0,
      },
      charges: [],
      reports: [],
    };
  }

  const allCharges = [
    {
      chargeId: 'cccc0001-0000-4000-8000-000000000001',
      orderId: 'aaaa0001-0000-4000-8000-000000000001',
      providerCode: 'mercado_pago',
      providerChargeId: 'mp-store1-001',
      chargeStatus: 'confirmed',
      reconciliationStatus: 'reconciled',
      grossCents: 10000,
      contractualCommissionCents: 20,
      gatewayFeeCents: 99,
      estimatedMerchantNetCents: 9980,
      settledMerchantNetCents: 9881,
      netDivergenceCents: -99,
      refundedCents: 0,
      settledAt: '2026-11-20T18:10:00Z',
      evidenceSource: 'provider_settlement_report',
      evidenceRecordedAt: '2026-11-20T18:11:00Z',
      createdAt: '2026-11-20T18:00:00Z',
    },
    {
      chargeId: 'cccc0002-0000-4000-8000-000000000002',
      orderId: 'aaaa0002-0000-4000-8000-000000000002',
      providerCode: 'mercado_pago',
      providerChargeId: 'mp-store1-002',
      chargeStatus: 'confirmed',
      reconciliationStatus: 'pending_settlement',
      grossCents: 5000,
      contractualCommissionCents: 20,
      gatewayFeeCents: null,
      estimatedMerchantNetCents: 4980,
      settledMerchantNetCents: null,
      netDivergenceCents: null,
      refundedCents: 0,
      settledAt: null,
      evidenceSource: null,
      evidenceRecordedAt: null,
      createdAt: '2026-11-20T18:05:00Z',
    },
  ];

  const charges = status === 'all' ? allCharges : allCharges.filter(c => c.reconciliationStatus === status);

  return {
    summary: {
      pendingCount: 1,
      reconciledCount: 1,
      divergentCount: 0,
      refundedCount: 0,
      totalGrossCents: 15000,
      totalCommissionCents: 40,
      totalGatewayFeeCents: 99,
      totalEstimatedNetCents: 14960,
      totalSettledNetCents: 9881,
      totalRefundedCents: 0,
      totalDivergenceCents: -99,
    },
    charges,
    reports: [
      {
        id: 'rep-1',
        provider_code: 'mercado_pago',
        report_type: 'release_report',
        external_report_id: 'mp-rel-001',
        source_origin: 'provider_api_async_task',
        status: 'completed',
        period_start: '2026-11-20T00:00:00Z',
        period_end: '2026-11-20T23:59:59Z',
        total_rows: 1,
        reconciled_rows: 1,
        quarantined_rows: 0,
        duplicate_rows: 0,
        created_at: '2026-11-20T18:11:00Z',
        completed_at: '2026-11-20T18:11:05Z',
      },
    ],
  };
}

async function setupMockSession(page, { role = 'owner', failPixOverview = false, delayMs = 0, twoTenants = false } = {}) {
  const requestedHeaders = [];
  const controls = { overview: null, jobs: null, configuration: null, overviewCalls: 0, jobsCalls: 0, role, membershipCalls: 0 };
  const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const mockToken = `${b64({alg:'HS256',typ:'JWT'})}.${b64({sub:'user-1',aud:'authenticated',role:'authenticated',exp:Math.floor(Date.now()/1000)+3600})}.local-only-signature`;

  await page.context().addCookies([
    {
      name: 'sb-127-auth-token',
      value: 'base64-' + Buffer.from(JSON.stringify({
          access_token: mockToken,
          refresh_token: 'mock-refresh-token',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          expires_in: 3600,
          token_type: 'bearer',
          user: { id: 'user-1', email: 'gestor@pedehub.local' },
        })).toString('base64url'),
      domain: '127.0.0.1',
      path: '/',
    },
  ]);

  await page.addInitScript(({ tenantId, storeId, mockToken }) => {
    if (!localStorage.getItem('saas_tenant_id')) localStorage.setItem('saas_tenant_id', tenantId);
    if (!localStorage.getItem('saas_store_id')) localStorage.setItem('saas_store_id', storeId);
    localStorage.setItem(
      'sb-127-auth-token',
      JSON.stringify({
        access_token: mockToken,
        refresh_token: 'mock-refresh-token',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        expires_in: 3600,
        token_type: 'bearer',
        user: { id: 'user-1', email: 'gestor@pedehub.local' },
      }),
    );
  }, { tenantId: TENANT_A, storeId: STORE_A1, mockToken });

  await page.route('**/*', async route => {
    const url = route.request().url();
    const parsed = new URL(url);
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
      // Mock Supabase auth endpoints if configured to a remote host
      if (parsed.pathname.includes('/auth/v1/user')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: 'user-1', email: 'gestor@pedehub.local' }),
        });
      }
      return route.abort('blockedbyclient');
    }

    if (parsed.pathname.includes('/auth/v1/user')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'user-1', email: 'gestor@pedehub.local' }),
      });
    }

    if (!parsed.pathname.startsWith('/api/')) {
      return route.continue();
    }

    if (['/api/assistance/session', '/api/assistance/context', '/api/assistance/edit-context'].includes(parsed.pathname)) {
      controls.sessionCalls = (controls.sessionCalls || 0) + 1;
      if (controls.session) return controls.session(route);
      return route.fulfill({ status: 204, body: '' });
    }

    const reqHeaders = route.request().headers();
    if (parsed.pathname === '/api/onboarding/user-tenants') {
      controls.membershipCalls++;
      if (controls.memberships) return controls.memberships(route);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            tenantId: TENANT_A,
            tenantName: 'Restaurante Teste LTDA',
            tenantSlug: 'restaurante-teste',
            tenantStatus: 'active',
            role: controls.role,
            stores: [
              { storeId: STORE_A1, storeName: 'Matriz Centro', storeSlug: 'matriz-centro' },
              { storeId: STORE_A2, storeName: 'Filial Norte', storeSlug: 'filial-norte' },
            ],
          },
          ...(twoTenants ? [{tenantId:'22222222-2222-4222-8222-222222222222',tenantName:'Outra Empresa',tenantSlug:'outra-empresa',tenantStatus:'active',role,stores:[{storeId:'22222222-aaaa-4222-8222-000000000001',storeName:'Outra Loja',storeSlug:'outra-loja'}]}] : []),
        ]),
      });
    }

    if (parsed.pathname === '/api/entitlements') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ activeModules: ['catalog', 'orders', 'finance'] }),
      });
    }

    if (parsed.pathname === '/api/operating-hours/status') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'open', label: 'Aberta' }),
      });
    }

    if (parsed.pathname === '/api/notifications') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [], unreadCount: 0 }),
      });
    }

    // Tenant switching intentionally navigates to the dashboard. Keep its
    // independent read model unavailable rather than returning an invalid {}.
    if (parsed.pathname === '/api/orders/dashboard') {
      return route.fulfill({status:503,json:{message:'Dashboard fora do escopo desta fixture'}});
    }

    if (parsed.pathname === '/api/finance/reconciliation') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          summary: {
            totalCount: 0,
            pendingCount: 0,
            reconciledCount: 0,
            divergentCount: 0,
            expectedCents: 0,
            informedCents: 0,
            differenceCents: 0,
          },
          items: [],
        }),
      });
    }

    if (parsed.pathname === '/api/finance/marketplace-statements') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ statements: [], batches: [], hasMore: false }),
      });
    }

    if (parsed.pathname === '/api/payments/online/pix/reconciliation/overview') {
      controls.overviewCalls++;
      if (controls.overview) return controls.overview(route, reqHeaders, parsed);
      if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
      requestedHeaders.push({
        tenantId: reqHeaders['x-tenant-id'],
        storeId: reqHeaders['x-store-id'],
        status: parsed.searchParams.get('status') || 'all',
      });
      if (failPixOverview) {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Falha simulada ao consultar conciliação Pix' }),
        });
      }
      const storeId = reqHeaders['x-store-id'] || STORE_A1;
      const status = parsed.searchParams.get('status') || 'all';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(makeOverview(storeId, status)),
      });
    }

    if (parsed.pathname === '/api/payments/online/pix/reconciliation/reports/jobs' || parsed.pathname.endsWith('/reports/jobs/rejected/retry')) {
      controls.jobsCalls++;
      if (controls.jobs) return controls.jobs(route);
      return route.fulfill({json:{enabled:true,jobs:[],events:[]}});
    }
    if (parsed.pathname.startsWith('/api/payments/online/pix/reconciliation/reports/config')) {
      if(controls.configuration)return controls.configuration(route);
      return route.fulfill({json:{status:'configured',enabled:true,timezone:'America/Sao_Paulo',version:'a'.repeat(64),canPrepare:true}});
    }

    if (parsed.pathname === '/api/payments/online/pix/reconciliation/reports/ingest') {
      const body = route.request().postDataJSON();
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          reportId: 'rep-manual-ui',
          status: 'quarantined',
          totalRows: 1,
          reconciledRows: 0,
          quarantinedRows: 1,
          duplicateRows: 0,
          echoedSourceOrigin: body.sourceOrigin,
        }),
      });
    }

    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  return { requestedHeaders, controls };
}

test('MVP-17.1.2: normal session mock follows the consolidated BFF contract', async ({ page }) => {
  const { controls } = await setupMockSession(page);
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
  expect(controls.sessionCalls).toBeGreaterThan(0);
  const response = await page.request.get('/api/assistance/session');
  // The server-side BFF also returns 204 without an assisted cookie; the browser
  // mock must model exactly this contract, rather than a generic 200 {}.
  expect(response.status()).toBe(204);
});

test('MVP-17.1.2: resource 403 keeps the valid panel mounted and other routes usable', async ({ page }) => {
  const { controls } = await setupMockSession(page);
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  const metrics = page.getByTestId('pix-six-metrics-grid');
  await expect(metrics).toBeVisible();
  await metrics.evaluate(element => { window.__allowedMetrics = element; });
  const checks = controls.membershipCalls;
  controls.overview = route => route.fulfill({ status: 403, json: { message: 'Operação específica não permitida' } });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByTestId('pix-refresh-warning')).toBeVisible();
  await expect.poll(() => controls.membershipCalls).toBeGreaterThan(checks);
  await expect(page.locator('#shell-store')).toBeVisible();
  expect(await page.evaluate(() => window.__allowedMetrics.isConnected)).toBe(true);
  await page.getByRole('link', { name: 'Configurações', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Configurações da loja', exact: true })).toBeVisible();
});

test('MVP-17.1.2: revoked financial role is revalidated after a resource 403', async ({ page }) => {
  const { controls } = await setupMockSession(page);
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
  controls.role = 'cashier';
  controls.overview = route => route.fulfill({ status: 403, json: { message: 'Permissão financeira revogada' } });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Acesso financeiro indisponível', { exact: true })).toBeVisible();
  await expect(page.getByTestId('pix-six-metrics-grid')).toHaveCount(0);
  await expect(page.getByTestId('pix-import-csv-toggle')).toHaveCount(0);
  await expect(page.locator('#shell-store')).toBeVisible();
});

for (const status of [401, 403]) test(`MVP-17.1.2: authoritative access revocation ${status} removes private content`, async ({ page, context }) => {
  const { controls } = await setupMockSession(page);
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
  const other = await context.newPage();
  const otherSession = await setupMockSession(other);
  await other.goto('/settings');
  await expect(other.getByRole('heading', { name: 'Configurações da loja', exact: true })).toBeVisible();
  await page.bringToFront();
  const checks = otherSession.controls.membershipCalls;
  if (status === 401) controls.overview = route => route.fulfill({ status: 401, json: { message: 'Sessão revogada' } });
  else {
    controls.overview = route => route.fulfill({ status: 403, json: { message: 'Permissão alterada' } });
    controls.memberships = route => route.fulfill({ status: 403, json: { message: 'Vínculo revogado' } });
  }
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('main').getByRole('alert')).toContainText('Acesso expirado ou não autorizado');
  await expect(page.getByTestId('pix-six-metrics-grid')).toHaveCount(0);
  await expect(other.locator('main').getByRole('alert')).toContainText('Acesso expirado ou não autorizado');
  expect(otherSession.controls.membershipCalls).toBe(checks); // no cross-tab rejection/revalidation loop
});

test('MVP-17.1.2: assistance entry, revocation and exit propagate across tabs without reusing finance data', async ({ page, context }) => {
  const first = await setupMockSession(page);
  const other = await context.newPage();
  const second = await setupMockSession(other);
  let mode = 'normal';
  let revoked = false;
  const session = route => {
    if (revoked) return route.fulfill({ status: 401, json: { message: 'Sessão assistida revogada' } });
    if (mode === 'normal') return route.fulfill({ status: 204 });
    return route.fulfill({ json: {
      identity: mode === 'read' ? 'assisted_platform_actor' : 'assisted_catalog_editor',
      sessionId: `assisted-${mode}`, requestId: 'consent', scope: 'read_only',
      tenantId: TENANT_A, tenantName: 'Restaurante Teste LTDA', tenantSlug: 'restaurante-teste',
      storeId: STORE_A1, actorPlatformUserId: 'platform-user', grantedActions: ['catalog.product.update'],
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    } });
  };
  first.controls.session = session; second.controls.session = session;
  for (const tab of [page, other]) {
    await tab.route(/\/api\/assistance\/(?:read|edit-read)\?/, route => {
      const endpoint = new URL(route.request().url()).searchParams.get('endpoint');
      const data = endpoint === '/entitlements' ? { activeModules: ['catalog', 'orders'] }
        : endpoint === '/assisted/store' ? { id: STORE_A1, name: 'Matriz Centro', slug: 'matriz-centro', status: 'active' }
          : { items: [], total: 0 };
      return route.fulfill({ json: data });
    });
  }
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
  await page.getByTestId('pix-import-csv-toggle').click();
  await page.getByTestId('pix-manual-import-form').locator('input').fill('private-normal-session-draft');
  await other.goto('/settings');
  const propagate = async next => {
    mode = next;
    await context.addCookies([{ name: 'pedehub_context_epoch', value: `${next}:${Date.now()}`, domain: '127.0.0.1', path: '/' }]);
    await other.evaluate(() => { localStorage.setItem('pedehub_context_changed', crypto.randomUUID()); window.dispatchEvent(new Event('focus')); });
  };
  for (const next of ['read', 'edit']) {
    await propagate(next);
    for (const tab of [page, other]) await expect(tab.locator('#shell-store')).toBeDisabled();
    await expect(page.getByTestId('pix-six-metrics-grid')).toHaveCount(0);
    await expect(page.getByTestId('pix-manual-import-form')).toHaveCount(0);
  }
  const normalCalls = first.controls.membershipCalls;
  revoked = true;
  await propagate('edit');
  await expect(page.locator('main').getByRole('alert')).toContainText(/assistida.*expirada|acesso expirado/i);
  expect(first.controls.membershipCalls).toBe(normalCalls); // no fallback to merchant authorization
  revoked = false;
  await propagate('normal');
  await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
  await expect(page.locator('#shell-store')).toBeEnabled();
  await expect(other.locator('#shell-store')).toBeEnabled();
  await expect(page.getByTestId('pix-manual-import-form')).toHaveCount(0);
  expect(first.controls.membershipCalls).toBeGreaterThan(normalCalls);
});

test('MVP-13C E2E: métricas, filtros, troca de loja isolada, estados e responsividade', async ({ page }) => {
  const { requestedHeaders } = await setupMockSession(page, { role: 'owner', delayMs: 120 });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/finance/reconciliation/gateways/mercadopago');

  const panel = page.getByTestId('pix-reconciliation-panel');
  await expect(panel).toBeVisible();

  // 6 métricas financeiras visíveis
  const metricsGrid = page.getByTestId('pix-six-metrics-grid');
  await expect(metricsGrid).toContainText('Bruto Total');
  await expect(metricsGrid).toContainText('Comissão PedeHub');
  await expect(metricsGrid).toContainText('Tarifas Gateway');
  await expect(metricsGrid).toContainText('Recebível antes das tarifas');
  await expect(metricsGrid).toContainText('Liberado Carteira MP');
  await expect(metricsGrid).toContainText('Estornos');

  // Cobranças e histórico de relatórios
  await expect(panel).toContainText('mp-store1-001');
  await expect(panel).toContainText('mp-rel-001');

  // Filtro por status "Pendentes"
  await panel.getByRole('button', { name: 'Pendentes' }).click();
  await expect(panel).toContainText('mp-store1-002');
  await expect(panel).not.toContainText('mp-store1-001');

  // Botão de importação manual visível para FINANCE_MANAGE (owner) e envia para quarentena
  await expect(page.getByTestId('pix-import-csv-toggle')).toBeVisible();
  await page.getByTestId('pix-import-csv-toggle').click();
  const form = page.getByTestId('pix-manual-import-form');
  await form.locator('input').fill('manual-audit-001');
  await form.locator('textarea').fill('DATE;SOURCE_ID;RECORD_TYPE;GROSS_AMOUNT\n2026-11-20T18:00:00Z;mp-1;release;50.00');
  await form.getByRole('button', { name: 'Enviar para Quarentena' }).click();
  await expect(page.getByTestId('pix-reconciliation-import-success')).toBeVisible();

  // Troca de loja para Filial Norte -> estado vazio sem vazar dados da Matriz Centro
  const storeSelect = page.locator('select').first();
  if (await storeSelect.isVisible()) {
    await storeSelect.selectOption(STORE_A2);
    await expect(panel).toContainText('Nenhuma cobrança Pix online registrada para esta unidade neste filtro.');
    await expect(panel).not.toContainText('mp-store1-001');
    const store2Req = requestedHeaders.find(r => r.storeId === STORE_A2);
    expect(store2Req).toBeTruthy();
    expect(store2Req.tenantId).toBe(TENANT_A);
  }

  // Responsividade tablet (768px) e mobile (390px)
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(panel).toBeVisible();
  const hasTabletOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
  );
  expect(hasTabletOverflow).toBe(false);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel).toBeVisible();
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
  );
  expect(hasHorizontalOverflow).toBe(false);
});

test('MVP-13C E2E: estado de erro na API e bloqueio sem FINANCE_MANAGE', async ({ page }) => {
  await setupMockSession(page, { role: 'owner', failPixOverview: true });
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  await expect(page.getByTestId('pix-reconciliation-error')).toContainText('Falha simulada');

  // Usuário sem FINANCE_VIEW / FINANCE_MANAGE (cashier) é bloqueado
  await setupMockSession(page, { role: 'cashier' });
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  await expect(page.getByTestId('pix-reconciliation-panel')).toHaveCount(0);
  await expect(page.getByTestId('pix-import-csv-toggle')).toHaveCount(0);
});

const jobPayload = status => ({enabled:true,jobs:[{id:'job-1',status,attempts:1,period_start:'2026-11-20T00:00:00Z',period_end:'2026-11-21T00:00:00Z',last_error:null}],events:[]});
const deferred = () => { let resolve; const promise = new Promise(r => { resolve=r; }); return {promise,resolve}; };

test('H6: delayed polling keeps metrics mounted, applies changes, stops when complete and recovers quietly', async ({page}) => {
  const {controls}=await setupMockSession(page);
  let status='processing', gross=15000, fail=false, hold=null;
  controls.jobs=route=>route.fulfill({json:jobPayload(status)});
  controls.overview=async route=>{
    const pending=hold;if(pending)await pending.promise;
    if(fail)return route.fulfill({status:503,json:{message:'Conexão temporariamente indisponível'}});
    const json=makeOverview(STORE_A1);json.summary.totalGrossCents=gross;
    return route.fulfill({json});
  };
  await page.clock.install();
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  const metrics=page.getByTestId('pix-six-metrics-grid');
  await expect(metrics).toContainText('150,00');
  await page.getByRole('button',{name:'Demonstrativos',exact:true}).click();
  await expect(page.getByText('Gerando / sincronizando',{exact:true})).toBeVisible();
  await page.getByLabel('Início do relatório').fill('2026-11-20');
  await page.getByTestId('pix-import-csv-toggle').click();
  await page.getByTestId('pix-manual-import-form').locator('input').fill('keep-this-draft');
  await page.evaluate(()=>{
    window.__metrics=document.querySelector('[data-testid="pix-six-metrics-grid"]');window.__metricsRemoved=0;
    new MutationObserver(records=>{for(const r of records)for(const n of r.removedNodes)if(n===window.__metrics||n.contains?.(window.__metrics))window.__metricsRemoved++;}).observe(document.body,{childList:true,subtree:true});
  });
  const before=controls.overviewCalls;
  hold=deferred();
  await page.clock.runFor(10001);
  await expect.poll(()=>controls.overviewCalls).toBe(before+1);
  await page.evaluate(()=>{for(let i=0;i<3;i++)window.dispatchEvent(new Event('focus'));});
  await page.clock.runFor(30000);
  expect(controls.overviewCalls).toBe(before+1); // single flight despite focus and slow network
  await expect(metrics).toContainText('150,00');
  expect(await page.evaluate(()=>window.__metrics.isConnected&&window.__metricsRemoved===0)).toBe(true);
  const refreshed=page.waitForResponse(response=>response.url().includes('/pix/reconciliation/overview?'));
  hold.resolve();hold=null;
  await refreshed;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect.poll(()=>controls.jobsCalls).toBeGreaterThan(1);
  // A subsequent cycle changes financial data and completes the job.
  gross=40000;status='completed';
  await page.clock.runFor(10001);
  await expect(metrics).toContainText('400,00');
  await expect(page.getByText('Processado',{exact:true}).first()).toBeVisible();
  await expect(page.getByText('Demonstrativos importados',{exact:true})).toBeVisible();
  await expect(page.getByLabel('Início do relatório')).toHaveValue('2026-11-20');
  await expect(page.getByTestId('pix-manual-import-form').locator('input')).toHaveValue('keep-this-draft');
  const completedCalls=controls.overviewCalls;
  await page.clock.runFor(30000);
  expect(controls.overviewCalls).toBe(completedCalls);
  fail=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.getByTestId('pix-refresh-warning')).toBeVisible();
  await expect(metrics).toContainText('400,00');
  fail=false;gross=45000;
  await page.getByRole('button',{name:'Tentar atualizar',exact:true}).click();
  await expect(metrics).toContainText('450,00');
  await expect(page.getByTestId('pix-refresh-warning')).toHaveCount(0);
  expect(await page.evaluate(()=>window.__metrics.isConnected&&window.__metricsRemoved===0)).toBe(true);
});

test('H6: initial load is distinct and stale filter responses cannot overwrite the current query',async({page})=>{
  const {controls}=await setupMockSession(page);
  const initial=deferred(),first=deferred(),last=deferred();let firstStarted=false,lastStarted=false;
  controls.overview=async(route,headers,url)=>{
    const q=url.searchParams.get('q');
    if(q==='first'){firstStarted=true;await first.promise;}
    else if(q==='last'){lastStarted=true;await last.promise;}
    else await initial.promise;
    const json=makeOverview(STORE_A1);json.summary.totalGrossCents=q==='last'?30000:15000;
    await route.fulfill({json}).catch(()=>{});
  };
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  await expect(page.getByText('Carregando conciliação Pix...',{exact:true})).toBeVisible();
  await expect(page.getByTestId('pix-six-metrics-grid')).toHaveCount(0);
  initial.resolve();
  await expect(page.getByTestId('pix-six-metrics-grid')).toContainText('150,00');
  const search=page.getByPlaceholder('Buscar ID cobrança MP ou UUID...');
  await search.fill('first');await expect.poll(()=>firstStarted).toBe(true);
  await search.fill('last');await expect.poll(()=>lastStarted).toBe(true);
  last.resolve();
  await expect(page.getByTestId('pix-six-metrics-grid')).toContainText('300,00');
  first.resolve();
  await expect(search).toHaveValue('last');
  await expect(page.getByTestId('pix-six-metrics-grid')).toContainText('300,00');
});

test('H6: history pauses in a hidden page and refreshes when visible again',async({page})=>{
  const {controls}=await setupMockSession(page);
  controls.jobs=route=>route.fulfill({json:jobPayload('processing')});
  await page.clock.install();
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
  await page.getByRole('button',{name:'Histórico de sincronizações',exact:true}).click();
  await expect.poll(()=>controls.jobsCalls).toBe(1);
  await page.evaluate(()=>{window.__hidden=true;Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>window.__hidden?'hidden':'visible'});document.dispatchEvent(new Event('visibilitychange'));});
  const before=controls.overviewCalls;
  await page.clock.runFor(30000);
  expect(controls.overviewCalls).toBe(before);
  expect(controls.jobsCalls).toBe(1);
  await page.evaluate(()=>{window.__hidden=false;document.dispatchEvent(new Event('visibilitychange'));});
  await expect.poll(()=>controls.overviewCalls).toBe(before+1);
  await expect.poll(()=>controls.jobsCalls).toBe(2);
  await expect(page.getByText('Nenhum evento de webhook registrado para as cobranças exibidas.')).toBeVisible();
});

test('H6: idle reports do not poll; requesting a report starts background updates',async({page})=>{
  const {controls}=await setupMockSession(page);let requested=false;
  controls.jobs=route=>{
    if(route.request().method()==='POST'){requested=true;return route.fulfill({status:201,json:{queued:true,jobId:'job-1'}});}
    return route.fulfill({json:requested?jobPayload('processing'):{enabled:true,jobs:[],events:[]}});
  };
  await page.clock.install();
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
  await page.getByRole('button',{name:'Demonstrativos',exact:true}).click();
  await expect.poll(()=>controls.jobsCalls).toBe(1);
  const before=controls.overviewCalls;
  await page.clock.runFor(30000);
  expect(controls.jobsCalls).toBe(1);expect(controls.overviewCalls).toBe(before);
  await page.getByLabel('Início do relatório').fill('2026-11-20');
  await page.getByLabel('Fim do relatório').fill('2026-11-21');
  await page.getByRole('button',{name:'Solicitar relatório oficial',exact:true}).click();
  await expect(page.getByText('Gerando / sincronizando',{exact:true})).toBeVisible();
  const afterAction=controls.overviewCalls;
  await page.clock.runFor(10001);
  await expect.poll(()=>controls.overviewCalls).toBeGreaterThan(afterAction);
});

for(const context of ['store','tenant'])test(`H6: ${context} switch immediately hides old data and ignores late responses`,async({page})=>{
  const {controls}=await setupMockSession(page,{twoTenants:context==='tenant'});
  await page.goto('/finance/reconciliation/gateways/mercadopago');
  await expect(page.getByTestId('pix-six-metrics-grid')).toContainText('150,00');
  await page.getByTestId('pix-import-csv-toggle').click();
  await page.getByTestId('pix-manual-import-form').locator('input').fill('context-private-draft');
  const old=deferred(),next=deferred();let oldStarted=false,newStarted=false;
  controls.overview=async(route,headers)=>{
    const previous=headers['x-store-id']===STORE_A1;
    if(previous){oldStarted=true;await old.promise;}else{newStarted=true;await next.promise;}
    await route.fulfill({json:makeOverview(previous?STORE_A1:STORE_A2)}).catch(()=>{});
  };
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect.poll(()=>oldStarted).toBe(true);
  await page.locator(context==='store'?'#shell-store':'#shell-tenant').selectOption(context==='store'?STORE_A2:'22222222-2222-4222-8222-222222222222');
  if (context === 'tenant') {
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('pix-reconciliation-panel')).toHaveCount(0);
    old.resolve();
    await page.goto('/finance/reconciliation/gateways/mercadopago');
  }
  await expect.poll(()=>newStarted).toBe(true);
  await expect(page.getByTestId('pix-six-metrics-grid')).toHaveCount(0);
  await expect(page.getByTestId('pix-manual-import-form')).toHaveCount(0);
  old.resolve();
  await expect(page.getByTestId('pix-six-metrics-grid')).toHaveCount(0);
  next.resolve();
  await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
  await expect(page.getByTestId('pix-six-metrics-grid')).not.toContainText('150,00');
});


test('H6 real report setup requires merchant confirmation; unknown jobs never offer generation',async({page})=>{
 const {controls}=await setupMockSession(page);let ready=false,writes=0,requested=null;
 controls.configuration=route=>{
  if(route.request().method()==='POST'){writes++;expect(route.request().postDataJSON()).toEqual({confirm:true,expectedVersion:'a'.repeat(64)});ready=true;return route.fulfill({json:{status:'configured'}});}
  return route.fulfill({json:{status:ready?'configured':'missing',enabled:true,timezone:'America/Sao_Paulo',version:'a'.repeat(64),canPrepare:true}});
 };
 controls.jobs=route=>{
  if(route.request().method()==='POST'){requested=route.request().postDataJSON();return route.fulfill({status:201,json:{queued:true}});}
  return route.fulfill({json:{enabled:true,timezone:'America/Sao_Paulo',jobs:[{id:'legacy',status:'unknown',period_start:'2026-11-28T00:00:00Z',period_end:'2026-11-28T23:59:59Z',last_error:'old',creation_outcome:'unknown',diagnostic:{stage:'search',category:'not_found',httpStatus:null}}],events:[]}});
 };
 await page.goto('/finance/reconciliation/gateways/mercadopago');
 await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
 await page.getByRole('button',{name:'Demonstrativos',exact:true}).click();
 await expect(page.getByText('Configuração inicial necessária',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Solicitar relatório oficial',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Autorizar nova geração',exact:true})).toHaveCount(0);
 await expect(page.getByText('UTC · período legado preservado',{exact:true})).toBeVisible();expect(writes).toBe(0);
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'Preparar integração',exact:true}).click();
 await expect(page.getByText('Relatórios configurados',{exact:true})).toBeVisible();expect(writes).toBe(1);
 await page.getByLabel('Início do relatório').fill('2026-11-28');await page.getByLabel('Fim do relatório').fill('2026-11-28');
 await page.getByRole('button',{name:'Solicitar relatório oficial',exact:true}).click();
 await expect.poll(()=>requested).toEqual({fromDate:'2026-11-28',toDate:'2026-11-28'});
 await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
});

test('H6 rejeição comprovada permite autorização e preserva indicadores',async({page})=>{
 const {controls}=await setupMockSession(page);let retryBody=null;
 controls.jobs=route=>{
  if(route.request().method()==='POST'){retryBody=route.request().postDataJSON();return route.fulfill({json:{queued:true}});}
  return route.fulfill({json:{enabled:true,timezone:'America/Sao_Paulo',jobs:[{id:'rejected',status:'unknown',creation_outcome:'rejected',period_start:'2026-11-28T03:00:00Z',period_end:'2026-11-29T02:59:59Z',last_error:'report_create_failed',diagnostic:{stage:'create',officialCode:'invalid_begin_date',category:'validation',httpStatus:400}}],events:[]}});
 };
 await page.goto('/finance/reconciliation/gateways/mercadopago');await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
 await page.getByRole('button',{name:'Demonstrativos',exact:true}).click();
 await expect(page.getByText('Geração rejeitada',{exact:true})).toBeVisible();await expect(page.getByText('Data inicial rejeitada pelo Mercado Pago. A solicitação não foi criada.')).toBeVisible();
 page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'Autorizar nova geração',exact:true}).click();
 await expect.poll(()=>retryBody).toEqual({authorizeGeneration:true});await expect(page.getByTestId('pix-six-metrics-grid')).toBeVisible();
});

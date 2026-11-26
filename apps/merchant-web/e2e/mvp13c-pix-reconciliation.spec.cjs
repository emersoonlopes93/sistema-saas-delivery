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

async function setupMockSession(page, { role = 'owner', failPixOverview = false, delayMs = 0 } = {}) {
  const requestedHeaders = [];

  await page.context().addCookies([
    {
      name: 'sb-127-auth-token',
      value: encodeURIComponent(
        JSON.stringify({
          access_token: 'mock-access-token',
          refresh_token: 'mock-refresh-token',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          expires_in: 3600,
          token_type: 'bearer',
          user: { id: 'user-1', email: 'gestor@pedehub.local' },
        }),
      ),
      domain: '127.0.0.1',
      path: '/',
    },
  ]);

  await page.addInitScript(({ tenantId, storeId }) => {
    localStorage.setItem('saas_tenant_id', tenantId);
    localStorage.setItem('saas_store_id', storeId);
    localStorage.setItem(
      'sb-127-auth-token',
      JSON.stringify({
        access_token: 'mock-access-token',
        refresh_token: 'mock-refresh-token',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        expires_in: 3600,
        token_type: 'bearer',
        user: { id: 'user-1', email: 'gestor@pedehub.local' },
      }),
    );
  }, { tenantId: TENANT_A, storeId: STORE_A1 });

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

    if (parsed.pathname === '/api/assistance/context' || parsed.pathname === '/api/assistance/edit-context') {
      return route.fulfill({ status: 204, body: '' });
    }

    const reqHeaders = route.request().headers();
    if (parsed.pathname === '/api/onboarding/user-tenants') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            tenantId: TENANT_A,
            tenantName: 'Restaurante Teste LTDA',
            tenantSlug: 'restaurante-teste',
            tenantStatus: 'active',
            role,
            stores: [
              { storeId: STORE_A1, storeName: 'Matriz Centro', storeSlug: 'matriz-centro' },
              { storeId: STORE_A2, storeName: 'Filial Norte', storeSlug: 'filial-norte' },
            ],
          },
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

  return { requestedHeaders };
}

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
  await expect(metricsGrid).toContainText('Recebível Estimado');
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

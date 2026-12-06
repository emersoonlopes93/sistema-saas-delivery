const { test, expect } = require('@playwright/test');

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const STORE_A1 = '11111111-aaaa-4111-8111-000000000001';
const STORE_A2 = '11111111-aaaa-4111-8111-000000000002';

function makeFood99Reconciliation(storeId, query = {}) {
  if (storeId === STORE_A2) {
    return {
      featureEnabled: true,
      autoSyncEnabled: false,
      bankConfirmed: false,
      bankEvidenceRequired: true,
      summary: {
        billEntryCount: 0,
        linkedOrderCount: 0,
        unlinkedOrderCount: 0,
        grossOrderAmountCents: 0,
        apiSettlementNetCents: 0,
        apiCommissionCents: 0,
        settlementCount: 0,
        processedByProviderCents: 0,
        confirmedBankCents: 0,
        discrepancyCount: 0,
      },
      settlements: [],
      billEntries: [],
      totalBillEntries: 0,
      limit: 50,
      offset: 0,
    };
  }

  const allSettlements = [
    {
      id: 'st-0001',
      connectionId: 'conn-1',
      externalStoreId: '5001001',
      weekPaymentId: '880011223344556677',
      shopId: '5001001',
      withdrawAmountCents: 4500,
      withdrawDate: '2026-11-26',
      settleStartDate: '2026-11-18',
      settleEndDate: '2026-11-24',
      currency: 'BRL',
      liabilityParty: '99Food',
      payeeCnpj: null,
      payerCnpj: null,
      cnpjWithdrawAmountCents: null,
      cercAmountCents: null,
      linkedBillEntryCount: 1,
      linkedSettlementAmountCents: 4000,
      compositionDifferenceCents: -500,
      hasCompositionDiscrepancy: true,
      providerStatus: 'processed_unconfirmed',
      discrepancyDetails: null,
      bankConfirmed: false,
      revision: 1,
      dayPaymentIds: ['770011223344556677'],
      syncedAt: '2026-11-22T04:00:00Z',
    },
  ];

  const allBills = [
    {
      id: 'bill-0001',
      connectionId: 'conn-1',
      externalStoreId: '5001001',
      orderId: 'ord-1',
      externalOrderId: '99001122334455667788',
      orderType: 1,
      orderTypeLabel: 'Repasse de pedido (online)',
      orderIndex: '1',
      deliveryType: 1,
      businessTs: '1763700000123',
      businessAt: '2026-11-21T12:00:00Z',
      dayPaymentId: '770011223344556677',
      expectSettleDate: '2026-11-25',
      currency: 'BRL',
      orderAmountCents: 5000,
      settlementAmountCents: 4000,
      commissionAmountCents: -1000,
      shopActivityOutcomeCents: 0,
      shopActivitySubsidyCents: 0,
      revision: 2,
      source: 'official_financial_api',
      syncedAt: '2026-11-22T04:00:00Z',
    },
  ];

  const filteredBills = query.orderType
    ? allBills.filter((b) => String(b.orderType) === String(query.orderType))
    : allBills;

  return {
    featureEnabled: true,
    autoSyncEnabled: false,
    bankConfirmed: false,
    bankEvidenceRequired: true,
    summary: {
      billEntryCount: filteredBills.length,
      linkedOrderCount: filteredBills.filter((b) => b.orderId).length,
      unlinkedOrderCount: 0,
      grossOrderAmountCents: 5000,
      apiSettlementNetCents: 4000,
      apiCommissionCents: -1000,
      settlementCount: allSettlements.length,
      processedByProviderCents: 4500,
      confirmedBankCents: 0,
      discrepancyCount: 1,
    },
    settlements: allSettlements,
    billEntries: filteredBills,
    totalBillEntries: filteredBills.length,
    limit: 50,
    offset: 0,
  };
}

async function setupMockSession(page, { role = 'owner' } = {}) {
  const syncCalls = [];

  await page.addInitScript(({ tenantId, storeId }) => {
    localStorage.setItem('saas_tenant_id', tenantId);
    localStorage.setItem('saas_store_id', storeId);
  }, { tenantId: TENANT_A, storeId: STORE_A1 });

  await page.route('**/*', async (route) => {
    const url = route.request().url();
    const parsed = new URL(url);
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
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
      return route.fulfill({ status: 204, body: '' });
    }

    const reqHeaders = route.request().headers();
    const storeId = reqHeaders['x-store-id'] || STORE_A1;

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

    if (parsed.pathname === '/api/auth/me') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          userId: 'user-1',
          email: 'gestor@pedehub.local',
          tenantId: TENANT_A,
          storeId,
          role,
          permissions: role === 'owner' ? ['finance.view', 'finance.manage'] : ['finance.view'],
        }),
      });
    }

    if (parsed.pathname === '/api/entitlements') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ activeModules: ['catalog', 'orders', 'finance', 'integrations'] }),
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

    if (parsed.pathname === '/api/finance/marketplace-statements') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ statements: [], batches: [], hasMore: false }),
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

    if (parsed.pathname === '/api/finance/marketplaces/99food/status') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          featureEnabled: true,
          autoSyncEnabled: false,
          authorizationState: storeId === STORE_A1 ? 'ready' : 'authorization_required',
          applicationAuthorized: true,
          operationalStoreAuthorized: storeId === STORE_A1,
          storeFinancialAuthorized: storeId === STORE_A1,
          bankConfirmationPolicy: 'requires_bank_evidence_never_api_confirmed',
          connection:
            storeId === STORE_A1
              ? {
                  connectionId: 'conn-1',
                  externalStoreId: '5001001',
                  operationalStatus: 'connected',
                  operationalEnabled: true,
                  financialApiEnabled: true,
                  financialApiAuthorized: true,
                  financialContractVersion: 'v3',
                  financialLastSyncAt: '2026-11-22T04:00:00Z',
                  financialLastSuccessAt: '2026-11-22T04:00:00Z',
                  financialLastError: null,
                  financialLastErrorAt: null,
                }
              : null,
          activeRun: null,
          latestRun: null,
        }),
      });
    }

    if (parsed.pathname === '/api/finance/marketplaces/99food/reconciliation') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          makeFood99Reconciliation(storeId, {
            orderType: parsed.searchParams.get('orderType'),
          }),
        ),
      });
    }

    if (parsed.pathname === '/api/finance/marketplaces/99food/sync-runs') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    }

    if (parsed.pathname === '/api/finance/marketplaces/99food/bank-accounts') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'bank-acc-1',
            tenantId: TENANT_A,
            storeId: STORE_A1,
            name: 'Itaú Matriz',
            bankCode: '341',
            branchMasked: null,
            accountMasked: '****1234',
            accountType: 'checking',
            active: true,
            createdAt: '2026-11-24T00:00:00Z',
          },
        ]),
      });
    }

    if (parsed.pathname === '/api/finance/marketplaces/99food/comparison') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          storeTimezone: 'America/Sao_Paulo',
          summary: {
            totalCount: 2,
            matchedCount: 1,
            monetaryDivergenceCount: 1,
            apiOnlyCount: 0,
            xlsxOnlyCount: 0,
            unlinkedOrderCount: 0,
            revisedApiOrdersCount: 1,
            totalApiNetCents: 9000,
            totalXlsxNetCents: 8500,
            totalDeltaCents: 500,
            xlsxStatementsCount: 1,
            incompleteXlsxPeriod: false,
          },
          items: [
            {
              externalOrderId: '99001122334455667788',
              orderId: 'ord-1',
              comparisonStatus: 'monetary_divergence',
              inApi: true,
              inXlsx: true,
              apiEventCount: 1,
              xlsxEntryCount: 2,
              hasApiRevision: true,
              maxApiRevision: 2,
              maxDocRevision: 1,
              apiGrossCents: 5000,
              apiCommissionCents: -1000,
              apiNetCents: 4000,
              xlsxGrossCents: 5000,
              xlsxFeesCents: -1500,
              xlsxNetCents: 3500,
              netDeltaCents: 500,
              eventAt: '2026-11-21T12:00:00Z',
            },
          ],
          limit: 50,
          offset: 0,
        }),
      });
    }

    if (parsed.pathname === '/api/finance/marketplaces/99food/settlements/st-0001/confirm-bank' && route.request().method() === 'POST') {
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          replayed: false,
          confirmationId: 'conf-0001',
          settlementId: 'st-0001',
          status: 'confirmed',
        }),
      });
    }

    if (parsed.pathname === '/api/finance/marketplaces/99food/settlements/st-0001') {
      const recon = makeFood99Reconciliation(STORE_A1);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          settlement: recon.settlements[0],
          dayPaymentIds: ['770011223344556677'],
          billEntries: recon.billEntries,
          bankEvidenceRequired: true,
        }),
      });
    }

    if (parsed.pathname === '/api/finance/marketplaces/99food/sync' && route.request().method() === 'POST') {
      syncCalls.push({ tenantId: reqHeaders['x-tenant-id'], storeId });
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ coalesced: false, runId: 'run-new-001', status: 'pending' }),
      });
    }

    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
  });

  return { syncCalls };
}

test('99Food financial panel renders processed vs unconfirmed bank, detail modal, sync and store isolation', async ({ page }) => {
  const { syncCalls } = await setupMockSession(page, { role: 'owner' });

  await page.goto('/finance/reconciliation');
  // Reconciliation is now a hub; keep the navigation and the original financial
  // assertions by entering the dedicated 99Food panel through its public link.
  await page.locator('a[href="/finance/reconciliation/marketplaces/99food"]').first().click();
  await expect(page).toHaveURL(/\/finance\/reconciliation\/marketplaces\/99food$/);
  const panel = page.getByTestId('food99-financial-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Processado ≠ Confirmado em Banco');
  await expect(page.getByTestId('food99-kpi-bank')).toContainText('0,00');
  await expect(page.getByTestId('food99-settlement-row-880011223344556677')).toBeVisible();
  await expect(page.getByTestId('food99-bill-row-99001122334455667788')).toBeVisible();

  await page.getByTestId('food99-detail-btn-880011223344556677').click();
  await expect(page.getByTestId('food99-settlement-detail')).toContainText('770011223344556677');

  // Comparativo API x XLSX
  await page.getByTestId('food99-tab-comparison').click();
  await expect(page.getByTestId('food99-comparison-section')).toContainText('99001122334455667788');
  await expect(page.getByTestId('food99-comparison-section')).toContainText('Divergência de valor');
  await page.getByTestId('food99-tab-overview').click();

  // Confirmação bancária manual (exige conta explícita e referência)
  await page.getByTestId('food99-confirm-bank-btn-880011223344556677').click();
  await page.locator('#f99-conf-account').selectOption('bank-acc-1');
  await page.locator('#f99-conf-ref').fill('OFX-ITAU-20261126');
  await page.getByRole('button', { name: 'Confirmar Recebimento' }).click();
  await expect(panel).toContainText('Confirmação bancária registrada e auditada com sucesso.');

  await page.getByTestId('food99-manual-sync-btn').click();
  await expect(panel).toContainText('enfileirada');
  expect(syncCalls.length).toBe(1);
  expect(syncCalls[0]).toEqual({ tenantId: TENANT_A, storeId: STORE_A1 });

  // Troca para Filial Norte -> isola dados da Matriz Centro
  const storeSelect = page.locator('select').first();
  await storeSelect.selectOption(STORE_A2);
  await expect(panel).toContainText('Nenhum repasse 99Food registrado');
  await expect(panel).not.toContainText('880011223344556677');

  // Responsividade tablet 768px e mobile 390px sem overflow horizontal
  for (const vp of [
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(vp);
    await expect(panel).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
    );
    expect(overflow).toBe(false);
  }
});

test('99Food financial panel blocks unauthorized role without FINANCE_VIEW', async ({ page }) => {
  await setupMockSession(page, { role: 'cashier' });

  await page.goto('/finance/reconciliation');
  await expect(page).toHaveURL(/\/finance\/reconciliation/);
  await expect(page.getByText('Acesso financeiro indisponível')).toBeVisible();
  await expect(page.getByTestId('food99-financial-panel')).toHaveCount(0);
  await expect(page.getByTestId('food99-manual-sync-btn')).toHaveCount(0);
});

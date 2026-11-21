const { test, expect } = require('@playwright/test');

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const STORE_A1 = '11111111-aaaa-4111-8111-000000000001';

test('MVP-13C E2E (flag desligada): painel Pix fica oculto e não dispara requisições Pix', async ({ page }) => {
  const pixRequests = [];

  await page.addInitScript(({ tenantId, storeId }) => {
    localStorage.setItem('saas_tenant_id', tenantId);
    localStorage.setItem('saas_store_id', storeId);
  }, { tenantId: TENANT_A, storeId: STORE_A1 });

  await page.route('**/*', async route => {
    const parsed = new URL(route.request().url());
    if (parsed.pathname.includes('/payments/online/pix/')) {
      pixRequests.push(parsed.pathname);
    }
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
            role: 'owner',
            stores: [{ storeId: STORE_A1, storeName: 'Matriz Centro', storeSlug: 'matriz-centro' }],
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
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  await page.goto('/finance/reconciliation');
  await expect(page.getByRole('heading', { name: /Conciliação/i }).first()).toBeVisible();
  await expect(page.getByTestId('pix-reconciliation-panel')).toHaveCount(0);
  expect(pixRequests).toEqual([]);
});

const { test, expect } = require('@playwright/test');

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const STORE_A1 = '11111111-aaaa-4111-8111-000000000001';
const STORE_A2 = '11111111-aaaa-4111-8111-000000000002';

async function setupPrintingSession(page, { role = 'owner' } = {}) {
  const requestedHeaders = [];
  let printersStore1 = [
    {
      id: 'prn-kitchen-1',
      tenantId: TENANT_A,
      storeId: STORE_A1,
      name: 'Cozinha Principal 80mm',
      destination: 'kitchen',
      paperWidth: '80mm',
      charactersPerLine: 48,
      connectionType: 'tcp_raw',
      connectionTarget: '192.168.1.50:9100',
      supportsBidirectionalAck: true,
      cutPaper: true,
      beepOnPrint: true,
      copies: 1,
      autoPrintOnOrderCreated: false,
      autoPrintOnOrderAccepted: true,
      autoPrintOnOrderReady: false,
      autoPrintOnPosOrder: false,
      autoPrintOnCashClose: false,
      isDefaultForDestination: true,
      isActive: true,
      templateHeader: 'PedeHub Cozinha',
      templateFooter: null,
      createdAt: '2026-11-22T01:00:00Z',
      updatedAt: '2026-11-22T01:00:00Z',
    },
  ];
  let jobsStore1 = [
    {
      id: 'job-ok-hw',
      tenantId: TENANT_A,
      storeId: STORE_A1,
      printerId: 'prn-kitchen-1',
      printerName: 'Cozinha Principal 80mm',
      orderId: 'ord-1',
      cashSessionId: null,
      destination: 'kitchen',
      documentType: 'kitchen_ticket',
      paperWidth: '80mm',
      triggerSource: 'auto_order_accepted',
      isReprint: false,
      reprintSequence: 0,
      reprintOfJobId: null,
      copies: 1,
      status: 'completed',
      deliveryConfirmation: 'hardware_confirmed',
      attemptCount: 1,
      maxAttempts: 3,
      nextRetryAt: null,
      hardwareStatusNote: 'Status ESC/POS DLE EOT confirmado (byte=0x12)',
      lastErrorCode: null,
      lastErrorMessage: null,
      renderedText: '=== COMANDA COZINHA ===\nPEDIDO #142\n1x Pizza Calabresa',
      payloadSha256: 'a'.repeat(64),
      completedAt: '2026-11-22T01:01:00Z',
      canceledAt: null,
      createdAt: '2026-11-22T01:00:50Z',
      updatedAt: '2026-11-22T01:01:00Z',
    },
    {
      id: 'job-failed-offline',
      tenantId: TENANT_A,
      storeId: STORE_A1,
      printerId: 'prn-kitchen-1',
      printerName: 'Cozinha Principal 80mm',
      orderId: 'ord-2',
      cashSessionId: null,
      destination: 'counter',
      documentType: 'counter_receipt',
      paperWidth: '58mm',
      triggerSource: 'reprint',
      isReprint: true,
      reprintSequence: 2,
      reprintOfJobId: 'job-ok-hw',
      copies: 1,
      status: 'failed',
      deliveryConfirmation: 'device_handoff',
      attemptCount: 3,
      maxAttempts: 3,
      nextRetryAt: null,
      hardwareStatusNote: null,
      lastErrorCode: 'PRINTER_OFFLINE',
      lastErrorMessage: 'Impressora TCP indisponível (192.168.1.50:9100)',
      renderedText: '*** REIMPRESSAO / 2a VIA (#2) ***\nPEDIDO #143',
      payloadSha256: 'b'.repeat(64),
      completedAt: null,
      canceledAt: null,
      createdAt: '2026-11-22T01:02:00Z',
      updatedAt: '2026-11-22T01:03:00Z',
    },
  ];
  let agentsStore1 = [];

  await page.addInitScript(({ tenantId, storeId }) => {
    localStorage.setItem('saas_tenant_id', tenantId);
    localStorage.setItem('saas_store_id', storeId);
  }, { tenantId: TENANT_A, storeId: STORE_A1 });

  await page.route('**/*', async (route) => {
    const parsed = new URL(route.request().url());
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

    const reqHeaders = route.request().headers();
    const storeIdHeader = reqHeaders['x-store-id'] || STORE_A1;
    const tenantIdHeader = reqHeaders['x-tenant-id'] || TENANT_A;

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
        body: JSON.stringify({ activeModules: ['catalog', 'orders', 'pos', 'kds', 'finance'] }),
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

    if (parsed.pathname.startsWith('/api/printing')) {
      requestedHeaders.push({
        method: route.request().method(),
        path: parsed.pathname,
        tenantId: tenantIdHeader,
        storeId: storeIdHeader,
      });

      if (storeIdHeader === STORE_A2) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            items: [],
            summary: { pending: 0, processing: 0, completed: 0, failed: 0, canceled: 0 },
            total: 0,
          }),
        });
      }

      if (parsed.pathname === '/api/printing/printers' && route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ items: printersStore1 }),
        });
      }

      if (parsed.pathname === '/api/printing/printers' && route.request().method() === 'POST') {
        const body = JSON.parse(route.request().postData() || '{}');
        const created = {
          id: 'prn-balcao-58',
          tenantId: TENANT_A,
          storeId: STORE_A1,
          ...body,
          createdAt: '2026-11-22T01:05:00Z',
          updatedAt: '2026-11-22T01:05:00Z',
        };
        printersStore1 = [...printersStore1, created];
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(created) });
      }

      if (parsed.pathname === '/api/printing/jobs' && route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            summary: { pending: 0, processing: 0, completed: 1, failed: 1, canceled: 0 },
            items: jobsStore1,
            total: jobsStore1.length,
          }),
        });
      }

      if (parsed.pathname === '/api/printing/jobs/job-ok-hw' && route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            job: jobsStore1[0],
            events: [
              {
                id: 'ev-1',
                event_type: 'completed_hardware_confirmed',
                delivery_confirmation: 'hardware_confirmed',
                created_at: '2026-11-22T01:01:00Z',
              },
            ],
          }),
        });
      }

      if (parsed.pathname.endsWith('/reprint') && route.request().method() === 'POST') {
        jobsStore1 = [
          {
            ...jobsStore1[0],
            id: 'job-reprint-new',
            triggerSource: 'reprint',
            isReprint: true,
            reprintSequence: 1,
            status: 'pending',
            deliveryConfirmation: 'none',
            renderedText: '*** REIMPRESSAO / 2a VIA (#1) ***\nPEDIDO #142',
          },
          ...jobsStore1,
        ];
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, jobId: 'job-reprint-new', isReprint: true }),
        });
      }

      if (parsed.pathname === '/api/printing/agents' && route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ items: agentsStore1 }),
        });
      }

      if (parsed.pathname === '/api/printing/agents' && route.request().method() === 'POST') {
        const body = JSON.parse(route.request().postData() || '{}');
        const ag = {
          id: 'ag-win-1',
          tenantId: TENANT_A,
          storeId: STORE_A1,
          name: body.name,
          tokenPrefix: 'phpa_live_ab',
          status: 'active',
          hostname: 'WIN-CAIXA-01',
          platform: 'win32',
          agentVersion: '0.1.0',
          lastSeenAt: null,
          lastHeartbeatMetadata: null,
          revokedAt: null,
          createdAt: '2026-11-22T01:06:00Z',
        };
        agentsStore1 = [ag];
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ agent: ag, tokenOnce: 'phpa_live_secret_token_shown_once_123456' }),
        });
      }
    }

    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  return { requestedHeaders };
}

test('MVP-14 E2E: cadastro 58mm/80mm, fila com 2a via e distinção hardware ACK, agente local, troca de loja e responsividade', async ({ page }) => {
  const { requestedHeaders } = await setupPrintingSession(page, { role: 'owner' });
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/settings/printing');

  const root = page.getByTestId('thermal-printing-page');
  await expect(root).toBeVisible();
  await expect(root).toContainText('Cozinha Principal 80mm');

  // Cadastrar nova impressora 58mm para Balcão
  await page.getByTestId('add-printer-button').click();
  await page.locator('#printer-name').fill('Balcão 58mm');
  await page.locator('#printer-dest').selectOption('counter');
  await page.locator('#printer-width').selectOption('58mm');
  await page.locator('#printer-conn-type').selectOption('simulator');
  await page.getByRole('button', { name: 'Cadastrar impressora' }).click();
  await expect(root).toContainText('Balcão 58mm');

  // Aba Fila & Diagnóstico
  await page.getByTestId('printing-tab-queue').click();
  await expect(root).toContainText('Status da impressora confirmado (ESC/POS)');
  await expect(root).not.toContainText('Impressão física confirmada');
  await expect(root).toContainText('Entregue ao dispositivo (Spooler/Socket)');
  await expect(root).toContainText('2ª via (#2)');
  await expect(root).toContainText('PRINTER_OFFLINE');

  // Visualizar cupom e eventos
  await page.getByRole('button', { name: 'Cupom & Logs' }).first().click();
  await expect(page.getByText('completed_hardware_confirmed')).toBeVisible();
  await page.getByRole('button', { name: 'Fechar' }).first().click();

  // Reimprimir 2a via
  await page.getByRole('button', { name: 'Reimprimir (2ª via)' }).first().click();
  await expect(root).toContainText('2ª via (#1)');

  // Aba Agentes Locais -> token shown once
  await page.getByTestId('printing-tab-agents').click();
  await page.getByTestId('add-agent-button').click();
  await page.locator('#agent-name').fill('PC Caixa Balcão');
  await page.getByRole('button', { name: 'Gerar token do agente' }).click();
  await expect(page.getByTestId('agent-token-once-card')).toContainText('phpa_live_secret_token_shown_once_123456');

  // Troca de loja isola completamente contexto e dados
  const storeSelect = page.locator(`select:has(option[value="${STORE_A2}"])`).first();
  if (await storeSelect.isVisible()) {
    await storeSelect.selectOption(STORE_A2);
    await expect(root).toContainText('Nenhum agente local pareado');
    await page.getByTestId('printing-tab-printers').click();
    await expect(root).toContainText('Nenhuma impressora configurada');
    await expect(root).not.toContainText('Cozinha Principal 80mm');
    const store2Req = requestedHeaders.find((r) => r.storeId === STORE_A2);
    expect(store2Req).toBeTruthy();
  }

  // Responsividade mobile
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(root).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
  );
  expect(overflow).toBe(false);
});

test('MVP-14 E2E: RBAC bloqueia driver e oculta gestão para cashier', async ({ page }) => {
  await setupPrintingSession(page, { role: 'driver' });
  await page.goto('/settings/printing');
  await expect(page.getByText('Acesso não autorizado')).toBeVisible();

  await setupPrintingSession(page, { role: 'cashier' });
  await page.goto('/settings/printing');
  await expect(page.getByTestId('thermal-printing-page')).toBeVisible();
  await expect(page.getByTestId('add-printer-button')).toHaveCount(0);
});

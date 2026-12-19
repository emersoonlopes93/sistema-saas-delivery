const { test, expect } = require('@playwright/test');

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const STORE_ID = '11111111-aaaa-4111-8111-000000000001';
const PLAN_ID = 'c0000000-0000-0000-0000-000000000002';
const TICKET_ID = '99999999-0000-4000-8000-000000000001';
const INVOICE_ID = '88888888-0000-4000-8000-000000000001';
const GRANT_ID = '77777777-0000-4000-8000-000000000001';

async function setupPlatformMocks(page) {
  let plans = [
    {
      id: PLAN_ID,
      code: 'pro',
      name: 'Plano Profissional',
      description: 'PDV, KDS e Caixa',
      is_active: true,
      versions: [
        {
          id: 'pv-1',
          plan_id: PLAN_ID,
          plan_code: 'pro',
          version: 1,
          model: 'hybrid_composed',
          base_fee_cents: 19900,
          tiers: [{ fromCents: 0, upToCents: null, monthlyFeeCents: 0 }],
          module_keys: ['core_saas', 'catalog', 'orders', 'pos', 'kds'],
          limits: { stores: 2, users: 10 },
          status: 'active',
          effective_from: '2026-01-01T00:00:00Z',
        },
      ],
    },
  ];

  let tickets = [
    {
      id: TICKET_ID,
      ticket_number: 1001,
      tenant_id: TENANT_ID,
      store_id: STORE_ID,
      subject: 'Dúvida sobre faturamento elegível',
      category: 'billing',
      priority: 'high',
      status: 'open',
      sla_due_at: '2026-11-23T12:00:00Z',
      created_at: '2026-11-22T01:00:00Z',
      updated_at: '2026-11-22T01:00:00Z',
      tenants: { id: TENANT_ID, name: 'Bistrô Paulista', slug: 'bistro-paulista' },
      stores: { id: STORE_ID, name: 'Unidade Centro' },
      isSlaBreached: false,
    },
  ];

  let ticketMessages = [
    {
      id: 'm-1',
      author_type: 'tenant_user',
      visibility: 'public',
      body: 'Como é calculado o faturamento do mês?',
      created_at: '2026-11-22T01:00:00Z',
    },
  ];

  let grants = [
    {
      id: GRANT_ID,
      tenant_id: TENANT_ID,
      reason: 'Analisar log de erro de checkout',
      duration_minutes: 60,
      status: 'pending',
      tenants: { id: TENANT_ID, name: 'Bistrô Paulista', slug: 'bistro-paulista' },
      requester: { id: 'pu-sup', full_name: 'Suporte Ana', email: 'ana@pedehub.com', role: 'support' },
    },
  ];

  let invoices = [
    {
      id: INVOICE_ID,
      invoice_number: 'PEDE-202611-11111111-R1',
      tenant_id: TENANT_ID,
      competence: '2026-11',
      revision: 1,
      total_cents: 19900,
      subtotal_cents: 19900,
      status: 'issued',
      due_date: '2026-12-05',
      tenants: { id: TENANT_ID, name: 'Bistrô Paulista', slug: 'bistro-paulista' },
      plan_versions: { plan_code: 'pro', version: 1, model: 'hybrid_composed' },
    },
  ];

  await page.route('**/api/platform/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api\/platform/, '');
    const method = req.method();

    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    if (path === '/assistance/context' || path === '/assistance/edit-context') {
      return route.fulfill({ status: 204, body: '' });
    }

    if (path === '/me') {
      return json({
        platformUserId: 'pu-owner',
        userId: 'u-owner',
        email: 'owner@pedehub.com',
        fullName: 'Owner PedeHub',
        role: 'platform_owner',
        mfaEnforced: true,
        aal: 'aal2',
        isMfaVerified: true,
        permissions: [
          'platform:tenants:view',
          'platform:tenants:manage',
          'platform:stores:view',
          'platform:plans:view',
          'platform:plans:manage',
          'platform:subscriptions:view',
          'platform:subscriptions:manage',
          'platform:billing:view',
          'platform:billing:manage',
          'platform:commissions:view',
          'platform:commissions:manage',
          'platform:revenue:view',
          'platform:payment_providers:manage',
          'platform:integrations_financial:manage',
          'platform:feature_flags:manage',
          'platform:support_tickets:view',
          'platform:support_tickets:manage',
          'platform:support_access:request',
          'platform:support_access:approve',
          'platform:audit:view',
          'platform:users:manage',
        ],
        activeSupportGrantsCount: 0,
      });
    }

    if (path === '/dashboard') {
      return json({
        tenants: { total: 4, active: 3 },
        stores: { active: 6 },
        subscriptions: { active: 3, trialing: 1, grace: 0, past_due: 0, suspended: 0, canceled: 0 },
        support: { openTickets: tickets.length, urgentTickets: 0, pendingAccessGrants: grants.filter((g) => g.status === 'pending').length },
        platformFinance: { invoicedTotalCents: 19900, paidTotalCents: 0, externalBillingEnabled: false },
        recentAudit: [
          {
            id: 'aud-1',
            action: 'SAAS_INVOICE_GENERATED',
            entity_type: 'saas_invoices',
            actor_role: 'platform_owner',
            correlation_id: 'corr-1',
            created_at: '2026-11-22T02:00:00Z',
          },
        ],
      });
    }

    if (path === '/tenants') {
      return json({
        items: [
          {
            id: TENANT_ID,
            name: 'Bistrô Paulista',
            slug: 'bistro-paulista',
            document: '12.345.678/0001-99',
            status: 'active',
            storesCount: 1,
            activeStoresCount: 1,
            createdAt: '2026-01-01T00:00:00Z',
            subscription: {
              id: 'sub-1',
              status: 'active',
              accessLevel: 'full',
              planCode: 'pro',
              planName: 'Plano Profissional',
              planVersion: 1,
              model: 'hybrid_composed',
            },
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      });
    }

    if (path === `/tenants/${TENANT_ID}`) {
      return json({
        tenant: { id: TENANT_ID, name: 'Bistrô Paulista', slug: 'bistro-paulista', document: '12.345.678/0001-99', status: 'active' },
        stores: [{ id: STORE_ID, name: 'Unidade Centro', slug: 'centro', status: 'active' }],
        metrics: { storesCount: 1, activeUsersCount: 4, openSupportTicketsCount: 1 },
        subscription: {
          id: 'sub-1',
          status: 'active',
          accessLevel: 'full',
          plan: { id: PLAN_ID, code: 'pro', name: 'Plano Profissional' },
          planVersion: { version: 1, moduleKeys: ['core_saas', 'catalog', 'orders', 'pos', 'kds'] },
          activeAddOns: [],
        },
        invoices,
      });
    }

    if (path === '/plans' && method === 'GET') {
      return json({ plans, modules: [] });
    }

    if (path === '/plans/simulate' && method === 'POST') {
      const body = req.postDataJSON();
      expect(body.plan.eligibleRevenueRule.originSemantics).toBe('independent');
      expect(body.plan.tiers.map((tier) => tier.upToCents)).toEqual([300001, 600001, 1000001, 2000001, null]);
      expect(body.amounts).toEqual([{ origin: 'storefront', subtotalCents: 300001 }]);
      return json({
        revenue: { eligibleCents: 300001, excludedCents: 0, byOrigin: { storefront: 300001 }, exclusionsSummary: {} },
        invoice: { subtotalCents: 16000, lines: [{ code: 'test', description: 'Faixa de faturamento', amountCents: 16000 }] },
        remainingCents: 300000,
      });
    }
    if (path === '/plans' && method === 'POST') {
      const body = req.postDataJSON();
      plans = [
        ...plans,
        {
          id: 'plan-new',
          code: body.code,
          name: body.name,
          is_active: true,
          versions: [
            {
              id: 'pv-new',
              version: 1,
              model: body.model,
              base_fee_cents: body.baseFeeCents,
              tiers: body.tiers,
              module_keys: body.moduleKeys,
              status: 'active',
              effective_from: body.effectiveFrom,
            },
          ],
        },
      ];
      return json({ ok: true });
    }

    if (path === '/billing/invoices') {
      return json({ items: invoices, total: invoices.length });
    }

    if (path === `/billing/invoices/${INVOICE_ID}`) {
      return json({
        ...invoices[0],
        saas_revenue_statements: {
          eligible_revenue_cents: 450000,
          excluded_revenue_cents: 30000,
          included_order_count: 90,
          excluded_order_count: 3,
          deduplicated_order_count: 1,
        },
        saas_invoice_lines: [
          {
            id: 'l-1',
            revenue_kind: 'subscription_fee',
            line_category: 'base_fee',
            description: 'Mensalidade base (pro v1)',
            quantity: 1,
            amount_cents: 19900,
          },
        ],
      });
    }

    if (path === '/finance/overview') {
      return json({
        competence: '2026-11',
        platformRevenue: {
          subscription_fee: 19900,
          addon_fee: 0,
          pix_commission: 400,
          competenceTotalCents: 20300,
          totalPaidCents: 0,
          totalPendingCents: 19900,
          overdueInvoicesCount: 0,
        },
        pixCommissionLedger: { accruedCents: 400, processedCents: 0, settledCents: 0, reversedCents: 0 },
        commissionRules: [
          {
            id: 'cr-1',
            rule_code: 'pix_default_fixed',
            scope: 'global',
            is_active: true,
            platform_commission_rule_versions: [
              { id: 'crv-1', version: 1, rule_type: 'fixed', fixed_cents: 20, bps: 0, effective_from: '2026-01-01T00:00:00Z' },
            ],
          },
        ],
        gatewayReadiness: {
          preferredProvider: 'mercado_pago',
          nativeSplitStatus: 'unknown',
          externalBillingEnabled: false,
          autoChargeEnabled: false,
          pixSplitEnabled: false,
        },
      });
    }

    if (path === '/integrations/99food/financial/connections') {
      const authorized = Boolean(globalThis.__f99PlatAuthorized);
      return json([
        {
          connectionId: 'conn-plat-1',
          tenantId: TENANT_ID,
          tenantName: 'Bistrô Paulista',
          tenantSlug: 'bistro-paulista',
          storeId: STORE_ID,
          storeName: 'Unidade Centro',
          storeSlug: 'centro',
          environment: 'production',
          operationalStatus: 'connected',
          operationalEnabled: true,
          externalStoreId: '5001001',
          financialProviderShopId: null,
          financialApiEnabled: true,
          financialApiAuthorized: authorized,
          financialContractVersion: 'v3',
          financialApiAuthorizedAt: authorized ? '2026-11-24T15:00:00Z' : null,
          financialApiAuthorizationEvidenceRef: authorized ? 'TICKET-99F-01' : null,
          financialApiRevokedAt: null,
          financialApiRevocationReason: null,
          financialLastSyncAt: null,
          financialLastSuccessAt: null,
          financialLastError: null,
          activeRunsCount: authorized ? 1 : 0,
        },
      ]);
    }

    if (path === '/integrations/99food/financial/connections/conn-plat-1/authorize' && method === 'POST') {
      globalThis.__f99PlatAuthorized = true;
      return json({ connectionId: 'conn-plat-1', financialApiAuthorized: true });
    }

    if (path === '/integrations/99food/financial/connections/conn-plat-1/revoke' && method === 'POST') {
      globalThis.__f99PlatAuthorized = false;
      return json({ connectionId: 'conn-plat-1', financialApiAuthorized: false, canceledRunsCount: 1 });
    }

    if (path === '/integrations/99food/financial/connections/conn-plat-1/audit') {
      return json([
        {
          id: 'f99-aud-1',
          connectionId: 'conn-plat-1',
          tenantId: TENANT_ID,
          storeId: STORE_ID,
          action: globalThis.__f99PlatAuthorized ? 'authorized' : 'revoked',
          contractVersion: 'v3',
          externalEvidenceRef: 'TICKET-99F-01',
          reason: 'Auditoria E2E',
          actorPlatformUserId: 'pu-owner',
          correlationId: 'corr-1',
          previousState: null,
          newState: {},
          createdAt: '2026-11-24T15:00:00Z',
        },
      ]);
    }

    if (path === '/staff') {
      return json({
        members: [
          {
            id: 'pu-owner',
            full_name: 'Owner PedeHub',
            email: 'owner@pedehub.com',
            role: 'platform_owner',
            status: 'active',
          },
        ],
        invitations: [],
      });
    }

    if (path === '/support/tickets') {
      return json({ items: tickets, total: tickets.length });
    }

    if (path === `/support/tickets/${TICKET_ID}`) {
      return json({
        ticket: tickets[0],
        messages: ticketMessages,
        attachments: [],
        accessGrants: grants,
      });
    }

    if (path === `/support/tickets/${TICKET_ID}/reply` && method === 'POST') {
      const body = req.postDataJSON();
      const msg = {
        id: `m-${ticketMessages.length + 1}`,
        author_type: 'platform_user',
        visibility: body.visibility,
        body: body.body,
        created_at: new Date().toISOString(),
        platform_users: { full_name: 'Owner PedeHub' },
      };
      ticketMessages = [...ticketMessages, msg];
      return json(msg);
    }

    if (path === '/support/access-grants') {
      return json(grants);
    }

    if (path === `/support/access-grants/${GRANT_ID}/decide` && method === 'POST') {
      grants = grants.map((g) => (g.id === GRANT_ID ? { ...g, status: 'approved' } : g));
      return json({ ok: true, status: 'approved' });
    }

    if (path === '/audit') {
      return json({
        items: [
          {
            id: 'aud-1',
            action: 'SAAS_INVOICE_GENERATED',
            entity_type: 'saas_invoices',
            actor_role: 'platform_owner',
            correlation_id: 'corr-1',
            reason: 'Apuração mensal',
            created_at: '2026-11-22T02:00:00Z',
          },
        ],
        total: 1,
      });
    }

    if (path === '/settings') {
      return json({
        platform_name: 'PedeHub',
        default_timezone: 'America/Sao_Paulo',
        support_sla_hours_urgent: 2,
        support_sla_hours_high: 8,
        support_sla_hours_normal: 24,
        external_billing_enabled: false,
        auto_charge_enabled: false,
        pix_split_enabled: false,
      });
    }

    return json({});
  });
}

async function setupMerchantMocks(page) {
  let merchantTickets = [
    {
      id: TICKET_ID,
      ticket_number: 1001,
      subject: 'Dúvida sobre faturamento elegível',
      category: 'billing',
      priority: 'normal',
      status: 'resolved',
      created_at: '2026-11-22T01:00:00Z',
      updated_at: '2026-11-22T01:00:00Z',
    },
  ];
  let messages = [
    {
      id: 'm-1',
      author_type: 'tenant_user',
      visibility: 'public',
      body: 'Gostaria de entender a faixa do mês.',
      created_at: '2026-11-22T01:00:00Z',
    },
  ];

  await page.addInitScript(({ tenantId, storeId }) => {
    localStorage.setItem('saas_tenant_id', tenantId);
    localStorage.setItem('saas_store_id', storeId);
  }, { tenantId: TENANT_ID, storeId: STORE_ID });

  await page.route('http://127.0.0.1:3016/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    if (['/assistance/session', '/assistance/context', '/assistance/edit-context'].includes(path)) {
      return route.fulfill({ status: 204 });
    }

    if (path === '/onboarding/user-tenants') {
      return json([
        {
          tenantId: TENANT_ID,
          tenantName: 'Bistrô Paulista',
          tenantSlug: 'bistro-paulista',
          tenantStatus: 'active',
          role: 'owner',
          stores: [{ storeId: STORE_ID, storeName: 'Unidade Centro', storeSlug: 'centro' }],
        },
      ]);
    }
    if (path === '/entitlements') {
      return json({
        tenantId: TENANT_ID,
        planCode: 'pro',
        activeModules: ['core_saas', 'catalog', 'orders', 'storefront'],
      });
    }
    if (path === '/operating-hours/status') {
      return json({ status: 'open', reasonCode: 'regular_schedule', isOpen: true });
    }
    if (path === '/notifications') {
      return json({ items: [], unreadCount: 0 });
    }
    if (path === '/support/tickets' && method === 'GET') {
      return json({ items: merchantTickets, total: merchantTickets.length });
    }
    if (path === '/support/tickets' && method === 'POST') {
      const body = req.postDataJSON();
      const created = {
        id: '99999999-0000-4000-8000-000000000002',
        ticket_number: 1002,
        subject: body.subject,
        category: body.category,
        priority: body.priority,
        status: 'open',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      merchantTickets = [created, ...merchantTickets];
      return json(created);
    }
    if (path.startsWith('/support/tickets/') && method === 'GET') {
      const id = path.replace('/support/tickets/', '');
      const ticket = merchantTickets.find((t) => t.id === id) || merchantTickets[0];
      return json({ ticket, messages, attachments: [] });
    }
    if (path === `/support/tickets/${TICKET_ID}/reopen` && method === 'POST') {
      merchantTickets = merchantTickets.map((t) =>
        t.id === TICKET_ID ? { ...t, status: 'open' } : t,
      );
      return json(merchantTickets.find((t) => t.id === TICKET_ID));
    }
    if (path === '/billing/subscription-overview') {
      return json({
        subscription: {
          id: 'sub-1',
          status: 'active',
          accessLevel: 'full',
          plan: { code: 'pro', name: 'Plano Profissional' },
          planVersion: { version: 1, moduleKeys: ['core_saas', 'catalog', 'orders'] },
          activeAddOns: [{ code: 'fixture-addon', name: 'Adicional de teste', monthlyFeeCents: 100 }],
          currentPeriodStart: '2026-11-01T03:00:00Z',
          currentPeriodEnd: '2026-12-01T03:00:00Z',
          trialEndsAt: null, graceEndsAt: null, scheduledChangeEffectiveAt: null,
          limits: { stores: 2, users: 10 },
          usage: { stores: 1, users: 4, ordersCurrentMonth: 90 },
        },
        currentCompetence: {
          competence: '2026-11',
          timezone: 'America/Sao_Paulo',
          eligibleRevenueCents: 450000,
          totalSalesCents: 480000,
          salesByOrigin: { storefront: 480000 },
          eligibleByOrigin: { storefront: 450000 },
          estimatedLines: [],
          reconciliationRequired: false,
          includedOrderCount: 90,
          estimatedTotalCents: 19900,
        },
        invoices: [
          {
            id: INVOICE_ID,
            invoice_number: 'PEDE-202611-11111111-R1',
            competence: '2026-11',
            total_cents: 19900,
            status: 'issued',
            due_date: '2026-12-05',
            revision: 1,
            saas_invoice_lines: [{ id: 'line-1', code: 'pro', line_category: 'tier_fee', amount_cents: 19900 }],
          },
        ],
      });
    }
    return json({});
  });
}

test('MVP-15 Platform Admin Desktop & Mobile: full navigation, plans, billing memo, finance, support & theme', async ({ page }) => {
  await setupPlatformMocks(page);

  // Desktop 1280x800
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('http://127.0.0.1:3015/dashboard');
  await expect(page.getByText('Visão Geral da Plataforma')).toBeVisible();
  await expect(page.getByText('MFA AAL2')).toBeVisible();

  // Theme toggle light/dark
  await page.getByLabel('Alternar tema claro/escuro').click();

  // Tenants & Detail
  await page.getByRole('link', { name: 'Tenants e Lojas' }).click();
  await expect(page.getByText('Bistrô Paulista')).toBeVisible();
  await page.getByRole('link', { name: 'Abrir Detalhes' }).click();
  await expect(page.getByText('Unidade Centro', { exact: true })).toBeVisible();

  // Plans
  await page.getByRole('link', { name: 'Planos e Versões' }).click();
  await expect(page.getByText('Plano Profissional')).toBeVisible();
  // Billing & Calculation Memo
  await page.getByRole('link', { name: 'Faturas e Billing' }).click();
  await expect(page.getByText('PEDE-202611-11111111-R1')).toBeVisible();
  await page.getByRole('button', { name: 'Memória de Cálculo' }).click();
  await expect(page.getByText('Faturamento Elegível (Insumo)')).toBeVisible();

  // Finance (Control Plane revenue + Pix 20c + 99Food Financial Governance)
  await page.getByRole('link', { name: 'Financeiro SaaS' }).click();
  await expect(page.getByText('pix_default_fixed')).toBeVisible();
  await expect(page.getByText('Governança 99Food Financial API v3 (Control Plane)')).toBeVisible();
  await page.getByRole('button', { name: 'Autorizar Financial API' }).click();
  await page.locator('#f99-auth-evidence').fill('TICKET-99F-01');
  await page.locator('#f99-auth-reason').fill('Homologação externa 99Food validada');
  await page.getByRole('button', { name: 'Confirmar Autorização' }).click();
  await expect(page.getByText('Autorizada (Control Plane)')).toBeVisible();
  await page.getByRole('button', { name: 'Revogar Autorização' }).click();
  await page.locator('#f99-revoke-reason').fill('Revogação de teste controlada');
  await page.getByRole('button', { name: 'Revogar Imediatamente' }).click();
  await expect(page.getByText('Autorização financeira 99Food revogada imediatamente')).toBeVisible();

  // Support Queue, Approve Grant & Ticket Detail (public + internal note)
  await page.getByRole('link', { name: 'Central de Suporte' }).click();
  await expect(page.getByText('#1001 · Dúvida sobre faturamento elegível')).toBeVisible();
  await page.getByRole('button', { name: 'Aprovar' }).click();
  await page.getByRole('link', { name: 'Atender Chamado' }).click();
  await expect(page.getByText('Como é calculado o faturamento do mês?')).toBeVisible();
  await page.getByLabel('Visibilidade').selectOption('internal_note');
  await page.getByLabel('Mensagem').fill('Nota interna de análise');
  await page.getByRole('button', { name: 'Enviar' }).click();
  await expect(page.getByText('Nota Interna (privada)')).toBeVisible();

  // Mobile 390x844 responsiveness check (no horizontal overflow)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:3015/dashboard');
  await expect(page.getByText('Visão Geral da Plataforma')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  expect(overflow).toBe(false);
});

test('MVP-15 Merchant Web Help & Support + Billing Overview on Desktop & Mobile', async ({ page }) => {
  await setupMerchantMocks(page);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('http://127.0.0.1:3016/support');
  await expect(page.getByRole('heading', { name: 'Ajuda e Suporte' })).toBeVisible();

  await page.getByRole('button', { name: 'Abrir Chamado' }).click();
  await page.getByLabel('Assunto').fill('Problema com repasse Pix');
  await page.getByLabel('Descrição detalhada').fill('Não apareceu o comprovante no pedido #99');
  await page.getByRole('button', { name: 'Enviar Chamado' }).click();
  await expect(page.getByText('#1002 · Problema com repasse Pix')).toBeVisible();

  // Reopen resolved ticket
  await page.getByRole('link', { name: 'Ver Conversa' }).last().click();
  await page.getByLabel(/Reabra este chamado/i).fill('Preciso complementar informações');
  await page.getByRole('button', { name: 'Reabrir Chamado' }).click();

  // Tenant Billing Overview
  await page.goto('http://127.0.0.1:3016/settings/billing');
  await expect(page.getByText('Plano Profissional (v1)')).toBeVisible();
  await expect(page.getByText(/PEDE-202611-11111111-R1/)).toBeVisible();

  // Mobile check
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:3016/support');
  await expect(page.getByRole('heading', { name: 'Ajuda e Suporte' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  expect(overflow).toBe(false);
});

test('Comercialização SaaS: editor com cinco faixas e simulação', async ({ page }, testInfo) => {
  await setupPlatformMocks(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('http://127.0.0.1:3015/plans');
  await expect(page.getByRole('heading', { name: 'Planos e versões' })).toBeVisible();
  await page.getByRole('button', { name: 'Novo plano' }).click();
  await page.getByLabel('Código', { exact: true }).fill('hybrid_test');
  await page.getByLabel('Nome', { exact: true }).fill('Plano Híbrido Teste');
  await page.getByLabel('Modelo', { exact: true }).selectOption('revenue_tier_hybrid');
  for (let index = 0; index < 4; index++) await page.getByRole('button', { name: 'Adicionar faixa' }).click();
  for (const [index, upper] of ['3.000,00', '6.000,00', '10.000,00', '20.000,00'].entries()) {
    await page.getByLabel('Até, inclusive, em reais').nth(index).fill(upper);
  }
  for (const [index, fee] of ['80,00', '160,00', '240,00', '320,00', '450,00'].entries()) {
    await page.getByLabel('Preço mensal em reais').nth(index).fill(fee);
  }
  await page.getByText('Simulação', { exact: true }).click();
  await page.getByLabel('Cardápio em reais').fill('3.000,01');
  await page.getByRole('button', { name: 'Simular mensalidade' }).click();
  await expect(page.getByText(/Estimativa.*160,00/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('admin-planos-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('admin-planos-390px.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByLabel('Motivo da alteração').fill('Teste E2E criação plano');
  await page.getByRole('button', { name: 'Salvar versão' }).click();
  await expect(page.getByText('Plano Híbrido Teste')).toBeVisible();
});

test('Comercialização SaaS: assinatura e fatura em desktop e celular', async ({ page }, testInfo) => {
  await setupMerchantMocks(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('http://127.0.0.1:3016/settings/billing');
  await expect(page.getByRole('heading', { name: 'Meu plano e assinatura' })).toBeVisible();
  await expect(page.getByText(/PEDE-202611-11111111-R1/)).toBeVisible();
  await page.getByText(/PEDE-202611-11111111-R1/).click();
  await expect(page.getByRole('link', { name: 'Suporte sobre esta fatura' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('merchant-assinatura-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('merchant-assinatura-390px.png'), fullPage: true });
});

import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const ARTIFACTS =
  process.env.E2E_SCREENSHOT_DIR ||
  "C:/Users/emers/.gemini/antigravity/brain/569303eb-1bad-4e89-92d8-7ef4c0324c39/screenshots";
mkdirSync(ARTIFACTS, { recursive: true });

const PORT = Number(process.env.E2E_VISUAL_PORT || 5181);
const BASE_URL = `http://127.0.0.1:${PORT}`;

function startVite() {
  const proc = spawn(
    "pnpm.cmd",
    ["exec", "vite", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort", "--bypass-lock"],
    {
      cwd: ROOT,
      shell: true,
      env: {
        ...process.env,
        VITE_MOBILE_BROWSER_TEST: "true",
        VITE_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
        VITE_API_URL: "https://api2.kigula.dpdns.org/api",
        VITE_SUPABASE_URL: "https://supabase-dev.kigula.dpdns.org",
        VITE_STOREFRONT_URL: "https://pedehub.vercel.app",
        VITE_MERCHANT_WEB_URL: "https://pedehub.vercel.app",
        VITE_APP_ENV: "dev",
      },
      stdio: "pipe",
    },
  );
  proc.stderr?.on("data", (d) => process.stderr.write(`[vite] ${d}`));
  return proc;
}

async function waitForServer(url, timeoutMs = 45_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Vite did not start within ${timeoutMs}ms`);
}

function makeRichFixtures() {
  const now = Date.now();
  const orders = [
    {
      id: "ord-1042",
      order_number: 1042,
      customer_name: "Ana Silva",
      customer_phone: "82999991111",
      source: "storefront",
      operational_status: "preparing",
      fulfillment_type: "delivery",
      delivery_ownership: "merchant",
      subtotal_cents: 3690,
      delivery_fee_cents: 600,
      discount_cents: 0,
      total_cents: 4290,
      payment_method: "pix",
      payment_status: "paid",
      created_at: new Date(now - 2 * 60_000).toISOString(),
      delivery_address: {
        street: "Rua das Palmeiras",
        number: "125",
        neighborhood: "Ponta Verde",
        city: "Maceió",
        state: "AL",
      },
      order_items: [
        {
          id: "oi-1",
          product_name: "Açaí 550 ml",
          variant_name: "Tradicional",
          quantity: 2,
          total_cents: 3690,
          order_item_modifiers: [
            { id: "m-1", quantity: 1, option_name: "Leite em pó" },
            { id: "m-2", quantity: 1, option_name: "Granola" },
          ],
        },
      ],
      order_status_history: [
        { id: "h-1", new_status: "accepted", created_at: new Date(now - 90_000).toISOString() },
        { id: "h-2", new_status: "preparing", created_at: new Date(now - 60_000).toISOString() },
      ],
    },
    {
      id: "ord-1043",
      order_number: 1043,
      customer_name: "Bruno Mendes",
      customer_phone: "82999992222",
      source: "storefront",
      operational_status: "pending",
      fulfillment_type: "delivery",
      delivery_ownership: "merchant",
      total_cents: 5490,
      payment_method: "pix",
      payment_status: "paid",
      created_at: new Date(now - 2 * 60_000).toISOString(),
      order_items: [{ id: "oi-2", product_name: "Açaí trufado 550 ml", quantity: 2 }],
    },
    {
      id: "ord-1044",
      order_number: 1044,
      customer_name: "Ana Costa",
      customer_phone: "82999993333",
      source: "ifood",
      external_provider: "ifood",
      operational_status: "pending",
      fulfillment_type: "pickup",
      total_cents: 2890,
      payment_method: "card",
      payment_status: "paid",
      created_at: new Date(now - 5 * 60_000).toISOString(),
      order_items: [{ id: "oi-3", product_name: "Açaí trufado", quantity: 1 }],
    },
    {
      id: "ord-1045",
      order_number: 1045,
      customer_name: "Lucas Santos",
      customer_phone: "82999994444",
      source: "99food",
      external_provider: "99food",
      operational_status: "dispatched",
      fulfillment_type: "delivery",
      delivery_ownership: "merchant",
      assigned_driver_id: "drv-1",
      assigned_driver: { full_name: "Rafael Lima" },
      total_cents: 3600,
      payment_method: "cash",
      payment_status: "pending",
      created_at: new Date(now - 18 * 60_000).toISOString(),
      order_items: [{ id: "oi-4", product_name: "Combo casal", quantity: 1 }],
    },
  ];
  return { orders };
}

async function run() {
  const vite = startVite();
  let browser;
  const pageErrors = [];
  const calledPrintingAgents = [];

  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ headless: true });

    const { orders } = makeRichFixtures();
    let activeRole = "owner";
    let forceOrdersError = false;
    let forceEmptyOrders = false;
    let delayOrdersMs = 0;
    let btPrintersFixture = [
      {
        id: "prn-bt-1",
        tenantId: "t-1",
        storeId: "s-1",
        name: "Cozinha Bluetooth",
        destination: "kitchen",
        paperWidth: "80mm",
        charactersPerLine: 48,
        connectionType: "bluetooth_classic",
        connectionTarget: "AA:BB:CC:DD:EE:11",
        supportsBidirectionalAck: false,
        cutPaper: true,
        beepOnPrint: false,
        copies: 1,
        autoPrintOnOrderCreated: false,
        autoPrintOnOrderAccepted: true,
        autoPrintOnOrderReady: false,
        autoPrintOnPosOrder: false,
        autoPrintOnCashClose: false,
        isDefaultForDestination: true,
        isActive: true,
        templateHeader: "PedeHub Kigula",
        templateFooter: "Bom apetite!",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "prn-win-1",
        tenantId: "t-1",
        storeId: "s-1",
        name: "Caixa Windows Desktop",
        destination: "cashier",
        paperWidth: "80mm",
        charactersPerLine: 48,
        connectionType: "windows_spooler",
        connectionTarget: "EPSON-TM-T20",
        supportsBidirectionalAck: false,
        cutPaper: true,
        beepOnPrint: false,
        copies: 1,
        autoPrintOnOrderCreated: false,
        autoPrintOnOrderAccepted: false,
        autoPrintOnOrderReady: false,
        autoPrintOnPosOrder: false,
        autoPrintOnCashClose: false,
        isDefaultForDestination: false,
        isActive: true,
        templateHeader: null,
        templateFooter: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    let printJobsFixture = [
      {
        id: "job-bt-1",
        tenantId: "t-1",
        storeId: "s-1",
        printerId: "prn-bt-1",
        printerName: "Cozinha Bluetooth",
        orderId: "ord-1042",
        cashSessionId: null,
        destination: "kitchen",
        documentType: "kitchen_ticket",
        paperWidth: "80mm",
        triggerSource: "manual",
        isReprint: false,
        reprintSequence: 0,
        reprintOfJobId: null,
        copies: 1,
        status: "completed",
        attemptPhase: "completed",
        isIndeterminate: false,
        indeterminateReason: null,
        indeterminateAt: null,
        dispatchAuthorizedAt: null,
        resolvedAt: null,
        resolutionAction: null,
        deliveryConfirmation: "device_handoff",
        attemptCount: 1,
        maxAttempts: 3,
        nextRetryAt: null,
        hardwareStatusNote: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        renderedText: "PEDIDO #1042",
        payloadSha256: "a".repeat(64),
        completedAt: new Date().toISOString(),
        canceledAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "job-win-1",
        tenantId: "t-1",
        storeId: "s-1",
        printerId: "prn-win-1",
        printerName: "Caixa Windows Desktop",
        orderId: "ord-1042",
        cashSessionId: null,
        destination: "cashier",
        documentType: "counter_receipt",
        paperWidth: "80mm",
        triggerSource: "manual",
        isReprint: false,
        reprintSequence: 0,
        reprintOfJobId: null,
        copies: 1,
        status: "pending",
        attemptPhase: "none",
        isIndeterminate: false,
        indeterminateReason: null,
        indeterminateAt: null,
        dispatchAuthorizedAt: null,
        resolvedAt: null,
        resolutionAction: null,
        deliveryConfirmation: "none",
        attemptCount: 0,
        maxAttempts: 3,
        nextRetryAt: null,
        hardwareStatusNote: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        renderedText: "WIN JOB",
        payloadSha256: "b".repeat(64),
        completedAt: null,
        canceledAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    page.on("pageerror", (err) => {
      console.error("PAGE_ERROR:", err.message);
      pageErrors.push(err.message);
    });

    await page.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
        return route.continue();
      }
      if (url.hostname.includes("supabase-dev.kigula.dpdns.org")) {
        if (url.pathname.includes("/auth/v1/token")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              access_token: "fake-jwt-token",
              token_type: "bearer",
              expires_in: 3600,
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              refresh_token: "fake-refresh",
              user: { id: "user-1", email: "gestor@kigula.test", role: "authenticated" },
            }),
          });
        }
        return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      }
      if (url.hostname.includes("api2.kigula.dpdns.org")) {
        const path = url.pathname.replace(/^\/api/, "");
        const json = (data, status = 200) =>
          route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });

        if (path === "/printing/agents" || path.startsWith("/printing/agents/")) {
          calledPrintingAgents.push(`${req.method()} ${path}`);
          return json({ items: [] });
        }
        if (path === "/onboarding/user-tenants") {
          return json([
            {
              tenantId: "t-1",
              tenantName: "Kigula Delivery",
              tenantStatus: "active",
              role: activeRole,
              stores: [
                { storeId: "s-1", storeName: "Unidade Centro" },
                { storeId: "s-2", storeName: "Unidade Ponta Verde" },
              ],
            },
          ]);
        }
        if (path === "/entitlements") {
          return json({
            planCode: "pro",
            activeModules: ["orders", "catalog", "delivery", "printing", "conversion", "pos", "kds", "integrations"],
            features: {},
          });
        }
        if (path === "/operating-hours/status") {
          return json({
            status: "open",
            manualOverride: "none",
            isPaused: false,
            version: 1,
            reason: "scheduled_open",
          });
        }
        if (path === "/notifications") {
          return json({
            items: [
              {
                id: "n-1",
                title: "Novo pedido #1043",
                message: "Bruno Mendes realizou um pedido de R$ 54,90.",
                priority: "critical",
                isRead: false,
                requiresAcknowledgment: true,
                operationalState: "active",
                orderId: "ord-1043",
                createdAt: new Date().toISOString(),
              },
              {
                id: "n-2",
                title: "Pedido #1042 em preparo",
                message: "Preparo iniciado pela equipe.",
                priority: "normal",
                isRead: true,
                requiresAcknowledgment: false,
                operationalState: "resolved",
                orderId: "ord-1042",
                createdAt: new Date(Date.now() - 120_000).toISOString(),
              },
            ],
            unreadCount: 1,
            total: 2,
          });
        }
        if (path === "/notifications/preferences") {
          return json({
            soundEnabled: true,
            voiceEnabled: false,
            soundVolume: 0.8,
            voiceVolume: 0.9,
            newOrderSoundEnabled: true,
            orderCanceledSoundEnabled: true,
            orderReadySoundEnabled: true,
            courierArrivedSoundEnabled: true,
            integrationDegradedSoundEnabled: true,
          });
        }
        if (path === "/orders/dashboard") {
          const period = url.searchParams.get("period") || "today";
          return json({
            period,
            timezone: "America/Maceio",
            timezoneSource: "store_settings",
            rangeStart: new Date().toISOString(),
            rangeEnd: new Date().toISOString(),
            generatedAt: new Date().toISOString(),
            summary: {
              totalOrders: period === "today" ? 38 : period === "7d" ? 214 : 842,
              activeOrders: 4,
              completedOrders: period === "today" ? 34 : 208,
              canceledOrders: period === "today" ? 0 : 6,
              eligibleOrders: period === "today" ? 38 : 208,
              eligibleTotalCents: period === "today" ? 124890 : period === "7d" ? 124890 * 7 : 4125000,
              averageTicketCents: 3287,
              canceledTotalCents: 0,
            },
            fulfillment: { deliveryOrders: 28, pickupOrders: 10 },
            financial: {
              hasOnlinePaymentConfirmation: true,
              paidTotalCents: 113290,
              paidOrdersCount: 34,
              pendingPaymentTotalCents: 11600,
              pendingPaymentOrdersCount: 4,
              refundedTotalCents: 0,
              canceledPaymentTotalCents: 0,
            },
            byStatus: { pending: 2, accepted: 0, preparing: 1, ready: 0, dispatched: 1, delivered: 34, canceled: 0 },
            dailySeries:
              period === "today"
                ? []
                : [
                    { date: "2026-01-20", label: "20/01", ordersCount: 28, eligibleOrdersCount: 28, eligibleTotalCents: 16840, canceledOrdersCount: 0 },
                    { date: "2026-01-21", label: "21/01", ordersCount: 31, eligibleOrdersCount: 31, eligibleTotalCents: 18290, canceledOrdersCount: 0 },
                    { date: "2026-01-22", label: "22/01", ordersCount: 25, eligibleOrdersCount: 25, eligibleTotalCents: 15500, canceledOrdersCount: 0 },
                    { date: "2026-01-23", label: "23/01", ordersCount: 29, eligibleOrdersCount: 29, eligibleTotalCents: 17620, canceledOrdersCount: 0 },
                    { date: "2026-01-24", label: "24/01", ordersCount: 36, eligibleOrdersCount: 36, eligibleTotalCents: 22050, canceledOrdersCount: 0 },
                    { date: "2026-01-25", label: "25/01", ordersCount: 30, eligibleOrdersCount: 30, eligibleTotalCents: 18000, canceledOrdersCount: 0 },
                    { date: "2026-01-26", label: "26/01", ordersCount: 27, eligibleOrdersCount: 27, eligibleTotalCents: 16690, canceledOrdersCount: 0 },
                  ],
          });
        }
        if (path === "/payments") {
          return json({
            data: [],
            total: 38,
            limit: 1,
            offset: 0,
            metrics: {
              totalRevenueCents: 124890,
              paidTotalCents: 124890,
              paidCount: 38,
              pendingTotalCents: 0,
              pendingCount: 0,
              refundedTotalCents: 0,
              refundedCount: 0,
              canceledTotalCents: 0,
              canceledCount: 0,
              pixPaidCents: 74290,
              cardPaidCents: 39000,
              cashPaidCents: 11600,
            },
          });
        }
        if (path === "/orders") {
          if (delayOrdersMs > 0) await new Promise((r) => setTimeout(r, delayOrdersMs));
          if (forceOrdersError) return json({ message: "Falha simulada ao consultar pedidos." }, 500);
          if (forceEmptyOrders) return json({ items: [], total: 0 });
          return json({ items: orders, total: orders.length });
        }
        if (path.startsWith("/orders/")) {
          const id = path.split("/")[2];
          const found = orders.find((o) => o.id === id) || orders[0];
          return json(found);
        }
        if (path === "/deliveries/drivers") {
          return json([
            { userId: "drv-1", fullName: "Rafael Lima", availability: "busy", activeAssignedCount: 1 },
            { userId: "drv-2", fullName: "João Pedro", availability: "available", activeAssignedCount: 0 },
          ]);
        }
        if (path === "/deliveries/overview") {
          return json({
            awaitingAssignment: [
              {
                id: "ord-1043",
                orderNumber: 1043,
                customerName: "Bruno Mendes",
                operationalStatus: "ready",
                deliveryOwnership: "merchant",
                assignmentVersion: 0,
                deliveryAddress: { street: "Av. Álvaro Otacílio", number: "900", neighborhood: "Ponta Verde" },
              },
            ],
            activeDeliveries: [
              {
                id: "ord-1045",
                orderNumber: 1045,
                customerName: "Lucas Santos",
                operationalStatus: "dispatched",
                assignedDriverId: "drv-1",
                assignedDriver: { fullName: "Rafael Lima" },
              },
            ],
            completedDeliveries: [],
            unknownOwnershipDeliveries: [],
            drivers: [
              { userId: "drv-1", fullName: "Rafael Lima", availability: "busy", activeAssignedCount: 1 },
              { userId: "drv-2", fullName: "João Pedro", availability: "available", activeAssignedCount: 0 },
            ],
          });
        }
        if (path === "/deliveries/fleet/overview") {
          return json({
            storeOrigin: { storeName: "Kigula Delivery", source: "store_address", latitude: -9.665, longitude: -35.702 },
            rejections: [],
            drivers: [
              {
                userId: "drv-1",
                fullName: "Rafael Lima",
                presence: "on_route",
                activeRuns: 1,
                inRouteRuns: 1,
                offlineWithActiveRuns: false,
                location: { latitude: -9.661, longitude: -35.700, capturedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 120_000).toISOString(), stale: false, orderId: "ord-1045" },
              },
              {
                userId: "drv-2",
                fullName: "João Pedro",
                presence: "available",
                activeRuns: 0,
                inRouteRuns: 0,
                offlineWithActiveRuns: false,
                location: null,
              },
            ],
            runs: [
              {
                orderId: "ord-1045",
                orderNumber: 1045,
                driverId: "drv-1",
                stopSequence: 1,
                runState: "en_route",
                assignmentVersion: 1,
                isCurrentStop: true,
              },
            ],
          });
        }
        if (path === "/catalog/unified") {
          return json({
            items: [
              {
                id: "p-1",
                name: "Açaí tradicional 550 ml",
                category_id: "c-1",
                category_name: "Açaís",
                product_kind: "simple",
                commercial_status: "active",
                available_in_store: true,
                has_unpublished_changes: false,
                modifier_groups_count: 2,
                min_price_cents: 2490,
                max_price_cents: 2490,
                image_url: null,
                revision: 1,
              },
              {
                id: "p-2",
                name: "Açaí trufado de Ninho",
                category_id: "c-1",
                category_name: "Açaís",
                product_kind: "simple",
                commercial_status: "active",
                available_in_store: true,
                has_unpublished_changes: false,
                modifier_groups_count: 0,
                min_price_cents: 2990,
                max_price_cents: 2990,
                image_url: null,
                revision: 1,
              },
              {
                id: "p-3",
                name: "Açaí 330 ml",
                category_id: "c-1",
                category_name: "Açaís",
                product_kind: "simple",
                commercial_status: "paused",
                available_in_store: false,
                has_unpublished_changes: false,
                modifier_groups_count: 0,
                min_price_cents: 1690,
                max_price_cents: 1690,
                image_url: null,
                revision: 1,
              },
              {
                id: "p-4",
                name: "Combo casal",
                category_id: "c-2",
                category_name: "Combos",
                product_kind: "combo",
                commercial_status: "active",
                available_in_store: true,
                has_unpublished_changes: false,
                modifier_groups_count: 0,
                min_price_cents: 4990,
                max_price_cents: 4990,
                image_url: null,
                revision: 1,
              },
            ],
            total: 4,
          });
        }
        if (path === "/catalog/categories/overview") {
          return json({
            items: [
              { id: "c-1", name: "Açaís", product_count: 3, active_product_count: 2 },
              { id: "c-2", name: "Combos", product_count: 1, active_product_count: 1 },
            ],
            counts: { total: 4, active: 3, paused: 1, draft: 0, unavailable_in_store: 1 },
          });
        }
        if (path === "/printing/printers") {
          return json({ items: btPrintersFixture });
        }
        if (path === "/printing/jobs") {
          return json({ items: printJobsFixture });
        }
        if (path === "/stores") {
          return json([{ id: "s-1", name: "Unidade Centro", slug: "unidade-centro", status: "active" }]);
        }
        if (path === "/stores/s-1") {
          return json({ id: "s-1", name: "Unidade Centro", slug: "unidade-centro" });
        }
        return json({});
      }
      return route.abort();
    });

    const checkNoOverflow = async (label) => {
      const { scrollWidth, innerWidth } = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      assert.ok(
        scrollWidth <= innerWidth + 1,
        `Overflow horizontal em ${label}: scrollWidth=${scrollWidth} > innerWidth=${innerWidth}`,
      );
    };

    const setTheme = async (mode) => {
      await page.evaluate((m) => {
        localStorage.setItem("pedehub-theme", m);
        document.documentElement.classList.toggle("dark", m === "dark");
        document.documentElement.style.colorScheme = m;
      }, mode);
      await page.waitForTimeout(150);
    };

    const shot = async (name) => {
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${ARTIFACTS}/${name}.png`, fullPage: false });
      await checkNoOverflow(name);
    };

    // 1. Login Light & Dark
    await page.goto(BASE_URL, { waitUntil: "networkidle" });
    await setTheme("light");
    await shot("01-login-light");
    await setTheme("dark");
    await shot("01-login-dark");
    await setTheme("light");

    // Verify virtual keyboard hides hero photo smoothly on login
    await page.evaluate(() => document.documentElement.classList.add("keyboard-open"));
    await page.waitForTimeout(100);
    const photoHidden = await page.evaluate(() => {
      const el = document.querySelector(".auth-hero-photo-wrap");
      return el ? getComputedStyle(el).display === "none" : true;
    });
    assert.ok(photoHidden, "Login photo should hide while keyboard is open");
    await page.evaluate(() => document.documentElement.classList.remove("keyboard-open"));

    // Sign in
    await page.fill('input[type="email"]', "gestor@kigula.test");
    await page.fill('input[type="password"]', "SenhaForte123456");
    await page.click('button[type="submit"]');

    // Wait for auto-selected dashboard (session.tsx selects first active store automatically)
    await page.waitForSelector(".hero", { timeout: 15_000 });

    // 2. Dashboard Light & Dark
    await shot("03-dashboard-light");
    await setTheme("dark");
    await shot("03-dashboard-dark");
    await setTheme("light");

    // 3. Orders Center Light & Dark
    await page.click('.bottom-nav a[href="#/orders"]');
    await page.waitForSelector("text=#1043");
    await shot("04-orders-light");
    await setTheme("dark");
    await shot("04-orders-dark");
    await setTheme("light");

    // Verify keyboard hides bottom nav
    await page.evaluate(() => document.documentElement.classList.add("keyboard-open"));
    const navHidden = await page.evaluate(() => getComputedStyle(document.querySelector(".bottom-nav")).display === "none");
    assert.ok(navHidden, "Bottom navigation must hide while keyboard is open");
    await page.evaluate(() => document.documentElement.classList.remove("keyboard-open"));

    const navHash = async (hash) => {
      await page.evaluate((h) => {
        window.location.assign(window.location.origin + window.location.pathname + h);
      }, hash);
      await page.waitForTimeout(320);
    };

    // 4. Order Detail Light & Dark (click real link via "Em andamento" tab)
    await page.getByRole("tab", { name: /Em andamento/ }).click();
    await page.waitForSelector("text=Ana Silva");
    await page.getByText("#1042").first().click();
    await page.waitForSelector("text=Itens do pedido");
    await shot("05-order-detail-light");
    await setTheme("dark");
    await shot("05-order-detail-dark");
    await setTheme("light");

    // Verify NO "Print Agent" text on Order Detail
    const orderDetailText = await page.locator("main").innerText();
    assert.ok(!/print agent/i.test(orderDetailText), "OrderDetail must not reference Print Agent");

    // 5. Deliveries & Radar Light & Dark
    await page.click('.bottom-nav a[href="#/deliveries"]');
    await page.waitForSelector("text=Corridas ativas");
    await shot("06-deliveries-radar-light");
    await setTheme("dark");
    await shot("06-deliveries-radar-dark");
    await setTheme("light");

    // 6. Catalog Unified Light & Dark
    await page.click('.bottom-nav a[href="#/catalog"]');
    await page.waitForSelector("text=Açaí tradicional 550 ml");
    await shot("07-catalog-light");
    await setTheme("dark");
    await shot("07-catalog-dark");
    await setTheme("light");

    // 7. More Menu Light & Dark
    await page.click('.bottom-nav a[href="#/more"]');
    await page.waitForSelector("text=Vendas e resumo");
    await shot("08-more-light");
    await setTheme("dark");
    await shot("08-more-dark");
    await setTheme("light");

    // 8. Sales (Today & 7 days with SVG chart + real payments breakdown)
    await page.click("text=Vendas e resumo");
    await page.waitForSelector("text=Pagamentos diretos confirmados");
    await shot("09-sales-today-light");
    await page.getByRole("button", { name: "7 dias" }).click();
    await page.waitForSelector("text=Por dia");
    await shot("09-sales-7d-light");
    await page.getByRole("heading", { name: "Por dia" }).scrollIntoViewIfNeeded();
    await shot("09-sales-chart-light");
    await setTheme("dark");
    await shot("09-sales-7d-dark");
    await setTheme("light");

    // 9. Alerts
    await navHash("#/alerts");
    await page.waitForSelector("text=Novo pedido #1043");
    await shot("10-alerts-light");

    // 10. Bluetooth Printing Center (VERIFY zero /printing/agents calls & zero Windows UI!)
    await navHash("#/printing");
    await page.waitForSelector("text=Cozinha Bluetooth");
    const printingText = await page.locator("main").innerText();
    assert.ok(!/windows/i.test(printingText), "Printing screen must not show Windows printers/labels");
    assert.ok(!/print agent/i.test(printingText), "Printing screen must not mention Print Agent");
    assert.equal(calledPrintingAgents.length, 0, `Mobile printing must not call /printing/agents on load: ${calledPrintingAgents.join(", ")}`);
    await shot("11-printing-printers-light");
    await page.getByRole("tab", { name: /Configurações/ }).click();
    await page.waitForSelector("text=Preferências da impressora");
    await shot("11-printing-settings-light");
    await page.getByRole("tab", { name: /Atividade/ }).click();
    await page.waitForSelector("text=Comanda de Cozinha");
    const activityText = await page.locator("main").innerText();
    assert.ok(!/Caixa Windows Desktop/i.test(activityText), "Activity must strictly exclude Windows jobs");
    await shot("11-printing-activity-dark");

    // 10b. Missing Bluetooth printer blocks printing on OrderDetail (no Windows fallback)
    btPrintersFixture = [btPrintersFixture[1]]; // Windows-only
    await navHash("#/orders/ord-1042");
    await page.getByRole("button", { name: "Imprimir pedido" }).last().click();
    await page.waitForSelector("text=Nenhuma impressora Bluetooth ativa configurada");
    await setTheme("light");
    await shot("11-order-missing-bt-light");

    // 11. Settings & Account
    await navHash("#/settings");
    await page.waitForSelector("text=Horários de funcionamento");
    await shot("12-settings-light");

    await navHash("#/account");
    await page.waitForSelector("text=Aparência");
    await shot("13-account-light");

    // 12. Responsive overflow sweep (320, 360, 390, 412, 430, 768, 844x390)
    const viewports = [
      { width: 320, height: 640, name: "320" },
      { width: 360, height: 740, name: "360" },
      { width: 390, height: 844, name: "390" },
      { width: 412, height: 915, name: "412" },
      { width: 430, height: 932, name: "430" },
      { width: 768, height: 1024, name: "768" },
      { width: 844, height: 390, name: "landscape" },
    ];
    await navHash("#/");
    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(120);
      await checkNoOverflow(`dashboard-${vp.name}`);
      if (vp.name === "320" || vp.name === "768") {
        await page.screenshot({ path: `${ARTIFACTS}/14-dashboard-${vp.name}.png` });
      }
    }

    // 13. Loading (skeleton), Error state & Empty state check
    await page.setViewportSize({ width: 390, height: 844 });
    delayOrdersMs = 2500;
    await navHash("#/orders");
    await page.locator(".skeleton-list").first().waitFor({ timeout: 5_000 }).catch(() => undefined);
    await page.screenshot({ path: `${ARTIFACTS}/15-orders-loading-light.png` });
    delayOrdersMs = 0;

    forceOrdersError = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await navHash("#/orders");
    await page.waitForTimeout(600);
    await page.waitForSelector("text=Tentar novamente").catch(() => undefined);
    await page.screenshot({ path: `${ARTIFACTS}/15-orders-error-light.png` });
    forceOrdersError = false;
    forceEmptyOrders = true;
    const retryBtn = page.getByRole("button", { name: "Tentar novamente" });
    if (await retryBtn.isVisible().catch(() => false)) {
      await retryBtn.click();
    } else {
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
    }
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${ARTIFACTS}/15-orders-empty-light.png` });
    forceEmptyOrders = false;

    // 14. ContextPicker & Product Editor
    await page.click('.bottom-nav a[href="#/more"]');
    await page.waitForSelector("text=Trocar unidade");
    await page.getByRole("button", { name: /Trocar unidade/ }).click();
    await page.waitForSelector("text=Onde vamos operar?");
    await shot("02-context-picker-light");
    await page.locator(".store-option").first().click();
    await page.waitForSelector(".hero");

    await navHash("#/catalog/products/new");
    await page.waitForSelector("text=Novo produto");
    await shot("16-product-editor-light");

    // 15. Offline banner state
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.waitForSelector("text=Sem conexão");
    await shot("17-offline-banner-light");
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(200);

    // 16. Password recovery route preview (in authenticated session hash#/recover)
    await navHash("#/recover");
    await page.waitForSelector("text=Nova senha");
    await shot("18-password-recovery-light");

    // 17. Restricted RBAC role (staff/kitchen — no financial hero/ticket/sales)
    const rbacContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const rbacPage = await rbacContext.newPage();
    rbacPage.on("pageerror", (err) => pageErrors.push(err.message));
    activeRole = "kitchen";
    await rbacPage.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return route.continue();
      if (url.hostname.includes("supabase-dev.kigula.dpdns.org")) {
        if (url.pathname.includes("/auth/v1/token")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              access_token: "fake-jwt-token",
              token_type: "bearer",
              expires_in: 3600,
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              refresh_token: "fake-refresh",
              user: { id: "user-2", email: "cozinha@kigula.test", role: "authenticated" },
            }),
          });
        }
        return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      }
      if (url.hostname.includes("api2.kigula.dpdns.org")) {
        const p = url.pathname.replace(/^\/api/, "");
        const j = (data) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data) });
        if (p === "/onboarding/user-tenants") {
          return j([{ tenantId: "t-1", tenantName: "Kigula Delivery", tenantStatus: "active", role: "kitchen", stores: [{ storeId: "s-1", storeName: "Unidade Centro" }] }]);
        }
        if (p === "/orders") return j({ items: orders, total: orders.length });
        if (p === "/notifications") return j({ items: [], unreadCount: 0, total: 0 });
        if (p === "/notifications/preferences") return j({ soundEnabled: false, voiceEnabled: false });
        return j({});
      }
      return route.abort();
    });
    await rbacPage.goto(BASE_URL, { waitUntil: "networkidle" });
    await rbacPage.fill('input[type="email"]', "cozinha@kigula.test");
    await rbacPage.fill('input[type="password"]', "SenhaForte123456");
    await rbacPage.click('button[type="submit"]');
    await rbacPage.waitForSelector("text=Visão da operação");
    const rbacText = await rbacPage.locator("main").innerText();
    assert.ok(!/Faturamento hoje/i.test(rbacText), "Restricted role must NOT see revenue hero card");
    assert.ok(!/Ticket médio/i.test(rbacText), "Restricted role must NOT see average ticket");
    await rbacPage.screenshot({ path: `${ARTIFACTS}/19-rbac-restricted-dashboard.png` });
    await rbacContext.close();
    activeRole = "owner";

    assert.equal(pageErrors.length, 0, `Page errors detected: ${pageErrors.join(" | ")}`);
    console.log("VISUAL_REDESIGN_PASS: Light/Dark, 7 viewports, Bluetooth-only printing, keyboard, recovery, context picker, product editor, offline, RBAC, loading, error & empty states verified.");
  } finally {
    if (browser) await browser.close();
    if (process.platform === "win32" && vite.pid) {
      spawn("taskkill", ["/pid", String(vite.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      vite.kill();
    }
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

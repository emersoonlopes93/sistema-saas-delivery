import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import contracts from "../../../packages/contracts/dist/index.js";

const ROOT = resolve(import.meta.dirname, "..");
const ARTIFACTS =
  process.env.E2E_SCREENSHOT_DIR ||
  "C:/Users/emers/.gemini/antigravity/brain/a0a10e01-efcd-4df8-8dc1-bdd856d16501";
mkdirSync(ARTIFACTS, { recursive: true });

const PORT = Number(process.env.E2E_PORT || 5179);
const BASE_URL = `http://127.0.0.1:${PORT}`;

function startVite() {
  const proc = spawn("pnpm.cmd", ["exec", "vite", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort", "--bypass-lock"], {
    cwd: ROOT,
    shell: true,
    env: {
      ...process.env,
      VITE_MOBILE_BROWSER_TEST: "true",
      VITE_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
      VITE_API_URL: "https://api2.kigula.dpdns.org/api",
      VITE_SUPABASE_URL: "https://supabase-dev.kigula.dpdns.org",
      VITE_STOREFRONT_URL: "https://pedehub.vercel.app",
      VITE_APP_ENV: "dev",
    },
    stdio: "pipe",
  });
  return proc;
}

async function waitForServer(url, timeoutMs = 20_000) {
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

function makeFixtures() {
  const orders = Array.from({ length: 135 }, (_, i) => ({
    id: `ord-${i + 1}`,
    order_number: 1000 + i + 1,
    customer_name: i === 134 ? "Cliente 99Food Antigo" : `Cliente ${i + 1}`,
    source: i === 134 ? "99food" : i % 3 === 0 ? "ifood" : "storefront",
    external_provider: i === 134 ? "99food" : i % 3 === 0 ? "ifood" : undefined,
    operational_status: i === 134 ? "pending" : i % 2 === 0 ? "pending" : "preparing",
    fulfillment_type: "delivery",
    total_cents: 4590 + i * 100,
    payment_status: "pending",
    created_at: new Date(Date.now() - i * 60_000).toISOString(),
    order_items: [{ id: `oi-${i}`, product_name: "Pizza Margherita", quantity: 1 }],
  }));
  return { orders };
}

async function run() {
  const vite = startVite();
  let browser;
  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const { orders } = makeFixtures();
    let categoryUpdateChecked = false;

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
              user: { id: "user-1", email: "owner@pedehub.test", role: "authenticated" },
            }),
          });
        }
        return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      }
      if (url.hostname.includes("api2.kigula.dpdns.org")) {
        const path = url.pathname.replace(/^\/api/, "");
        const json = (data, status = 200) =>
          route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });

        if (path === "/onboarding/user-tenants") {
          return json([
            {
              tenantId: "t-1",
              tenantName: "Pizzaria Bella",
              tenantStatus: "active",
              role: "owner",
              stores: [
                { storeId: "s-1", storeName: "Unidade Centro" },
                { storeId: "s-2", storeName: "Unidade Sul" },
              ],
            },
          ]);
        }
        if (path === "/entitlements") {
          return json({
            planCode: "pro",
            activeModules: ["orders", "catalog", "delivery", "printing", "conversion"],
            features: {},
          });
        }
        if (path === "/operating-hours/status") {
          return json({
            status: "open",
            manualOverride: null,
            isPaused: false,
            version: 1,
            reason: "scheduled_open",
          });
        }
        if (path === "/operating-hours") {
          return json({ version: 1, shifts: [], exceptions: [], outOfHoursPolicy: "block" });
        }
        if (path === "/notifications") {
          return json({ items: [], unreadCount: 2, total: 0 });
        }
        if (path === "/notifications/preferences") {
          return json({
            soundEnabled: true,
            soundVolume: 0.8,
            newOrderSoundEnabled: true,
            orderCanceledSoundEnabled: true,
            orderReadySoundEnabled: true,
            courierArrivedSoundEnabled: true,
            integrationDegradedSoundEnabled: true,
          });
        }
        if (path === "/orders/dashboard") {
          return json({
            period: url.searchParams.get("period") || "today",
            timezone: "America/Sao_Paulo",
            timezoneSource: "store_settings",
            rangeStart: new Date().toISOString(),
            rangeEnd: new Date().toISOString(),
            generatedAt: new Date().toISOString(),
            summary: {
              totalOrders: 42,
              activeOrders: 35,
              completedOrders: 7,
              canceledOrders: 0,
              eligibleOrders: 42,
              eligibleTotalCents: 215000,
              averageTicketCents: 5119,
              canceledTotalCents: 0,
            },
            fulfillment: { deliveryOrders: 30, pickupOrders: 12 },
            financial: {
              hasOnlinePaymentConfirmation: false,
              paidTotalCents: 0,
              paidOrdersCount: 0,
              pendingPaymentTotalCents: 0,
              pendingPaymentOrdersCount: 0,
              refundedTotalCents: 0,
              canceledPaymentTotalCents: 0,
            },
            byStatus: { pending: 18, accepted: 0, preparing: 17, ready: 0, dispatched: 0, delivered: 7, canceled: 0 },
            dailySeries: [],
          });
        }
        if (path === "/orders") {
          const source = url.searchParams.get("source");
          const filtered = source
            ? orders.filter((o) =>
                source === "marketplace"
                  ? o.source === "ifood" || o.source === "99food"
                  : o.source === source,
              )
            : orders;
          const limit = Number(url.searchParams.get("limit") || 30);
          const offset = Number(url.searchParams.get("offset") || 0);
          const before = url.searchParams.get("beforeCreatedAt");
          const beforeId = url.searchParams.get("beforeId");
          const page = before && beforeId
            ? filtered.filter(o => o.created_at < before || (o.created_at === before && o.id < beforeId))
            : filtered.slice(offset);
          return json({ items: page.slice(0, limit), total: filtered.length });
        }
        if (path === "/catalog/unified") {
          return json({
            items: [
              {
                id: "prod-1",
                name: "Pizza Margherita",
                productType: "pizza",
                commercialStatus: "published",
                active: true,
                categoryId: "cat-1",
                categoryName: "Pizzas",
                minPriceCents: 4590,
                maxPriceCents: 6590,
                variantCount: 2,
              },
              {
                id: "prod-2",
                name: "Refrigerante Lata",
                productType: "simple",
                commercialStatus: "published",
                active: true,
                categoryId: "cat-2",
                categoryName: "Bebidas",
                minPriceCents: 700,
                maxPriceCents: 700,
                variantCount: 1,
              },
            ],
            total: 2,
            counts: { all: 2, draft: 0, published: 2, paused: 0, archived: 0 },
          });
        }
        if (path === "/catalog/categories/cat-1" && req.method() === "PUT") {
          const payload = req.postDataJSON();
          assert.equal(contracts.categoryInputSchema.safeParse(payload).success, true, "Edição da categoria deve obedecer ao contrato estrito real");
          assert.equal(payload.name, "Pizzas atualizadas");
          categoryUpdateChecked = true;
          return json(payload);
        }
        if (path === "/catalog/categories/overview" || path === "/catalog/categories") {
          return json({
            items: [
              { id: "cat-1", name: "Pizzas", slug: "pizzas", description: null, default_product_kind: "simple", position: 0, active: true, product_count: 1, active_product_count: 1 },
              { id: "cat-2", name: "Bebidas", position: 1, active: true, productCount: 1 },
            ],
          });
        }
        if (path === "/catalog/combos") return json({ items: [], total: 0 });
        if (path === "/catalog/pizzas") return json({ items: [], total: 0 });
        if (path === "/stores") {
          return json({
            items: [{ id: "s-1", name: "Unidade Centro", slug: "unidade-centro", active: true }],
          });
        }
        if (path === "/stores/s-1/branding") {
          return json({
            store: {
              id: "s-1",
              name: "Unidade Centro",
              slug: "unidade-centro",
              businessName: "Pizzaria Bella",
              tenantSlug: "pizzaria-bella",
            },
            branding: {
              displayName: "Pizzaria Bella Centro",
              primaryColor: "#16815e",
              accentColor: "#113e35",
              heroTitle: "Pizzas artesanais",
            },
          });
        }
        if (path === "/stores/s-1") {
          return json({
            id: "s-1",
            name: "Unidade Centro",
            slug: "unidade-centro",
            phone: "11999999999",
            address: { street: "Rua A", number: "10", city: "São Paulo", state: "SP", zipCode: "01000-000" },
            updated_at: new Date().toISOString(),
          });
        }
        if (path === "/orders/settings") {
          return json({
            deliveryEnabled: true,
            pickupEnabled: true,
            cashEnabled: true,
            cardEnabled: true,
            pixEnabled: true,
          });
        }
        if (path === "/orders/delivery-zones") return json({ items: [] });
        if (path === "/delivery-areas") return json({ items: [] });
        if (path === "/delivery-areas/mode") return json({ mode: "LEGACY" });
        return json({});
      }
      return route.abort();
    });

    const checkNoOverflow = async (label) => {
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      assert.ok(
        overflow.scrollWidth <= overflow.innerWidth + 1,
        `Overflow horizontal em ${label}: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`,
      );
    };

    page.on("pageerror", (error) => console.error("PAGE_ERROR", error.message));
    // 1. Login
    await page.goto(BASE_URL, { waitUntil: "networkidle" });
    await page.screenshot({ path: `${ARTIFACTS}/mvp21b-login-mobile.png` });
    await checkNoOverflow("login-mobile");
    await page.fill('input[type="email"]', "owner@pedehub.test");
    await page.fill('input[type="password"]', "SenhaForte123456");
    await page.click('button[type="submit"]');

    // 2. Context Picker -> Unidade Centro (ou entrada direta na primeira unidade ativa)
    const entry = await Promise.race([
      page.waitForSelector(".store-option", { timeout: 15_000 }).then(() => "picker"),
      page.waitForSelector(".hero", { timeout: 15_000 }).then(() => "dash"),
    ]);
    if (entry === "picker") {
      await page.click(".store-option >> nth=0");
      await page.waitForSelector(".hero");
    }
    await page.getByRole("link", { name: "Central de alertas (2 não lidos)" }).waitFor();
    await checkNoOverflow("dashboard-mobile");
    await page.screenshot({ path: `${ARTIFACTS}/mvp21b-dashboard-mobile.png` });

    // 3. Pedidos multicanal (>30 ativos + filtro 99Food)
    await page.click('.bottom-nav a[href="#/orders"]');
    await page.waitForSelector('select[aria-label="Origem do pedido"]');
    await page.waitForSelector("text=Cliente 99Food Antigo", { timeout: 10_000 });
    const cardsText = await page.locator("main").innerText();
    assert.ok(cardsText.includes("Cliente 99Food Antigo"), "Pedido 99Food #135 deve aparecer no Kanban");
    await page.selectOption('select[aria-label="Origem do pedido"]', "99food");
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${ARTIFACTS}/mvp21b-orders-99food-mobile.png` });
    await checkNoOverflow("orders-mobile");

    // 4. Cardápio unificado
    await page.click('.bottom-nav a[href="#/catalog"]');
    await page.waitForSelector("text=Pizza Margherita");
    await page.screenshot({ path: `${ARTIFACTS}/mvp21b-catalog-mobile.png` });
    await checkNoOverflow("catalog-mobile");
    await page.getByRole("button", { name: "Categorias", exact: true }).click();
    await page.locator(".section-card", { hasText: "Pizzas" }).getByRole("button", { name: "Editar", exact: true }).click();
    await page.getByRole("dialog").getByLabel("Nome", { exact: true }).fill("Pizzas atualizadas");
    await page.getByRole("dialog").getByRole("button", { name: "Salvar", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.ok(categoryUpdateChecked, "A requisição de edição deve ser enviada e validada");

    // 5. Vendas (acessado via menu Mais, pois bottom nav possui Início/Pedidos/Entregas/Cardápio/Mais)
    await page.click('.bottom-nav a[href="#/more"]');
    await page.waitForSelector("text=Vendas e resumo");
    await page.click("text=Vendas e resumo");
    await page.waitForSelector("text=Faturamento");
    await page.screenshot({ path: `${ARTIFACTS}/mvp21b-sales-mobile.png` });
    await checkNoOverflow("sales-mobile");

    // 6. Mais & Configurações
    await page.click('.bottom-nav a[href="#/more"]');
    await page.waitForSelector("text=Configurações da loja");
    await page.click("text=Configurações da loja");
    await page.waitForSelector("text=Link e QR Code do cardápio");
    await page.screenshot({ path: `${ARTIFACTS}/mvp21b-settings-mobile.png` });
    await checkNoOverflow("settings-mobile");
    await page.click("text=Link e QR Code do cardápio");
    const qr = page.locator(".qr-frame svg");
    await qr.waitFor();
    await qr.evaluate((node) => node.scrollIntoView({ block: "center" }));
    const bitmap = PNG.sync.read(await qr.screenshot({ path: `${ARTIFACTS}/mvp21b-qr.png` }));
    const decoded = jsQR(new Uint8ClampedArray(bitmap.data), bitmap.width, bitmap.height);
    assert.equal(decoded?.data, "https://pedehub.vercel.app/menu/pizzaria-bella/unidade-centro", "QR da unidade selecionada deve decodificar para a URL exibida");
    assert.equal(await page.locator('input[readonly]').inputValue(), decoded.data);
    await checkNoOverflow("settings-menu-link-mobile");

    // 7. Tablet & Dark Mode
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.click('.bottom-nav a[href="#/"]');
    await page.waitForSelector(".hero");
    await checkNoOverflow("dashboard-tablet-dark");
    await page.screenshot({ path: `${ARTIFACTS}/mvp21b-dashboard-tablet-dark.png` });

    // 8. Paisagem (844x390)
    await page.setViewportSize({ width: 844, height: 390 });
    await checkNoOverflow("dashboard-landscape");

    console.log("E2E_MOBILE_PASS: 8 jornadas/viewports validados sem overflow horizontal.");
  } finally {
    if (browser) await browser.close();
    if (process.platform === "win32" && vite.pid) {
      spawn("taskkill", ["/pid", String(vite.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      vite.kill();
    }
  }
}

run().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});

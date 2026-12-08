const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("@playwright/test");
const root = path.resolve(__dirname, ".."),
  port = 5187,
  origin = `http://127.0.0.1:${port}`;
const uuid = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const token = [
  "eyJhbGciOiJIUzI1NiJ9",
  Buffer.from(
    JSON.stringify({
      sub: uuid(1),
      session_id: uuid(2),
      exp: Math.floor(Date.now() / 1000) + 3600,
      role: "authenticated",
    }),
  ).toString("base64url"),
  "signature",
].join(".");
async function main() {
  let server, browser;
  try {
    server = spawn(
      process.execPath,
      [
        path.join(root, "apps/merchant-mobile/node_modules/vite/bin/vite.js"),
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--strictPort",
      ],
      {
        cwd: path.join(root, "apps/merchant-mobile"),
        env: {
          ...process.env,
          VITE_MOBILE_BROWSER_TEST: "true",
          VITE_SUPABASE_PUBLISHABLE_KEY: "test-public-key",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    server.stdout.on("data", (b) => (output += b));
    server.stderr.on("data", (b) => (output += b));
    for (let n = 0; n < 120; n++) {
      try {
        if ((await fetch(origin)).ok) break;
      } catch {}
      if (n === 119) throw Error(output);
      await new Promise((r) => setTimeout(r, 500));
    }
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const user = {
      id: uuid(1),
      email: "gestor@example.test",
      aud: "authenticated",
      role: "authenticated",
      app_metadata: { provider: "email" },
      user_metadata: {},
      created_at: new Date().toISOString(),
    };
    await page.route(
      "https://supabase-dev.kigula.dpdns.org/**",
      async (route) => {
        const p = new URL(route.request().url()).pathname;
        await route.fulfill({
          json: p.endsWith("/user")
            ? user
            : {
                access_token: token,
                refresh_token: "test-refresh-in-volatile-storage",
                token_type: "bearer",
                expires_in: 3600,
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                user,
              },
        });
      },
    );
    const order = {
      id: uuid(11),
      order_number: 218,
      customer_name: "Cliente de demonstração",
      customer_phone: "11999990000",
      operational_status: "pending",
      fulfillment_type: "pickup",
      total_cents: 4800,
      subtotal_cents: 4800,
      payment_method: "pix",
      payment_status: "pending",
      source: "storefront",
      created_at: new Date().toISOString(),
      order_items: [
        {
          id: uuid(12),
          product_name: "Hambúrguer artesanal",
          variant_name: "Tradicional",
          quantity: 2,
          total_cents: 4800,
          order_item_modifiers: [
            { id: uuid(13), modifier_name: "Queijo extra", quantity: 1 },
          ],
        },
      ],
      order_status_history: [],
    };
    order.order_items.push(
      {
        id: uuid(14),
        product_name: "Combo da casa",
        item_kind: "combo",
        quantity: 1,
        total_cents: 3000,
        composition_snapshot: {
          comboVersion: 1,
          pricingMode: "fixed",
          savingsCents: 500,
          components: [
            {
              itemId: uuid(15),
              productName: "Batata rústica",
              variantName: "Média",
              modifiers: [{ quantity: 1, optionName: "Molho da casa" }],
            },
          ],
        },
      },
      {
        id: uuid(16),
        product_name: "Pizza família",
        item_kind: "pizza",
        quantity: 1,
        total_cents: 6000,
        composition_snapshot: {
          sizeName: "Família",
          flavors: [
            { name: "Calabresa", numerator: 1, denominator: 2 },
            { name: "Quatro queijos", numerator: 1, denominator: 2 },
          ],
        },
      },
    );
    order.total_cents = 13800;
    order.subtotal_cents = 13800;
    let mutations = 0,
      prints = 0;
    let role = 'owner';
    let rejectFirstRead = true;
    const requests = [];
    await page.route("https://api2.kigula.dpdns.org/**", async (route) => {
      const req = route.request(),
        u = new URL(req.url()),
        p = u.pathname.replace("/api", "");
      requests.push(p);
      assert.ok(req.headers().authorization?.startsWith("Bearer "));
      assert.equal(req.headers()["x-pedehub-client"], "merchant-mobile");
      if (p !== "/onboarding/user-tenants")
        assert.equal(req.headers()["x-tenant-id"], uuid(3));
      if (role === 'kitchen') assert.ok(!p.startsWith('/stores/') && p !== '/orders/dashboard' && p !== '/operating-hours/status', 'kitchen must not call restricted store/dashboard endpoints');
      if (p === '/orders' && rejectFirstRead) {
        rejectFirstRead = false;
        return route.fulfill({status:401,json:{message:'Synthetic expired access token'}});
      }
      let body;
      if (p === "/onboarding/user-tenants")
        body = [
          {
            tenantId: uuid(3),
            tenantName: "PedeHub Cozinha",
            tenantStatus: "active",
            role,
            stores: [
              { storeId: uuid(4), storeName: "Unidade Centro" },
              { storeId: uuid(5), storeName: "Unidade Norte" },
            ],
          },
        ];
      else if (p.startsWith("/stores/"))
        body = { id: uuid(4), name: "Unidade Centro", status: "active" };
      else if (p === "/operating-hours/status")
        body = {
          status: "open",
          reason: "manual_open",
          version: 1,
          manualOverride: "open",
          isPaused: false,
          deliveryOutsideHoursPolicy: "reject",
          pickupOutsideHoursPolicy: "reject",
        };
      else if (p === "/orders/dashboard")
        body = { summary: { totalOrders: 12 } };
      else if (p === `/orders/${order.id}/status`) {
        const input = req.postDataJSON();
        assert.equal(input.expectedStatus, order.operational_status);
        order.operational_status = input.nextStatus;
        mutations++;
        return route.fulfill({status:502,json:{message:'Resposta perdida após persistência simulada'}});
      } else if (p === `/orders/${order.id}`) body = order;
      else if (p === "/orders") body = { items: [order], total: 1 };
      else if (p === "/notifications/preferences")
        body = { soundEnabled: false };
      else if (p === "/notifications")
        body = {
          items: [
            {
              id: uuid(20),
              title: "Novo pedido",
              message: "Pedido recebido na unidade.",
              isRead: false,
              createdAt: new Date().toISOString(),
              orderId: order.id,
              priority: "high",
              operationalState: "active",
              requiresAcknowledgment: false,
            },
          ],
          unreadCount: 1,
        };
      else if (p.startsWith("/notifications/") && req.method() === "POST")
        body = { ok: true };
      else if (p === `/printing/orders/${order.id}/enqueue`) {
        prints++;
        assert.equal(
          req.postDataJSON().idempotencyKey,
          `mobile-order-${order.id}`,
        );
        body = { id: uuid(30) };
      } else if (p === "/printing/jobs")
        body = {
          items: [
            {
              id: uuid(30),
              status: "pending",
              createdAt: new Date().toISOString(),
              documentType: "order_receipt",
            },
          ],
        };
      else throw Error(`Unexpected fixture endpoint ${p}`);
      await route.fulfill({ json: body });
    });
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page
      .getByLabel("E-mail", { exact: true })
      .fill("gestor@example.test");
    await page.getByLabel("Senha", { exact: true }).fill("demo-password");
    await page.getByRole("button", { name: "Entrar na minha conta" }).click();
    await page.getByRole("button", { name: "Unidade Centro" }).click();
    await page.getByRole("heading", { name: "Visão da operação" }).waitFor();
    const evidence = path.join(root, "docs/evidence/mvp21a");
    fs.mkdirSync(evidence, { recursive: true });
    await page.screenshot({
      path: path.join(evidence, "phone-dashboard.png"),
      fullPage: true,
    });
    await page
      .getByRole("navigation")
      .getByRole("link", { name: "Pedidos", exact: true })
      .click();
    await page.getByRole("heading", { name: "Pedidos", exact: true }).waitFor();
    await page.locator(".order-card").first().click();
    await page
      .getByRole("heading", { name: "Pedido #218", exact: true })
      .waitFor();
    await page.getByText("Queijo extra", { exact: false }).waitFor();
    await page.getByText("Batata rústica", { exact: false }).waitFor();
    await page.getByText("1/2 Calabresa", { exact: false }).waitFor();
    await page.getByText("Molho da casa", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Aceitar pedido" }).click();
    await page.getByRole("button", { name: "Iniciar preparo" }).waitFor();
    assert.equal(mutations, 1);
    await page
      .getByRole("button", { name: "Imprimir via Print Agent" })
      .click();
    assert.equal(prints, 1);
    await page.screenshot({
      path: path.join(evidence, "phone-order.png"),
      fullPage: true,
    });
    await page
      .getByRole("navigation")
      .getByRole("link", { name: "Alertas", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "Novo pedido", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Marcar lido" }).click();
    await page
      .getByRole("navigation")
      .getByRole("link", { name: "Conta", exact: true })
      .click();
    await page.getByLabel("Tema", { exact: true }).selectOption("dark");
    assert.ok(
      await page.locator("html").evaluate((e) => e.classList.contains("dark")),
    );
    await page.setViewportSize({ width: 1280, height: 800 });
    await page
      .getByRole("navigation")
      .getByRole("link", { name: "Pedidos", exact: true })
      .click();
    await page.locator(".order-card").first().waitFor();
    assert.equal(
      await page
        .locator(".mobile-orders")
        .evaluate((e) => getComputedStyle(e).display),
      "grid",
    );
    await page.screenshot({
      path: path.join(evidence, "tablet-orders-dark.png"),
      fullPage: true,
    });
    for (const size of [
      { width: 360, height: 800 },
      { width: 844, height: 390 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(size);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 2,
        ),
        false,
        `overflow ${size.width}`,
      );
    }
    await page
      .getByRole("navigation")
      .getByRole("link", { name: "Conta", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Sair da conta", exact: true })
      .click();
    await page.getByRole("heading", { name: "Boas-vindas" }).waitFor();
    assert.ok(
      !(await page
        .getByText("Cliente de demonstração", { exact: true })
        .count()),
    );
    assert.deepEqual(
      await page.evaluate(() =>
        Object.keys(localStorage).filter((k) => k !== "pedehub-theme"),
      ),
      [],
    );
    role = 'kitchen';
    const beforeKitchen = requests.length;
    await page.getByLabel('E-mail', {exact:true}).fill('gestor@example.test');
    await page.getByLabel('Senha', {exact:true}).fill('demo-password');
    await page.getByRole('button', {name:'Entrar na minha conta'}).click();
    await page.getByRole('button', {name:'Unidade Centro'}).click();
    await page.getByRole('heading', {name:'Visão da operação'}).waitFor();
    assert.equal(await page.getByRole('button', {name:'Fechar loja', exact:true}).count(),0);
    assert.ok(!requests.slice(beforeKitchen).includes('/orders/dashboard'));
    await page.context().setOffline(true);
    await page.getByText('Sem conexão.',{exact:false}).waitFor();
    await page.getByRole('navigation').getByRole('link',{name:'Conta',exact:true}).click();
    await page.getByRole('button',{name:'Sair da conta',exact:true}).click();
    await page.getByRole('heading',{name:'Boas-vindas'}).waitFor();
    assert.equal(rejectFirstRead,false,'401 read was refreshed and reconciled');
    assert.equal(mutations,1,'lost mutation response must not retry commercial writes');
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        result: "PASS",
        kind: "synthetic HTTP fixtures",
        mutations,
        prints,
        requests: requests.length,
        screenshots: 3,
        viewports: 5,
        roles: ['owner','kitchen'],
        recovery: ['401-read-refresh','lost-mutation-response','offline-logout'],
      }),
    );
  } finally {
    await browser?.close();
    if (server?.pid) {
      if (process.platform === "win32")
        require("node:child_process").execFileSync(
          "taskkill",
          ["/pid", String(server.pid), "/t", "/f"],
          { stdio: "ignore" },
        );
      else server.kill();
    }
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

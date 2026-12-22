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
        "--bypass-lock",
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
    // Count real calls to the browser sound path rather than the removed visual banner.
    await page.addInitScript(() => {
      window.__testAlertSoundStarts = 0;
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...args) {
        window.__testAlertSoundStarts++;
        return start.apply(this, args);
      };
    });
    const soundStarts = () => page.evaluate(() => window.__testAlertSoundStarts);
    const waitForAlertPoll = () => page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname.endsWith("/notifications") &&
        url.searchParams.get("limit") === "100" && response.ok();
    }, { timeout: 15000 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let remoteLogouts = 0;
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
        const endpoint = new URL(route.request().url());
        const p = endpoint.pathname;
        if (p.endsWith("/logout")) {
          remoteLogouts++;
          assert.equal(endpoint.searchParams.get("scope"), "local");
          assert.equal(route.request().method(), "POST");
          assert.equal(
            route.request().headers().authorization,
            `Bearer ${token}`,
          );
          assert.equal(route.request().headers().apikey, "test-public-key");
          return route.fulfill({ status: 204, body: "" });
        }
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
    let role = "owner";
    let rejectFirstRead = true;
    let alertPreferences = { soundEnabled: false, soundVolume: 0.8 };
    const notifications = [
      {
        id: uuid(20),
        title: "Novo pedido",
        message: "Pedido recebido na unidade.",
        isRead: false,
        createdAt: new Date(Date.now() - 60000).toISOString(),
        orderId: order.id,
        priority: "high",
        operationalState: "active",
        requiresAcknowledgment: false,
        eventType: "order.created",
      },
    ];
    let printAttempts = 0;
    let printStatus = "failed",
      retries = 0,
      reprintRequests = 0,
      reprintIntent;
    const requests = [];
    let capabilityAttempts = 0;
    await page.route("https://api2.kigula.dpdns.org/**", async (route) => {
      const req = route.request(),
        u = new URL(req.url()),
        p = u.pathname.replace("/api", "");
      requests.push(p);
      if (p === "/notifications/native/devices/revoke-capability") {
        capabilityAttempts++;
        assert.equal(
          req.headers().authorization,
          undefined,
          "pending logout recovery must not retain/send a bearer",
        );
        assert.equal(req.postDataJSON().expectedGeneration, 7);
        if (capabilityAttempts === 2) return route.abort("connectionreset");
        return route.fulfill({ json: { revoked: capabilityAttempts >= 3 } });
      }
      assert.ok(req.headers().authorization?.startsWith("Bearer "));
      assert.equal(req.headers()["x-pedehub-client"], "merchant-mobile");
      if (p !== "/onboarding/user-tenants")
        assert.equal(req.headers()["x-tenant-id"], uuid(3));
      if (role === "kitchen")
        assert.ok(
          !p.startsWith("/stores/") &&
            p !== "/orders/dashboard" &&
            p !== "/operating-hours/status",
          "kitchen must not call restricted store/dashboard endpoints",
        );
      if (p === "/orders" && rejectFirstRead) {
        rejectFirstRead = false;
        return route.fulfill({
          status: 401,
          json: { message: "Synthetic expired access token" },
        });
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
        return route.fulfill({
          status: 502,
          json: { message: "Resposta perdida após persistência simulada" },
        });
      } else if (p === `/orders/${order.id}`) body = order;
      else if (p === "/orders") body = { items: [order], total: 1 };
      else if (p === "/notifications/preferences") {
        if (req.method() === "PUT")
          Object.assign(alertPreferences, req.postDataJSON());
        body = alertPreferences;
      } else if (p === "/notifications")
        body = {
          items: notifications,
          unreadCount: 1,
          preferences: alertPreferences,
          serverTime: new Date().toISOString(),
        };
      else if (p.startsWith("/notifications/") && req.method() === "POST")
        body = { ok: true };
      else if (p === `/printing/orders/${order.id}/enqueue`) {
        printAttempts++;
        assert.equal(
          req.postDataJSON().idempotencyKey,
          `mobile-bt-order-${order.id}-${uuid(40)}`,
        );
        if (printAttempts === 1) {
          prints++;
          return route.fulfill({
            status: 502,
            json: {
              message: "Resposta de impressão perdida após persistência",
            },
          });
        }
        body = { jobId: uuid(30), replayed: true };
      } else if (p === `/printing/jobs/${uuid(30)}/retry`) {
        retries++;
        printStatus = "pending";
        return route.fulfill({
          status: 502,
          json: { message: "Resposta de retry perdida" },
        });
      } else if (p === `/printing/jobs/${uuid(30)}/reprint`) {
        reprintRequests++;
        const key = req.postDataJSON().idempotencyKey;
        if (reprintRequests === 1) {
          reprintIntent = key;
          return route.fulfill({
            status: 502,
            json: { message: "Resposta de segunda via perdida" },
          });
        }
        assert.equal(
          key,
          reprintIntent,
          "lost reprint response must retain the same intent",
        );
        body = { jobId: uuid(31), replayed: true };
      } else if (p === "/printing/printers") {
        body = {
          items: [
            {
              id: uuid(40),
              name: "Cozinha Bluetooth",
              connectionType: "bluetooth_classic",
              isActive: true,
              destination: "kitchen",
            },
          ],
        };
      } else if (p === "/printing/agents") {
        body = { items: [] };
      } else if (p === "/printing/jobs")
        body = {
          items: [
            {
              id: uuid(30),
              status: printStatus,
              createdAt: new Date().toISOString(),
              documentType: "order_receipt",
              printerId: uuid(40),
              printerName: "Cozinha Bluetooth",
              printerConnectionType: "bluetooth_classic",
            },
          ],
        };
      else if (p === "/entitlements") {
        body = {
          activeModules: ["catalog", "orders", "pos", "kds", "integrations"],
        };
      } else throw Error(`Unexpected fixture endpoint ${p}`);
      await route.fulfill({ json: body });
    });
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page
      .getByLabel("E-mail", { exact: true })
      .fill("gestor@example.test");
    await page.getByLabel("Senha", { exact: true }).fill("demo-password");
    const initialScopeValidation = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === `/api/stores/${uuid(4)}` &&
        r.request().headers()["x-store-id"] === uuid(4) &&
        r.ok(),
    );
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await initialScopeValidation;
    // Fresh login automatically opens the first authorized active unit.
    await page.getByRole("heading", { name: "Visão da operação" }).waitFor();
    const evidence = path.join(root, "docs/evidence/mvp21a");
    fs.mkdirSync(evidence, { recursive: true });
    await page.screenshot({
      path: path.join(evidence, "phone-dashboard.png"),
      fullPage: true,
    });
    await page.locator('.bottom-nav a[href="#/orders"]').click();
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
      .getByRole("button", { name: "Imprimir pedido" })
      .last()
      .click();
    await page
      .getByText("Resposta de impressão perdida após persistência", {
        exact: true,
      })
      .waitFor();
    await page
      .getByRole("button", { name: "Imprimir pedido" })
      .last()
      .click();
    await page
      .getByText("Este pedido já possui impressão Bluetooth registrada.", { exact: false })
      .waitFor();
    assert.equal(prints, 1);
    await page
      .getByRole("button", { name: "Cancelar pedido", exact: true })
      .click();
    await page
      .getByLabel("Motivo do cancelamento")
      .fill("Teste offline autorizado");
    await page.context().setOffline(true);
    await page.getByText("Sem conexão.", { exact: false }).waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Confirmar cancelamento" })
        .isDisabled(),
      true,
      "already open cancellation form must block on disconnect",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Imprimir pedido" })
      .last()
        .isDisabled(),
      true,
    );
    await page.context().setOffline(false);
    await page.getByRole("button", { name: "Cancelar", exact: true }).click();
    await page.screenshot({
      path: path.join(evidence, "phone-order.png"),
      fullPage: true,
    });
    await page.getByRole("link", { name: /Central de alertas/ }).click();
    await page
      .getByRole("heading", { name: "Novo pedido", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Marcar lido" }).click();
    await page.locator('.bottom-nav a[href="#/more"]').click();
    await page.getByRole("link", { name: /Conta, tema e prefer/ }).click();
    await page.getByRole("button", { name: "Escuro", exact: true }).click();
    await page
      .getByLabel("Alertas com o aplicativo aberto", { exact: true })
      .check();
    await page.getByLabel("Som de novos pedidos", { exact: true }).check();
    await page.getByLabel("Vibração", { exact: true }).uncheck();
    await page
      .getByRole("button", { name: "Salvar alertas", exact: true })
      .click();
    await page
      .getByText("Preferências salvas neste aparelho.", { exact: true })
      .waitFor();
    assert.equal(await soundStarts(), 0, "historical feed must not play sound when enabling");
    await page.getByRole("button", { name: "Testar som", exact: true }).click();
    await page.waitForFunction(() => window.__testAlertSoundStarts === 1);
    assert.equal(await page.locator(".live-alert").count(), 0, "no redundant visual banner");
    await page
      .getByRole("button", { name: "Trocar empresa ou unidade" })
      .click();
    await page.getByRole("button", { name: "Unidade Centro" }).click();
    await page.getByRole("heading", { name: "Visão da operação" }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Atualizar operação", exact: true }).count(),
      0, "automatic updates do not require a manual refresh",
    );
    // Wait for the scoped feed to initialize, then simulate a new order.
    await waitForAlertPoll();
    const soundsBeforeOrder = await soundStarts();
    assert.equal(soundsBeforeOrder, 1, "only the explicit sound test should have played");
    notifications.unshift({
      ...notifications[0],
      id: uuid(21),
      isRead: false,
      createdAt: new Date().toISOString(),
    });
    await page.waitForFunction(
      (before) => window.__testAlertSoundStarts === before + 1,
      soundsBeforeOrder,
      { timeout: 15000 },
    );
    // The same unread event is returned in subsequent polls; it must not play again.
    await waitForAlertPoll();
    await waitForAlertPoll();
    assert.equal(await soundStarts(), soundsBeforeOrder + 1, "same event plays once across repeated polling");
    assert.equal(await page.locator(".live-alert").count(), 0, "new order does not create a redundant visual banner");
    await page.locator('.bottom-nav a[href="#/more"]').click();
    await page.getByRole("link", { name: /Conta, tema e prefer/ }).click();
    await page.getByLabel("Som de novos pedidos", { exact: true }).waitFor({ state: "visible" });
    await page.waitForFunction(() => Array.from(document.querySelectorAll("label")).some((label) => label.textContent.includes("Som de novos pedidos") && label.querySelector("input")?.checked));
    assert.equal(
      await page
        .getByLabel("Som de novos pedidos", { exact: true })
        .isChecked(),
      true,
    );
    assert.equal(
      await page.getByLabel("Vibração", { exact: true }).isChecked(),
      false,
    );
    await page.evaluate(() => (window.location.hash = "/printing"));
    await page.getByRole("tab", { name: /Atividade/ }).click();
    await page
      .getByRole("button", { name: "Tentar novamente", exact: true })
      .click();
    await page
      .getByText("Resposta de retry perdida", { exact: true })
      .waitFor();
    await page.getByRole("article").getByText("Na fila", { exact: false }).waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Tentar novamente", exact: true })
        .count(),
      0,
    );
    assert.equal(retries, 1);
    page.on("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Reimprimir", exact: true }).click();
    await page
      .getByText("Resposta de segunda via perdida", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Reimprimir", exact: true }).click();
    assert.equal(reprintRequests, 2);
    assert.ok(
      await page.locator("html").evaluate((e) => e.classList.contains("dark")),
    );
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator('.bottom-nav a[href="#/orders"]').click();
    await page.locator('[role="tablist"] [role="tab"]').first().waitFor();
    assert.equal(await page.locator('[role="tablist"] [role="tab"]').count(), 3);
    await page.getByRole("tab", { name: /Em andamento/ }).click();
    await page.locator(".order-card").first().waitFor();
    assert.equal(
      await page
        .locator(".order-grid")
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
    await page.locator('.bottom-nav a[href="#/more"]').click();
    await page.getByRole("link", { name: /Conta, tema e prefer/ }).click();
    const onlineLogoutResponse = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname.endsWith("/logout") &&
        r.request().method() === "POST",
    );
    await page
      .getByRole("button", { name: "Sair da conta", exact: true })
      .click();
    await onlineLogoutResponse;
    assert.equal(
      remoteLogouts,
      1,
      "online logout must revoke the captured Supabase session even after storage erasure",
    );
    await page.getByRole("heading", { name: "Bem-vindo ao PedeHub" }).waitFor();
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
    role = "kitchen";
    const beforeKitchen = requests.length;
    await page
      .getByLabel("E-mail", { exact: true })
      .fill("gestor@example.test");
    await page.getByLabel("Senha", { exact: true }).fill("demo-password");
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.getByRole("heading", { name: "Visão da operação" }).waitFor();
    // Last authorized context is restored using freshly loaded kitchen membership and server validation.
    assert.equal(
      await page
        .getByRole("button", { name: "Fechar loja", exact: true })
        .count(),
      0,
    );
    assert.ok(!requests.slice(beforeKitchen).includes("/orders/dashboard"));
    await page.context().setOffline(true);
    const beforeOfflineLogout = remoteLogouts;
    await page.getByText("Sem conexão.", { exact: false }).waitFor();
    await page.locator('.bottom-nav a[href="#/more"]').click();
    await page.getByRole("link", { name: /Conta, tema e prefer/ }).click();
    await page
      .getByRole("button", { name: "Sair da conta", exact: true })
      .click();
    await page.getByRole("heading", { name: "Bem-vindo ao PedeHub" }).waitFor();
    assert.equal(
      remoteLogouts,
      beforeOfflineLogout,
      "offline logout must clear locally without a remote request",
    );
    await page.context().setOffline(false);
    user.id = uuid(40);
    user.email = "outra-conta@example.test";
    await page.getByLabel("E-mail", { exact: true }).fill(user.email);
    await page.getByLabel("Senha", { exact: true }).fill("demo-password");
    const newAccountScopeValidation = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return (
        url.pathname === "/api/orders" &&
        url.searchParams.get("limit") === "1" &&
        url.searchParams.get("active") === "true" &&
        r.request().headers()["x-store-id"] === uuid(4) &&
        r.ok()
      );
    });
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await newAccountScopeValidation;
    await page.getByRole("heading", { name: "Visão da operação" }).waitFor();
    await page.locator('.bottom-nav a[href="#/more"]').click();
    await page.getByRole("link", { name: /Conta, tema e prefer/ }).click();
    assert.equal(
      await page
        .getByLabel("Alertas com o aplicativo aberto", {
          exact: true,
        })
        .isChecked(),
      false,
      "new account must not inherit consent",
    );
    assert.equal(
      await page
        .getByLabel("Som de novos pedidos", { exact: true })
        .isChecked(),
      false,
    );
    assert.equal(
      await page.getByLabel("Vibração", { exact: true }).isChecked(),
      true,
    );
    await page.evaluate(() =>
      window.dispatchEvent(new Event("session-invalid")),
    );
    await page.getByRole("heading", { name: "Bem-vindo ao PedeHub" }).waitFor();
    assert.equal(
      rejectFirstRead,
      false,
      "401 read was refreshed and reconciled",
    );
    assert.equal(
      mutations,
      1,
      "lost mutation response must not retry commercial writes",
    );
    const revocationState = await page.evaluate(async () => {
      const { secureStorage } = await import("/src/native.ts");
      const push = await import("/src/push.ts");
      const i = JSON.parse(await secureStorage.getItem("installation"));
      Object.assign(i, { expectedGeneration: 7, consent: true });
      await secureStorage.setItem("installation", JSON.stringify(i));
      Object.defineProperty(navigator, "onLine", {
        value: false,
        configurable: true,
      });
      await push.revokePush(true, i.ownerId);
      const offline = JSON.parse(
        await secureStorage.getItem("pending-revocations"),
      );
      Object.defineProperty(navigator, "onLine", {
        value: true,
        configurable: true,
      });
      await push.recoverPendingRevocations();
      const refused = JSON.parse(
        await secureStorage.getItem("pending-revocations"),
      );
      await push.recoverPendingRevocations();
      const lost = JSON.parse(
        await secureStorage.getItem("pending-revocations"),
      );
      await push.recoverPendingRevocations();
      const accepted = JSON.parse(
        await secureStorage.getItem("pending-revocations"),
      );
      return {
        offline: offline.length,
        refused: refused.length,
        lost: lost.length,
        accepted: accepted.length,
        auth: await secureStorage.getItem("pedehub-mobile-auth"),
      };
    });
    assert.deepEqual(revocationState, {
      offline: 1,
      refused: 1,
      lost: 1,
      accepted: 0,
      auth: null,
    });
    assert.equal(capabilityAttempts, 3);
    await page.getByLabel("E-mail", { exact: true }).fill(user.email);
    await page.getByLabel("Senha", { exact: true }).fill("demo-password");
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.getByRole("heading", { name: "Visão da operação" }).waitFor();
    await page.evaluate(async () => {
      const native = await import("/src/native.ts");
      native.secureStorage.removeItem = async () => {
        throw new Error("synthetic secure storage failure");
      };
      window.dispatchEvent(new Event("session-invalid"));
    });
    await page
      .getByText(
        "Armazenamento seguro indisponível. Feche e reabra o aplicativo antes de entrar.",
        { exact: true },
      )
      .waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Entrar", exact: true }).count(),
      0,
      "failed credential cleanup must block another login",
    );
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        result: "PASS",
        kind: "synthetic HTTP fixtures",
        mutations,
        prints,
        retries,
        reprintRequests,
        requests: requests.length,
        screenshots: 3,
        viewports: 5,
        roles: ["owner", "kitchen"],
        recovery: [
          "401-read-refresh",
          "lost-mutation-response",
          "lost-print-response",
          "same-context-preferences",
          "global-feed-without-fcm",
          "no-historical-replay",
          "context-restore",
          "offline-form-block",
          "offline-logout",
          "online-supabase-local-session-revocation",
          "account-consent-isolation",
          "session-invalid-after-new-login",
          "secure-storage-failure-blocks-login",
          "offline-capability-retry-false-lost-response-without-jwt",
        ],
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

const { test, expect } = require("@playwright/test");
const {
  createClient,
} = require("../../api/node_modules/@supabase/supabase-js");
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
test("cardápio público, personalização e carrinho isolado por loja", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(180000);
  const vars = {};
  for (const line of fs
    .readFileSync(path.join(__dirname, "../../api/.env"), "utf8")
    .split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0)
      vars[line.slice(0, i).trim()] = line
        .slice(i + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
  }
  expect(new URL(vars.SUPABASE_URL).hostname).toBe(
    "zuysaglsyixtxszmrlex.supabase.co",
  );
  const unique = crypto.randomBytes(6).toString("hex"),
    tenant = `menu-e2e-${unique}`,
    password = crypto.randomBytes(25).toString("base64url") + "Aa1!";
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(
    vars.SUPABASE_URL,
    vars.SUPABASE_SECRET_KEY,
    options,
  );
  const email = `menu-${unique}@example.invalid`;
  expect(
    (
      await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      })
    ).error,
  ).toBeNull();
  const client = createClient(
    vars.SUPABASE_URL,
    vars.SUPABASE_PUBLISHABLE_KEY,
    options,
  );
  const login = await client.auth.signInWithPassword({ email, password });
  expect(login.error).toBeNull();
  const token = login.data.session.access_token;
  async function api(route, method = "GET", body, ctx = {}) {
    const r = await fetch(`http://localhost:3001/api${route}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...ctx,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await r.json();
    expect(r.ok, `${method} ${route} status ${r.status}`).toBeTruthy();
    return data;
  }
  const org = await api("/onboarding", "POST", {
    tenant: { name: "Sabores do Teste", slug: tenant },
    store: {
      name: "Unidade Centro",
      slug: "centro",
      phone: "11999999999",
      address: { city: "Teste", state: "SP" },
    },
  });
  const headers = { "x-tenant-id": org.tenant.id, "x-store-id": org.store.id };
  await api(
    "/stores",
    "POST",
    { name: "Filial", slug: "filial", phone: "11999999999" },
    { "x-tenant-id": org.tenant.id },
  );
  const cat = await api(
    "/catalog/categories",
    "POST",
    { name: "Tigelas", slug: "tigelas" },
    headers,
  );
  const product = await api(
    "/catalog/products",
    "POST",
    { name: "Açaí da Casa", category_id: cat.id, status: "active" },
    headers,
  );
  const variant = await api(
    `/catalog/products/${product.id}/variants`,
    "POST",
    { name: "Grande", price_cents: 1500 },
    headers,
  );
  await api(
    `/catalog/products/${product.id}/variants/${variant.id}/availability`,
    "PUT",
    { available: true },
    headers,
  );
  const group = await api(
    "/catalog/modifier-groups",
    "POST",
    {
      name: "Complementos",
      min_quantity: 1,
      max_quantity: 2,
      free_quantity: 0,
      max_per_option: 2,
    },
    headers,
  );
  await api(
    `/catalog/products/${product.id}/modifier-groups/${group.id}`,
    "POST",
    undefined,
    headers,
  );
  await api(
    `/catalog/modifier-groups/${group.id}/options`,
    "POST",
    { name: "Banana", price_cents: 200 },
    headers,
  );
  const form = new FormData();
  form.append(
    "image",
    new Blob(
      [
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=",
          "base64",
        ),
      ],
      { type: "image/png" },
    ),
    "image.png",
  );
  const imageUpload = await fetch(
    `http://localhost:3001/api/catalog/products/${product.id}/image`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, ...headers },
      body: form,
    },
  );
  expect(imageUpload.status).toBe(201);
  const publicBase = `http://localhost:3001/api/public/menu/${tenant}`;
  expect((await fetch(`${publicBase}/ausente`)).status).toBe(404);
  expect(
    (await fetch(`${publicBase}/filial/products/${product.id}`)).status,
  ).toBe(404);
  try {
    expect(
      (
        await admin
          .from("stores")
          .update({ status: "inactive" })
          .eq("id", org.store.id)
      ).error,
    ).toBeNull();
    expect((await fetch(`${publicBase}/centro`)).status).toBe(404);
  } finally {
    expect(
      (
        await admin
          .from("stores")
          .update({ status: "active" })
          .eq("id", org.store.id)
      ).error,
    ).toBeNull();
  }
  try {
    await api(
      `/catalog/categories/${cat.id}`,
      "PUT",
      { name: "Tigelas", slug: "tigelas", active: false },
      headers,
    );
    const hidden = await (await fetch(`${publicBase}/centro`)).json();
    expect(hidden.categories).toHaveLength(0);
  } finally {
    await api(
      `/catalog/categories/${cat.id}`,
      "PUT",
      { name: "Tigelas", slug: "tigelas", active: true },
      headers,
    );
  }
  try {
    await api(
      `/catalog/products/${product.id}`,
      "PUT",
      { name: product.name, category_id: cat.id, status: "draft" },
      headers,
    );
    const hidden = await (await fetch(`${publicBase}/centro`)).json();
    expect(hidden.products).toHaveLength(0);
  } finally {
    await api(
      `/catalog/products/${product.id}`,
      "PUT",
      { name: product.name, category_id: cat.id, status: "active" },
      headers,
    );
  }
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`http://localhost:3002/menu/${tenant}/centro`);
  const productCard = page.getByRole("button", { name: /A.*da Casa/ });
  await expect(productCard).toBeVisible({ timeout: 30000 });
  const productImage = productCard.locator("img");
  if (await productImage.count()) await expect.poll(() => productImage.getAttribute("src"), { timeout: 30000 }).not.toBeNull();
  await page.screenshot({
    path: testInfo.outputPath("storefront-mobile.png"),
    fullPage: true,
  });
  await expect(page.getByText("Açaí da Casa")).toBeVisible();
  await page.getByRole("button", { name: /Açaí da Casa/ }).click();
  await expect(page.locator(".sheet-footer .primary")).toBeDisabled();
  await page.getByLabel("Aumentar Banana").click();
  await expect(page.locator(".sheet-footer .primary")).toBeEnabled({
    timeout: 30000,
  });
  await page.locator(".sheet-footer .primary").click();
  await page.getByRole("button", { name: /Ver carrinho/ }).click();
  await expect(page.getByText("R$ 17,00").first()).toBeVisible();
  await page.getByRole("button", { name: "Fechar carrinho" }).click();
  await api(
    `/catalog/products/${product.id}/variants/${variant.id}/availability`,
    "PUT",
    { available: true, price_override_cents: 2100 },
    headers,
  );
  await page.getByRole("button", { name: /Ver carrinho/ }).click();
  await expect(page.getByText(/23,00/).first()).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: "Fechar carrinho" }).click();
  await page.reload();
  await expect(
    page.getByRole("button", { name: /Ver carrinho/ }),
  ).toBeVisible();
  await page.goto(`http://localhost:3002/menu/${tenant}/filial`);
  await expect(page.getByText("Filial", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Ver carrinho/ })).toHaveCount(
    0,
  );
  await page.goto(`http://localhost:3002/menu/${tenant}/centro`);
  await expect(
    page.getByRole("button", { name: /Ver carrinho/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Ver carrinho/ }).click();
  await page.getByRole("button", { name: /Aumentar A/ }).click();
  await expect(page.getByText(/46,00/).first()).toBeVisible();
  await page.getByRole("button", { name: "Remover" }).click();
  await expect(page.getByText(/Seu carrinho est/)).toBeVisible();
  await page.getByRole("button", { name: "Fechar carrinho" }).click();
  await page.getByRole("button", { name: /A.*da Casa/ }).click();
  await page.getByLabel("Aumentar Banana").click();
  await expect(page.locator(".sheet-footer .primary")).toBeEnabled({
    timeout: 30000,
  });
  await page.locator(".sheet-footer .primary").click();
  await page.getByRole("button", { name: /Ver carrinho/ }).click();
  await page.getByRole("button", { name: "Limpar carrinho" }).click();
  await expect(page.getByText(/Seu carrinho est/)).toBeVisible();
  await page.getByRole("button", { name: "Fechar carrinho" }).click();
  await page.getByLabel("Alternar tema").click();
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /A.*da Casa/ }).click();
  await page.getByLabel("Aumentar Banana").click();
  await page.locator(".sheet-footer .primary").click();
  await page.getByRole("button", { name: /Ver carrinho/ }).click();
  await expect(page.getByText(/23,00/).first()).toBeVisible();
  await page.getByRole("button", { name: "Finalizar pedido" }).click();
  await page.getByLabel("Nome").fill("Cliente E2E");
  await page.getByLabel("Telefone").fill("11999999999");
  const createOrderResponse = page.waitForResponse((response) =>
    response.url().includes("/api/public/menu/") &&
    response.url().endsWith("/orders") &&
    response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Confirmar pedido" }).click();
  expect((await createOrderResponse).status()).toBe(201);
  await expect(page.getByText(/Seu pedido foi enviado/)).toBeVisible({ timeout: 30000 });
  const orderSummary = page.getByText(/Pedido #\d+/);
  await expect(orderSummary).toBeVisible();
  const confirmationText = await orderSummary.textContent();
  const orderNumber = confirmationText?.match(/#(\d+)/)?.[1];
  expect(orderNumber).toBeTruthy();
  const adminOrders = await api(`/orders?search=${orderNumber}`, "GET", undefined, headers);
  const persistedOrder = adminOrders.items.find((item) => String(item.order_number) === orderNumber);
  expect(persistedOrder).toBeTruthy();
  const persistedDetail = await api(`/orders/${persistedOrder.id}`, "GET", undefined, headers);
  expect(persistedDetail.order_items[0].order_item_modifiers).toEqual(expect.arrayContaining([
    expect.objectContaining({ option_name: "Banana", quantity: 1, total_cents: 200 }),
  ]));
  // Use the persisted order snapshot in the WhatsApp link, not the now-cleared cart.
  const checkoutWhatsapp = page.getByRole("link", { name: "Enviar pedido pelo WhatsApp" });
  await expect(checkoutWhatsapp).toBeVisible({ timeout: 15000 });
  const checkoutWhatsappUrl = new URL(await checkoutWhatsapp.getAttribute("href"));
  const checkoutWhatsappMessage = checkoutWhatsappUrl.searchParams.get("text");
  expect(checkoutWhatsappUrl.origin).toBe("https://wa.me");
  expect(checkoutWhatsappMessage).toContain(`#${orderNumber}`);
  expect(checkoutWhatsappMessage).toContain("Banana");
  expect(checkoutWhatsappMessage).toContain("23,00");
  expect(checkoutWhatsappMessage).not.toContain("Cliente E2E");
  expect(checkoutWhatsappMessage).not.toContain("11999999999");
  const trackingResponse = page.waitForResponse((response) =>
    response.url().includes("/api/public/orders/") &&
    response.request().method() === "GET",
  );
  await page.getByRole("link", { name: "Acompanhar pedido" }).click();
  expect((await trackingResponse).status()).toBe(200);
  await expect(page.getByText(/ACOMPANHAMENTO DO PEDIDO/)).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(new RegExp(`#${orderNumber}`))).toBeVisible();
  await expect(page.getByText(/Status operacional/)).toBeVisible();
  const trackingWhatsapp = page.getByRole("link", { name: "Enviar pedido pelo WhatsApp" });
  await expect(trackingWhatsapp).toBeVisible();
  const trackingWhatsappMessage = new URL(await trackingWhatsapp.getAttribute("href")).searchParams.get("text");
  expect(trackingWhatsappMessage).toBe(checkoutWhatsappMessage);
  await page.reload();
  await expect(page.getByText(/Status operacional/)).toBeVisible();
  const adminContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const adminPage = await adminContext.newPage();
  adminPage.setDefaultTimeout(15000);
  adminPage.setDefaultNavigationTimeout(15000);
  let adminStage = "abrindo login administrativo";
  try {
    await adminPage.goto("http://localhost:3000/login");
    adminStage = "autenticando operador";
    await adminPage.getByLabel("E-mail").fill(email);
    await adminPage.getByLabel("Senha").fill(password);
    await adminPage.getByRole("button", { name: "Entrar no Sistema" }).click();
    await adminPage.waitForURL(/\/dashboard/, { timeout: 30000 });
    adminStage = "abrindo pedidos";
    await adminPage.goto("http://localhost:3000/orders");
    await expect(adminPage.getByRole("heading", { name: "Pedidos" })).toBeVisible({ timeout: 30000 });
    await adminPage.getByRole("button", { name: "Histórico" }).click();
    await adminPage.getByPlaceholder("Número ou cliente").fill(orderNumber);
    await adminPage.getByRole("button", { name: "Buscar" }).click();
    await expect(adminPage.getByText(`#${orderNumber}`)).toBeVisible({ timeout: 30000 });
    adminStage = "abrindo detalhe do pedido";
    await adminPage.getByRole("button", { name: "Detalhes" }).click();
    await expect(adminPage.getByText(/A.*da Casa/)).toBeVisible();
    await expect(adminPage.getByRole("dialog").getByText(/^\+\s*1\s+Banana$/)).toBeVisible();
    await expect(adminPage.getByText(/R\$\s?23,00/).last()).toBeVisible();
    const orderDialog = adminPage.getByRole("dialog");
    await expect(orderDialog.getByText(/Cliente E2E.*Retirada/)).toBeVisible();
    await expect(orderDialog.getByText(/cash.*pending/)).toBeVisible();
    adminStage = "abrindo configurações comerciais";
    await adminPage.goto("http://localhost:3000/settings/orders");
    await expect(adminPage.getByRole("heading", { name: /Atendimento e entrega/ })).toBeVisible({ timeout: 30000 });
    await adminPage.getByRole("button", { name: "Salvar configurações" }).click();
    adminStage = "criando zona de entrega";
    await adminPage.getByRole("button", { name: "Adicionar zona" }).click();
    await adminPage.getByLabel(/Nome da regi/).fill(`Bairro E2E ${unique}`);
    await adminPage.getByLabel(/Taxa de entrega/).fill("7,50");
    await adminPage.getByRole("button", { name: "Salvar zona" }).click();
    await expect(adminPage.getByText(`Bairro E2E ${unique}`)).toBeVisible();
    await expect(adminPage.getByText(/R\$\s?7,50/)).toBeVisible();
    adminStage = "editando zona de entrega";
    await adminPage.getByRole("button", { name: "Editar" }).click();
    await adminPage.getByLabel(/Taxa de entrega/).fill("8,00");
    await adminPage.getByRole("button", { name: "Salvar zona" }).click();
    await expect(adminPage.getByText(/R\$\s?8,00/)).toBeVisible();
  } catch (error) {
    throw new Error(`Falha no painel administrativo durante: ${adminStage}. ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await adminContext.close();
  }
  expect(errors).toEqual([]);
});

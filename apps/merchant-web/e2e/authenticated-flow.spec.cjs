const { test, expect } = require('@playwright/test');
const { createClient } = require('../../api/node_modules/@supabase/supabase-js');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

test('login, onboarding, dashboard, persisted session and logout', async ({ page }) => {
  const settings = {};
  for (const line of fs.readFileSync(path.join(__dirname, '../../api/.env'), 'utf8').split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) settings[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
  }
  expect(new URL(settings.SUPABASE_URL).hostname).toBe('zuysaglsyixtxszmrlex.supabase.co');
  const unique = crypto.randomBytes(6).toString('hex');
  const email = `fase012-browser-${unique}@example.invalid`;
  const password = crypto.randomBytes(24).toString('base64url') + 'Aa1!';
  const admin = createClient(settings.SUPABASE_URL, settings.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: 'Usuário de teste' } });
  expect(error?.status || 200).toBe(200);

  const browserErrors = [];
  page.on('pageerror', (err) => browserErrors.push(err.message));
  await page.goto('http://localhost:3000/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 30000 });
  await page.locator('#tenantName').fill(`Empresa Teste ${unique}`);
  await page.getByRole('button', { name: /Próximo/ }).click();
  await page.locator('#storeName').fill('Matriz Teste');
  await page.locator('#storePhone').fill('11999999999');
  await page.locator('#storeCity').fill('São Paulo');
  await page.locator('#storeState').fill('SP');
  await page.getByRole('button', { name: 'Concluir e Acessar Painel' }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 30000 });
  await expect(page.getByRole('heading', { name: 'Matriz Teste' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Matriz Teste' })).toBeVisible();
  await page.getByRole('button', { name: 'Nova Loja' }).click();
  await page.locator('#modalStoreName').fill('Filial Teste');
  await page.locator('#modalStorePhone').fill('11999999999');
  await page.getByRole('button', { name: 'Criar Loja' }).click();
  await expect(page.getByRole('heading', { name: 'Filial Teste' })).toBeVisible();
  await page.locator('select').selectOption({ label: 'Matriz Teste' });
  await expect(page.getByRole('heading', { name: 'Matriz Teste' })).toBeVisible();
  await page.getByTitle('Sair do sistema').click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('http://localhost:3000/dashboard');
  await expect(page).toHaveURL(/\/login/);
  expect(browserErrors).toEqual([]);
});

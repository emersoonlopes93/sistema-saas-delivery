const { test, expect } = require('@playwright/test');
const fs = require('node:fs');

test('MVP-12 gerencia turnos e preserva fencing em desktop e mobile', async ({ page, request }) => {
  const [owner] = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const auth = await request.post('http://127.0.0.1:55441/token?grant_type=password', { headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY }, data: { email: owner.email, password: owner.password } });
  expect(auth.status()).toBe(200);
  const token = (await auth.json()).access_token;
  const suffix = Date.now().toString(36);
  const onboarding = await request.post('http://127.0.0.1:3001/api/onboarding', { headers: { authorization: `Bearer ${token}` }, data: { tenant: { name: 'MVP12 Restaurante', slug: `mvp12-${suffix}` }, store: { name: 'MVP12 Unidade', slug: `unidade-${suffix}`, phone: '11999990000', address: { city: 'São Paulo', state: 'SP' } } } });
  expect(onboarding.status()).toBe(201);
  const context = await onboarding.json();
  await page.goto('http://localhost:3000/login');
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.getByLabel('E-mail').fill(owner.email);
  await page.getByLabel(/^Senha/).fill(owner.password);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await expect(page).toHaveURL(/dashboard/);
  const tenantId = context.tenant.id;
  const storeId = context.store.id;
  const headers = { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId, 'x-store-id': storeId };

  await page.goto('http://localhost:3000/settings/hours');
  await expect(page.getByRole('heading', { name: 'Horários e estado operacional' })).toBeVisible();
  await expect(page.getByText(/Aberto/).first()).toBeVisible();
  await page.getByText('Aplicar a grade de horários ao checkout').click();
  await page.getByRole('button', { name: 'Adicionar turno' }).nth(1).click();
  const times = page.locator('input[type="time"]');
  await times.nth(0).fill('18:00'); await times.nth(1).fill('02:00');
  await page.getByText('Vira o dia', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Adicionar pausa' }).click();
  await times.nth(2).fill('23:30'); await times.nth(3).fill('00:15');
  await page.getByText('Vira o dia', { exact: true }).nth(1).click();
  await page.getByRole('button', { name: 'Adicionar exceção' }).click();
  await page.getByLabel('Descrição').fill('Feriado local');
  await page.getByRole('button', { name: 'Salvar horários e regras' }).click();
  await expect(page.getByText('Horários salvos com nova versão de controle.')).toBeVisible();

  const saved = await (await request.get('http://127.0.0.1:3001/api/operating-hours', { headers })).json();
  expect(saved.scheduleEnforced).toBe(true);
  expect(saved.weekly[1].shifts).toHaveLength(1);
  expect(saved.weekly[1].shifts[0].breaks).toHaveLength(1);
  expect(saved.exceptions).toHaveLength(1);
  expect(saved.schedulingSupported).toBe(false);

  const concurrent = await request.put('http://127.0.0.1:3001/api/operating-hours/status', {
    headers,
    data: { expectedVersion: saved.version, manualOverride: 'open', manualOverrideReason: 'concorrente', manualOverrideUntil: null, isPaused: false, pauseReason: null, pauseUntil: null },
  });
  expect(concurrent.status()).toBe(200);
  const stale = await request.put('http://127.0.0.1:3001/api/operating-hours/status', {
    headers,
    data: { expectedVersion: saved.version, manualOverride: 'closed', manualOverrideReason: 'stale', manualOverrideUntil: null, isPaused: false, pauseReason: null, pauseUntil: null },
    timeout: 15000,
  });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).message).toContain('alterado em outra sessão');

  await page.reload();
  await page.getByLabel('Motivo da pausa').fill('lotação');
  await page.getByRole('button', { name: 'Pausar atendimento' }).click();
  await expect(page.getByText('Estado operacional atualizado.')).toBeVisible();
  await expect(page.getByText('Pausado').first()).toBeVisible();

  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

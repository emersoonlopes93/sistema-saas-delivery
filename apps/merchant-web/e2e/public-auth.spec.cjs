const { test, expect } = require('@playwright/test');

test.use({ baseURL: 'http://127.0.0.1:3000' });

test('protected dashboard redirects to login and recovery remains reachable', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login/);
  await page.getByRole('link', { name: 'Esqueci minha senha' }).click();
  await expect(page).toHaveURL(/\/reset-password/);
  await expect(page.getByRole('heading', { name: 'Recuperar senha' })).toBeVisible();
});

test('invalid auth callback gives a useful error', async ({ page }) => {
  await page.goto('/auth/callback?code=invalid');
  await expect(page).toHaveURL(/\/login\?auth_error=link/);
  await expect(page.getByText('O link é inválido ou expirou. Solicite um novo e-mail.')).toBeVisible();
  await page.getByRole('link', { name: 'Reenviar confirmação de e-mail' }).click();
  await expect(page.getByRole('heading', { name: 'Reenviar confirmação' })).toBeVisible();
});

test('signup is usable on a narrow viewport without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/signup');
  await expect(page.getByRole('heading', { name: 'Criar Nova Conta' })).toBeVisible();
  await expect(page.getByLabel('E-mail Profissional')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test('light and dark themes can be toggled and persist after reload', async ({ page }) => {
  await page.goto('/login');
  const toggle = page.getByRole('button', { name: 'Alternar tema claro/escuro' });
  await expect(toggle).toBeVisible();
  const initial = await page.locator('html').getAttribute('class');
  await toggle.click();
  await expect.poll(() => page.locator('html').getAttribute('class')).not.toEqual(initial);
  const changed = await page.locator('html').getAttribute('class');
  expect(changed).not.toEqual(initial);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('class', changed);
});

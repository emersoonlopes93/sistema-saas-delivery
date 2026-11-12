const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');

const api = 'http://127.0.0.1:3001/api';
const authProxy = 'http://127.0.0.1:55443/auth/v1';
const mailpitUrl = process.env.P2_MAILPIT_URL || 'http://127.0.0.1:55445';

const localOnly = (route) =>
  ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
    ? route.continue()
    : route.abort('blockedbyclient');

const unique = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex')}`;

const authHeaders = (token, tenant, store) => ({
  authorization: `Bearer ${token}`,
  'x-tenant-id': tenant,
  ...(store ? { 'x-store-id': store } : {}),
});

async function passwordLogin(request, email, password) {
  const res = await request.post(`${authProxy}/token?grant_type=password`, {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email, password },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).access_token;
}

async function waitForMailpitMessage(request, recipientEmail, excludeIds = new Set()) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const res = await request.get(`${mailpitUrl}/api/v1/messages`);
    if (res.ok()) {
      const data = await res.json();
      const match = (data.messages || []).find(
        (m) =>
          !excludeIds.has(m.ID) &&
          Array.isArray(m.To) &&
          m.To.some((to) => String(to.Address || '').toLowerCase() === recipientEmail.toLowerCase()),
      );
      if (match) {
        const detail = await request.get(`${mailpitUrl}/api/v1/message/${match.ID}`);
        expect(detail.status()).toBe(200);
        return { id: match.ID, message: await detail.json() };
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Email not received in Mailpit for ${recipientEmail}`);
}

function extractUrlMatching(message, pattern, label) {
  const html = String(message.HTML || '');
  const text = String(message.Text || '');
  const htmlMatch = html.match(new RegExp(`href="([^"]*${pattern}[^"]*)"`, 'i'));
  const raw = htmlMatch
    ? htmlMatch[1]
    : (text.match(new RegExp(`https?:\\/\\/[^\\s]*${pattern}[^\\s)]+`, 'i')) || [])[0];
  if (!raw) throw new Error(`${label} not found in email body`);
  return raw.replaceAll('&amp;', '&');
}

test('P3A Gestão de Equipe: convite SMTP, aceite PKCE, escopo por loja, edição, cancelamento, revogação e último owner', async ({
  request,
  browser,
}) => {
  const [ownerAUser, , ownerBUser] = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const ownerAToken = await passwordLogin(request, ownerAUser.email, ownerAUser.password);
  const ownerBToken = await passwordLogin(request, ownerBUser.email, ownerBUser.password);

  // 1. Setup Tenant A (Loja 1 + Loja 2) and Tenant B (Loja B1)
  const onboardA = await (
    await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${ownerAToken}` },
      data: {
        tenant: { name: 'Empresa Equipe A', slug: unique('team-ta') },
        store: {
          name: 'Loja Centro',
          slug: unique('loja-centro'),
          phone: '11999991111',
          address: { city: 'São Paulo', state: 'SP' },
        },
      },
    })
  ).json();

  const createA2Res = await request.post(`${api}/stores`, {
    headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': onboardA.tenant.id },
    data: {
      name: 'Loja Jardins',
      slug: unique('loja-jardins'),
      phone: '11999992222',
      address: { city: 'São Paulo', state: 'SP' },
    },
  });
  expect(createA2Res.status()).toBe(201);
  const storeA2 = await createA2Res.json();

  const onboardB = await (
    await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${ownerBToken}` },
      data: {
        tenant: { name: 'Empresa Equipe B', slug: unique('team-tb') },
        store: {
          name: 'Loja B1',
          slug: unique('loja-b1'),
          phone: '11999993333',
          address: { city: 'Santos', state: 'SP' },
        },
      },
    })
  ).json();

  // Owner B cannot access Tenant A's /team endpoints
  expect(
    (await request.get(`${api}/team`, { headers: authHeaders(ownerBToken, onboardA.tenant.id) })).status(),
  ).toBe(403);

  const employee1Email = `${unique('p3a-emp1')}@example.invalid`;
  const employee1Password = 'TeamInvite!123';
  const employee2Email = `${unique('p3a-emp2')}@example.invalid`;

  // 2. Owner A opens /settings -> /settings/team and invites Employee 1 for Loja Centro only
  const ownerContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();
  await ownerPage.route('**/*', localOnly);

  let invite1Url;
  let invite1MailId;
  let invite2Url;

  try {
    await ownerPage.goto('http://localhost:3000/login');
    await ownerPage.waitForFunction(() => document.querySelector('form[data-hydrated="true"]') !== null);
    await ownerPage.getByLabel('E-mail').fill(ownerAUser.email);
    await ownerPage.getByLabel(/^Senha/).fill(ownerAUser.password);
    await ownerPage.getByRole('button', { name: 'Entrar no Sistema' }).click();
    await expect(ownerPage).toHaveURL(/\/dashboard/, { timeout: 60000 });

    await ownerPage.goto('http://localhost:3000/settings', { timeout: 60000 });
    await expect(ownerPage.getByRole('link', { name: /Equipe e acessos/ })).toBeVisible({ timeout: 60000 });
    await ownerPage.getByRole('link', { name: /Equipe e acessos/ }).click();
    await expect(ownerPage).toHaveURL(/\/settings\/team/, { timeout: 60000 });

    await expect(ownerPage.getByRole('button', { name: 'Convidar funcionário' })).toBeVisible();
    await ownerPage.getByRole('button', { name: 'Convidar funcionário' }).click();

    const inviteDialog = ownerPage.getByRole('dialog');
    await inviteDialog.locator('#invite-email').fill(employee1Email);
    await inviteDialog.locator('#invite-role').selectOption('attendant');
    const centroCheckbox = inviteDialog.locator('label', { hasText: 'Loja Centro' }).locator('input[type="checkbox"]');
    const jardinsCheckbox = inviteDialog.locator('label', { hasText: 'Loja Jardins' }).locator('input[type="checkbox"]');
    if (!(await centroCheckbox.isChecked())) await centroCheckbox.check();
    if (await jardinsCheckbox.isChecked()) await jardinsCheckbox.uncheck();

    await Promise.all([
      ownerPage.waitForResponse(
        (res) => res.url().includes('/api/team/invitations') && res.request().method() === 'POST' && res.status() === 201,
      ),
      inviteDialog.getByRole('button', { name: 'Enviar convite' }).click(),
    ]);

    const inviteRow1 = ownerPage.getByTestId(`invite-row-${employee1Email}`);
    await expect(inviteRow1).toBeVisible();
    await expect(inviteRow1).toContainText('Pendente');
    await expect(inviteRow1).toContainText('Loja Centro');

    const inviteMail = await waitForMailpitMessage(request, employee1Email);
    invite1MailId = inviteMail.id;
    invite1Url = extractUrlMatching(inviteMail.message, '\\/invite\\?token=', 'Team invite URL');

    // 3. Employee 1 visits invite link -> creates account via PKCE callback -> accepts invite
    const empContext = await browser.newContext();
    const empPage = await empContext.newPage();
    empPage.on('requestfailed', (req) => {
      try {
        const u = new URL(req.url());
        console.error(`[empPage requestfailed] ${req.method()} ${u.origin}${u.pathname}: ${req.failure()?.errorText || 'unknown'}`);
      } catch {}
    });
    await empPage.route('**/*', localOnly);

    try {
      await empPage.goto(invite1Url, { timeout: 60000 });
      await expect(empPage.locator('[data-hydrated="true"]')).toBeVisible();
      await expect(empPage.getByText('Convite para Empresa Equipe A')).toBeVisible();
      await empPage.getByRole('button', { name: 'Criar conta para aceitar' }).click();

      await expect(empPage).toHaveURL(/\/signup\?next=/);
      await expect(empPage.locator('form[data-hydrated="true"]')).toBeVisible();
      await empPage.getByLabel(/Seu Nome Completo/).fill('Funcionaria Um');
      await empPage.getByLabel(/E-mail Profissional/).fill(employee1Email);
      await empPage.getByLabel(/Senha de Acesso/).fill(employee1Password);
      await empPage.getByRole('button', { name: 'Cadastrar e Continuar' }).click();
      await expect(empPage.getByRole('status')).toContainText('Conta criada');

      const signupConfirmMail = await waitForMailpitMessage(request, employee1Email, new Set([invite1MailId]));
      const verifyUrl = extractUrlMatching(signupConfirmMail.message, '\\/verify\\?', 'Signup verify URL');

      await empPage.goto(verifyUrl, { timeout: 60000 });
      await expect(empPage).toHaveURL(/\/invite\?token=/, { timeout: 60000 });
      await expect(empPage.getByText(`Conectado como ${employee1Email}`)).toBeVisible();

      await Promise.all([
        empPage.waitForResponse(
          (res) => res.url().includes('/api/team/invitations/accept') && res.request().method() === 'POST' && res.status() === 201,
        ),
        empPage.getByRole('button', { name: 'Aceitar convite e acessar painel' }).click(),
      ]);
      await expect(empPage).toHaveURL(/\/dashboard/, { timeout: 60000 });

      // Single-use token replay rejected in UI & API
      await empPage.goto(invite1Url, { timeout: 60000 });
      await expect(empPage.locator('p[role="alert"]')).toContainText('Este convite já foi utilizado.');

      const empToken = await passwordLogin(request, employee1Email, employee1Password);
      const rawToken = new URL(invite1Url).searchParams.get('token');
      expect(
        (
          await request.post(`${api}/team/invitations/accept`, {
            headers: { authorization: `Bearer ${empToken}` },
            data: { token: rawToken },
          })
        ).status(),
      ).toBe(409);

      // Attendant cannot manage team
      expect(
        (await request.get(`${api}/team`, { headers: authHeaders(empToken, onboardA.tenant.id) })).status(),
      ).toBe(403);
      await empPage.goto('http://localhost:3000/settings/team', { timeout: 60000 });
      await expect(empPage.getByText('Acesso restrito')).toBeVisible();

      // Store isolation before edit: allowed on Loja Centro, blocked on Loja Jardins and Tenant B
      expect(
        (await request.get(`${api}/orders`, { headers: authHeaders(empToken, onboardA.tenant.id, onboardA.store.id) })).status(),
      ).toBe(200);
      expect(
        (await request.get(`${api}/orders`, { headers: authHeaders(empToken, onboardA.tenant.id, storeA2.id) })).status(),
      ).toBe(403);
      expect(
        (await request.get(`${api}/orders`, { headers: authHeaders(empToken, onboardB.tenant.id, onboardB.store.id) })).status(),
      ).toBe(403);

      // 4. Owner A reloads /settings/team, edits Employee 1 -> Kitchen on Loja Jardins only
      await ownerPage.reload({ timeout: 60000 });
      await expect(inviteRow1).toContainText('Aceito');

      const teamDataRes = await request.get(`${api}/team`, {
        headers: authHeaders(ownerAToken, onboardA.tenant.id),
      });
      expect(teamDataRes.status()).toBe(200);
      const teamData = await teamDataRes.json();
      const empMember = teamData.members.find((m) => m.email === employee1Email);
      expect(empMember).toBeTruthy();

      const memberRow = ownerPage.getByTestId(`member-row-${empMember.userId}`);
      await expect(memberRow).toContainText('Ativo');
      await expect(memberRow).toContainText('Loja Centro');

      await memberRow.getByRole('button', { name: 'Editar' }).click();
      await ownerPage.locator('#edit-role').selectOption('kitchen');
      const editDialog = ownerPage.getByRole('dialog');
      await editDialog.locator('label', { hasText: 'Loja Centro' }).locator('input[type="checkbox"]').uncheck();
      await editDialog.locator('label', { hasText: 'Loja Jardins' }).locator('input[type="checkbox"]').check();

      await Promise.all([
        ownerPage.waitForResponse(
          (res) =>
            res.url().includes(`/api/team/members/${empMember.userId}`) &&
            res.request().method() === 'PATCH' &&
            res.status() === 200,
        ),
        editDialog.getByRole('button', { name: 'Salvar alterações' }).click(),
      ]);
      await expect(memberRow).toContainText('Cozinha');
      await expect(memberRow).toContainText('Loja Jardins');

      // Live authorization flipped from Loja Centro to Loja Jardins
      expect(
        (await request.get(`${api}/orders`, { headers: authHeaders(empToken, onboardA.tenant.id, onboardA.store.id) })).status(),
      ).toBe(403);
      expect(
        (await request.get(`${api}/orders`, { headers: authHeaders(empToken, onboardA.tenant.id, storeA2.id) })).status(),
      ).toBe(200);

      // 5. Invite a second member and cancel pending invite
      await ownerPage.getByRole('button', { name: 'Convidar funcionário' }).click();
      const secondInviteDialog = ownerPage.getByRole('dialog');
      await secondInviteDialog.locator('#invite-email').fill(employee2Email);
      await secondInviteDialog.locator('#invite-role').selectOption('driver');
      await secondInviteDialog.locator('label', { hasText: 'Loja Centro' }).locator('input[type="checkbox"]').check();
      await secondInviteDialog.getByRole('button', { name: 'Enviar convite' }).click();

      const inviteRow2 = ownerPage.getByTestId(`invite-row-${employee2Email}`);
      await expect(inviteRow2).toBeVisible();
      const mail2 = await waitForMailpitMessage(request, employee2Email);
      invite2Url = extractUrlMatching(mail2.message, '\\/invite\\?token=', 'Canceled invite URL');

      await Promise.all([
        ownerPage.waitForResponse(
          (res) => res.url().includes('/api/team/invitations/') && res.request().method() === 'DELETE' && res.status() === 200,
        ),
        inviteRow2.getByRole('button', { name: 'Cancelar convite' }).click(),
      ]);
      await expect(inviteRow2).toContainText('Cancelado');

      await empPage.goto(invite2Url, { timeout: 60000 });
      await expect(empPage.locator('p[role="alert"]')).toContainText('Este convite foi cancelado');

      // 6. Last active owner cannot revoke or demote self
      const ownerMember = teamData.members.find((m) => m.email === ownerAUser.email);
      const ownerRow = ownerPage.getByTestId(`member-row-${ownerMember.userId}`);
      await ownerRow.getByRole('button', { name: 'Revogar acesso' }).click();
      await expect(ownerPage.locator('div[role="alert"]:not(#__next-route-announcer__)')).toContainText('último proprietário');

      // 7. Revoke Employee 1 -> existing token immediately blocked on backend (403)
      await memberRow.getByRole('button', { name: 'Revogar acesso' }).click();
      await expect(memberRow).toContainText('Revogado');

      expect(
        (await request.get(`${api}/orders`, { headers: authHeaders(empToken, onboardA.tenant.id, storeA2.id) })).status(),
      ).toBe(403);
      const postRevokeTenants = await (
        await request.get(`${api}/onboarding/user-tenants`, {
          headers: { authorization: `Bearer ${empToken}` },
        })
      ).json();
      expect(postRevokeTenants).toHaveLength(0);
    } finally {
      await empContext.close();
    }
  } finally {
    await ownerContext.close();
  }
});


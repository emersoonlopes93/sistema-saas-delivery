import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  claimGuestOrderSchema,
  consumerPhoneOtpSendSchema,
  consumerPhoneOtpVerifySchema,
  normalizeBrazilianMobileDigits,
  normalizeBrazilianMobileE164,
} from '@saas/contracts';
import { CentralAuthWhatsappService } from './modules/central-auth-whatsapp/central-auth-whatsapp.service.js';
import { ConsumerAuthService } from './modules/consumer-portal/consumer-auth.service.js';

function fakeConfig(map: Record<string, string | undefined>) {
  return {
    get: <T = string>(key: string): T | undefined => map[key] as T | undefined,
  } as any;
}

test('normalização E.164 de celular brasileiro rejeita fixo e aceita formatos comuns', () => {
  assert.equal(normalizeBrazilianMobileDigits('(13) 99999-0000'), '5513999990000');
  assert.equal(normalizeBrazilianMobileE164('+55 11 98765-4321'), '+5511987654321');
  assert.equal(normalizeBrazilianMobileDigits('1133334444'), null); // fixo sem 9º dígito
  assert.equal(normalizeBrazilianMobileDigits('00999990000'), null); // DDD inválido
  assert.ok(consumerPhoneOtpSendSchema.safeParse({ phone: '(13) 99999-0000' }).success);
  assert.equal(consumerPhoneOtpSendSchema.safeParse({ phone: '1133334444' }).success, false);
  assert.ok(consumerPhoneOtpVerifySchema.safeParse({ phone: '13999990000', code: '123456' }).success);
  assert.equal(consumerPhoneOtpVerifySchema.safeParse({ phone: '13999990000', code: '12ab' }).success, false);
  assert.ok(claimGuestOrderSchema.safeParse({ publicToken: '11111111-1111-4111-8111-111111111111', claimProof: 'a'.repeat(30) }).success);
});

test('CentralAuthWhatsappService valida assinatura Standard Webhooks do GoTrue', () => {
  const secretRaw = Buffer.from('super-secret-hook-key-32-bytes!!');
  const secretEnv = `v1,whsec_${secretRaw.toString('base64')}`;
  const svc = new CentralAuthWhatsappService(
    { getAdminClient: () => { throw new Error('no db'); } } as any,
    fakeConfig({ GOTRUE_HOOK_SEND_SMS_SECRETS: secretEnv }),
  );

  const nowMs = 1700000000000;
  const ts = String(Math.floor(nowMs / 1000));
  const msgId = 'msg_12345';
  const body = JSON.stringify({ user: { phone: '5513999990000' }, sms: { otp: '654321' } });
  const sig = createHmac('sha256', secretRaw).update(`${msgId}.${ts}.${body}`, 'utf8').digest('base64');

  assert.equal(
    svc.verifyGotrueHookSignature(
      { 'webhook-id': msgId, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` },
      body,
      nowMs,
    ),
    true,
  );
  assert.equal(
    svc.verifyGotrueHookSignature(
      { 'webhook-id': msgId, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` },
      body + ' ',
      nowMs,
    ),
    false,
  );
  assert.equal(
    svc.verifyGotrueHookSignature(
      { 'webhook-id': msgId, 'webhook-timestamp': String(Number(ts) - 600), 'webhook-signature': `v1,${sig}` },
      body,
      nowMs,
    ),
    false,
  );
});

test('CentralAuthWhatsappService respeita flag, piloto, manutenção e envia sem vazar segredo', async () => {
  const cfgMap: Record<string, string | undefined> = {
    CENTRAL_AUTH_WHATSAPP_ENABLED: 'true',
    CENTRAL_AUTH_WHATSAPP_PROVIDER: 'evolution_go',
    CENTRAL_AUTH_WHATSAPP_EVOLUTION_URL: 'https://evo-central.example.test',
    CENTRAL_AUTH_WHATSAPP_TOKEN: 'central-secret-token',
    CENTRAL_AUTH_WHATSAPP_SENDER_LABEL: 'PedeHub',
    CENTRAL_AUTH_WHATSAPP_PILOT_STORE_IDS: 'store-1,store-2',
    MAINTENANCE_MODE: 'false',
  };
  const svc = new CentralAuthWhatsappService(
    { getAdminClient: () => { throw new Error('fallback to env'); } } as any,
    fakeConfig(cfgMap),
  );

  assert.equal(await svc.isAvailableForStore('store-1'), true);
  assert.equal(await svc.isAvailableForStore('store-3'), false);

  cfgMap.MAINTENANCE_MODE = 'true';
  assert.equal(await svc.isAvailableForStore('store-1'), false);
  cfgMap.MAINTENANCE_MODE = 'false';

  let calledUrl = '';
  let calledHeaders: Record<string, string> = {};
  let calledBody = '';
  await svc.sendOtp('+5513999990000', '482910', async (input, init) => {
    calledUrl = String(input);
    calledHeaders = Object.fromEntries(new Headers(init?.headers).entries());
    calledBody = String(init?.body ?? '');
    return Response.json({ ok: true });
  });

  assert.equal(calledUrl, 'https://evo-central.example.test/send/text');
  assert.equal(calledHeaders.apikey, 'central-secret-token');
  assert.match(calledBody, /482910/);
  assert.match(calledBody, /5513999990000/);

  await assert.rejects(
    svc.sendOtp('+5513999990000', '482910', async () => new Response('down', { status: 503 })),
  );
});

test('Guest claimProof valida HMAC, escopo de loja/tenant e rejeita adulteração ou expiração', () => {
  const auth = new ConsumerAuthService(
    { getAdminClient: () => ({}) } as any,
    fakeConfig({ SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key-for-hmac' }),
  );
  const publicToken = '11111111-1111-4111-8111-111111111111';
  const tenantId = '22222222-2222-4222-8222-222222222222';
  const storeId = '33333333-3333-4333-8333-333333333333';

  const proof = auth.issueGuestClaimProof({
    orderId: '44444444-4444-4444-8444-444444444444',
    publicToken,
    tenantId,
    storeId,
    phone: '(13) 99999-0000',
  });

  const ok = auth.verifyGuestClaimProof(proof, { publicToken, tenantId, storeId });
  assert.equal(ok?.phone, '5513999990000');
  assert.equal(auth.verifyGuestClaimProof(proof, { publicToken, tenantId, storeId: 'other-store' }), null);
  assert.equal(auth.verifyGuestClaimProof(`${proof}x`, { publicToken, tenantId, storeId }), null);

  const expired = auth.issueGuestClaimProof({
    orderId: '44444444-4444-4444-8444-444444444444',
    publicToken,
    tenantId,
    storeId,
    phone: '5513999990000',
    ttlSeconds: -10,
  });
  assert.equal(auth.verifyGuestClaimProof(expired, { publicToken, tenantId, storeId }), null);
});

test('sendPhoneOtp retorna resposta neutra, aplica cooldown e falha de forma segura se indisponível', async () => {
  const savedEnv = process.env.RATE_LIMIT_ENABLED;
  delete process.env.RATE_LIMIT_ENABLED;
  try {
    let otpCalls = 0;
    const anon = {
      auth: {
        signInWithOtp: async () => {
          otpCalls += 1;
          return { data: {}, error: null };
        },
      },
    };
    const centralOk = { isAvailableForStore: async () => true } as any;
    const svc = new ConsumerAuthService(
      { createStatelessAnonClient: () => anon, getAdminClient: () => ({}) } as any,
      fakeConfig({}),
      centralOk,
    );

    const res = await svc.sendPhoneOtp({ phone: '5513999990000' }, '127.0.0.1');
    assert.equal(res.sent, true);
    assert.equal(otpCalls, 1);

    await assert.rejects(
      svc.sendPhoneOtp({ phone: '5513999990000' }, '127.0.0.1'),
      /Aguarde \d+s/,
    );

    const centralDown = { isAvailableForStore: async () => false } as any;
    const svcDown = new ConsumerAuthService(
      { createStatelessAnonClient: () => anon, getAdminClient: () => ({}) } as any,
      fakeConfig({}),
      centralDown,
    );
    await assert.rejects(
      svcDown.sendPhoneOtp({ phone: '5513999990001' }, '127.0.0.1'),
      /visitante/,
    );
  } finally {
    if (savedEnv === undefined) delete process.env.RATE_LIMIT_ENABLED;
    else process.env.RATE_LIMIT_ENABLED = savedEnv;
  }
});

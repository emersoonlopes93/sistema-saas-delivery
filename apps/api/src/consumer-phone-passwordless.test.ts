import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  claimGuestOrderSchema,
  consumerLinkPhoneSendSchema,
  consumerLinkPhoneVerifySchema,
  consumerPhoneOtpSendSchema,
  consumerPhoneOtpVerifySchema,
  normalizeBrazilianMobileDigits,
  normalizeBrazilianMobileE164,
  whatsappChannelRoutingModeSchema,
} from '@saas/contracts';
import {
  assertNeverStoreSenderForAuth,
  parseWhatsappRoutingMode,
  resolveAllowedSenderForPurpose,
} from './modules/central-auth-whatsapp/channel-routing.policy.js';
import {
  centralPilotStoreIdsFor,
  CentralAuthWhatsappService,
} from './modules/central-auth-whatsapp/central-auth-whatsapp.service.js';
import { ConsumerAuthService } from './modules/consumer-portal/consumer-auth.service.js';
import { ConsumerPortalService } from './modules/consumer-portal/consumer-portal.service.js';
import { encryptIntegrationSecret } from './modules/integrations/integration-secrets.crypto.js';
import { sendConfig } from './modules/transactional-whatsapp/activation.js';

const STORE_DEV_1 = '11111111-1111-4111-8111-111111111111';
const STORE_PROD_1 = '22222222-2222-4222-8222-222222222222';
const STORE_PROD_2 = '33333333-3333-4333-8333-333333333333';
const STORE_OUT = '44444444-4444-4444-8444-444444444444';

function fakeConfig(map: Record<string, string | undefined>) {
  return {
    get: <T = string>(key: string): T | undefined => map[key] as T | undefined,
  } as any;
}

function fakeDbWithConfigRow(result: { data: any; error: any }) {
  return {
    getAdminClient: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => result,
          }),
        }),
      }),
    }),
  } as any;
}

async function withEncryptionKey<T>(fn: () => T | Promise<T>): Promise<T> {
  const prev = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  process.env.INTEGRATIONS_ENCRYPTION_KEY = 'ab'.repeat(32);
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = prev;
  }
}

test('normalização E.164 e contratos exigem loja e ciência LGPD no envio de OTP', () => {
  assert.equal(normalizeBrazilianMobileDigits('(13) 99999-0000'), '5513999990000');
  assert.equal(normalizeBrazilianMobileE164('+55 11 98765-4321'), '+5511987654321');
  assert.equal(normalizeBrazilianMobileDigits('1133334444'), null);
  assert.equal(normalizeBrazilianMobileDigits('00999990000'), null);

  assert.equal(
    consumerPhoneOtpSendSchema.safeParse({
      phone: '(13) 99999-0000',
      tenantSlug: 't1',
      storeSlug: 's1',
      acceptPrivacy: true,
    }).success,
    true,
  );
  // Sem loja ou sem aceite LGPD deve falhar
  assert.equal(consumerPhoneOtpSendSchema.safeParse({ phone: '13999990000', acceptPrivacy: true }).success, false);
  assert.equal(
    consumerPhoneOtpSendSchema.safeParse({ phone: '13999990000', tenantSlug: 't1', storeSlug: 's1', acceptPrivacy: false }).success,
    false,
  );
  assert.equal(
    consumerPhoneOtpVerifySchema.safeParse({ phone: '13999990000', code: '123456', tenantSlug: 't1', storeSlug: 's1' }).success,
    true,
  );
  assert.equal(consumerPhoneOtpVerifySchema.safeParse({ phone: '13999990000', code: '123456' }).success, false);
  assert.equal(
    consumerLinkPhoneSendSchema.safeParse({ phone: '13999990000', tenantSlug: 't1', storeSlug: 's1' }).success,
    true,
  );
  assert.equal(
    consumerLinkPhoneVerifySchema.safeParse({ phone: '13999990000', code: '123456', tenantSlug: 't1', storeSlug: 's1' }).success,
    true,
  );
  assert.equal(
    claimGuestOrderSchema.safeParse({
      publicToken: STORE_DEV_1,
      claimProof: 'a'.repeat(30),
    }).success,
    true,
  );
});

test('política de roteamento de canais NUNCA autoriza remetente do lojista para OTP ou prova de identidade', () => {
  for (const mode of ['automatic', 'store_only', 'central_only'] as const) {
    assert.ok(whatsappChannelRoutingModeSchema.safeParse(mode).success);
    const otpSender = resolveAllowedSenderForPurpose(mode, 'consumer_auth_otp');
    const proofSender = resolveAllowedSenderForPurpose(mode, 'consumer_identity_proof');
    assertNeverStoreSenderForAuth(otpSender);
    assertNeverStoreSenderForAuth(proofSender);
    assert.notEqual(otpSender, 'store');
    assert.notEqual(proofSender, 'store');
  }
  assert.equal(resolveAllowedSenderForPurpose('automatic', 'consumer_auth_otp'), 'central');
  assert.equal(resolveAllowedSenderForPurpose('central_only', 'consumer_auth_otp'), 'central');
  assert.equal(resolveAllowedSenderForPurpose('store_only', 'consumer_auth_otp'), 'none');

  assert.equal(resolveAllowedSenderForPurpose('automatic', 'store_order_transactional'), 'store');
  assert.equal(resolveAllowedSenderForPurpose('store_only', 'store_order_transactional'), 'store');
  assert.equal(resolveAllowedSenderForPurpose('central_only', 'store_order_transactional'), 'none');

  assert.equal(parseWhatsappRoutingMode('invalid_mode'), null);
  assert.throws(() => assertNeverStoreSenderForAuth('store'));
});

test('sendConfig transacional respeita central_only sem afetar automatic/store_only', () => {
  withEncryptionKey(() => {
    const keys = [
      'APP_ENV',
      'WHATSAPP_CONNECTIONS_ENABLED',
      'WHATSAPP_SEND_ENABLED',
      'WHATSAPP_WORKER_ENABLED',
      'WHATSAPP_DEV_PILOT_STORE_IDS',
      'WHATSAPP_EVOLUTION_GO_URL',
      'WHATSAPP_EVOLUTION_GO_GLOBAL_KEY',
      'STOREFRONT_URL',
      'MAINTENANCE_MODE',
      'CENTRAL_AUTH_WHATSAPP_ROUTING_MODE',
    ];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      Object.assign(process.env, {
        APP_ENV: 'dev',
        WHATSAPP_CONNECTIONS_ENABLED: 'true',
        WHATSAPP_SEND_ENABLED: 'true',
        WHATSAPP_WORKER_ENABLED: 'true',
        WHATSAPP_DEV_PILOT_STORE_IDS: STORE_DEV_1,
        WHATSAPP_EVOLUTION_GO_URL: 'https://evo.example.test/',
        WHATSAPP_EVOLUTION_GO_GLOBAL_KEY: 'fake-global',
        STOREFRONT_URL: 'https://menu.example.test/',
        MAINTENANCE_MODE: 'false',
        CENTRAL_AUTH_WHATSAPP_ROUTING_MODE: 'automatic',
      });
      assert.ok(sendConfig(STORE_DEV_1));
      process.env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE = 'store_only';
      assert.ok(sendConfig(STORE_DEV_1));
      process.env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE = 'central_only';
      assert.equal(sendConfig(STORE_DEV_1), null);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

test('CentralAuthWhatsappService falha fechado: allowlist vazia, separação DEV/PROD, DB desabilitado/erro e chave global', async () => {
  await withEncryptionKey(async () => {
    const baseEnv: Record<string, string | undefined> = {
      APP_ENV: 'production',
      MAINTENANCE_MODE: 'false',
      CENTRAL_AUTH_WHATSAPP_ENABLED: 'true',
      CENTRAL_AUTH_WHATSAPP_ROUTING_MODE: 'automatic',
      CENTRAL_AUTH_WHATSAPP_PROVIDER: 'evolution_go',
      CENTRAL_AUTH_WHATSAPP_EVOLUTION_URL: 'https://central.example.test/',
      CENTRAL_AUTH_WHATSAPP_TOKEN: 'central-dedicated-token-12345',
      CENTRAL_AUTH_WHATSAPP_DEV_PILOT_STORE_IDS: STORE_DEV_1,
      CENTRAL_AUTH_WHATSAPP_PROD_PILOT_STORE_IDS: `${STORE_PROD_1}, not-a-uuid, ${STORE_PROD_2}, ${STORE_PROD_1}`,
      WHATSAPP_EVOLUTION_GO_GLOBAL_KEY: 'global-key-never-allowed',
    };

    assert.deepEqual(
      centralPilotStoreIdsFor((k) => baseEnv[k]),
      [STORE_PROD_1, STORE_PROD_2],
    );

    const svcOk = new CentralAuthWhatsappService(fakeDbWithConfigRow({ data: null, error: null }), fakeConfig(baseEnv));
    assert.equal((await svcOk.resolveConfigForStore(STORE_PROD_1)).available, true);
    assert.equal((await svcOk.resolveConfigForStore(STORE_DEV_1)).available, false);
    assert.equal((await svcOk.resolveConfigForStore(STORE_OUT)).available, false);

    // Allowlist vazia bloqueia tudo
    const svcEmpty = new CentralAuthWhatsappService(
      fakeDbWithConfigRow({ data: null, error: null }),
      fakeConfig({ ...baseEnv, CENTRAL_AUTH_WHATSAPP_PROD_PILOT_STORE_IDS: '' }),
    );
    assert.equal((await svcEmpty.resolveConfigForStore(STORE_PROD_1)).available, false);

    // Erro do DB falha fechado (NUNCA cai para env)
    const svcDbErr = new CentralAuthWhatsappService(
      fakeDbWithConfigRow({ data: null, error: { message: 'connection lost' } }),
      fakeConfig(baseEnv),
    );
    const dbErrRes = await svcDbErr.resolveConfigForStore(STORE_PROD_1);
    assert.equal(dbErrRes.available, false);
    assert.equal(dbErrRes.available === false && dbErrRes.reason, 'db_error');

    // Registro DB explicitamente desabilitado falha fechado (NUNCA cai para env)
    const svcDbOff = new CentralAuthWhatsappService(
      fakeDbWithConfigRow({ data: { enabled: false, provider: 'disabled', routing_mode: 'automatic' }, error: null }),
      fakeConfig(baseEnv),
    );
    const dbOffRes = await svcDbOff.resolveConfigForStore(STORE_PROD_1);
    assert.equal(dbOffRes.available, false);
    assert.equal(dbOffRes.available === false && dbOffRes.reason, 'db_disabled');

    // Modo store_only bloqueia OTP sem cair para loja
    const svcStoreOnly = new CentralAuthWhatsappService(
      fakeDbWithConfigRow({ data: null, error: null }),
      fakeConfig({ ...baseEnv, CENTRAL_AUTH_WHATSAPP_ROUTING_MODE: 'store_only' }),
    );
    assert.equal((await svcStoreOnly.resolveConfigForStore(STORE_PROD_1)).available, false);

    // Chave global Evolution Go é proibida
    const svcGlobal = new CentralAuthWhatsappService(
      fakeDbWithConfigRow({ data: null, error: null }),
      fakeConfig({ ...baseEnv, CENTRAL_AUTH_WHATSAPP_TOKEN: 'global-key-never-allowed' }),
    );
    const globalRes = await svcGlobal.resolveConfigForStore(STORE_PROD_1);
    assert.equal(globalRes.available, false);
    assert.equal(globalRes.available === false && globalRes.reason, 'global_key_forbidden');

    // Rotação via DB cifrado (sem recompilar) funciona
    const enc = encryptIntegrationSecret('rotated-central-token-xyz', {
      tenantId: 'platform',
      storeId: 'central-auth:production',
      provider: 'central-auth:inst-v2',
      field: 'central_auth_whatsapp_token_enc',
    });
    const svcDbRotated = new CentralAuthWhatsappService(
      fakeDbWithConfigRow({
        data: {
          enabled: true,
          provider: 'evolution_go',
          routing_mode: 'automatic',
          sender_phone: '5513999990001',
          sender_label: 'PedeHub Oficial',
          provider_base_url: 'https://evo-v2.example.test/',
          instance_id: 'inst-v2',
          credentials_enc: enc,
        },
        error: null,
      }),
      fakeConfig(baseEnv),
    );
    const rot = await svcDbRotated.resolveConfigForStore(STORE_PROD_1);
    assert.equal(rot.available, true);
    if (rot.available) {
      assert.equal(rot.source, 'db');
      assert.equal(rot.token, 'rotated-central-token-xyz');
      assert.equal(rot.senderLabel, 'PedeHub Oficial');
    }

    // dispatchOtp usa EvolutionGoAdapter e trata resposta ambígua como uncertain (sem retry)
    let sendCalls = 0;
    const amb = await svcDbRotated.dispatchOtp(
      { storeId: STORE_PROD_1, phone: '5513999990000', otpCode: '654321' },
      async (input) => {
        if (String(input).endsWith('/instance/status')) {
          return Response.json({ message: 'success', data: { Connected: true, LoggedIn: true } });
        }
        sendCalls += 1;
        return Response.json({ message: 'success', data: {} }); // sem messageId -> uncertain
      },
    );
    assert.equal(amb.state, 'uncertain');
    assert.equal(sendCalls, 1);

    const ok = await svcDbRotated.dispatchOtp(
      { storeId: STORE_PROD_1, phone: '5513999990000', otpCode: '654321' },
      async (input) => {
        if (String(input).endsWith('/instance/status')) {
          return Response.json({ message: 'success', data: { Connected: true, LoggedIn: true } });
        }
        return Response.json({ message: 'success', data: { Info: { ID: 'MSG_123456' } } });
      },
    );
    assert.deepEqual(ok, { state: 'accepted', providerMessageId: 'MSG_123456' });

    // Loja fora do piloto => suppressed sem chamar provedor
    const sup = await svcDbRotated.dispatchOtp(
      { storeId: STORE_OUT, phone: '5513999990000', otpCode: '654321' },
      async () => {
        throw new Error('must not contact provider');
      },
    );
    assert.deepEqual(sup, { state: 'suppressed' });
  });
});

test('CentralAuthWhatsappService valida assinatura Standard Webhooks sobre rawBody', () => {
  const secretRaw = Buffer.from('super-secret-hook-key-32-bytes!!');
  const svc = new CentralAuthWhatsappService(
    fakeDbWithConfigRow({ data: null, error: null }),
    fakeConfig({ GOTRUE_HOOK_SEND_SMS_SECRETS: `v1,whsec_${secretRaw.toString('base64')}` }),
  );
  const nowMs = 1700000000000;
  const ts = String(Math.floor(nowMs / 1000));
  const msgId = 'msg_12345';
  const body = JSON.stringify({ user: { id: STORE_DEV_1, phone: '5513999990000' }, sms: { otp: '654321', phone: '5513999990000' } });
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
      { 'webhook-id': msgId, 'webhook-timestamp': String(Number(ts) - 301), 'webhook-signature': `v1,${sig}` },
      body,
      nowMs,
    ),
    false,
  );
});

test('sendPhoneOtp nunca retorna sent:true quando GoTrue ou hook falham', async () => {
  const fakeAdmin = {
    from: (table: string) => {
      if (table === 'stores') {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ data: { id: STORE_PROD_1, tenant_id: STORE_DEV_1 }, error: null }),
        };
        return chain;
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { state: 'failed' }, error: null }),
          }),
        }),
      };
    },
    rpc: async (fn: string) => {
      if (fn === 'create_consumer_phone_otp_authorization') {
        return { data: { outcome: 'created', id: STORE_PROD_2, retryAfterSeconds: 60 }, error: null };
      }
      return { data: true, error: null };
    },
  };
  const anon = {
    auth: {
      signInWithOtp: async () => ({ data: null, error: { message: 'Unexpected status code returned from hook: 500', status: 500 } }),
    },
  };
  const svc = new ConsumerAuthService(
    { createStatelessAnonClient: () => anon, getAdminClient: () => fakeAdmin } as any,
    fakeConfig({}),
    { isAvailableForStore: async () => true } as any,
  );
  await assert.rejects(
    svc.sendPhoneOtp({ phone: '5513999990000', tenantSlug: 't1', storeSlug: 's1', acceptPrivacy: true }, '127.0.0.1'),
    /visitante/,
  );
});

test('ConsumerPortalService.updateMe impede alterar telefone verificado via PATCH genérico', async () => {
  let updated = false;
  const fakeDb = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { id: STORE_DEV_1, phone_verified: true, verified_phone: '5513999990000' },
              error: null,
            }),
          }),
        }),
      }),
      update: () => {
        updated = true;
        throw new Error('must not update verified phone via generic PATCH');
      },
    }),
  };
  const portal = new ConsumerPortalService(
    { getAdminClient: () => fakeDb } as any,
    {} as any,
    {} as any,
    {} as any,
  );
  await assert.rejects(
    portal.updateMe(STORE_DEV_1, { phone: '5513988887777' }),
    /verificação por código via WhatsApp/,
  );
  assert.equal(updated, false);
});

test('Guest claimProof v1 valida HMAC, versão, escopo e expiração', () => {
  const auth = new ConsumerAuthService(
    { getAdminClient: () => ({}) } as any,
    fakeConfig({ SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key-for-hmac' }),
  );
  const proof = auth.issueGuestClaimProof({
    orderId: STORE_OUT,
    publicToken: STORE_DEV_1,
    tenantId: STORE_PROD_1,
    storeId: STORE_PROD_2,
    phone: '(13) 99999-0000',
  });
  const ok = auth.verifyGuestClaimProof(proof, {
    publicToken: STORE_DEV_1,
    tenantId: STORE_PROD_1,
    storeId: STORE_PROD_2,
  });
  assert.deepEqual(ok, { orderId: STORE_OUT, publicToken: STORE_DEV_1, phone: '5513999990000' });
  assert.equal(
    auth.verifyGuestClaimProof(proof, { publicToken: STORE_DEV_1, tenantId: STORE_PROD_1, storeId: STORE_OUT }),
    null,
  );
  assert.equal(
    auth.verifyGuestClaimProof(`${proof}x`, { publicToken: STORE_DEV_1, tenantId: STORE_PROD_1, storeId: STORE_PROD_2 }),
    null,
  );
});

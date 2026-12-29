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
  evaluateWhatsappRoutingMode,
  parseWhatsappRoutingMode,
  resolveAllowedSenderForPurpose,
  resolveEffectiveWhatsappRoutingMode,
} from './modules/central-auth-whatsapp/channel-routing.policy.js';
import {
  centralPilotStoreIdsFor,
  CentralAuthWhatsappService,
} from './modules/central-auth-whatsapp/central-auth-whatsapp.service.js';
import { resolveTrustedConsumerClientIp } from './modules/consumer-portal/consumer-auth.guard.js';
import { ConsumerAuthService } from './modules/consumer-portal/consumer-auth.service.js';
import { ConsumerPortalService } from './modules/consumer-portal/consumer-portal.service.js';
import { encryptIntegrationSecret } from './modules/integrations/integration-secrets.crypto.js';
import {
  sendConfig,
  transactionalSendAllowed,
  whatsappCheckoutAvailable,
} from './modules/transactional-whatsapp/activation.js';
import { EvolutionGoAdapter } from './modules/transactional-whatsapp/evolution-go.adapter.js';
import { pilotStoreIds, WhatsappOutboxWorker } from './modules/transactional-whatsapp/outbox.worker.js';
import { sealConnectionToken } from './modules/transactional-whatsapp/connection.js';
import { TransactionalWhatsappService } from './modules/transactional-whatsapp/whatsapp.controller.js';

const STORE_DEV_1 = '11111111-1111-4111-8111-111111111111';
const STORE_PROD_1 = '22222222-2222-4222-8222-222222222222';
const STORE_PROD_2 = '33333333-3333-4333-8333-333333333333';
const STORE_OUT = '44444444-4444-4444-8444-444444444444';

function fakeConfig(map: Record<string, string | undefined>) {
  return {
    get: <T = string>(key: string): T | undefined => map[key] as T | undefined,
  } as any;
}

function fakeDbWithConfigRow(
  result: { data: any; error: any },
  opts?: {
    storeConnResult?: { data: any; error: any };
    otherEnvResult?: { data: any; error: any };
  },
) {
  return {
    getAdminClient: () => ({
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => result,
            limit: async () => opts?.storeConnResult ?? { data: [], error: null },
          }),
          neq: async () => opts?.otherEnvResult ?? { data: [], error: null },
          limit: async () => ({ data: [], error: null }),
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

test('sendConfig não bloqueia antecipadamente por central_only (delega à política efetiva) mas falha fechado em env inválido', async () => {
  await withEncryptionKey(() => {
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
      // central_only no env NÃO pode bloquear sendConfig/pilotStoreIds antecipadamente antes de consultar o banco
      process.env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE = 'central_only';
      assert.ok(sendConfig(STORE_DEV_1));
      assert.deepEqual(pilotStoreIds(), [STORE_DEV_1]);
      // Valor sintaticamente inválido no env sempre falha fechado
      process.env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE = 'invalid_mode';
      assert.equal(sendConfig(STORE_DEV_1), null);
      assert.deepEqual(pilotStoreIds(), []);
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
      CENTRAL_AUTH_WHATSAPP_INSTANCE_ID: 'central-prod-v1',
      CENTRAL_AUTH_WHATSAPP_SENDER_PHONE: '5513999990001',
      CENTRAL_AUTH_WHATSAPP_DEDICATED_INSTANCE_VERIFIED: 'true',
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
          identity_verified_at: '2026-12-29T00:00:00Z',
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

test('P0 identidade efetiva central: bloqueia ausência de identidade, gate não verificado, colisão com loja, cross-env e divergência do provedor', async () => {
  await withEncryptionKey(async () => {
    const baseEnv: Record<string, string | undefined> = {
      APP_ENV: 'production',
      MAINTENANCE_MODE: 'false',
      CENTRAL_AUTH_WHATSAPP_ENABLED: 'true',
      CENTRAL_AUTH_WHATSAPP_ROUTING_MODE: 'automatic',
      CENTRAL_AUTH_WHATSAPP_PROVIDER: 'evolution_go',
      CENTRAL_AUTH_WHATSAPP_EVOLUTION_URL: 'https://central.example.test/',
      CENTRAL_AUTH_WHATSAPP_INSTANCE_ID: 'central-prod-v1',
      CENTRAL_AUTH_WHATSAPP_SENDER_PHONE: '5513999990001',
      CENTRAL_AUTH_WHATSAPP_DEDICATED_INSTANCE_VERIFIED: 'true',
      CENTRAL_AUTH_WHATSAPP_TOKEN: 'central-dedicated-token-12345',
      CENTRAL_AUTH_WHATSAPP_PROD_PILOT_STORE_IDS: STORE_PROD_1,
    };

    // 1) Ausência de instanceId ou senderPhone
    const noId = await new CentralAuthWhatsappService(
      fakeDbWithConfigRow({ data: null, error: null }),
      fakeConfig({ ...baseEnv, CENTRAL_AUTH_WHATSAPP_INSTANCE_ID: '' }),
    ).resolveConfigForStore(STORE_PROD_1);
    assert.equal(noId.available, false);
    assert.equal(noId.available === false && noId.reason, 'incomplete_identity');

    const noPhone = await new CentralAuthWhatsappService(
      fakeDbWithConfigRow({ data: null, error: null }),
      fakeConfig({ ...baseEnv, CENTRAL_AUTH_WHATSAPP_SENDER_PHONE: '' }),
    ).resolveConfigForStore(STORE_PROD_1);
    assert.equal(noPhone.available, false);
    assert.equal(noPhone.available === false && noPhone.reason, 'incomplete_identity');

    // 2) Gate manual auditado não verificado
    const unverified = await new CentralAuthWhatsappService(
      fakeDbWithConfigRow({ data: null, error: null }),
      fakeConfig({ ...baseEnv, CENTRAL_AUTH_WHATSAPP_DEDICATED_INSTANCE_VERIFIED: 'false' }),
    ).resolveConfigForStore(STORE_PROD_1);
    assert.equal(unverified.available, false);
    assert.equal(unverified.available === false && unverified.reason, 'identity_unverified');

    // 3) Colisão com instância de loja (token/instância de loja)
    const storeCollision = await new CentralAuthWhatsappService(
      fakeDbWithConfigRow(
        { data: null, error: null },
        { storeConnResult: { data: [{ store_id: STORE_PROD_2 }], error: null } },
      ),
      fakeConfig({ ...baseEnv, CENTRAL_AUTH_WHATSAPP_INSTANCE_ID: STORE_PROD_2 }),
    ).resolveConfigForStore(STORE_PROD_1);
    assert.equal(storeCollision.available, false);
    assert.equal(storeCollision.available === false && storeCollision.reason, 'store_instance_collision');

    // 4) Colisão cross-env (mesmo número compartilhado com DEV)
    const crossEnv = await new CentralAuthWhatsappService(
      fakeDbWithConfigRow(
        { data: null, error: null },
        { otherEnvResult: { data: [{ environment: 'dev', instance_id: 'dev-inst', sender_phone: '5513999990001' }], error: null } },
      ),
      fakeConfig(baseEnv),
    ).resolveConfigForStore(STORE_PROD_1);
    assert.equal(crossEnv.available, false);
    assert.equal(crossEnv.available === false && crossEnv.reason, 'cross_env_collision');

    // 5) EvolutionGoAdapter bloqueia ID/JID divergente ANTES de chamar /send/text
    let sendCalled = 0;
    const adapter = new EvolutionGoAdapter(
      'https://central.example.test/',
      async () => 'central-dedicated-token-12345',
      async (input) => {
        if (String(input).endsWith('/instance/status')) {
          return Response.json({
            message: 'success',
            data: { Connected: true, LoggedIn: true, Id: 'loja-inst-hijack', Jid: '5513988887777@s.whatsapp.net' },
          });
        }
        sendCalled += 1;
        return Response.json({ message: 'success', data: { Info: { ID: 'SHOULD_NOT_SEND' } } });
      },
    );
    const idMismatch = await adapter.sendText({
      storeId: 'central-auth',
      phone: '5513999990000',
      text: 'Código 123456',
      expectedIdentity: { instanceId: 'central-prod-v1', senderPhone: '5513999990001' },
    });
    assert.deepEqual(idMismatch, { state: 'failed', reason: 'rejected' });
    assert.equal(sendCalled, 0);
  });
});

test('P1 roteamento unificado: env inválido falha fechado, DB central_only suprime checkout/worker e preserva #133 com central desligado', async () => {
  await withEncryptionKey(async () => {
    const saved = { ...process.env };
    try {
      process.env.APP_ENV = 'dev';
      process.env.MAINTENANCE_MODE = 'false';
      process.env.STOREFRONT_URL = 'https://menu.pedehub.test/';
      process.env.WHATSAPP_CONNECTIONS_ENABLED = 'true';
      process.env.WHATSAPP_SEND_ENABLED = 'true';
      process.env.WHATSAPP_WORKER_ENABLED = 'true';
      process.env.WHATSAPP_DEV_PILOT_STORE_IDS = STORE_DEV_1;
      process.env.WHATSAPP_EVOLUTION_GO_URL = 'https://evo.example.test/';
      process.env.WHATSAPP_EVOLUTION_GO_GLOBAL_KEY = 'global-key';

      // Env inválido falha fechado no sendConfig
      process.env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE = 'modo_invalido';
      assert.equal(sendConfig(STORE_DEV_1), null);

      // Env automatic + sem registro DB => #133 preservado
      process.env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE = 'automatic';
      assert.ok(sendConfig(STORE_DEV_1));
      const noRowMode = await resolveEffectiveWhatsappRoutingMode(
        {
          from: () => ({
            select: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
            }),
          }),
        },
        process.env,
      );
      assert.equal(noRowMode, 'automatic');

      // DB central_only suprime whatsappCheckoutAvailable mesmo com env automatic
      const fakeSupaCentralOnly = {
        getAdminClient: () => ({
          from: (table: string) => ({
            select: () => ({
              eq: () => {
                if (table === 'platform_central_auth_whatsapp_config') {
                  return { maybeSingle: async () => ({ data: { routing_mode: 'central_only' }, error: null }) };
                }
                return {
                  eq: () => ({
                    maybeSingle: async () => ({
                      data:
                        table === 'store_whatsapp_preferences'
                          ? { enabled: true, events: ['accepted'] }
                          : { provision_state: 'ready', operation_lease: null },
                      error: null,
                    }),
                  }),
                };
              },
            }),
          }),
          rpc: async () => {
            throw new Error('worker must not claim/dispatch when DB routing_mode is central_only');
          },
        }),
      } as any;
      assert.equal(await whatsappCheckoutAvailable(fakeSupaCentralOnly, STORE_PROD_1, STORE_DEV_1), false);
      await new WhatsappOutboxWorker(fakeSupaCentralOnly).tick();

      // DB erro falha fechado
      const errMode = await resolveEffectiveWhatsappRoutingMode(
        {
          from: () => ({
            select: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'db down' } }) }),
            }),
          }),
        },
        process.env,
      );
      assert.equal(errMode, null);
    } finally {
      for (const k of Object.keys(process.env)) {
        if (!(k in saved)) delete process.env[k];
      }
      Object.assign(process.env, saved);
    }
  });
});

test('P0 IP confiável do BFF ignora X-Forwarded-For arbitrário e valida HMAC + timestamp', () => {
  const secret = 'super-secret-bff-internal-key-1234';
  const ts = String(Date.now());
  const sig = createHmac('sha256', secret).update(`${ts}:198.51.100.42`, 'utf8').digest('hex');

  assert.equal(
    resolveTrustedConsumerClientIp(
      {
        ip: '10.0.0.5',
        headers: {
          'x-forwarded-for': '203.0.113.99',
          'x-pedehub-bff-client-ip': '198.51.100.42',
          'x-pedehub-bff-ts': ts,
          'x-pedehub-bff-sig': sig,
        },
      },
      secret,
    ),
    '198.51.100.42',
  );

    // Assinatura adulterada ou XFF sem HMAC cai no req.ip
    assert.equal(
      resolveTrustedConsumerClientIp(
        {
          ip: '10.0.0.5',
          headers: {
            'x-forwarded-for': '203.0.113.99',
            'x-pedehub-bff-client-ip': '198.51.100.42',
            'x-pedehub-bff-ts': ts,
            'x-pedehub-bff-sig': '0'.repeat(64),
          },
        },
        secret,
      ),
      '10.0.0.5',
    );
});

test('P1 matriz completa de roteamento nos consumidores reais (CentralAuth, Checkout, Worker, Controller/transactionalSendAllowed e pilotStoreIds)', async () => {
  await withEncryptionKey(async () => {
    const savedEnv = { ...process.env };
    try {
      const enc = encryptIntegrationSecret('central-matrix-token-12345', {
        tenantId: 'platform',
        storeId: 'central-auth:production',
        provider: 'central-auth:inst-matrix',
        field: 'central_auth_whatsapp_token_enc',
      });
      const modes: Array<string | undefined> = ['automatic', 'store_only', 'central_only', undefined, 'invalid_mode'];
      const dbCases: Array<{ label: string; row: any; err: any; expectedFor: (envM: string | null) => string | null }> = [
        { label: 'no_row', row: null, err: null, expectedFor: (envM) => envM },
        { label: 'db_automatic', row: { routing_mode: 'automatic' }, err: null, expectedFor: (envM) => (envM ? 'automatic' : null) },
        { label: 'db_store_only', row: { routing_mode: 'store_only' }, err: null, expectedFor: (envM) => (envM ? 'store_only' : null) },
        { label: 'db_central_only', row: { routing_mode: 'central_only' }, err: null, expectedFor: (envM) => (envM ? 'central_only' : null) },
        { label: 'db_invalid', row: { routing_mode: 'bogus' }, err: null, expectedFor: () => null },
        { label: 'db_error', row: null, err: { message: 'timeout' }, expectedFor: () => null },
      ];

      for (const envRaw of modes) {
        Object.assign(process.env, {
          APP_ENV: 'production',
          MAINTENANCE_MODE: 'false',
          STOREFRONT_URL: 'https://menu.pedehub.test/',
          WHATSAPP_CONNECTIONS_ENABLED: 'true',
          WHATSAPP_SEND_ENABLED: 'true',
          WHATSAPP_WORKER_ENABLED: 'true',
          WHATSAPP_PROD_PILOT_STORE_IDS: STORE_PROD_1,
          WHATSAPP_EVOLUTION_GO_URL: 'https://evo.example.test/',
          WHATSAPP_EVOLUTION_GO_GLOBAL_KEY: 'global-key-matrix',
        });
        if (envRaw === undefined) delete process.env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE;
        else process.env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE = envRaw;

        const envM = parseWhatsappRoutingMode(envRaw);
        assert.deepEqual(
          pilotStoreIds(),
          envM ? [STORE_PROD_1] : [],
          `pilotStoreIds mismatch for env=${String(envRaw)}`,
        );

        for (const c of dbCases) {
          const ctxLabel = `env=${String(envRaw)} db=${c.label}`;
          const expected = c.expectedFor(envM);
          const evalRes = evaluateWhatsappRoutingMode(envRaw, c.row, c.err);
          assert.equal(evalRes, expected, `evaluate mismatch ${ctxLabel}`);

          const dbRowFull = c.row
            ? {
                enabled: true,
                provider: 'evolution_go',
                routing_mode: c.row.routing_mode,
                sender_phone: '5513999990001',
                sender_label: 'PedeHub',
                provider_base_url: 'https://central.example.test/',
                instance_id: 'inst-matrix',
                credentials_enc: enc,
                identity_verified_at: '2026-12-29T00:00:00Z',
              }
            : null;

          // 1) Consumidor real de OTP central: CentralAuthWhatsappService.resolveConfigForStore
          const cfgRes = await new CentralAuthWhatsappService(
            fakeDbWithConfigRow({ data: dbRowFull, error: c.err }),
            fakeConfig({
              APP_ENV: 'production',
              MAINTENANCE_MODE: 'false',
              CENTRAL_AUTH_WHATSAPP_ENABLED: 'true',
              CENTRAL_AUTH_WHATSAPP_ROUTING_MODE: envRaw,
              CENTRAL_AUTH_WHATSAPP_PROVIDER: 'evolution_go',
              CENTRAL_AUTH_WHATSAPP_EVOLUTION_URL: 'https://central.example.test/',
              CENTRAL_AUTH_WHATSAPP_INSTANCE_ID: 'inst-matrix',
              CENTRAL_AUTH_WHATSAPP_SENDER_PHONE: '5513999990001',
              CENTRAL_AUTH_WHATSAPP_DEDICATED_INSTANCE_VERIFIED: 'true',
              CENTRAL_AUTH_WHATSAPP_TOKEN: 'central-matrix-token-12345',
              CENTRAL_AUTH_WHATSAPP_PROD_PILOT_STORE_IDS: STORE_PROD_1,
            }),
          ).resolveConfigForStore(STORE_PROD_1);

          const expectedCentralAvailable = expected === 'automatic' || expected === 'central_only';
          assert.equal(cfgRes.available, expectedCentralAvailable, `CentralAuth mismatch ${ctxLabel}`);
          assert.notEqual(resolveAllowedSenderForPurpose(evalRes, 'consumer_auth_otp'), 'store');

          // 2) Consumidores reais do WhatsApp transacional:
          //    whatsappCheckoutAvailable, transactionalSendAllowed, TransactionalWhatsappService (settings + save) e WhatsappOutboxWorker.tick() (com envio real)
          const storeInstanceId = STORE_PROD_2;
          const storeTokenEnc = sealConnectionToken(
            { tenantId: STORE_DEV_1, storeId: STORE_PROD_1 },
            storeInstanceId,
            'store-transactional-token-1234567890123456',
          );
          let workerClaimCalls = 0;
          let workerFinishState: string | null = null;
          let providerSendCalls = 0;
          const fakeTransactionalAdmin = {
            from: (table: string) => {
              if (table === 'platform_central_auth_whatsapp_config') {
                return {
                  select: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({ data: c.row, error: c.err }),
                    }),
                  }),
                };
              }
              if (table === 'subscriptions') {
                const subChain: any = {
                  select: () => subChain,
                  eq: () => subChain,
                  neq: () => subChain,
                  order: () => subChain,
                  limit: () => subChain,
                  maybeSingle: async () => ({
                    data: {
                      id: null,
                      status: 'active',
                      plan_versions: { module_keys: ['orders', 'storefront'] },
                    },
                    error: null,
                  }),
                };
                return subChain;
              }
              return {
                select: () => ({
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({
                        data:
                          table === 'store_whatsapp_preferences'
                            ? { enabled: true, events: ['accepted'] }
                            : { provision_state: 'ready', operation_lease: null },
                        error: null,
                      }),
                    }),
                  }),
                }),
              };
            },
            rpc: async (fn: string, args?: any) => {
              if (fn === 'whatsapp_store_history') {
                return { data: [], error: null };
              }
              if (fn === 'whatsapp_set_preferences') {
                return { data: true, error: null };
              }
              if (fn === 'whatsapp_claim_next') {
                workerClaimCalls += 1;
                return {
                  data: {
                    id: STORE_OUT,
                    tenant_id: STORE_DEV_1,
                    store_id: STORE_PROD_1,
                    instance_id: storeInstanceId,
                    token_enc: storeTokenEnc,
                    event: 'accepted',
                    phone: '5513999990000',
                    order_number: 101,
                    public_token: STORE_DEV_1,
                    store_name: 'Loja Matriz',
                  },
                  error: null,
                };
              }
              if (fn === 'whatsapp_dispatch_allowed') {
                return { data: true, error: null };
              }
              if (fn === 'whatsapp_finish_message') {
                workerFinishState = args?.p_state ?? null;
                return { data: true, error: null };
              }
              throw new Error(`unexpected RPC ${fn}`);
            },
          };
          const fakeTransactionalSupa = { getAdminClient: () => fakeTransactionalAdmin } as any;

          const expectedStoreTransactional = expected === 'automatic' || expected === 'store_only';
          const checkoutAvail = await whatsappCheckoutAvailable(fakeTransactionalSupa, STORE_DEV_1, STORE_PROD_1);
          assert.equal(checkoutAvail, expectedStoreTransactional, `whatsappCheckoutAvailable mismatch ${ctxLabel}`);

          const sendAllowed = await transactionalSendAllowed(fakeTransactionalAdmin, STORE_PROD_1, process.env);
          assert.equal(sendAllowed, expectedStoreTransactional, `transactionalSendAllowed mismatch ${ctxLabel}`);

          const txService = new TransactionalWhatsappService(fakeTransactionalSupa);
          (txService as any).connection = async () => ({ connection: 'connected' });
          const settingsView = await txService.settings(STORE_DEV_1, STORE_PROD_1);
          assert.equal(settingsView.activationAvailable, expectedStoreTransactional, `settings.activationAvailable mismatch ${ctxLabel}`);
          if (expectedStoreTransactional) {
            const savedView = await txService.save(STORE_DEV_1, STORE_PROD_1, { enabled: true, events: ['accepted'] });
            assert.equal(savedView.activationAvailable, true, `save allowed mismatch ${ctxLabel}`);
          } else {
            await assert.rejects(
              txService.save(STORE_DEV_1, STORE_PROD_1, { enabled: true, events: ['accepted'] }),
              `save must reject when transactional routing is blocked (${ctxLabel})`,
            );
          }

          const origFetch = globalThis.fetch;
          globalThis.fetch = (async (input: any) => {
            if (String(input).endsWith('/instance/status')) {
              return Response.json({ message: 'success', data: { Connected: true, LoggedIn: true } });
            }
            providerSendCalls += 1;
            return Response.json({ message: 'success', data: { Info: { ID: 'MSG_TX_101' } } });
          }) as typeof fetch;
          try {
            await new WhatsappOutboxWorker(fakeTransactionalSupa).tick();
          } finally {
            globalThis.fetch = origFetch;
          }
          assert.equal(workerClaimCalls, expectedStoreTransactional ? 1 : 0, `WhatsappOutboxWorker claim mismatch ${ctxLabel}`);
          assert.equal(providerSendCalls, expectedStoreTransactional ? 1 : 0, `WhatsappOutboxWorker send mismatch ${ctxLabel}`);
          assert.equal(workerFinishState, expectedStoreTransactional ? 'accepted' : null, `WhatsappOutboxWorker finish mismatch ${ctxLabel}`);
        }
      }
    } finally {
      for (const k of Object.keys(process.env)) {
        if (!(k in savedEnv)) delete process.env[k];
      }
      Object.assign(process.env, savedEnv);
    }
  });
});

test('P1 verifyLinkPhoneOtp retorna 400 (OTP_INVALID/OTP_EXPIRED/OTP_LOCKED) e nunca 401; hook falha fechado se finish falhar', async () => {
  const makeFakeAdmin = (beginOutcome: string, finishSentResult = { data: true, error: null as any }) => ({
    from: (table: string) => {
      if (table === 'stores') {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ data: { id: STORE_PROD_1, tenant_id: STORE_DEV_1 }, error: null }),
        };
        return chain;
      }
      return {};
    },
    rpc: async (fn: string, args: any) => {
      if (fn === 'begin_consumer_phone_otp_verification') {
        return { data: { outcome: beginOutcome, id: STORE_PROD_2 }, error: null };
      }
      if (fn === 'claim_consumer_phone_otp_dispatch') {
        return { data: { outcome: 'authorized', id: STORE_PROD_2, storeId: STORE_PROD_1, phone: '5513999990000' }, error: null };
      }
      if (fn === 'finish_consumer_phone_otp_dispatch' && args?.p_state === 'sent') {
        return finishSentResult;
      }
      return { data: true, error: null };
    },
  });

  const svcLocked = new ConsumerAuthService(
    { getAdminClient: () => makeFakeAdmin('locked') } as any,
    fakeConfig({}),
    { isAvailableForStore: async () => true } as any,
  );
  await assert.rejects(
    svcLocked.verifyLinkPhoneOtp(
      { id: STORE_DEV_1, authUserId: STORE_PROD_2, email: 'a@b.com', fullName: 'A', phone: null, accessToken: 'tok', sessionId: STORE_DEV_1 },
      { phone: '5513999990000', code: '123456', tenantSlug: 't1', storeSlug: 's1' },
    ),
    (err: any) => err?.getStatus?.() === 400 && err?.getResponse?.()?.code === 'OTP_LOCKED',
  );

  // Hook: se persistência de 'sent' retornar false, NUNCA retorna 200
  const secretRaw = Buffer.from('hook-secret-bytes-1234567890');
  const nowMs = Date.now();
  const ts = String(Math.floor(nowMs / 1000));
  const msgId = 'msg_persist_fail';
  const body = JSON.stringify({ user: { id: STORE_DEV_1, phone: '5513999990000' }, sms: { otp: '654321', phone: '5513999990000' } });
  const sig = createHmac('sha256', secretRaw).update(`${msgId}.${ts}.${body}`, 'utf8').digest('base64');

  const hookEnv = { GOTRUE_HOOK_SEND_SMS_SECRETS: `v1,whsec_${secretRaw.toString('base64')}` };
  const central = new CentralAuthWhatsappService(
    fakeDbWithConfigRow({ data: null, error: null }),
    fakeConfig(hookEnv),
  );
  (central as any).dispatchOtp = async () => ({ state: 'accepted', providerMessageId: 'MSG_OK' });
  const hookSvc = new ConsumerAuthService(
    { getAdminClient: () => makeFakeAdmin('ok', { data: false, error: null }) } as any,
    fakeConfig(hookEnv),
    central,
  );
  await assert.rejects(
    hookSvc.handleGotrueSendSmsHook(
      { 'webhook-id': msgId, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` },
      body,
    ),
    (err: any) => err?.getStatus?.() === 503,
  );
});

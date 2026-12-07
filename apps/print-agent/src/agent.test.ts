import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { PedeHubPrintAgent } from './agent.js';
import {
  DefaultPrinterTransport,
  parseTcpEndpoint,
  sendTcpEscPos,
  validateSafeTarget,
} from './transports.js';

test('Agente rejeita alvos com caracteres de shell / comando arbitrário', () => {
  assert.throws(() => validateSafeTarget('ELGIN; powershell -c calc'));
  assert.throws(() => validateSafeTarget('PRN1 | whoami'));
  assert.deepEqual(parseTcpEndpoint('192.168.1.50:9100'), { host: '192.168.1.50', port: 9100 });
});

test('Agente entrega ESC/POS via socket TCP local e distingue hardware_confirmed vs device_handoff', async () => {
  const receivedChunks: Buffer[] = [];
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      receivedChunks.push(chunk);
      // Simula resposta bidirecional DLE EOT (0x12 = online, sem erro)
      if (chunk.includes(Buffer.from([0x10, 0x04, 0x01]))) {
        socket.write(Buffer.from([0x12]));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;

  try {
    const payload = Buffer.from('\x1b@TESTE ESC/POS\n\x1dVB\x00', 'ascii');
    const bidi = await sendTcpEscPos(`127.0.0.1:${addr.port}`, payload, true, 3000);
    assert.equal(bidi.deliveryConfirmation, 'hardware_confirmed');
    assert.match(bidi.hardwareStatusNote, /DLE EOT/i);
    assert.match(bidi.hardwareStatusNote, /nao comprova saida mecanica/i);

    const handoff = await sendTcpEscPos(`127.0.0.1:${addr.port}`, payload, false, 3000);
    assert.equal(handoff.deliveryConfirmation, 'device_handoff');
    assert.ok(Buffer.concat(receivedChunks).toString('ascii').includes('TESTE ESC/POS'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Agente executa ciclo completo autenticado, valida SHA-256, usa simulador e reporta falha em impressora offline', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pedehub-agent-test-'));
  try {
    const rawBytes = Buffer.from('\x1b@PEDIDO #50\n\n\x1dVB\x00', 'ascii');
    const validSha = createHash('sha256').update(rawBytes).digest('hex');

    const calls: Array<{ url: string; body: any; auth: string | null }> = [];
    const mockFetch: any = async (url: string, init: any) => {
      const parsedBody = init?.body ? JSON.parse(init.body) : null;
      calls.push({ url, body: parsedBody, auth: init?.headers?.authorization ?? null });

      if (url.endsWith('/api/print-agent/jobs/claim')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                printerId: 'p-1',
                printerName: 'Simulador Cozinha',
                connectionType: 'simulator',
                connectionTarget: 'sim-cozinha',
                supportsBidirectionalAck: false,
                destination: 'kitchen',
                documentType: 'kitchen_ticket',
                paperWidth: '80mm',
                copies: 1,
                isReprint: false,
                reprintSequence: 0,
                attemptCount: 1,
                maxAttempts: 3,
                leaseToken: 'lease-token-ok-123456',
                leaseExpiresAt: '2026-11-22T02:00:00Z',
                escposPayloadBase64: rawBytes.toString('base64'),
                renderedText: 'PEDIDO #50',
                payloadSha256: validSha,
              },
              {
                id: '22222222-2222-4222-8222-222222222222',
                printerId: 'p-2',
                printerName: 'Impressora Corrompida',
                connectionType: 'simulator',
                connectionTarget: 'sim-balcao',
                supportsBidirectionalAck: false,
                destination: 'counter',
                documentType: 'counter_receipt',
                paperWidth: '80mm',
                copies: 1,
                isReprint: false,
                reprintSequence: 0,
                attemptCount: 1,
                maxAttempts: 3,
                leaseToken: 'lease-token-bad-123456',
                leaseExpiresAt: '2026-11-22T02:00:00Z',
                escposPayloadBase64: rawBytes.toString('base64'),
                renderedText: 'PEDIDO #51',
                payloadSha256: '0'.repeat(64), // SHA adulterado deve ser bloqueado
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const agent = new PedeHubPrintAgent(
      {
        apiBaseUrl: 'http://127.0.0.1:3001',
        agentToken: 'phpa_test_agent_secret_1234567890',
        stateDir: tmpDir,
      },
      {
        transport: new DefaultPrinterTransport(tmpDir),
        fetcher: mockFetch,
      },
    );

    const result = await agent.runOnce();
    assert.deepEqual(result, { claimed: 2, completed: 1, failed: 1 });

    const completeCall = calls.find((c) => c.url.endsWith('/11111111-1111-4111-8111-111111111111/complete'));
    assert.equal(completeCall?.auth, 'Bearer phpa_test_agent_secret_1234567890');
    assert.equal(completeCall?.body.deliveryConfirmation, 'device_handoff');

    const failCall = calls.find((c) => c.url.endsWith('/22222222-2222-4222-8222-222222222222/fail'));
    assert.equal(failCall?.body.errorCode, 'PAYLOAD_INTEGRITY_MISMATCH');

    const simFiles = await fs.readdir(path.join(tmpDir, 'simulated-prints'));
    assert.ok(simFiles.some((f) => f.endsWith('.bin')));
    assert.ok(simFiles.some((f) => f.endsWith('.txt')));
    const claimCall = calls.find((c) => c.url.endsWith('/api/print-agent/jobs/claim'));
    assert.equal(claimCall?.body.limit, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Agente atualiza a URL central sem enviar o token ao endpoint de bootstrap', async () => {
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const fetcher: any = async (url: string, init: any) => {
    calls.push({ url, authorization: init?.headers?.authorization ?? null });
    if (url === 'https://bootstrap.pedehub.test/api/print-agent/config') {
      return new Response(JSON.stringify({ apiBaseUrl: 'https://api-new.pedehub.test' }), { status: 200 });
    }
    return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
  };
  const agent = new PedeHubPrintAgent(
    {
      apiBaseUrl: 'https://api-old.pedehub.test',
      bootstrapApiUrl: 'https://bootstrap.pedehub.test',
      agentToken: 'phpa_test_agent_secret_1234567890',
    },
    { fetcher },
  );

  await agent.runOnce();

  assert.equal(calls[0]?.url, 'https://bootstrap.pedehub.test/api/print-agent/config');
  assert.equal(calls[0]?.authorization, null);
  assert.ok(calls.some((call) => call.url === 'https://api-new.pedehub.test/api/print-agent/heartbeat'));
  assert.ok(calls.some((call) => call.url === 'https://api-new.pedehub.test/api/print-agent/jobs/claim'));
  assert.ok(calls.filter((call) => call.url.startsWith('https://api-new.')).every((call) =>
    call.authorization === 'Bearer phpa_test_agent_secret_1234567890',
  ));
});

test('Agente ignora URL central insegura e continua usando a última URL válida', async () => {
  const calls: string[] = [];
  const fetcher: any = async (url: string) => {
    calls.push(url);
    if (url === 'https://bootstrap.pedehub.test/api/print-agent/config') {
      return new Response(JSON.stringify({ apiBaseUrl: 'http://attacker.example' }), { status: 200 });
    }
    return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
  };
  const agent = new PedeHubPrintAgent(
    {
      apiBaseUrl: 'https://api-current.pedehub.test',
      bootstrapApiUrl: 'https://bootstrap.pedehub.test',
      agentToken: 'phpa_test_agent_secret_1234567890',
    },
    { fetcher },
  );

  await agent.runOnce();

  assert.ok(calls.includes('https://api-current.pedehub.test/api/print-agent/heartbeat'));
  assert.ok(calls.includes('https://api-current.pedehub.test/api/print-agent/jobs/claim'));
  assert.ok(calls.every((url) => !url.includes('attacker.example')));
});

test('Dois agentes concorrentes com impressão lenta renovam lease e não duplicam trabalhos', async () => {
  const rawBytes = Buffer.from('\x1b@PEDIDO #88\n\x1dVB\x00', 'ascii');
  const sha = createHash('sha256').update(rawBytes).digest('hex');

  const queue = [
    {
      id: '33333333-3333-4333-8333-333333333331',
      printerId: 'p-1',
      printerName: 'Cozinha',
      connectionType: 'simulator' as const,
      connectionTarget: 'sim-1',
      supportsBidirectionalAck: false,
      destination: 'kitchen',
      documentType: 'kitchen_ticket',
      paperWidth: '80mm',
      copies: 1,
      isReprint: false,
      reprintSequence: 0,
      attemptCount: 1,
      maxAttempts: 3,
      leaseToken: 'lease-job-1',
      leaseExpiresAt: '',
      escposPayloadBase64: rawBytes.toString('base64'),
      renderedText: 'PEDIDO #88-1',
      payloadSha256: sha,
    },
    {
      id: '33333333-3333-4333-8333-333333333332',
      printerId: 'p-1',
      printerName: 'Cozinha',
      connectionType: 'simulator' as const,
      connectionTarget: 'sim-1',
      supportsBidirectionalAck: false,
      destination: 'kitchen',
      documentType: 'kitchen_ticket',
      paperWidth: '80mm',
      copies: 1,
      isReprint: false,
      reprintSequence: 0,
      attemptCount: 1,
      maxAttempts: 3,
      leaseToken: 'lease-job-2',
      leaseExpiresAt: '',
      escposPayloadBase64: rawBytes.toString('base64'),
      renderedText: 'PEDIDO #88-2',
      payloadSha256: sha,
    },
  ];

  const deliveredIds: string[] = [];
  const renewedIds: string[] = [];
  const completedIds: string[] = [];

  const sharedFetcher: any = async (url: string, init: any) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (url.endsWith('/jobs/claim')) {
      assert.equal(body.limit, 1);
      const next = queue.shift();
      return new Response(JSON.stringify({ jobs: next ? [next] : [] }), { status: 200 });
    }
    if (url.endsWith('/renew')) {
      const id = url.split('/').slice(-2, -1)[0]!;
      renewedIds.push(id);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (url.endsWith('/complete')) {
      const id = url.split('/').slice(-2, -1)[0]!;
      completedIds.push(id);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const slowTransport = {
    deliver: async (job: any) => {
      deliveredIds.push(job.id);
      await new Promise((r) => setTimeout(r, 320));
      return { deliveryConfirmation: 'device_handoff' as const, hardwareStatusNote: 'Slow OK' };
    },
  };

  const agentA = new PedeHubPrintAgent(
    { apiBaseUrl: 'http://127.0.0.1:3001', agentToken: 'phpa_agent_a_secret_1234567890', leaseSeconds: 15, leaseRenewalIntervalMs: 120 },
    { transport: slowTransport, fetcher: sharedFetcher },
  );
  const agentB = new PedeHubPrintAgent(
    { apiBaseUrl: 'http://127.0.0.1:3001', agentToken: 'phpa_agent_b_secret_1234567890', leaseSeconds: 15, leaseRenewalIntervalMs: 120 },
    { transport: slowTransport, fetcher: sharedFetcher },
  );

  const [resA, resB] = await Promise.all([agentA.runOnce(), agentB.runOnce()]);
  assert.equal(resA.completed + resB.completed, 2);
  assert.equal(new Set(deliveredIds).size, 2);
  assert.equal(completedIds.length, 2);
  assert.ok(renewedIds.length >= 2);
});

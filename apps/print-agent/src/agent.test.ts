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
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

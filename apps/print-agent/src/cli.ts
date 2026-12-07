import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_TRUSTED_API_ORIGINS, PedeHubPrintAgent } from './agent.js';

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function writePidFile(pidFile: string): Promise<void> {
  await fs.mkdir(path.dirname(pidFile), { recursive: true });
  const tmpFile = `${pidFile}.${process.pid}.tmp`;
  await fs.writeFile(
    tmpFile,
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
    'utf8',
  );
  await fs.rename(tmpFile, pidFile);
}

async function removeFileSafe(filePath: string): Promise<void> {
  try {
    await fs.rm(filePath, { force: true });
  } catch {
    // ignore cleanup error
  }
}

async function main() {
  const apiBaseUrl = (process.env.PRINT_AGENT_API_URL || 'http://localhost:3001').trim();
  const bootstrapApiUrl = (process.env.PRINT_AGENT_BOOTSTRAP_URL || '').trim() || undefined;
  const rawTrusted = (process.env.PRINT_AGENT_TRUSTED_ORIGINS || '').trim();
  const trustedApiOrigins = rawTrusted
    ? rawTrusted.split(',').map((item) => item.trim()).filter(Boolean)
    : [...DEFAULT_TRUSTED_API_ORIGINS];
  const allowLoopbackHttp = process.env.PRINT_AGENT_ALLOW_LOOPBACK_HTTP === 'true';
  const agentToken = (process.env.PRINT_AGENT_TOKEN || '').trim();
  const requestTimeoutMs = Number(process.env.PRINT_AGENT_REQUEST_TIMEOUT_MS || '15000');
  const pollIntervalMs = Number(process.env.PRINT_AGENT_POLL_INTERVAL_MS || '3000');
  const heartbeatIntervalMs = Number(process.env.PRINT_AGENT_HEARTBEAT_INTERVAL_MS || '30000');
  const leaseSeconds = Number(process.env.PRINT_AGENT_LEASE_SECONDS || '60');
  const batchSize = Number(process.env.PRINT_AGENT_BATCH_SIZE || '1');
  const stateDir = (process.env.PRINT_AGENT_STATE_DIR || path.join(os.homedir(), '.pedehub-print-agent')).trim();
  const stopFile = (process.env.PRINT_AGENT_STOP_FILE || path.join(stateDir, 'stop.signal')).trim();
  const pidFile = path.join(stateDir, 'worker.pid');
  const destinationFilter = (process.env.PRINT_AGENT_DESTINATION || '').trim() || undefined;
  const runOnceMode = process.argv.includes('--once');

  const agent = new PedeHubPrintAgent({
    apiBaseUrl,
    bootstrapApiUrl,
    trustedApiOrigins,
    allowLoopbackHttp,
    agentToken,
    requestTimeoutMs: Number.isFinite(requestTimeoutMs) ? requestTimeoutMs : 15000,
    pollIntervalMs: Number.isFinite(pollIntervalMs) ? pollIntervalMs : 3000,
    heartbeatIntervalMs: Number.isFinite(heartbeatIntervalMs) ? heartbeatIntervalMs : 30000,
    leaseSeconds: Number.isFinite(leaseSeconds) ? leaseSeconds : 60,
    batchSize: Number.isFinite(batchSize) ? batchSize : 1,
    stateDir,
    destinationFilter,
  });

  if (runOnceMode) {
    try {
      const res = await agent.runOnce();
      console.log(JSON.stringify({ ok: true, mode: 'once', ...res }));
    } catch (err) {
      console.error('Erro no ciclo único do agente:', err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
    return;
  }

  await writePidFile(pidFile);

  let shuttingDown = false;
  let stopWatcher: ReturnType<typeof setInterval> | null = null;
  const shutdown = async (reason: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (stopWatcher) clearInterval(stopWatcher);
    console.log(`Encerrando agente de impressão PedeHub com segurança (${reason})...`);
    const clean = await agent.stopAndWait(10_000);
    await removeFileSafe(pidFile);
    if (!clean) {
      console.error('Tempo limite de encerramento gracioso excedido; finalizando processo.');
    }
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  stopWatcher = setInterval(() => {
    void exists(stopFile).then((found) => {
      if (found) {
        void shutdown('stop.signal');
      }
    });
  }, 250);

  console.log(`Agente de impressão PedeHub iniciado (estado: ${stateDir})`);
  try {
    await agent.start();
  } finally {
    if (stopWatcher) clearInterval(stopWatcher);
    await removeFileSafe(pidFile);
  }
}

main().catch((err) => {
  console.error('Falha fatal no agente de impressão:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});

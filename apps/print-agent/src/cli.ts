import * as path from 'node:path';
import * as os from 'node:os';
import { PedeHubPrintAgent } from './agent.js';

function main() {
  const apiBaseUrl = (process.env.PRINT_AGENT_API_URL || 'http://localhost:3001').trim();
  const bootstrapApiUrl = (process.env.PRINT_AGENT_BOOTSTRAP_URL || '').trim() || undefined;
  const agentToken = (process.env.PRINT_AGENT_TOKEN || '').trim();
  const pollIntervalMs = Number(process.env.PRINT_AGENT_POLL_INTERVAL_MS || '3000');
  const heartbeatIntervalMs = Number(process.env.PRINT_AGENT_HEARTBEAT_INTERVAL_MS || '30000');
  const leaseSeconds = Number(process.env.PRINT_AGENT_LEASE_SECONDS || '60');
  const batchSize = Number(process.env.PRINT_AGENT_BATCH_SIZE || '1');
  const stateDir = (process.env.PRINT_AGENT_STATE_DIR || path.join(os.homedir(), '.pedehub-print-agent')).trim();
  const destinationFilter = (process.env.PRINT_AGENT_DESTINATION || '').trim() || undefined;
  const runOnceMode = process.argv.includes('--once');

  const agent = new PedeHubPrintAgent({
    apiBaseUrl,
    bootstrapApiUrl,
    agentToken,
    pollIntervalMs: Number.isFinite(pollIntervalMs) ? pollIntervalMs : 3000,
    heartbeatIntervalMs: Number.isFinite(heartbeatIntervalMs) ? heartbeatIntervalMs : 30000,
    leaseSeconds: Number.isFinite(leaseSeconds) ? leaseSeconds : 60,
    batchSize: Number.isFinite(batchSize) ? batchSize : 1,
    stateDir,
    destinationFilter,
  });

  if (runOnceMode) {
    agent
      .runOnce()
      .then((res) => {
        console.log(JSON.stringify({ ok: true, mode: 'once', ...res }));
      })
      .catch((err) => {
        console.error('Erro no ciclo único do agente:', err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      });
    return;
  }

  const shutdown = () => {
    console.log('Encerrando agente de impressão PedeHub com segurança...');
    agent.stop();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`Agente de impressão PedeHub iniciado (estado: ${stateDir})`);
  void agent.start();
}

main();

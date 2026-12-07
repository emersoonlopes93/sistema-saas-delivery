import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DefaultPrinterTransport,
  PrintTransportError,
  type PrinterTransport,
  type TransportJob,
} from './transports.js';

export type ClaimedPrintJob = TransportJob & {
  destination: string;
  documentType: string;
  paperWidth: string;
  copies: number;
  isReprint: boolean;
  reprintSequence: number;
  attemptCount: number;
  maxAttempts: number;
  leaseToken: string;
  leaseExpiresAt: string;
};

export type PrintAgentConfig = {
  apiBaseUrl: string;
  agentToken: string;
  bootstrapApiUrl?: string;
  configRefreshIntervalMs?: number;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  leaseSeconds?: number;
  leaseRenewalIntervalMs?: number;
  batchSize?: number;
  stateDir?: string;
  agentVersion?: string;
  destinationFilter?: string;
};

export type HttpFetcher = typeof fetch;

function validateApiBaseUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('Configuração central não contém uma URL de API válida');
  }

  const url = new URL(value.trim());
  const isLoopbackHttp =
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
  if ((url.protocol !== 'https:' && !isLoopbackHttp) || url.username || url.password || url.search || url.hash) {
    throw new Error('A URL central do agente precisa usar HTTPS e não pode conter credenciais, parâmetros ou fragmentos');
  }

  return url.toString().replace(/\/+$/, '');
}

export class PedeHubPrintAgent {
  private apiBaseUrl: string;
  private readonly bootstrapApiUrl?: string;
  private readonly configRefreshIntervalMs: number;
  private lastConfigRefreshAt = 0;
  private readonly pollIntervalMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly leaseSeconds: number;
  private readonly leaseRenewalIntervalMs: number;
  private readonly batchSize: number;
  private readonly stateDir: string;
  private readonly agentVersion: string;
  private readonly transport: PrinterTransport;
  private readonly fetcher: HttpFetcher;
  private readonly startedAt = Date.now();
  private running = false;
  private consecutiveNetworkFailures = 0;
  private lastHeartbeatAt = 0;

  constructor(
    private readonly config: PrintAgentConfig,
    deps?: { transport?: PrinterTransport; fetcher?: HttpFetcher },
  ) {
    if (!config.apiBaseUrl) throw new Error('PRINT_AGENT_API_URL é obrigatório');
    if (!config.agentToken || !config.agentToken.startsWith('phpa_')) {
      throw new Error('PRINT_AGENT_TOKEN inválido (deve iniciar com phpa_)');
    }

    this.apiBaseUrl = config.apiBaseUrl.replace(/\/+$/, '');
    this.bootstrapApiUrl = config.bootstrapApiUrl?.replace(/\/+$/, '');
    this.configRefreshIntervalMs = Math.max(1000, config.configRefreshIntervalMs ?? 300_000);
    this.pollIntervalMs = Math.max(1000, config.pollIntervalMs ?? 3000);
    this.heartbeatIntervalMs = Math.max(10000, config.heartbeatIntervalMs ?? 30000);
    this.leaseSeconds = Math.min(300, Math.max(15, config.leaseSeconds ?? 60));
    this.leaseRenewalIntervalMs = Math.max(
      100,
      config.leaseRenewalIntervalMs ?? Math.floor((this.leaseSeconds * 1000) / 2),
    );
    // Claim unitario por padrao evita expiracao de lease em lote durante impressoes lentas.
    this.batchSize = Math.min(20, Math.max(1, config.batchSize ?? 1));
    this.stateDir = config.stateDir ?? path.join(os.homedir(), '.pedehub-print-agent');
    this.agentVersion = config.agentVersion ?? '0.1.0';
    this.transport = deps?.transport ?? new DefaultPrinterTransport(this.stateDir);
    this.fetcher = deps?.fetcher ?? fetch;
  }

  private async requestJson<T>(endpoint: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
    const res = await this.fetcher(`${this.apiBaseUrl}${endpoint}`, {
      method,
      headers: {
        authorization: `Bearer ${this.config.agentToken}`,
        'content-type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();
    let parsed: any = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { message: text };
    }

    if (!res.ok) {
      const msg = parsed?.message || `HTTP ${res.status}`;
      const err = new Error(String(msg));
      (err as any).statusCode = res.status;
      throw err;
    }

    return parsed as T;
  }

  private async refreshApiBaseUrl(force = false): Promise<void> {
    if (!this.bootstrapApiUrl) return;

    const now = Date.now();
    if (!force && now - this.lastConfigRefreshAt < this.configRefreshIntervalMs) return;
    this.lastConfigRefreshAt = now;

    try {
      const response = await this.fetcher(`${this.bootstrapApiUrl}/api/print-agent/config`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const remoteConfig = (await response.json()) as { apiBaseUrl?: unknown };
      const nextApiBaseUrl = validateApiBaseUrl(remoteConfig.apiBaseUrl);
      if (nextApiBaseUrl !== this.apiBaseUrl) {
        this.apiBaseUrl = nextApiBaseUrl;
        await this.persistDiagnosticJournal({ event: 'api_base_url_updated' });
        console.log('Configuração central do Print Agent atualizada.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro desconhecido';
      await this.persistDiagnosticJournal({
        event: 'api_config_refresh_failed',
        errorMessage: message.slice(0, 160),
      });
      console.error(`Não foi possível atualizar a configuração central do Print Agent; mantendo a URL atual: ${message}`);
    }
  }

  private async persistDiagnosticJournal(entry: Record<string, unknown>) {
    try {
      await fs.mkdir(this.stateDir, { recursive: true });
      const file = path.join(this.stateDir, 'agent-journal.jsonl');
      await fs.appendFile(
        file,
        JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n',
        'utf8',
      );
    } catch {
      // Falha em log local não deve interromper o spooler
    }
  }

  async sendHeartbeat(force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - this.lastHeartbeatAt < this.heartbeatIntervalMs) {
      return;
    }
    const printersDetected = (await this.transport.detectLocalPrinters?.()) ?? [];
    await this.requestJson('/api/print-agent/heartbeat', 'POST', {
      hostname: os.hostname(),
      platform: process.platform,
      agentVersion: this.agentVersion,
      printersDetected,
      uptimeSeconds: Math.floor((now - this.startedAt) / 1000),
    });
    this.lastHeartbeatAt = now;
  }

  async runOnce(): Promise<{ claimed: number; completed: number; failed: number }> {
    let completed = 0;
    let failed = 0;

    await this.refreshApiBaseUrl();
    await this.sendHeartbeat(false).catch(() => undefined);

    const claimedRes = await this.requestJson<{ jobs?: ClaimedPrintJob[] }>(
      '/api/print-agent/jobs/claim',
      'POST',
      {
        limit: this.batchSize,
        leaseSeconds: this.leaseSeconds,
        destination: this.config.destinationFilter || undefined,
        hostname: os.hostname(),
        platform: process.platform,
        agentVersion: this.agentVersion,
      },
    );

    const jobs = Array.isArray(claimedRes?.jobs) ? claimedRes.jobs : [];
    this.consecutiveNetworkFailures = 0;

    for (const job of jobs) {
      try {
        const bytes = Buffer.from(job.escposPayloadBase64, 'base64');
        const actualHash = createHash('sha256').update(bytes).digest('hex');
        if (actualHash !== job.payloadSha256) {
          throw new PrintTransportError(
            'PAYLOAD_INTEGRITY_MISMATCH',
            'SHA-256 do payload ESC/POS diverge do hash assinado pelo backend',
            false,
          );
        }

        let renewTimer: ReturnType<typeof setInterval> | null = null;
        let delivery;
        try {
          renewTimer = setInterval(() => {
            void this.requestJson(`/api/print-agent/jobs/${job.id}/renew`, 'POST', {
              leaseToken: job.leaseToken,
              leaseSeconds: this.leaseSeconds,
            }).catch(() => undefined);
          }, this.leaseRenewalIntervalMs);
          delivery = await this.transport.deliver(job, bytes);
        } finally {
          if (renewTimer) clearInterval(renewTimer);
        }
        await this.requestJson(`/api/print-agent/jobs/${job.id}/complete`, 'POST', {
          leaseToken: job.leaseToken,
          deliveryConfirmation: delivery.deliveryConfirmation,
          hardwareStatusNote: delivery.hardwareStatusNote,
        });

        completed += 1;
        await this.persistDiagnosticJournal({
          event: 'completed',
          jobId: job.id,
          printerId: job.printerId,
          deliveryConfirmation: delivery.deliveryConfirmation,
        });
      } catch (err) {
        failed += 1;
        const code = err instanceof PrintTransportError ? err.code : 'AGENT_EXECUTION_ERROR';
        const message = err instanceof Error ? err.message : 'Erro desconhecido ao imprimir';
        const retryDelaySeconds = Math.min(300, 15 * Math.max(1, job.attemptCount));

        await this.requestJson(`/api/print-agent/jobs/${job.id}/fail`, 'POST', {
          leaseToken: job.leaseToken,
          errorCode: code.slice(0, 60),
          errorMessage: message.slice(0, 240),
          retryDelaySeconds,
        }).catch(() => undefined);

        await this.persistDiagnosticJournal({
          event: 'failed',
          jobId: job.id,
          printerId: job.printerId,
          errorCode: code,
          errorMessage: message.slice(0, 160),
        });
      }
    }

    return { claimed: jobs.length, completed, failed };
  }

  async start(): Promise<void> {
    this.running = true;
    await this.refreshApiBaseUrl(true);
    await this.sendHeartbeat(true).catch(() => undefined);

    while (this.running) {
      try {
        await this.runOnce();
      } catch (err) {
        this.consecutiveNetworkFailures += 1;
        const msg = err instanceof Error ? err.message : 'Erro de rede';
        await this.persistDiagnosticJournal({
          event: 'poll_error',
          consecutiveFailures: this.consecutiveNetworkFailures,
          errorMessage: msg.slice(0, 160),
        });
      }

      if (!this.running) break;
      const delayMs =
        this.consecutiveNetworkFailures > 0
          ? Math.min(30000, this.pollIntervalMs * Math.pow(2, Math.min(4, this.consecutiveNetworkFailures - 1)))
          : this.pollIntervalMs;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  stop(): void {
    this.running = false;
  }
}

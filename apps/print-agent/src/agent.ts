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

export const DEFAULT_TRUSTED_API_ORIGINS = ['https://api2.kigula.dpdns.org'] as const;

export type AgentOperationalStateCode =
  | 'starting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'invalid_pairing'
  | 'stopping';

export const AGENT_STATUS_LABELS: Record<AgentOperationalStateCode, string> = {
  starting: 'Iniciando',
  connected: 'Conectado',
  reconnecting: 'Reconectando',
  disconnected: 'Sem conexão',
  invalid_pairing: 'Pareamento inválido',
  stopping: 'Encerrando',
};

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
  trustedApiOrigins?: string[];
  allowLoopbackHttp?: boolean;
  configRefreshIntervalMs?: number;
  requestTimeoutMs?: number;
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

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]';
}

export function normalizeTrustedOrigins(origins: readonly string[], allowLoopbackHttp: boolean): Set<string> {
  const result = new Set<string>();
  for (const raw of origins) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let url: URL;
    try {
      url = new URL(raw.trim());
    } catch {
      continue;
    }
    const isLoopback = url.protocol === 'http:' && isLoopbackHostname(url.hostname);
    if ((url.protocol === 'https:' || (allowLoopbackHttp && isLoopback)) && !url.username && !url.password) {
      result.add(url.origin.toLowerCase());
    }
  }
  return result;
}

export function validateApiBaseUrl(
  value: unknown,
  options: { trustedOrigins: Set<string>; allowLoopbackHttp: boolean },
): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('URL da API do Print Agent ausente ou vazia');
  }

  const url = new URL(value.trim());
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('A URL da API do agente não pode conter credenciais, parâmetros ou fragmentos');
  }

  const isLoopback = isLoopbackHostname(url.hostname);
  if (url.protocol === 'http:') {
    if (!options.allowLoopbackHttp || !isLoopback) {
      throw new Error('A URL da API do agente precisa usar HTTPS em ambientes remotos');
    }
    return url.toString().replace(/\/+$/, '');
  }

  if (url.protocol !== 'https:') {
    throw new Error('A URL da API do agente precisa usar HTTPS');
  }

  if (!options.trustedOrigins.has(url.origin.toLowerCase())) {
    throw new Error(`Origem não autorizada pela política de confiança do Print Agent: ${url.origin}`);
  }

  return url.toString().replace(/\/+$/, '');
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
}

export class PedeHubPrintAgent {
  private apiBaseUrl: string;
  private readonly bootstrapApiUrl?: string;
  private readonly trustedOrigins: Set<string>;
  private readonly allowLoopbackHttp: boolean;
  private readonly configRefreshIntervalMs: number;
  private readonly requestTimeoutMs: number;
  private lastConfigRefreshAt = 0;
  private persistedConfigLoaded = false;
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
  private stopRequested = false;
  private consecutiveNetworkFailures = 0;
  private lastHeartbeatAt = 0;
  private lastSuccessAt: number | null = null;
  private tenantName: string | null = null;
  private storeName: string | null = null;
  private agentName: string | null = null;
  private printersDetected: string[] = [];
  private activeCyclePromise: Promise<void> | null = null;
  private sleepResolver: (() => void) | null = null;

  constructor(
    private readonly config: PrintAgentConfig,
    deps?: { transport?: PrinterTransport; fetcher?: HttpFetcher },
  ) {
    if (!config.apiBaseUrl) throw new Error('PRINT_AGENT_API_URL é obrigatório');
    if (!config.agentToken || !config.agentToken.startsWith('phpa_')) {
      throw new Error('PRINT_AGENT_TOKEN inválido (deve iniciar com phpa_)');
    }

    this.allowLoopbackHttp = config.allowLoopbackHttp ?? false;
    this.trustedOrigins = normalizeTrustedOrigins(
      config.trustedApiOrigins ?? DEFAULT_TRUSTED_API_ORIGINS,
      this.allowLoopbackHttp,
    );

    const validationOpts = { trustedOrigins: this.trustedOrigins, allowLoopbackHttp: this.allowLoopbackHttp };
    this.apiBaseUrl = validateApiBaseUrl(config.apiBaseUrl, validationOpts);
    this.bootstrapApiUrl = config.bootstrapApiUrl
      ? validateApiBaseUrl(config.bootstrapApiUrl, validationOpts)
      : undefined;

    this.configRefreshIntervalMs = Math.max(1000, config.configRefreshIntervalMs ?? 300_000);
    this.requestTimeoutMs = Math.max(200, config.requestTimeoutMs ?? 15_000);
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

  getCurrentApiBaseUrl(): string {
    return this.apiBaseUrl;
  }

  private async loadPersistedTrustedApiUrl(): Promise<void> {
    if (this.persistedConfigLoaded) return;
    this.persistedConfigLoaded = true;

    try {
      const file = path.join(this.stateDir, 'trusted-api-config.json');
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as { apiBaseUrl?: unknown };
      const validated = validateApiBaseUrl(parsed?.apiBaseUrl, {
        trustedOrigins: this.trustedOrigins,
        allowLoopbackHttp: this.allowLoopbackHttp,
      });
      this.apiBaseUrl = validated;
    } catch {
      // Sem arquivo prévio ou inválido: mantém apiBaseUrl inicial validada
    }
  }

  private async persistTrustedApiUrl(apiBaseUrl: string): Promise<void> {
    try {
      const file = path.join(this.stateDir, 'trusted-api-config.json');
      await writeJsonAtomic(file, {
        apiBaseUrl,
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // Falha em disco não interrompe o spooler
    }
  }

  private async persistOperationalStatus(stateCode: AgentOperationalStateCode, message: string): Promise<void> {
    try {
      const file = path.join(this.stateDir, 'agent-status.json');
      await writeJsonAtomic(file, {
        stateCode,
        status: AGENT_STATUS_LABELS[stateCode],
        message: message.slice(0, 200),
        updatedAt: new Date().toISOString(),
        apiBaseUrl: this.apiBaseUrl,
        consecutiveFailures: this.consecutiveNetworkFailures,
        lastSuccessAt: this.lastSuccessAt ? new Date(this.lastSuccessAt).toISOString() : null,
        tenantName: this.tenantName,
        storeName: this.storeName,
        agentName: this.agentName,
        printersDetected: this.printersDetected,
      });
    } catch {
      // Falha em disco não interrompe o spooler
    }
  }

  private async requestJson<T>(endpoint: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
    const res = await this.fetcher(`${this.apiBaseUrl}${endpoint}`, {
      method,
      headers: {
        authorization: `Bearer ${this.config.agentToken}`,
        'content-type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
      throw new Error('Redirecionamento HTTP não permitido em requisições autenticadas do Print Agent');
    }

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
        redirect: 'manual',
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
      if ((response.status >= 300 && response.status < 400) || response.type === 'opaqueredirect') {
        throw new Error('Redirecionamento HTTP não permitido no endpoint de bootstrap');
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const remoteConfig = (await response.json()) as { apiBaseUrl?: unknown };
      const nextApiBaseUrl = validateApiBaseUrl(remoteConfig.apiBaseUrl, {
        trustedOrigins: this.trustedOrigins,
        allowLoopbackHttp: this.allowLoopbackHttp,
      });

      const changed = nextApiBaseUrl !== this.apiBaseUrl;
      this.apiBaseUrl = nextApiBaseUrl;
      await this.persistTrustedApiUrl(nextApiBaseUrl);
      if (changed) {
        await this.persistDiagnosticJournal({ event: 'api_base_url_updated', apiBaseUrl: nextApiBaseUrl });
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
      try {
        const stat = await fs.stat(file);
        if (stat.size >= 2 * 1024 * 1024) {
          const prevFile = path.join(this.stateDir, 'agent-journal.prev.jsonl');
          await fs.rename(file, prevFile).catch(() => undefined);
        }
      } catch {
        // arquivo ainda não existe
      }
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
    this.printersDetected = printersDetected;
    const heartbeatRes = await this.requestJson<{
      ok?: boolean;
      tenantName?: string | null;
      storeName?: string | null;
      agentName?: string | null;
    }>('/api/print-agent/heartbeat', 'POST', {
      hostname: os.hostname(),
      platform: process.platform,
      agentVersion: this.agentVersion,
      printersDetected,
      uptimeSeconds: Math.floor((now - this.startedAt) / 1000),
    });
    if (typeof heartbeatRes?.tenantName === 'string' && heartbeatRes.tenantName.trim()) {
      this.tenantName = heartbeatRes.tenantName.trim();
    }
    if (typeof heartbeatRes?.storeName === 'string' && heartbeatRes.storeName.trim()) {
      this.storeName = heartbeatRes.storeName.trim();
    }
    if (typeof heartbeatRes?.agentName === 'string' && heartbeatRes.agentName.trim()) {
      this.agentName = heartbeatRes.agentName.trim();
    }
    this.lastHeartbeatAt = now;
    this.consecutiveNetworkFailures = 0;
    this.lastSuccessAt = now;
    await this.persistOperationalStatus('connected', 'Conectado à API PedeHub');
  }

  async runOnce(): Promise<{ claimed: number; completed: number; failed: number }> {
    let completed = 0;
    let failed = 0;

    await this.loadPersistedTrustedApiUrl();
    if (this.stopRequested) return { claimed: 0, completed: 0, failed: 0 };
    await this.refreshApiBaseUrl();
    if (this.stopRequested) return { claimed: 0, completed: 0, failed: 0 };
    await this.sendHeartbeat(false);
    if (this.stopRequested) return { claimed: 0, completed: 0, failed: 0 };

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
    this.lastSuccessAt = Date.now();
    await this.persistOperationalStatus('connected', 'Conectado à API PedeHub');

    for (const job of jobs) {
      if (this.stopRequested) {
        break;
      }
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
    this.stopRequested = false;
    await this.loadPersistedTrustedApiUrl();
    await this.persistOperationalStatus('starting', 'Iniciando agente de impressão');
    await this.refreshApiBaseUrl(true);

    while (this.running) {
      let invalidPairing = false;
      const cycle = (async () => {
        try {
          await this.runOnce();
        } catch (err) {
          const statusCode = (err as any)?.statusCode;
          const msg = err instanceof Error ? err.message : 'Erro de rede';
          if (statusCode === 401 || statusCode === 403) {
            invalidPairing = true;
            await this.persistOperationalStatus(
              'invalid_pairing',
              'Pareamento inválido ou revogado. Gere um novo token no painel PedeHub.',
            );
            await this.persistDiagnosticJournal({
              event: 'auth_error',
              statusCode,
              errorMessage: msg.slice(0, 160),
            });
          } else {
            this.consecutiveNetworkFailures += 1;
            const nextState: AgentOperationalStateCode =
              this.consecutiveNetworkFailures >= 3 ? 'disconnected' : 'reconnecting';
            await this.persistOperationalStatus(nextState, msg.slice(0, 160));
            await this.persistDiagnosticJournal({
              event: 'poll_error',
              consecutiveFailures: this.consecutiveNetworkFailures,
              errorMessage: msg.slice(0, 160),
            });
          }
        }
      })();

      this.activeCyclePromise = cycle;
      try {
        await cycle;
      } finally {
        this.activeCyclePromise = null;
      }

      if (!this.running) break;
      const delayMs = invalidPairing
        ? 30_000
        : this.consecutiveNetworkFailures > 0
          ? Math.min(30000, this.pollIntervalMs * Math.pow(2, Math.min(4, this.consecutiveNetworkFailures - 1)))
          : this.pollIntervalMs;

      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.sleepResolver = null;
          resolve();
        }, delayMs);
        timer.unref?.();
        this.sleepResolver = () => {
          clearTimeout(timer);
          this.sleepResolver = null;
          resolve();
        };
      });
    }
  }

  stop(): void {
    this.stopRequested = true;
    this.running = false;
    void this.persistOperationalStatus('stopping', 'Encerrando agente de impressão');
    if (this.sleepResolver) {
      this.sleepResolver();
    }
  }

  async stopAndWait(timeoutMs = 10_000): Promise<boolean> {
    this.stopRequested = true;
    this.running = false;
    if (this.sleepResolver) {
      this.sleepResolver();
    }

    let settled = true;
    if (this.activeCyclePromise) {
      settled = false;
      await Promise.race([
        this.activeCyclePromise.finally(() => {
          settled = true;
        }),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    }
    await this.persistOperationalStatus('stopping', 'Encerrando agente de impressão');
    return settled;
  }
}

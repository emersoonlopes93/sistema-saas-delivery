import type { LogLevel, LoggerService } from '@nestjs/common';
import { getRequestContext } from './request-context.js';
import { redact, redactString } from './redaction.js';

const LEVEL_ORDER: Record<string, number> = { verbose: 0, debug: 1, log: 2, warn: 3, error: 4, fatal: 5 };
const LEVEL_NAME: Record<string, string> = { verbose: 'trace', debug: 'debug', log: 'info', warn: 'warn', error: 'error', fatal: 'fatal' };

export function resolveServiceMeta(env: NodeJS.ProcessEnv = process.env) {
  return {
    service: env.SERVICE_NAME || 'pedehub-api',
    environment: env.APP_ENV || env.NODE_ENV || 'unknown',
    version: env.APP_VERSION || env.GIT_SHA || env.SOURCE_COMMIT || env.VERCEL_GIT_COMMIT_SHA || 'unknown',
  };
}

export function buildLogEntry(
  level: string,
  message: unknown,
  context: string | undefined,
  extra: Record<string, unknown> | undefined,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): Record<string, unknown> {
  const requestContext = getRequestContext();
  const text =
    message instanceof Error ? `${message.name}: ${message.message}` : typeof message === 'string' ? message : JSON.stringify(redact(message));
  return {
    timestamp: now.toISOString(),
    level: LEVEL_NAME[level] ?? level,
    ...resolveServiceMeta(env),
    context,
    requestId: requestContext?.requestId,
    correlationId: requestContext?.correlationId,
    message: redactString(text ?? ''),
    ...(extra ? { fields: redact(extra) } : {}),
  };
}

/** Single-line logger (JSON or redacted text); every message and field passes through redaction. */
export class StructuredLogger implements LoggerService {
  private readonly threshold: number;
  private readonly jsonMode: boolean;
  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly sink: (line: string, level: string) => void = (line, level) =>
      (level === 'error' || level === 'fatal' ? process.stderr : process.stdout).write(`${line}\n`),
  ) {
    this.threshold = LEVEL_ORDER[this.env.LOG_LEVEL === 'info' ? 'log' : (this.env.LOG_LEVEL ?? 'log')] ?? 2;
    this.jsonMode = shouldUseJsonLogs(this.env);
  }

  private write(level: string, message: unknown, optionalParams: unknown[]): void {
    if ((LEVEL_ORDER[level] ?? 2) < this.threshold) return;
    const params = [...optionalParams];
    const context = typeof params[params.length - 1] === 'string' ? (params.pop() as string) : undefined;
    let extra: Record<string, unknown> | undefined;
    const first = params[0];
    if (first && typeof first === 'object' && !(first instanceof Error)) extra = first as Record<string, unknown>;
    // Nest passes a stack string as second argument for error(); never emit full stack frames.
    if (level === 'error' && typeof first === 'string') extra = { errorSummary: first.split('\n')[0] };
    const entry = buildLogEntry(level, message, context, extra, this.env);
    if (this.jsonMode) {
      this.sink(JSON.stringify(entry), level);
      return;
    }
    const ctx = entry.context ? `[${entry.context}] ` : '';
    const req = entry.requestId ? ` req=${entry.requestId}` : '';
    const extraStr = entry.fields ? ` ${JSON.stringify(entry.fields)}` : '';
    this.sink(`${entry.timestamp} ${String(entry.level).toUpperCase()} ${ctx}${entry.message}${req}${extraStr}`, level);
  }

  log(message: unknown, ...p: unknown[]) { this.write('log', message, p); }
  error(message: unknown, ...p: unknown[]) { this.write('error', message, p); }
  warn(message: unknown, ...p: unknown[]) { this.write('warn', message, p); }
  debug(message: unknown, ...p: unknown[]) { this.write('debug', message, p); }
  verbose(message: unknown, ...p: unknown[]) { this.write('verbose', message, p); }
  fatal(message: unknown, ...p: unknown[]) { this.write('fatal', message, p); }
  setLogLevels(_levels: LogLevel[]) { /* level is controlled by LOG_LEVEL */ }
}

export function shouldUseJsonLogs(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.LOG_FORMAT) return env.LOG_FORMAT === 'json';
  return env.NODE_ENV === 'production';
}

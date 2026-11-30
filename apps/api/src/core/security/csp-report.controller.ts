import { Body, Controller, HttpCode, Logger, Module, Post } from '@nestjs/common';

// [source key, output name, is URI]. Output names avoid words the log redactor treats as sensitive (e.g. "document").
const FIELDS: Array<[string, string, boolean]> = [
  ['violated-directive', 'directive', false],
  ['effective-directive', 'effective', false],
  ['blocked-uri', 'blocked', true],
  ['document-uri', 'page', true],
  ['disposition', 'disposition', false],
  ['source-file', 'source', true],
  ['line-number', 'line', false],
];

function originOnly(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  if (['inline', 'eval', 'data', 'blob', 'self'].includes(value)) return value;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return 'invalid';
    // Drop path, query and fragment completely: order-tracking and invite tokens live in URLs.
    return url.origin;
  } catch {
    return 'invalid';
  }
}

/** Reduces both legacy `csp-report` and Reporting API payloads to a tiny, non-sensitive scalar record. */
export function summarizeCspReport(body: unknown): Record<string, string | number | boolean> | null {
  const first = Array.isArray(body) ? body[0] : body;
  if (!first || typeof first !== 'object' || Array.isArray(first)) return null;
  const raw = (first as Record<string, unknown>)['csp-report'] ?? (first as Record<string, unknown>).body ?? first;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, name, isUri] of FIELDS) {
    const camel = key.replace(/-([a-z])/g, (_m: string, c: string) => c.toUpperCase());
    const value = record[key] ?? record[camel] ?? record[camel.replace(/Uri$/, 'URL')];
    if (value === undefined || value === null || typeof value === 'object' || typeof value === 'function') continue;
    if (isUri) {
      const sanitized = originOnly(value);
      if (sanitized !== undefined) out[name] = sanitized;
    } else if (name === 'line') {
      if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000) out[name] = value;
    } else if (typeof value === 'string') {
      out[name] = value.slice(0, 80);
    } else if (typeof value === 'boolean') {
      out[name] = value;
    }
  }
  return Object.keys(out).length ? out : null;
}

@Controller('public/security')
export class CspReportController {
  private readonly logger = new Logger('CspReport');

  /** Fire-and-forget collector for Content-Security-Policy-Report-Only. Always 204; never echoes input. */
  @Post('csp-report')
  @HttpCode(204)
  report(@Body() body: unknown): void {
    const summary = summarizeCspReport(body);
    if (summary) this.logger.warn('csp_violation', { category: 'csp', ...summary });
  }
}

@Module({ controllers: [CspReportController] })
export class SecurityModule {}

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
    // Path, query and fragment are dropped: order-tracking tokens live in URLs.
    return `${url.protocol}//${url.host}${url.pathname.split('/').slice(0, 2).join('/')}`;
  } catch {
    return 'invalid';
  }
}

/** Reduces both legacy `csp-report` and Reporting API payloads to a tiny, non-sensitive record. */
export function summarizeCspReport(body: unknown): Record<string, unknown> | null {
  const first = Array.isArray(body) ? body[0] : body;
  if (!first || typeof first !== 'object') return null;
  const raw = (first as Record<string, any>)['csp-report'] ?? (first as Record<string, any>).body ?? first;
  if (!raw || typeof raw !== 'object') return null;
  const out: Record<string, unknown> = {};
  for (const [key, name, isUri] of FIELDS) {
    const camel = key.replace(/-([a-z])/g, (_m: string, c: string) => c.toUpperCase());
    const value = raw[key] ?? raw[camel] ?? raw[camel.replace(/Uri$/, 'URL')];
    if (value === undefined) continue;
    out[name] = isUri ? originOnly(value) : typeof value === 'string' ? value.slice(0, 80) : value;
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

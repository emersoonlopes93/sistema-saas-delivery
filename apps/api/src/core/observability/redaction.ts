/**
 * Central redaction for logs, diagnostics and error reports.
 * Rule: anything that looks like a credential or personal/financial datum is
 * replaced before it can reach a log sink. Keys are matched by name; strings are
 * additionally scrubbed for well-known credential shapes.
 */
export const REDACTED = '[REDACTED]';

const SENSITIVE_KEY =
  /pass(word|wd)?|senha|secret|token|authorization|cookie|api[-_]?key|apikey|private|credential|signature|assinatura|cvv|card|cartao|cartão|pan$|cpf|cnpj|document|rg$|address|endereco|endereço|street|rua|logradouro|bairro|zip|cep|phone|telefone|celular|whatsapp|email|e-mail|birth|nascimento|iban|pix[-_]?key|chave[-_]?pix|bank|conta|agency|agencia|qr[-_]?code|payload|raw[-_]?body|body|didi-header-sign|x-signature|jwt|session|otp|code$/i;

const STRING_PATTERNS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, REDACTED],
  [/\b(?:APP_USR|TEST)-[A-Za-z0-9-]{16,}/g, REDACTED],
  [/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\b(postgres(?:ql)?|mysql|redis|amqp|https?):\/\/[^\s:/@]+:[^\s@]+@/gi, '$1://[REDACTED]@'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED],
  [/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, REDACTED],
  [/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, REDACTED],
  [/(?<![\w-])(?:\d[ -]?){13,19}(?![\w-])/g, REDACTED],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]'],
  [/([?&](?:token|access_token|refresh_token|code|state|key|apikey|api_key|secret|signature|sig)=)[^&\s#]+/gi, `$1${REDACTED}`],
];

export function redactString(value: string): string {
  let out = value;
  for (const [pattern, replacement] of STRING_PATTERNS) out = out.replace(pattern, replacement);
  return out.length > 2000 ? `${out.slice(0, 2000)}…[truncated]` : out;
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

export function redact(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return value;
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (depth >= 6) return '[MaxDepth]';
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message) };
  }
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length}b]`;
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    if (Array.isArray(value)) return value.slice(0, 50).map((item) => redact(item, depth + 1, seen));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSensitiveKey(key) ? REDACTED : redact(item, depth + 1, seen);
    }
    return out;
  }
  return REDACTED;
}

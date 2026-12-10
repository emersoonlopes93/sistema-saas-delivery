/**
 * Pure helpers for the mobile API client: header composition and body encoding.
 * Security-critical headers (authorization, tenant/store context, client id)
 * can never be overridden by callers; only an explicit allow-list of extra
 * headers (idempotency / concurrency) is accepted.
 */
export const ALLOWED_EXTRA_HEADERS = ["idempotency-key", "x-idempotency-key", "if-match"] as const;

const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;

export interface RequestContext {
  tenantId: string;
  storeId: string;
}

export function isFormData(body: unknown): body is FormData {
  return typeof FormData !== "undefined" && body instanceof FormData;
}

export function sanitizeExtraHeaders(extra: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(extra ?? {})) {
    const key = name.toLowerCase();
    if (!(ALLOWED_EXTRA_HEADERS as readonly string[]).includes(key))
      throw new Error(`Cabeçalho não permitido: ${name}`);
    if (typeof value !== "string" || /[\r\n]/.test(value) || value.length > 256)
      throw new Error(`Valor inválido para o cabeçalho ${name}`);
    if (key.endsWith("idempotency-key") && !IDEMPOTENCY_KEY.test(value))
      throw new Error("Idempotency-Key inválida");
    out[name] = value;
  }
  return out;
}

export function buildRequestHeaders(input: {
  token: string;
  body: unknown;
  context?: RequestContext;
  unscoped?: boolean;
  extra?: Record<string, string>;
}): Record<string, string> {
  const headers: Record<string, string> = {
    // Extra headers first so they can never shadow the protected ones below.
    ...sanitizeExtraHeaders(input.extra),
    Authorization: `Bearer ${input.token}`,
    "x-pedehub-client": "merchant-mobile",
  };
  // Multipart: the runtime must generate Content-Type with its boundary.
  if (!isFormData(input.body) && input.body !== undefined)
    headers["Content-Type"] = "application/json";
  if (!input.unscoped && input.context) {
    headers["x-tenant-id"] = input.context.tenantId;
    headers["x-store-id"] = input.context.storeId;
  }
  return headers;
}

export function encodeBody(body: unknown): BodyInit | undefined {
  if (body === undefined) return undefined;
  return isFormData(body) ? body : JSON.stringify(body);
}

import { maskSensitive } from '@saas/contracts';

/**
 * Utilitários de auditoria das configurações (Fase 03C.3).
 *
 * Princípios:
 * - Registrar apenas os campos efetivamente alterados (`changed_fields`).
 * - Minimizar dados pessoais: documentos (CPF/CNPJ) e telefones são mascarados,
 *   mantendo somente os últimos dígitos; para endereço registra-se apenas quais
 *   chaves mudaram, nunca os valores.
 * - O resultado da inserção é sempre verificado; o chamador informa ao cliente
 *   se a auditoria foi efetivamente registrada (`audit.recorded`).
 */

export type AuditFieldKind = 'plain' | 'masked' | 'keys-only';

export interface AuditDiff {
  changedFields: string[];
  oldValues: Record<string, unknown>;
  newValues: Record<string, unknown>;
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

function changedKeys(before: unknown, after: unknown): string[] {
  const a = (before && typeof before === 'object' ? before : {}) as Record<string, unknown>;
  const b = (after && typeof after === 'object' ? after : {}) as Record<string, unknown>;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((key) => stableStringify(a[key]) !== stableStringify(b[key])).sort();
}

export function buildAuditDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: Record<string, AuditFieldKind>
): AuditDiff {
  const diff: AuditDiff = { changedFields: [], oldValues: {}, newValues: {} };
  for (const [field, kind] of Object.entries(fields)) {
    if (stableStringify(before[field]) === stableStringify(after[field])) continue;
    diff.changedFields.push(field);
    if (kind === 'plain') {
      diff.oldValues[field] = before[field] ?? null;
      diff.newValues[field] = after[field] ?? null;
    } else if (kind === 'masked') {
      diff.oldValues[field] = maskSensitive(before[field] as string | null | undefined);
      diff.newValues[field] = maskSensitive(after[field] as string | null | undefined);
    } else {
      diff.newValues[`${field}_changed_keys`] = changedKeys(before[field], after[field]);
    }
  }
  return diff;
}

export interface AuditResult {
  recorded: boolean;
}

/** Converte um timestamp ISO 8601 em microssegundos desde a época (precisão do PostgreSQL). */
export function isoToMicros(value: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(value.trim());
  if (!match) return null;
  let offset = match[3] ?? 'Z';
  if (/^[+-]\d{2}$/.test(offset)) offset = `${offset}:00`;
  const millis = Date.parse(`${match[1]!.replace(' ', 'T')}${offset}`);
  if (Number.isNaN(millis)) return null;
  const fraction = Number((match[2] ?? '').padEnd(6, '0').slice(0, 6));
  return millis * 1000 + fraction;
}

/**
 * Verificação rápida (fast-path) de versão. A garantia autoritativa contra lost
 * updates é o UPDATE condicional `WHERE updated_at = expectedUpdatedAt`.
 */
export function versionMatches(current: string, expected: string): boolean {
  const a = isoToMicros(current);
  const b = isoToMicros(expected);
  return a !== null && b !== null && a === b;
}

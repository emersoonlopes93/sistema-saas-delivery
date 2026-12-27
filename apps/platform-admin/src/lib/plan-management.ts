import type { ModuleKey } from '@saas/contracts';

export const MODULE_GROUPS: { title: string; keys: readonly ModuleKey[] }[] = [
  { title: 'Vendas e canais', keys: ['core_saas', 'catalog', 'orders', 'storefront', 'pos', 'tables'] },
  { title: 'Operação e equipe', keys: ['kds', 'delivery_fleet', 'inventory', 'employees'] },
  { title: 'Gestão e crescimento', keys: ['cash_control', 'finance', 'crm_loyalty', 'integrations', 'ai_agents'] },
];

type VersionIdentity = { version: number; status: string; effective_from: string; effective_until?: string | null };

export function isEffectiveVersion(version: VersionIdentity, now = Date.now()): boolean {
  return version.status === 'active' && Date.parse(version.effective_from) <= now
    && (!version.effective_until || Date.parse(version.effective_until) > now);
}

/** Prefer the latest effective version, never a newer draft over a live plan. */
export function selectPlanReference<T extends VersionIdentity>(versions: readonly T[], now = Date.now()): T | undefined {
  const sorted = [...versions].sort((a, b) => b.version - a.version);
  return sorted.find((version) => isEffectiveVersion(version, now)) ?? sorted[0];
}

export function moduleChanges(before: readonly string[], after: readonly string[]) {
  const previous = new Set(before);
  const next = new Set(after);
  return {
    added: [...next].filter((key) => !previous.has(key)),
    removed: [...previous].filter((key) => !next.has(key)),
  };
}

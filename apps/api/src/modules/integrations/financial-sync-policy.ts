/** Pure planning only. No provider client, credentials, dispatcher or timer. */
export interface FinancialSyncAuthorization {
  enabled?: boolean;
  contractVersion?: string;
  applicationAuthorized?: boolean;
  storeAuthorized?: boolean;
  maxWindowDays?: number;
}
export interface FinancialSyncRequest {
  tenantId: string; storeId: string; connectionId: string;
  trigger: 'manual' | 'order_activity' | 'scheduled';
  nowMs: number; lookbackDays: number; cadenceMs: number;
}
export function planFinancialSync(request: FinancialSyncRequest, authorization: FinancialSyncAuthorization = {}) {
  if (!authorization.enabled) return { status: 'disabled' as const };
  if (!authorization.contractVersion || !authorization.applicationAuthorized || !authorization.storeAuthorized) {
    return { status: 'authorization_required' as const };
  }
  const maxWindowDays = authorization.maxWindowDays;
  if (!request.tenantId || !request.storeId || !request.connectionId ||
    !Number.isSafeInteger(request.nowMs) || !Number.isSafeInteger(request.cadenceMs) || request.cadenceMs < 60_000 ||
    !Number.isSafeInteger(maxWindowDays) || !maxWindowDays || maxWindowDays < 1 ||
    !Number.isSafeInteger(request.lookbackDays) || request.lookbackDays < 1 || request.lookbackDays > maxWindowDays) {
    throw new Error('Invalid financial synchronization plan');
  }
  const end = new Date(request.nowMs);
  if (!Number.isFinite(end.getTime())) throw new Error('Invalid financial synchronization date');
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - request.lookbackDays + 1));
  return {
    status: 'planned' as const, provider: '99food' as const,
    ...request, contractVersion: authorization.contractVersion,
    startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10),
    coalescingKey: JSON.stringify([request.tenantId, request.storeId, request.connectionId, request.trigger, Math.floor(request.nowMs / request.cadenceMs)]),
    requiresDurableLease: true, requiresFencing: true, source: 'official_financial_api' as const,
  };
}

export interface Nine9FoodFinancialRuntimeConfig {
  featureEnabled: boolean;
  autoSyncEnabled: boolean;
  workerEnabled: boolean;
  workerIntervalMs: number;
  maxRunsPerTick: number;
  contractVersion: string;
  httpTimeoutMs: number;
  pageSize: number;
  hotLookbackDays: number;
  hotCadenceMs: number;
  reconLookbackDays: number;
  reconCadenceMs: number;
  leaseSeconds: number;
}

function readBoundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

export function getNine9FoodFinancialRuntimeConfig(): Nine9FoodFinancialRuntimeConfig {
  const featureEnabled = process.env.NINE9FOOD_FINANCIAL_API_ENABLED === 'true';
  return {
    featureEnabled,
    autoSyncEnabled:
      featureEnabled && process.env.NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED === 'true',
    workerEnabled:
      featureEnabled && process.env.NINE9FOOD_FINANCIAL_WORKER_ENABLED === 'true',
    workerIntervalMs: readBoundedInt(
      process.env.NINE9FOOD_FINANCIAL_WORKER_INTERVAL_MS,
      30_000,
      5_000,
      300_000,
    ),
    maxRunsPerTick: readBoundedInt(
      process.env.NINE9FOOD_FINANCIAL_WORKER_MAX_RUNS_PER_TICK,
      1,
      1,
      5,
    ),
    contractVersion: process.env.NINE9FOOD_FINANCIAL_CONTRACT_VERSION?.trim() || 'v3',
    httpTimeoutMs: readBoundedInt(process.env.NINE9FOOD_FINANCIAL_HTTP_TIMEOUT_MS, 15_000, 2_000, 60_000),
    pageSize: readBoundedInt(process.env.NINE9FOOD_FINANCIAL_PAGE_SIZE, 200, 10, 200),
    hotLookbackDays: readBoundedInt(process.env.NINE9FOOD_FINANCIAL_HOT_LOOKBACK_DAYS, 3, 1, 31),
    hotCadenceMs: readBoundedInt(process.env.NINE9FOOD_FINANCIAL_HOT_CADENCE_MS, 900_000, 60_000, 86_400_000),
    reconLookbackDays: readBoundedInt(process.env.NINE9FOOD_FINANCIAL_RECON_LOOKBACK_DAYS, 31, 1, 31),
    reconCadenceMs: readBoundedInt(process.env.NINE9FOOD_FINANCIAL_RECON_CADENCE_MS, 21_600_000, 300_000, 86_400_000),
    leaseSeconds: readBoundedInt(process.env.NINE9FOOD_FINANCIAL_SYNC_LEASE_SECONDS, 120, 30, 600),
  };
}

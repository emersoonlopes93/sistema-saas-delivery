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

import { getRequestContext } from './request-context.js';

export type TimingName = 'guard.auth' | 'guard.tenant' | 'guard.store' | 'guard.permissions' | 'guard.entitlements' | 'auth.get_user' | 'auth.eligibility' | 'supabase.auth' | 'supabase.rest' | 'supabase.storage' | 'supabase.other';

function record(name: TimingName, started: bigint) {
  const context = getRequestContext();
  if (!context) return;
  const timings = context.timings ??= {};
  timings[name] = (timings[name] ?? 0) + Number(process.hrtime.bigint() - started) / 1e6;
}
export async function measure<T>(name: TimingName, operation: () => PromiseLike<T>): Promise<T> {
  const started = process.hrtime.bigint();
  try { return await operation(); }
  finally { record(name, started); }
}
export function measureSync<T>(name: TimingName, operation: () => T): T {
  const started = process.hrtime.bigint();
  try { return operation(); }
  finally { record(name, started); }
}

/** Uses only fixed metric names; never paths, query strings, headers or payloads. */
export const measuredSupabaseFetch: typeof fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const name = url.pathname.startsWith('/auth/') ? 'supabase.auth' : url.pathname.startsWith('/rest/') ? 'supabase.rest' : url.pathname.startsWith('/storage/') ? 'supabase.storage' : 'supabase.other';
  return measure(name, () => fetch(input, init));
};

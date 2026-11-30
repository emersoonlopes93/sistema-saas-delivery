/**
 * Environment segregation guards (local / dev / staging / production; development and test are accepted aliases).
 * Pure functions: they inspect names/shapes only and never print values.
 */
export const KNOWN_APP_ENVS = ['local', 'development', 'dev', 'test', 'staging', 'production'] as const;
export type AppEnv = (typeof KNOWN_APP_ENVS)[number];

/** Supabase Cloud DEV (also serves controlled real operations). Must never back production. */
export const SUPABASE_DEV_PROJECT_REF = 'zuysaglsyixtxszmrlex';

export function supabaseProjectRef(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname;
    const match = host.match(/^([a-z0-9]{20})\.supabase\.(co|in)$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function resolveAppEnv(env: NodeJS.ProcessEnv): AppEnv | null {
  const raw = env.APP_ENV?.trim().toLowerCase();
  return raw && (KNOWN_APP_ENVS as readonly string[]).includes(raw) ? (raw as AppEnv) : null;
}

export interface EnvironmentFinding {
  level: 'error' | 'warn';
  code: string;
  message: string;
}

export function evaluateEnvironmentSafety(env: NodeJS.ProcessEnv): EnvironmentFinding[] {
  const findings: EnvironmentFinding[] = [];
  const appEnv = resolveAppEnv(env);
  const nodeProduction = env.NODE_ENV === 'production';
  const ref = supabaseProjectRef(env.SUPABASE_URL);

  if (env.APP_ENV && !appEnv) {
    findings.push({ level: 'error', code: 'APP_ENV_INVALID', message: `APP_ENV must be one of .` });
  }
  if (nodeProduction && !appEnv) {
    findings.push({ level: 'warn', code: 'APP_ENV_UNSET', message: 'NODE_ENV=production without APP_ENV; set APP_ENV=dev|staging|production explicitly.' });
  }
  if (appEnv === 'production' && ref === SUPABASE_DEV_PROJECT_REF) {
    // Opt-in blocking: the current DEV project still serves controlled real operations, so a hard
    // failure by default could take the live API down on the next rollout.
    findings.push({ level: env.ENV_GUARD_STRICT === 'true' ? 'error' : 'warn', code: 'PRODUCTION_USES_DEV_DATABASE', message: 'APP_ENV=production points to the DEV Supabase project (blocking when ENV_GUARD_STRICT=true).' });
  }
  const expected = env.EXPECTED_SUPABASE_PROJECT_REF?.trim();
  if (expected && ref && expected !== ref) {
    findings.push({ level: 'error', code: 'SUPABASE_PROJECT_MISMATCH', message: 'SUPABASE_URL does not match EXPECTED_SUPABASE_PROJECT_REF.' });
  }
  if (appEnv === 'production' && !expected) {
    findings.push({ level: 'warn', code: 'EXPECTED_PROJECT_REF_UNSET', message: 'Set EXPECTED_SUPABASE_PROJECT_REF in production to pin the database project.' });
  }
  if (appEnv === 'production' && env.ONLINE_PIX_ENVIRONMENT && env.ONLINE_PIX_ENVIRONMENT !== 'production') {
    findings.push({ level: 'warn', code: 'PIX_ENV_NOT_PRODUCTION', message: 'ONLINE_PIX_ENVIRONMENT is not production while APP_ENV=production.' });
  }
  if ((appEnv === 'dev' || appEnv === 'development' || appEnv === 'staging') && env.ONLINE_PIX_ENVIRONMENT === 'production') {
    findings.push({ level: 'error', code: 'NON_PROD_WITH_PROD_PIX', message: 'Non-production environment must not use the production Pix environment.' });
  }
  return findings;
}

/** Throws on blocking findings (wrong-environment protection); returns warnings for logging. */
export function assertEnvironmentSafety(env: NodeJS.ProcessEnv = process.env): EnvironmentFinding[] {
  const findings = evaluateEnvironmentSafety(env);
  const errors = findings.filter((f) => f.level === 'error');
  if (errors.length) throw new Error(`Unsafe environment configuration: ${errors.map((e) => e.code).join(', ')}`);
  return findings;
}

/** Names of required settings that are missing (values are never read out). */
export function missingRequiredConfig(env: NodeJS.ProcessEnv): string[] {
  const missing: string[] = [];
  if (!env.SUPABASE_URL) missing.push('SUPABASE_URL');
  if (!env.SUPABASE_SECRET_KEY && !env.SUPABASE_SERVICE_ROLE_KEY) missing.push('SUPABASE_SECRET_KEY');
  if (!env.SUPABASE_PUBLISHABLE_KEY && !env.SUPABASE_ANON_KEY) missing.push('SUPABASE_PUBLISHABLE_KEY');
  if ((env.NODE_ENV === 'production' || env.APP_ENV === 'production') && !env.CORS_ORIGINS) missing.push('CORS_ORIGINS');
  return missing;
}

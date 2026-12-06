/**
 * Environment segregation guards (local / dev / staging / production; development and test are accepted aliases).
 * Pure functions: they inspect names/shapes only and never print values.
 */
export const KNOWN_APP_ENVS = ['local', 'development', 'dev', 'test', 'staging', 'production'] as const;
export type AppEnv = (typeof KNOWN_APP_ENVS)[number];

/** Supabase Cloud DEV (also serves controlled real homologation). Must never back commercial production. */
export const SUPABASE_DEV_PROJECT_REF = 'zuysaglsyixtxszmrlex';
export const SUPABASE_SELF_HOSTED_DEV_ORIGIN = 'https://supabase-dev.kigula.dpdns.org';

/** An environment pin is an HTTPS origin, never a credential-bearing URL or path. */
function supabaseOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    return url.origin;
  } catch {
    return null;
  }
}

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
  const strict = env.ENV_GUARD_STRICT === 'true';
  const hosting = env.SUPABASE_HOSTING?.trim() || 'cloud';
  const selfHosted = hosting === 'self-hosted';
  const origin = supabaseOrigin(env.SUPABASE_URL);
  const expectedUrl = env.EXPECTED_SUPABASE_URL?.trim();
  const expectedOrigin = supabaseOrigin(expectedUrl);

  if (!['cloud', 'self-hosted'].includes(hosting)) {
    findings.push({ level: 'error', code: 'SUPABASE_HOSTING_INVALID', message: 'SUPABASE_HOSTING must be cloud or self-hosted.' });
  }
  if ((selfHosted || expectedUrl) && (!expectedOrigin || !origin || origin !== expectedOrigin)) {
    findings.push({ level: 'error', code: 'SUPABASE_ORIGIN_MISMATCH', message: 'SUPABASE_URL requires a matching HTTPS origin pin in EXPECTED_SUPABASE_URL.' });
  }
  if (selfHosted && ref) {
    findings.push({ level: 'error', code: 'SUPABASE_HOSTING_MISMATCH', message: 'Self-hosted mode must not point to a Supabase Cloud project.' });
  }
  if (appEnv === 'production' && origin === SUPABASE_SELF_HOSTED_DEV_ORIGIN) {
    findings.push({ level: 'error', code: 'PRODUCTION_USES_DEV_DATABASE', message: 'The self-hosted DEV database cannot back commercial production.' });
  }

  if (env.APP_ENV && !appEnv) {
    findings.push({
      level: 'error',
      code: 'APP_ENV_INVALID',
      message: `APP_ENV must be one of ${KNOWN_APP_ENVS.join(', ')}.`,
    });
  }
  if (nodeProduction && !appEnv) {
    findings.push({
      level: 'warn',
      code: 'APP_ENV_UNSET',
      message: 'NODE_ENV=production without APP_ENV; set APP_ENV=dev|staging|production explicitly.',
    });
  }
  if (appEnv === 'production' && ref === SUPABASE_DEV_PROJECT_REF) {
    // Opt-in blocking: the current DEV project still serves controlled real operations, so a hard
    // failure by default could take the live API down on the next rollout.
    findings.push({
      level: strict ? 'error' : 'warn',
      code: 'PRODUCTION_USES_DEV_DATABASE',
      message: 'APP_ENV=production points to the DEV Supabase project (blocking when ENV_GUARD_STRICT=true).',
    });
  }
  const expected = env.EXPECTED_SUPABASE_PROJECT_REF?.trim();
  if (expected && ref !== expected) {
    findings.push({
      level: 'error',
      code: 'SUPABASE_PROJECT_MISMATCH',
      message: ref
        ? 'SUPABASE_URL does not match EXPECTED_SUPABASE_PROJECT_REF.'
        : 'SUPABASE_URL could not be verified against EXPECTED_SUPABASE_PROJECT_REF.',
    });
  }
  if (appEnv === 'production' && !ref && strict && !(selfHosted && expectedOrigin && origin === expectedOrigin)) {
    findings.push({
      level: 'error',
      code: 'SUPABASE_PROJECT_UNVERIFIABLE',
      message: 'ENV_GUARD_STRICT=true requires a verifiable Supabase Cloud project ref in APP_ENV=production.',
    });
  }
  if (appEnv === 'production' && !expected && !(selfHosted && expectedOrigin)) {
    findings.push({
      level: 'warn',
      code: 'EXPECTED_PROJECT_REF_UNSET',
      message: 'Set EXPECTED_SUPABASE_PROJECT_REF in production to pin the database project.',
    });
  }
  if (appEnv === 'production' && env.ONLINE_PIX_ENVIRONMENT && env.ONLINE_PIX_ENVIRONMENT !== 'production') {
    findings.push({
      level: 'warn',
      code: 'PIX_ENV_NOT_PRODUCTION',
      message: 'ONLINE_PIX_ENVIRONMENT is not production while APP_ENV=production.',
    });
  }

  // Staging, local and test must NEVER point to the production Pix environment.
  // Explicit restricted exception: Cloud DEV (zuysaglsyixtxszmrlex) intentionally runs controlled
  // real homologation (Kigula Delivery / Xeque Mate) with ONLINE_PIX_ENVIRONMENT=production.
  const isAuthorizedDevHomologation =
    (appEnv === 'dev' || appEnv === 'development') && ref === SUPABASE_DEV_PROJECT_REF;
  const isNonProdEnv =
    appEnv === 'local' || appEnv === 'test' || appEnv === 'staging' || appEnv === 'dev' || appEnv === 'development';
  if (isNonProdEnv && env.ONLINE_PIX_ENVIRONMENT === 'production' && !isAuthorizedDevHomologation) {
    findings.push({
      level: 'error',
      code: 'NON_PROD_WITH_PROD_PIX',
      message: 'Non-production environment must not use the production Pix environment outside authorized Cloud DEV.',
    });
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

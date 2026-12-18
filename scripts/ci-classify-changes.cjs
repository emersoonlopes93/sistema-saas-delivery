#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

const DOCS_EXACT_ALLOWLIST = new Set([
  'AGENTS.md',
  'README.md',
  'STATUS_DO_PROJETO.md',
  'docs/ROADMAP.md',
  'docs/MATRIZ_FUNCIONALIDADES.md',
  'docs/MATRIZ_PARIDADE_WEB_MOBILE.md',
  'docs/ARQUITETURA_MOBILE_PWA.md',
  'docs/OPERATIONAL_MIGRATIONS_GATE.md',
  'docs/AMBIENTE_E_VARIAVEIS.md',
  'docs/CI_AND_ENGINEERING_FLOW.md',
]);

const DOCS_REGEX_ALLOWLIST = [
  /^docs\/[A-Za-z0-9_.-]+\.md$/,
  /^docs\/evidence\/.*\.(md|png|jpg|jpeg|webp)$/i,
];

const GLOBAL_FULL_CI_EXACT = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'turbo.json',
  'tsconfig.json',
  'tsconfig.base.json',
]);

function normalizePath(p) {
  return String(p || '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.\//, '');
}

function isAllowedDocFile(filePath) {
  const f = normalizePath(filePath);
  if (!f) return false;
  if (DOCS_EXACT_ALLOWLIST.has(f)) return true;
  return DOCS_REGEX_ALLOWLIST.some((rx) => rx.test(f));
}

function isFullCiTrigger(filePath) {
  const f = normalizePath(filePath);
  if (!f) return true;
  if (GLOBAL_FULL_CI_EXACT.has(f)) return true;
  if (f.startsWith('.github/workflows/')) return true;
  if (f.startsWith('scripts/ci-classify-changes')) return true;
  if (/^playwright\.[^/]+\.c?js$/.test(f)) return true;
  return false;
}

function classifyChangedFiles(rawFiles, options = {}) {
  const forceFull = Boolean(options.forceFull);
  const files = Array.from(
    new Set(
      (Array.isArray(rawFiles) ? rawFiles : [])
        .map(normalizePath)
        .filter(Boolean),
    ),
  );

  // Conservative fallback: empty or forced full diff never skips checks.
  if (forceFull || files.length === 0) {
    return {
      files,
      docs_only: false,
      full_ci: true,
      run_contracts: true,
      run_db_migrations: true,
      run_api: true,
      run_merchant_web: true,
      run_merchant_mobile: true,
      run_driver_mobile: true,
      run_storefront: true,
      run_platform_admin: true,
      run_print_agent: true,
      run_infra_scripts: true,
      run_pg: true,
      run_playwright: true,
      run_monorepo_build: true,
      reason: forceFull ? 'forced_full_ci' : 'empty_or_unknown_diff',
    };
  }

  const allDocs = files.every(isAllowedDocFile);
  if (allDocs) {
    return {
      files,
      docs_only: true,
      full_ci: false,
      run_contracts: false,
      run_db_migrations: false,
      run_api: false,
      run_merchant_web: false,
      run_merchant_mobile: false,
      run_driver_mobile: false,
      run_storefront: false,
      run_platform_admin: false,
      run_print_agent: false,
      run_infra_scripts: false,
      run_pg: false,
      run_playwright: false,
      run_monorepo_build: false,
      reason: 'docs_only_allowlist',
    };
  }

  let fullCi = false;
  let runContracts = false;
  let runDbMigrations = false;
  let runApi = false;
  let runMerchantWeb = false;
  let runMerchantMobile = false;
  let runDriverMobile = false;
  let runStorefront = false;
  let runPlatformAdmin = false;
  let runPrintAgent = false;
  let runInfraScripts = false;
  let unknownFiles = [];

  for (const f of files) {
    if (isAllowedDocFile(f)) continue;
    if (isFullCiTrigger(f)) {
      fullCi = true;
      continue;
    }
    if (
      f.startsWith('packages/contracts/') ||
      f.startsWith('packages/permissions/') ||
      f.startsWith('packages/utils/')
    ) {
      runContracts = true;
      continue;
    }
    if (f.startsWith('packages/ui/')) {
      runMerchantWeb = true;
      runStorefront = true;
      runPlatformAdmin = true;
      continue;
    }
    if (f.startsWith('packages/')) {
      fullCi = true;
      continue;
    }
    if (
      f.startsWith('supabase/') ||
      /^scripts\/migration-gate/.test(f) ||
      /^scripts\/.*pg-test/.test(f) ||
      /^scripts\/.*db-/.test(f) ||
      /^scripts\/h6-db/.test(f)
    ) {
      runDbMigrations = true;
      continue;
    }
    if (f.startsWith('apps/api/')) {
      runApi = true;
      continue;
    }
    if (f.startsWith('apps/merchant-web/')) {
      runMerchantWeb = true;
      continue;
    }
    if (f.startsWith('apps/merchant-mobile/')) {
      runMerchantMobile = true;
      continue;
    }
    if (f.startsWith('apps/driver-mobile/')) {
      runDriverMobile = true;
      continue;
    }
    if (f.startsWith('apps/storefront/')) {
      runStorefront = true;
      continue;
    }
    if (f.startsWith('apps/platform-admin/')) {
      runPlatformAdmin = true;
      continue;
    }
    if (f.startsWith('apps/print-agent/')) {
      runPrintAgent = true;
      continue;
    }
    if (
      f.startsWith('scripts/infra-') ||
      f.startsWith('scripts/backup-') ||
      f.startsWith('scripts/restore-') ||
      f.startsWith('scripts/security-headers-') ||
      f.startsWith('scripts/check-env-docs') ||
      f.startsWith('scripts/run-offline-tests')
    ) {
      runInfraScripts = true;
      continue;
    }
    if (f.startsWith('scripts/')) {
      // Other scripts may be E2E or audit scripts; run full CI conservatively.
      fullCi = true;
      continue;
    }
    unknownFiles.push(f);
  }

  // Any unclassified file triggers conservative full CI.
  if (unknownFiles.length > 0) {
    fullCi = true;
  }

  // Shared contracts/permissions/utils or DB migrations fan out to affected consumers.
  if (runContracts) {
    runApi = true;
    runMerchantWeb = true;
    runMerchantMobile = true;
    runDriverMobile = true;
    runStorefront = true;
    runPlatformAdmin = true;
    runPrintAgent = true;
  }
  if (runDbMigrations) {
    runApi = true;
  }

  if (fullCi) {
    return {
      files,
      docs_only: false,
      full_ci: true,
      run_contracts: true,
      run_db_migrations: true,
      run_api: true,
      run_merchant_web: true,
      run_merchant_mobile: true,
      run_driver_mobile: true,
      run_storefront: true,
      run_platform_admin: true,
      run_print_agent: true,
      run_infra_scripts: true,
      run_pg: true,
      run_playwright: true,
      run_monorepo_build: true,
      reason: unknownFiles.length > 0 ? 'unknown_files_fallback' : 'high_impact_or_workflow',
    };
  }

  const runPg = runDbMigrations || runApi;
  const runPlaywright = runMerchantWeb || runMerchantMobile || runStorefront;

  return {
    files,
    docs_only: false,
    full_ci: false,
    run_contracts: runContracts,
    run_db_migrations: runDbMigrations,
    run_api: runApi,
    run_merchant_web: runMerchantWeb,
    run_merchant_mobile: runMerchantMobile,
    run_driver_mobile: runDriverMobile,
    run_storefront: runStorefront,
    run_platform_admin: runPlatformAdmin,
    run_print_agent: runPrintAgent,
    run_infra_scripts: runInfraScripts,
    run_pg: runPg,
    run_playwright: runPlaywright,
    run_monorepo_build: true,
    reason: 'targeted_classification',
  };
}

function getChangedFilesFromGit(base, head) {
  if (!base || /^0+$/.test(base)) {
    return { ok: false, files: [], error: 'missing_or_zero_base_sha' };
  }
  try {
    // --no-renames lists both deleted old path and added new path so renames cannot hide code changes.
    const out = execFileSync(
      'git',
      ['diff', '--name-only', '--no-renames', base, head || 'HEAD'],
      { encoding: 'utf8' },
    );
    const files = out
      .split(/\r?\n/)
      .map(normalizePath)
      .filter(Boolean);
    return { ok: true, files };
  } catch (err) {
    return { ok: false, files: [], error: err instanceof Error ? err.message : String(err) };
  }
}

function writeGithubOutputs(result, outputPath) {
  const keys = [
    'docs_only',
    'full_ci',
    'run_contracts',
    'run_db_migrations',
    'run_api',
    'run_merchant_web',
    'run_merchant_mobile',
    'run_storefront',
    'run_platform_admin',
    'run_print_agent',
    'run_infra_scripts',
    'run_pg',
    'run_playwright',
    'run_monorepo_build',
  ];
  const lines = keys.map((k) => `${k}=${String(Boolean(result[k]))}`);
  lines.push(`reason=${result.reason}`);
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
}

function parseArgs(argv) {
  const args = { base: '', head: 'HEAD', forceFull: false, files: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') args.base = argv[++i] || '';
    else if (a === '--head') args.head = argv[++i] || 'HEAD';
    else if (a === '--force-full') args.forceFull = true;
    else if (a === '--files') {
      const raw = argv[++i] || '';
      args.files = raw.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  return args;
}

if (require.main === module) {
  const args = parseArgs(process.argv);
  let result;
  if (args.forceFull) {
    result = classifyChangedFiles([], { forceFull: true });
  } else if (args.files !== null) {
    result = classifyChangedFiles(args.files);
  } else {
    const gitRes = getChangedFilesFromGit(args.base, args.head);
    result = gitRes.ok
      ? classifyChangedFiles(gitRes.files)
      : classifyChangedFiles([], { forceFull: true });
  }
  if (process.env.GITHUB_OUTPUT) {
    writeGithubOutputs(result, process.env.GITHUB_OUTPUT);
  }
  console.log(JSON.stringify(result, null, 2));
}

module.exports = {
  DOCS_EXACT_ALLOWLIST,
  isAllowedDocFile,
  isFullCiTrigger,
  classifyChangedFiles,
  getChangedFilesFromGit,
};

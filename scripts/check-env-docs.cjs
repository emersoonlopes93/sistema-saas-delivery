#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FORBIDDEN_PUBLIC_PATTERNS = [
  /SECRET/i,
  /PASSWORD/i,
  /PASS$/i,
  /ENCRYPTION_KEY/i,
  /SERVICE_ROLE/i,
];

const TEST_ONLY_INTERNAL_VARS = new Set([
  'NODE_ENV',
  'GEO_HARNESS_DETERMINISTIC_GEOCODER',
  'GEO_HARNESS_GEOCODER_OFFLINE',
  'MVP13B_TEST_HOOKS',
  'MVP13B_TEST_HOOK_DIR',
  'MVP13B_TEST_HOOK_NONCE',
  'MVP13B_TEST_HOOK_POINT',
]);

function walkSourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === 'dist' ||
      entry.name === '.next' ||
      entry.name === 'e2e' ||
      entry.name === 'scripts'
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (
      /\.(ts|tsx|js|cjs|mjs)$/.test(entry.name) &&
      !/\.(test|spec|connected)\.(ts|tsx|js|cjs|mjs)$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

function parseEnvExampleKeys(filePath) {
  const keys = new Set();
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(?:#\s*)?([A-Z][A-Z0-9_]+)=/);
    if (match) keys.add(match[1]);
  }
  return keys;
}

function extractUsedEnvVars(files) {
  const staticVars = new Set();
  const dynamicAccesses = [];

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    let m;

    const dotRe = /\bprocess\.env\.([A-Z][A-Z0-9_]*)\b/g;
    while ((m = dotRe.exec(content)) !== null) {
      staticVars.add(m[1]);
    }
    const viteRe = /\bimport\.meta\.env\.([A-Z][A-Z0-9_]*)\b/g;
    while ((m = viteRe.exec(content)) !== null) staticVars.add(m[1]);

    const bracketRe = /\bprocess\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]/g;
    while ((m = bracketRe.exec(content)) !== null) {
      staticVars.add(m[1]);
    }

    const configRe = /\bconfig(?:Service)?\.get(?:<[^>]+>)?\(\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\)/g;
    while ((m = configRe.exec(content)) !== null) {
      staticVars.add(m[1]);
    }

    const dynBracketRe = /\bprocess\.env\[([^'"\]]+)\]/g;
    while ((m = dynBracketRe.exec(content)) !== null) {
      dynamicAccesses.push(`${file}: process.env[${m[1].trim()}]`);
    }

    const dynConfigRe = /\bconfig(?:Service)?\.get(?:<[^>]+>)?\(\s*([^'"\s)][^)]*)\)/g;
    while ((m = dynConfigRe.exec(content)) !== null) {
      dynamicAccesses.push(`${file}: config.get(${m[1].trim()})`);
    }
  }

  return { staticVars, dynamicAccesses };
}

function runEnvDocsCheck(rootDir) {
  const docsPath = path.join(rootDir, 'docs', 'AMBIENTE_E_VARIAVEIS.md');
  if (!fs.existsSync(docsPath)) {
    throw new Error('docs/AMBIENTE_E_VARIAVEIS.md ausente');
  }
  const docsContent = fs.readFileSync(docsPath, 'utf8');

  const envExampleFiles = [
    '.env.example',
    'apps/api/.env.example',
    'apps/merchant-web/.env.example',
    'apps/storefront/.env.example',
  ];
  if (fs.existsSync(path.join(rootDir, 'apps', 'platform-admin'))) {
    envExampleFiles.push('apps/platform-admin/.env.example');
  }
  if (fs.existsSync(path.join(rootDir, 'apps', 'merchant-mobile'))) {
    envExampleFiles.push('apps/merchant-mobile/.env.example');
  }

  const envKeysByFile = new Map();
  const missingInDocs = [];
  const secretPublicLeaks = [];

  for (const rel of envExampleFiles) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) {
      throw new Error(`Arquivo esperado ausente: ${rel}`);
    }
    const keys = parseEnvExampleKeys(full);
    envKeysByFile.set(rel, keys);

    for (const varName of keys) {
      if (!docsContent.includes(`\`${varName}\``)) {
        missingInDocs.push(`${rel}: ${varName}`);
      }
      if (/^(NEXT_PUBLIC_|VITE_)/.test(varName) && FORBIDDEN_PUBLIC_PATTERNS.some((re) => re.test(varName))) {
        secretPublicLeaks.push(`${rel}: ${varName}`);
      }
    }
  }

  const appChecks = [
    { appDir: path.join(rootDir, 'apps', 'api', 'src'), template: 'apps/api/.env.example' },
    { appDir: path.join(rootDir, 'apps', 'merchant-web', 'src'), template: 'apps/merchant-web/.env.example' },
    { appDir: path.join(rootDir, 'apps', 'storefront', 'src'), template: 'apps/storefront/.env.example' },
  ];
  if (fs.existsSync(path.join(rootDir, 'apps', 'platform-admin'))) {
    appChecks.push({
      appDir: path.join(rootDir, 'apps', 'platform-admin', 'src'),
      template: 'apps/platform-admin/.env.example',
    });
  }
  if (fs.existsSync(path.join(rootDir, 'apps', 'merchant-mobile'))) {
    appChecks.push({ appDir: path.join(rootDir, 'apps', 'merchant-mobile', 'src'), template: 'apps/merchant-mobile/.env.example' });
  }

  const missingInTemplates = [];
  const dynamicAccesses = [];

  for (const { appDir, template } of appChecks) {
    const files = walkSourceFiles(appDir);
    const { staticVars, dynamicAccesses: dyn } = extractUsedEnvVars(files);
    dynamicAccesses.push(...dyn);
    const templateKeys = envKeysByFile.get(template);

    for (const varName of staticVars) {
      if (varName.startsWith('NEXT_PUBLIC_') && FORBIDDEN_PUBLIC_PATTERNS.some((re) => re.test(varName))) {
        secretPublicLeaks.push(`${template} (código): ${varName}`);
      }
      if (!docsContent.includes(`\`${varName}\``)) {
        missingInDocs.push(`${template} (código): ${varName}`);
      }
      if (TEST_ONLY_INTERNAL_VARS.has(varName)) {
        continue;
      }
      if (!templateKeys.has(varName)) {
        missingInTemplates.push(`${template}: ${varName}`);
      }
    }
  }

  const errors = [];
  if (secretPublicLeaks.length > 0) {
    errors.push(`Segredo potencial em NEXT_PUBLIC_*: ${secretPublicLeaks.join(', ')}`);
  }
  if (missingInTemplates.length > 0) {
    errors.push(`Variáveis usadas no código e ausentes em .env.example: ${missingInTemplates.join(', ')}`);
  }
  if (missingInDocs.length > 0) {
    errors.push(`Variáveis ausentes em docs/AMBIENTE_E_VARIAVEIS.md: ${missingInDocs.join(', ')}`);
  }

  if (errors.length > 0) {
    throw new Error(errors.join(' | '));
  }

  return {
    filesChecked: envExampleFiles.length,
    dynamicAccesses,
  };
}

if (require.main === module) {
  try {
    const res = runEnvDocsCheck(path.resolve(__dirname, '..'));
    console.log(
      `ENV_DOCS_CHECK_PASS files=${res.filesChecked} dynamic_accesses=${res.dynamicAccesses.length}`,
    );
  } catch (err) {
    console.error('ENV_DOCS_CHECK_FAIL:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

module.exports = { runEnvDocsCheck };

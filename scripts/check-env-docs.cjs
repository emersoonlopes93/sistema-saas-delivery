#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');
const docsPath = path.join(rootDir, 'docs', 'AMBIENTE_E_VARIAVEIS.md');
const docsContent = fs.readFileSync(docsPath, 'utf8');

const envExampleFiles = [
  '.env.example',
  'apps/api/.env.example',
  'apps/merchant-web/.env.example',
  'apps/storefront/.env.example',
];

const forbiddenPublicPatterns = [/SECRET/i, /PASSWORD/i, /PASS$/i, /ENCRYPTION_KEY/i, /SERVICE_ROLE/i];
const missingInDocs = [];
const secretPublicLeaks = [];

for (const rel of envExampleFiles) {
  const full = path.join(rootDir, rel);
  if (!fs.existsSync(full)) {
    throw new Error(`Arquivo esperado ausente: ${rel}`);
  }
  const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(?:#\s*)?([A-Z][A-Z0-9_]+)=/);
    if (!match) continue;
    const varName = match[1];
    if (!docsContent.includes(`\`${varName}\``)) {
      missingInDocs.push(`${rel}: ${varName}`);
    }
    if (varName.startsWith('NEXT_PUBLIC_') && forbiddenPublicPatterns.some((re) => re.test(varName))) {
      secretPublicLeaks.push(`${rel}: ${varName}`);
    }
  }
}

if (secretPublicLeaks.length > 0) {
  console.error('Possível segredo em variável NEXT_PUBLIC_*:', secretPublicLeaks.join(', '));
  process.exit(1);
}

if (missingInDocs.length > 0) {
  console.error('Variáveis presentes em .env.example e ausentes em docs/AMBIENTE_E_VARIAVEIS.md:');
  for (const item of missingInDocs) console.error(' -', item);
  process.exit(1);
}

console.log('ENV_DOCS_CHECK_PASS files=' + envExampleFiles.length);

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  classifyChangedFiles,
  getChangedFilesFromGit,
  isAllowedDocFile,
} = require('./ci-classify-changes.cjs');

test('docs-only allowlist enables lightweight validation only', () => {
  const res = classifyChangedFiles([
    'STATUS_DO_PROJETO.md',
    'docs/ROADMAP.md',
    'docs/MATRIZ_FUNCIONALIDADES.md',
    'docs/MVP14B_ANDROID_BLUETOOTH_PRINTING.md',
    'AGENTS.md',
  ]);
  assert.equal(res.docs_only, true);
  assert.equal(res.full_ci, false);
  assert.equal(res.run_monorepo_build, false);
  assert.equal(res.run_pg, false);
  assert.equal(res.run_playwright, false);
  assert.equal(res.run_print_agent, false);
});

test('non-doc files inside docs/ or markdown inside apps/ are never treated as docs-only', () => {
  assert.equal(isAllowedDocFile('docs/schema.sql'), false);
  assert.equal(isAllowedDocFile('docs/config.json'), false);
  assert.equal(isAllowedDocFile('apps/api/README.md'), false);
  assert.equal(isAllowedDocFile('.github/PULL_REQUEST_TEMPLATE.md'), false);

  const res = classifyChangedFiles(['apps/api/README.md']);
  assert.equal(res.docs_only, false);
  assert.equal(res.run_api, true);
});

test('frontend mobile only runs mobile and playwright, skips PG and windows print-agent', () => {
  const res = classifyChangedFiles(['apps/merchant-mobile/src/shell-screens.tsx']);
  assert.equal(res.docs_only, false);
  assert.equal(res.full_ci, false);
  assert.equal(res.run_merchant_mobile, true);
  assert.equal(res.run_playwright, true);
  assert.equal(res.run_pg, false);
  assert.equal(res.run_api, false);
  assert.equal(res.run_merchant_web, false);
  assert.equal(res.run_print_agent, false);
});

test('merchant-web only runs merchant-web and playwright, skips PG and windows print-agent', () => {
  const res = classifyChangedFiles(['apps/merchant-web/src/app/page.tsx']);
  assert.equal(res.docs_only, false);
  assert.equal(res.full_ci, false);
  assert.equal(res.run_merchant_web, true);
  assert.equal(res.run_playwright, true);
  assert.equal(res.run_pg, false);
  assert.equal(res.run_print_agent, false);
});

test('API only runs API and PG suites, skips playwright and windows print-agent', () => {
  const res = classifyChangedFiles(['apps/api/src/modules/orders/orders.service.ts']);
  assert.equal(res.docs_only, false);
  assert.equal(res.full_ci, false);
  assert.equal(res.run_api, true);
  assert.equal(res.run_pg, true);
  assert.equal(res.run_playwright, false);
  assert.equal(res.run_print_agent, false);
});

test('SQL migration triggers DB migration + API + PG suites', () => {
  const res = classifyChangedFiles(['supabase/migrations/20261216120000_mvp14b.sql']);
  assert.equal(res.docs_only, false);
  assert.equal(res.run_db_migrations, true);
  assert.equal(res.run_api, true);
  assert.equal(res.run_pg, true);
});

test('shared contracts fan out to all consumers, PG, playwright and print-agent', () => {
  const res = classifyChangedFiles(['packages/contracts/src/printing.ts']);
  assert.equal(res.docs_only, false);
  assert.equal(res.run_contracts, true);
  assert.equal(res.run_api, true);
  assert.equal(res.run_merchant_web, true);
  assert.equal(res.run_merchant_mobile, true);
  assert.equal(res.run_storefront, true);
  assert.equal(res.run_print_agent, true);
  assert.equal(res.run_pg, true);
  assert.equal(res.run_playwright, true);
});

test('mixed changes run the union of applicable scopes', () => {
  const res = classifyChangedFiles([
    'STATUS_DO_PROJETO.md',
    'apps/merchant-mobile/src/style.css',
    'apps/api/src/main.ts',
  ]);
  assert.equal(res.docs_only, false);
  assert.equal(res.full_ci, false);
  assert.equal(res.run_merchant_mobile, true);
  assert.equal(res.run_api, true);
  assert.equal(res.run_pg, true);
  assert.equal(res.run_playwright, true);
  assert.equal(res.run_print_agent, false);
});

test('workflow or classifier changes trigger conservative full CI', () => {
  for (const file of ['.github/workflows/ci.yml', 'scripts/ci-classify-changes.cjs', 'pnpm-lock.yaml']) {
    const res = classifyChangedFiles([file]);
    assert.equal(res.full_ci, true, `${file} should trigger full_ci`);
    assert.equal(res.run_pg, true);
    assert.equal(res.run_playwright, true);
    assert.equal(res.run_print_agent, true);
  }
});

test('unknown files, empty diff, or zero-SHA base fall back to conservative full CI', () => {
  const unknown = classifyChangedFiles(['Dockerfile.custom']);
  assert.equal(unknown.full_ci, true);
  assert.equal(unknown.reason, 'unknown_files_fallback');

  const empty = classifyChangedFiles([]);
  assert.equal(empty.full_ci, true);
  assert.equal(empty.reason, 'empty_or_unknown_diff');

  const zeroSha = getChangedFilesFromGit('0000000000000000000000000000000000000000', 'HEAD');
  assert.equal(zeroSha.ok, false);
});

test('ci.yml installs Chromium whenever run_pg or run_playwright is enabled', () => {
  const ciYaml = fs.readFileSync(
    path.resolve(__dirname, '../.github/workflows/ci.yml'),
    'utf8',
  );
  const installBlock = ciYaml.match(
    /- name: Install browser for reconciliation and storefront regressions[\s\S]*?run: pnpm exec playwright install --with-deps chromium/,
  );
  assert.ok(installBlock, 'Chromium install step must exist in ci.yml');
  assert.match(installBlock[0], /needs\.classify\.outputs\.run_pg == 'true'/);
  assert.match(installBlock[0], /needs\.classify\.outputs\.run_playwright == 'true'/);
  assert.match(installBlock[0], /needs\.classify\.outputs\.full_ci == 'true'/);
  assert.match(ciYaml, /--base "\$\{\{ github\.event\.pull_request\.base\.sha \}\}" --head HEAD/);
});

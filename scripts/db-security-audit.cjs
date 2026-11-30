#!/usr/bin/env node
'use strict';
// Catalog-level security & integrity audit of the repository schema on a DISPOSABLE PostgreSQL 17.11.
//   node scripts/db-security-audit.cjs [--json] [--update-baseline]
// Read-only catalog queries only. Exits 1 when a finding is not in scripts/db-security-baseline.json.
// The same SQL (scripts/lib/db-security-audit.sql.cjs) can be run read-only against a live database by an operator.
const fs = require('node:fs');
const path = require('node:path');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations } = require('./lib/disposable-db.cjs');
const { CHECKS } = require('./lib/db-security-audit.sql.cjs');

const BASELINE = path.join(__dirname, 'db-security-baseline.json');

async function main() {
  const name = `pedehub-sec-audit-${process.pid}`;
  const started = Date.now();
  try {
    await startDisposable(name);
    const migrations = applyRepositoryMigrations(name, 'audit');
    const version = psql(name, 'audit', 'SHOW server_version').trim();
    const findings = {};
    for (const check of CHECKS) {
      const rows = psql(name, 'audit', check.sql).split('\n').map((l) => l.trim()).filter(Boolean).sort();
      findings[check.id] = rows;
    }
    const baseline = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : { accepted: {} };
    if (process.argv.includes('--update-baseline')) {
      const accepted = {};
      for (const check of CHECKS) if (check.gate && findings[check.id].length) accepted[check.id] = findings[check.id];
      fs.writeFileSync(BASELINE, JSON.stringify({ note: 'Reviewed and accepted findings. Add entries only with a written justification in docs/SEGURANCA_E_PRIVACIDADE.md.', accepted }, null, 2) + '\n');
      baseline.accepted = accepted;
    }
    const newFindings = [];
    for (const check of CHECKS) {
      if (!check.gate) continue;
      const accepted = new Set(baseline.accepted[check.id] || []);
      for (const row of findings[check.id]) if (!accepted.has(row)) newFindings.push(`${check.id}: ${row}`);
    }
    const summary = Object.fromEntries(CHECKS.map((c) => [c.id, { severity: c.severity, gate: c.gate, count: findings[c.id].length, title: c.title }]));
    const out = { server_version: version, migrations, seconds: Math.round((Date.now() - started) / 1000), summary, newFindings };
    if (process.argv.includes('--json')) out.details = findings;
    console.log(JSON.stringify(out, null, 2));
    if (newFindings.length) {
      console.error(`DB_SECURITY_AUDIT_FAIL ${newFindings.length} finding(s) outside the reviewed baseline`);
      process.exitCode = 1;
    } else {
      console.log(`DB_SECURITY_AUDIT_PASS PostgreSQL ${version}, ${migrations} migrations`);
    }
  } finally {
    stopDisposable(name);
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 2;
});

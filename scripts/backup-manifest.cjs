#!/usr/bin/env node
'use strict';
// Backup integrity manifest + retention planner (MVP-16A).
//   node scripts/backup-manifest.cjs create <backupDir>
//   node scripts/backup-manifest.cjs verify <backupDir>
//   node scripts/backup-manifest.cjs retention <backupsRoot> [--daily 7] [--weekly 4] [--monthly 6] [--apply]
// The manifest records names, sizes and SHA-256 only — never file contents. Retention is a DRY RUN unless --apply.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MANIFEST = 'MANIFEST.sha256.json';

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function listFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== MANIFEST && !e.name.endsWith('.partial'))
    .map((e) => e.name)
    .sort();
}

function createManifest(dir) {
  const files = listFiles(dir);
  if (!files.length) throw new Error('Backup directory has no files');
  const entries = files.map((name) => ({ name, bytes: fs.statSync(path.join(dir, name)).size, sha256: sha256File(path.join(dir, name)) }));
  if (entries.some((e) => e.bytes === 0)) throw new Error('Backup contains an empty file; refusing to create manifest');
  const manifest = { version: 1, created_at: new Date().toISOString(), files: entries };
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(manifest, null, 2), { flag: 'wx' });
  return manifest;
}

function verifyManifest(dir) {
  const file = path.join(dir, MANIFEST);
  if (!fs.existsSync(file)) return { ok: false, problems: ['manifest_missing'] };
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  const problems = [];
  const known = new Set(manifest.files.map((f) => f.name));
  for (const entry of manifest.files) {
    const p = path.join(dir, entry.name);
    if (!fs.existsSync(p)) problems.push(`missing:${entry.name}`);
    else if (fs.statSync(p).size !== entry.bytes) problems.push(`size_mismatch:${entry.name}`);
    else if (sha256File(p) !== entry.sha256) problems.push(`checksum_mismatch:${entry.name}`);
  }
  for (const name of listFiles(dir)) if (!known.has(name)) problems.push(`unexpected:${name}`);
  return { ok: problems.length === 0, problems, files: manifest.files.length };
}

function parseStamp(name) {
  const m = name.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
}

/** Pure planner: keeps newest N daily, N weekly (ISO week) and N monthly backups, newest overall always kept. */
function planRetention(names, { daily = 7, weekly = 4, monthly = 6 } = {}) {
  const dated = names.map((name) => ({ name, date: parseStamp(name) })).filter((x) => x.date).sort((a, b) => b.date - a.date);
  const keep = new Set();
  if (dated[0]) keep.add(dated[0].name);
  const days = new Set(), weeks = new Set(), months = new Set();
  for (const { name, date } of dated) {
    const day = date.toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const week = `${date.getUTCFullYear()}-W${Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(date.getUTCFullYear(), 0, 1)) / 604800000)}`;
    if (!days.has(day) && days.size < daily) { days.add(day); keep.add(name); }
    if (!weeks.has(week) && weeks.size < weekly) { weeks.add(week); keep.add(name); }
    if (!months.has(month) && months.size < monthly) { months.add(month); keep.add(name); }
  }
  return { keep: dated.filter((d) => keep.has(d.name)).map((d) => d.name), remove: dated.filter((d) => !keep.has(d.name)).map((d) => d.name), ignored: names.filter((n) => !parseStamp(n)) };
}

function main(argv) {
  const [cmd, target, ...rest] = argv;
  if (!cmd || !target) throw new Error('usage: backup-manifest.cjs create|verify|retention <dir> [options]');
  const dir = path.resolve(target);
  if (cmd === 'create') return console.log(JSON.stringify({ ok: true, files: createManifest(dir).files.length }));
  if (cmd === 'verify') {
    const result = verifyManifest(dir);
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (cmd === 'retention') {
    const opt = (k, d) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? Number(rest[i + 1]) : d; };
    const plan = planRetention(fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name), { daily: opt('daily', 7), weekly: opt('weekly', 4), monthly: opt('monthly', 6) });
    const apply = rest.includes('--apply');
    if (apply) for (const name of plan.remove) fs.rmSync(path.join(dir, name), { recursive: true });
    return console.log(JSON.stringify({ dryRun: !apply, ...plan }));
  }
  throw new Error(`unknown command ${cmd}`);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 2; }
}

module.exports = { createManifest, verifyManifest, planRetention, sha256File, MANIFEST };

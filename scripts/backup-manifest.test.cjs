'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createManifest, verifyManifest, planRetention } = require('./backup-manifest.cjs');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'bk-')); }

test('manifest detects tampering, truncation, missing and unexpected files', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'database.dump'), 'data-1');
  fs.writeFileSync(path.join(dir, 'roles.sql'), 'roles');
  createManifest(dir);
  assert.equal(verifyManifest(dir).ok, true);
  fs.writeFileSync(path.join(dir, 'roles.sql'), 'roleS');
  assert.deepEqual(verifyManifest(dir).problems, ['checksum_mismatch:roles.sql']);
  fs.writeFileSync(path.join(dir, 'roles.sql'), 'rol');
  assert.deepEqual(verifyManifest(dir).problems, ['size_mismatch:roles.sql']);
  fs.rmSync(path.join(dir, 'roles.sql'));
  fs.writeFileSync(path.join(dir, 'extra.txt'), 'x');
  assert.deepEqual(verifyManifest(dir).problems.sort(), ['missing:roles.sql', 'unexpected:extra.txt']);
});

test('manifest refuses empty backups and never overwrites an existing manifest', () => {
  const dir = tmp();
  assert.throws(() => createManifest(dir), /no files/);
  fs.writeFileSync(path.join(dir, 'a'), '');
  assert.throws(() => createManifest(dir), /empty file/);
  fs.writeFileSync(path.join(dir, 'a'), 'ok');
  createManifest(dir);
  assert.throws(() => createManifest(dir), /EEXIST/);
});

test('retention keeps newest, daily/weekly/monthly and ignores foreign directories', () => {
  const names = [];
  for (let d = 0; d < 60; d++) {
    const date = new Date(Date.UTC(2026, 10, 30) - d * 86400000);
    names.push(`${date.toISOString().slice(0, 10).replaceAll('-', '')}-030000`);
  }
  names.push('notes');
  const plan = planRetention(names, { daily: 7, weekly: 4, monthly: 3 });
  assert.equal(plan.keep[0], '20261130-030000');
  assert.ok(plan.keep.length >= 7 && plan.keep.length <= 14);
  assert.deepEqual(plan.ignored, ['notes']);
  assert.ok(!plan.remove.includes('notes'));
  assert.ok(plan.keep.includes('20261124-030000'));
  assert.ok(plan.remove.includes('20261110-030000') || plan.keep.includes('20261110-030000'));
  assert.deepEqual(planRetention([]).keep, []);
});

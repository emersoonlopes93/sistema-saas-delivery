'use strict';
// Disposable PostgreSQL 17.11 (Supabase image) harness shared by MVP-16A audits.
// Safety: the container is created with a unique name, no published ports, tmpfs storage,
// and is always removed. It never connects to any remote database.
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');

const IMAGE = 'supabase/postgres:17.11.0.011';
const execAsync = promisify(execFile);

function docker(args, input) {
  return execFileSync('docker', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}

async function startDisposable(name, { memory = '1g', tmpfsSize = '768m' } = {}) {
  if (docker(['ps', '-aq', '--filter', `name=^/${name}$`]).trim()) throw new Error(`Container ${name} already exists; refusing to reuse`);
  docker(['run', '-d', '--name', name, '--memory', memory, '--network', 'none', '--tmpfs', `/var/lib/postgresql/data:rw,size=${tmpfsSize}`, '-e', 'POSTGRES_PASSWORD=disposable-only', IMAGE]);
  let ready = 0;
  for (let i = 0; i < 120 && ready < 3; i++) {
    try {
      ready = docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin']).includes('accepting connections') ? ready + 1 : 0;
    } catch {
      ready = 0;
    }
    if (ready < 3) await new Promise((r) => setTimeout(r, 500));
  }
  if (ready < 3) throw new Error('Disposable database unavailable');
  return name;
}

function stopDisposable(name) {
  try {
    docker(['rm', '-f', name]);
  } catch {
    /* already gone */
  }
}

const psql = (name, db, sql, extra = []) => docker(['exec', '-i', name, 'psql', '-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', db, ...extra], sql);

/** Replicates the bootstrap used by scripts/h6-db-audit.cjs: auth schema from the image + storage stub + all migrations. */
function applyRepositoryMigrations(name, db, { limit, files: explicitFiles, bootstrapSql } = {}) {
  docker(['exec', name, 'createdb', '-U', 'supabase_admin', db]);
  psql(name, db, docker(['exec', name, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
  psql(name, db, 'CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA IF NOT EXISTS extensions;');
  if (bootstrapSql) psql(name, db, bootstrapSql);
  const dir = path.join(__dirname, '..', '..', 'supabase', 'migrations');
  const repositoryFiles = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const files = explicitFiles ?? repositoryFiles.slice(0, limit);
  if (new Set(files).size !== files.length || files.some((file) => !repositoryFiles.includes(file))) {
    throw new Error(`Migration list for ${db} must contain unique files from the repository`);
  }
  for (const f of files) {
    // Normalize CRLF -> LF so PL/pgSQL replace() patches match pg_get_functiondef() consistently on Windows and Linux.
    const sql = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n');
    psql(name, db, sql);
  }
  return files.length;
}

module.exports = { IMAGE, docker, execAsync, startDisposable, stopDisposable, psql, applyRepositoryMigrations };

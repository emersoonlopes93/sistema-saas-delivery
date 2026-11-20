#!/usr/bin/env node
/**
 * scripts/migration-gate.cjs
 * 
 * Gate Permanente de Migrations do Sistema SaaS Delivery.
 * Valida de forma somente-leitura o histórico de migrations aplicadas no banco
 * alvo contra as migrations versionadas no repositório.
 * 
 * Regras:
 * - Não executa alterações no banco.
 * - Sanitiza credenciais e URLs.
 * - Detecta migrations pendentes e drifts não rastreados.
 * - Retorna exit code 0 apenas quando o histórico de migrations estiver sincronizado.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

function sanitize(text, secrets = []) {
  if (!text) return '';
  let clean = String(text);
  for (const s of secrets) {
    if (s && s.length > 2) {
      clean = clean.split(s).join('[REDACTED]');
    }
  }
  return clean.replace(/postgresql:\/\/[^:]+:([^@]+)@/g, 'postgresql://[USER]:[REDACTED]@');
}

function getLocalMigrations(migrationsDir) {
  const dir = migrationsDir || path.resolve(__dirname, '../supabase/migrations');
  if (!fs.existsSync(dir)) {
    throw new Error(`Diretório de migrations não encontrado: ${dir}`);
  }
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql'));
  const migrations = [];
  for (const file of files) {
    const match = file.match(/^([0-9]+)_(.*)\.sql$/);
    if (match) {
      migrations.push({
        version: match[1],
        name: match[2],
        filename: file,
        fullPath: path.join(dir, file),
      });
    }
  }
  migrations.sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true }));
  return migrations;
}

function compareMigrations(localMigrations, remoteVersions) {
  const localVersionMap = new Map(localMigrations.map(m => [m.version, m]));
  const remoteVersionSet = new Set(remoteVersions.map(String));

  const applied = [];
  const pending = [];
  const untracked = [];

  for (const m of localMigrations) {
    if (remoteVersionSet.has(m.version)) {
      applied.push(m);
    } else {
      pending.push(m);
    }
  }

  for (const rv of remoteVersions) {
    if (!localVersionMap.has(String(rv))) {
      untracked.push(String(rv));
    }
  }

  return {
    isSynchronized: pending.length === 0 && untracked.length === 0,
    applied,
    pending,
    untracked,
  };
}

async function queryRemoteDevVersions(options = {}) {
  const envPath = options.envPath || path.resolve(__dirname, '../apps/api/.env');
  if (!fs.existsSync(envPath)) {
    throw new Error('Arquivo apps/api/.env não encontrado para conexão DEV.');
  }

  const envContent = fs.readFileSync(envPath, 'utf8');
  const m = envContent.match(/^SUPABASE_DB_URL=(.*)$/m);
  if (!m) throw new Error('SUPABASE_DB_URL ausente em apps/api/.env');
  const rawUrl = m[1].trim().replace(/^['"]|['"]$/g, '');
  const url = new URL(rawUrl);
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);

  // Validação estrita do target DEV
  const expectedProject = 'zuysaglsyixtxszmrlex';
  if (!user.includes(expectedProject)) {
    throw new Error(`Target DEV inválido: usuário "${user}" não corresponde ao projeto esperado "${expectedProject}"`);
  }

  // Localizar CA
  let caPath = options.caPath;
  if (!caPath) {
    const defaultCaCandidates = [
      path.join(process.env.USERPROFILE || '', 'Supabase-Backups', 'Sistema-SaaS-PRO-03C4-Idempotency-PreMigration-20261110-125517', 'supabase-ca.crt'),
      path.join(process.env.USERPROFILE || '', 'Supabase-Backups', 'Sistema-SaaS-PRO-20261109-063019', 'supabase-ca.crt'),
    ];
    for (const cand of defaultCaCandidates) {
      if (fs.existsSync(cand)) {
        caPath = cand;
        break;
      }
    }
  }

  if (!caPath || !fs.existsSync(caPath)) {
    throw new Error('Certificado CA do Supabase DEV não encontrado para conexão segura com verify-full.');
  }

  const opts = [
    'run', '--rm', '-i',
    '--mount', `type=bind,source=${caPath},target=/run/supabase-ca.crt,readonly`,
    '-e', `PGHOST=${url.hostname}`,
    '-e', 'PGPORT=5432',
    '-e', `PGUSER=${user}`,
    '-e', 'PGDATABASE=postgres',
    '-e', 'PGSSLMODE=verify-full',
    '-e', 'PGSSLROOTCERT=/run/supabase-ca.crt',
    'postgres:17.11-bookworm',
    'bash', '-c', 'IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -X -qAt -v ON_ERROR_STOP=1'
  ];

  const p = spawn('docker', opts, { stdio: ['pipe', 'pipe', 'pipe'] });
  p.stdin.write(password + '\n');
  p.stdin.write("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT version FROM supabase_migrations.schema_migrations ORDER BY version; COMMIT;\n");
  p.stdin.end();

  let out = '', err = '';
  p.stdout.on('data', d => out += d.toString());
  p.stderr.on('data', d => err += d.toString());

  const code = await new Promise((resolve) => p.on('close', resolve));
  if (code !== 0) {
    throw new Error(`Falha ao consultar schema_migrations no DEV (exit code ${code}): ${sanitize(err, [password])}`);
  }

  const versions = out.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return {
    target: `Supabase Cloud DEV (${expectedProject})`,
    versions,
  };
}

async function queryLocalVersions(options = {}) {
  const containerName = options.containerName || 'saas-03c4-test-db';
  const dbUser = options.dbUser || 'postgres';
  const dbName = options.dbName || 'postgres';

  const check = spawn('docker', ['exec', containerName, 'psql', '-U', dbUser, '-d', dbName, '-X', '-qAt', '-c',
    "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;"
  ], { stdio: ['pipe', 'pipe', 'pipe'] });

  let out = '', err = '';
  check.stdout.on('data', d => out += d.toString());
  check.stderr.on('data', d => err += d.toString());

  const code = await new Promise(resolve => check.on('close', resolve));
  if (code !== 0) {
    throw new Error(`Falha ao consultar migrations no banco local "${containerName}": ${err}`);
  }

  const versions = out.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return {
    target: `PostgreSQL Local (${containerName})`,
    versions,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const targetMatch = args.find(a => a.startsWith('--target='));
  const containerMatch = args.find(a => a.startsWith('--local-container='));
  const userMatch = args.find(a => a.startsWith('--local-user='));
  const databaseMatch = args.find(a => a.startsWith('--local-db='));
  if (!targetMatch) {
    throw new Error('Alvo de verificação não especificado. É obrigatório informar explicitamente --target=dev ou --target=local.');
  }
  const targetArg = targetMatch.split('=')[1];
  const jsonMode = args.includes('--json');

  const localMigrations = getLocalMigrations();

  let remoteData;
  if (targetArg === 'dev') {
    remoteData = await queryRemoteDevVersions();
  } else if (targetArg === 'local') {
    remoteData = await queryLocalVersions({
      containerName: containerMatch?.split('=')[1],
      dbUser: userMatch?.split('=')[1],
      dbName: databaseMatch?.split('=')[1],
    });
  } else {
    throw new Error(`Target desconhecido "${targetArg}". É obrigatório informar explicitamente --target=dev ou --target=local.`);
  }

  const result = compareMigrations(localMigrations, remoteData.versions);

  if (jsonMode) {
    console.log(JSON.stringify({
      target: remoteData.target,
      totalLocal: localMigrations.length,
      totalApplied: remoteData.versions.length,
      isSynchronized: result.isSynchronized,
      pendingCount: result.pending.length,
      pending: result.pending.map(p => ({ version: p.version, filename: p.filename })),
      untrackedCount: result.untracked.length,
      untracked: result.untracked,
    }, null, 2));
    process.exit(result.isSynchronized ? 0 : 1);
  } else {
    console.log('================================================================');
    console.log(` GATE DE MIGRATIONS — SISTEMA SAAS DELIVERY`);
    console.log('================================================================');
    console.log(` Alvo verificado:           ${remoteData.target}`);
    console.log(` Migrations no repositório: ${localMigrations.length}`);
    console.log(` Migrations aplicadas:      ${result.applied.length}`);
    console.log(` Migrations pendentes:      ${result.pending.length}`);
    console.log(` Migrations não rastreadas: ${result.untracked.length}`);
    console.log('----------------------------------------------------------------');

    if (result.pending.length > 0) {
      console.log(' [!] MIGRATIONS PENDENTES DE APLICAÇÃO NO ALVO:');
      for (const p of result.pending) {
        console.log(`     - [${p.version}] ${p.filename}`);
      }
      console.log('');
    }

    if (result.untracked.length > 0) {
      console.log(' [!] VERSÕES NÃO RASTREADAS NO CÓDIGO (DRIFT DETECTADO):');
      for (const u of result.untracked) {
        console.log(`     - [${u}]`);
      }
      console.log('');
    }

    if (result.isSynchronized) {
      console.log(` [OK] STATUS: HISTÓRICO DE MIGRATIONS SINCRONIZADO (${result.applied.length}/${localMigrations.length}).`);
      console.log(' Nenhuma migration pendente ou não rastreada no banco alvo.');
      console.log(' NOTA: O gate valida o histórico de versões aplicadas; a integridade física');
      console.log(' de tabelas, índices e funções deve ser monitorada continuamente.');
      console.log('================================================================');
      process.exit(0);
    } else {
      console.log(' [BLOQUEIO] STATUS: DIVERGÊNCIA NO HISTÓRICO DE MIGRATIONS DETECTADA.');
      console.log(' O banco alvo NÃO possui todas as migrations versionadas no repositório.');
      console.log(' É necessária a aplicação das migrations pendentes ou resolução de drift.');
      console.log('================================================================');
      process.exit(1);
    }
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error(`Erro no gate de migrations: ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  getLocalMigrations,
  compareMigrations,
  sanitize,
};


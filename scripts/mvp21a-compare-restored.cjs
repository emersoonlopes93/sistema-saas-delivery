'use strict';
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const {startDisposable,stopDisposable,psql,applyRepositoryMigrations} = require('./lib/disposable-db.cjs');
const {parse,cmp,groupObjects,query} = require('./mvp21a-security-compare.cjs');
async function main() {
  const target = process.argv[2], output = process.argv[3];
  if (!/^pedehub-acl176-\d+$/.test(target || '') || !output) throw Error('Expected isolated restore container and output filename');
  const meta = JSON.parse(execFileSync('docker',['inspect',target],{encoding:'utf8'}))[0];
  if (meta.HostConfig.NetworkMode !== 'none' || Object.keys(meta.HostConfig.PortBindings || {}).length || meta.Mounts.some(m => m.Type !== 'tmpfs')) throw Error('Restore is not isolated');
  const name = `pedehub-compare-restored-${process.pid}`;
  try {
    await startDisposable(name);
    if (applyRepositoryMigrations(name,'reference',{limit:63,bootstrapSql}) !== 63) throw Error('Reference must contain 63 migrations');
    const dataQuery = query.replace(/SELECT json_build_object\('kind','history'[^\n]*\nUNION ALL\n/,'');
    const reference = parse(psql(name,'reference',dataQuery));
    const actual = parse(execFileSync('docker',['exec','-i',target,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','restore_audit'],{input:'BEGIN READ ONLY;\n'+query+'\nCOMMIT;',encoding:'utf8',maxBuffer:64*1024*1024}));
    const history = actual.find(x => x.kind === 'history');
    const versions = fs.readdirSync('supabase/migrations').filter(x=>x.endsWith('.sql')).sort().slice(0,63).map(x=>x.split('_')[0]);
    if (history?.count !== 63 || JSON.stringify(history.versions) !== JSON.stringify(versions)) throw Error('Restore migration history mismatch');
    const rows = cmp(reference,actual.filter(x=>x.kind !== 'history'));
    const counts = {}; for (const row of rows) counts[row.status] = (counts[row.status] || 0) + 1;
    fs.writeFileSync(output,JSON.stringify({target,referenceMigrations:63,restoreMigrations:history.versions,counts,objects:groupObjects(rows),rows,limitations:['Reference Storage is a stub; PostgreSQL and infrastructure versions differ','ACL differences require classification; reference is not a copy of production infrastructure']},null,2)+'\n',{mode:0o600});
    console.log(JSON.stringify({output,counts}));
  } finally { stopDisposable(name); }
}
main().catch(e=>{console.error(e.message);process.exitCode=1});

'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const {startDisposable, stopDisposable, psql, applyRepositoryMigrations} = require('./lib/disposable-db.cjs');
async function main() {
  const container = `pedehub-systemic-${process.pid}`;
  const dir = path.join(__dirname, '..', 'supabase', 'migrations');
  const files = fs.readdirSync(dir).filter(x => x.endsWith('.sql')).sort().slice(0, 63);
  assert.equal(files.length, 63);
  const migration = fs.readFileSync(path.join(dir, files[62]), 'utf8');
  const signatures = [...migration.matchAll(/^REVOKE ALL ON FUNCTION (.+) FROM PUBLIC, anon, authenticated;$/gm)].map(x => x[1]);
  const relations = [...migration.matchAll(/^REVOKE ALL ON TABLE (.+) FROM PUBLIC, anon, authenticated;$/gm)].map(x => x[1]);
  const internal = [...migration.matchAll(/^REVOKE EXECUTE ON FUNCTION (.+) FROM PUBLIC, anon, authenticated;$/gm)].map(x => x[1]).filter(x => x !== 'public.complete_onboarding_unchecked(jsonb)');
  assert.equal(signatures.length, 198);
  assert.equal(relations.length, 159);
  assert.equal(internal.length, 28);
  const sql = (db, text) => psql(container, db, text).trim();
  try {
    await startDisposable(container);
    assert.equal(applyRepositoryMigrations(container, 'clean', {bootstrapSql, limit: 63}), 63);
    assert.equal(applyRepositoryMigrations(container, 'upgrade', {limit: 60,bootstrapSql}), 60);
    const relationValues = relations.map(x => `('${x.replaceAll("'", "''")}')`).join(',');
    assert.equal(sql('upgrade', `SELECT count(*) FROM (VALUES ${relationValues}) s(t) CROSS JOIN (VALUES ('anon'),('authenticated')) r(role) WHERE has_table_privilege(role,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') OR has_any_column_privilege(role,t,'SELECT,INSERT,UPDATE,REFERENCES')`), '0', 'The clean baseline must have no client relation or column privileges');
    const baselineFunctions = [...signatures,...internal].map(x => `('${x.replaceAll("'", "''")}')`).join(',');
    assert.equal(sql('upgrade', `SELECT count(*) FROM (VALUES ${baselineFunctions}) s(signature) WHERE has_function_privilege('anon',signature,'EXECUTE') OR has_function_privilege('authenticated',signature,'EXECUTE')`), '0', 'The clean baseline must have no client function privileges');
    sql('upgrade', signatures.map(signature => `GRANT EXECUTE ON FUNCTION ${signature} TO anon, authenticated;`).join('\n'));
    sql('upgrade', internal.map(signature => `GRANT EXECUTE ON FUNCTION ${signature} TO anon, authenticated, service_role;`).join('\n'));
    sql('upgrade', relations.map(relation => `GRANT ALL ON TABLE ${relation} TO anon, authenticated;`).join('\n'));
    sql('upgrade', 'GRANT EXECUTE ON FUNCTION public.complete_onboarding(jsonb) TO anon; GRANT EXECUTE ON FUNCTION public.complete_onboarding_unchecked(jsonb) TO anon, authenticated');
    const serviceAcl = `SELECT string_agg(signature||':'||p||':'||has_table_privilege('service_role',signature,p)::text,',' ORDER BY signature,p) FROM (VALUES ${relationValues}) s(signature) CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER'),('MAINTAIN')) v(p)`;
    const beforeService = sql('upgrade', serviceAcl);
    for (const file of files.slice(60)) sql('upgrade', fs.readFileSync(path.join(dir, file), 'utf8'));
    assert.equal(sql('upgrade', serviceAcl), beforeService);
    const internalValues = internal.map(x => `('${x.replaceAll("'", "''")}')`).join(',');
    assert.equal(sql('upgrade', `SELECT count(*) FROM (VALUES ${internalValues}) s(signature) WHERE NOT has_function_privilege('service_role',signature,'EXECUTE')`),'0');
    assert.equal(sql('upgrade', "SELECT has_function_privilege('authenticated','public.complete_onboarding(jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.complete_onboarding(jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.complete_onboarding_unchecked(jsonb)','EXECUTE')"), 't');
    const values = signatures.map(x => `('${x.replaceAll("'", "''")}')`).join(',');
    assert.equal(sql('upgrade', `SELECT count(*) FROM (VALUES ${values}) s(signature) WHERE has_function_privilege('anon',signature,'EXECUTE') OR has_function_privilege('authenticated',signature,'EXECUTE') OR NOT has_function_privilege('service_role',signature,'EXECUTE')`), '0');
    const first = signatures[0];
    sql('upgrade', `REVOKE EXECUTE ON FUNCTION ${first} FROM service_role`);
    assert.throws(() => sql('upgrade', migration), /systemic ACL assertion failed/);
    console.log(JSON.stringify({result:'PASS',postgres:'17.11',clean:63,upgrade:'60->61->62->63',signatures:signatures.length,relations:relations.length,failClosed:true}));
  } finally { stopDisposable(container); }
}
main().catch(e => {console.error(e.message); process.exitCode=1;});

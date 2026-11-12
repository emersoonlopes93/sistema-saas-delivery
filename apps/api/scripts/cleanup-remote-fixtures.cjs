const fs = require('node:fs');
const { createClient } = require('@supabase/supabase-js');
const { requireWriteConfirmation } = require('./connected-write-guard.cjs');
const { cleanupRemoteFixtures, requireCleanupArguments } = require('./remote-fixture-cleanup.cjs');
const { finishFixtureLedger } = require('./remote-fixture-ledger.cjs');
const { assertFixtureDestination } = require('../dist/fixture-authorization.js');

let confirmation;
try { confirmation = requireWriteConfirmation(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(1); }
let target;
try { target = requireCleanupArguments(process.argv.slice(2), confirmation.CONNECTED_FIXTURE_PROJECT); } catch (error) { console.error(error.message); process.exit(1); }
const vars = Object.fromEntries(fs.readFileSync('.env', 'utf8').split(/\r?\n/).filter(line => line.includes('=')).map(line => { const index = line.indexOf('='); return [line.slice(0, index).trim(), line.slice(index + 1).trim().replace(/^["']|["']$/g, '')]; }));
assertFixtureDestination({ ...confirmation, SUPABASE_URL: vars.SUPABASE_URL });
const admin = createClient(vars.SUPABASE_URL, vars.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
(async () => {
  const result = await cleanupRemoteFixtures({ admin, ledger: target.ledger });
  finishFixtureLedger(target.manifest, result.cleaned ? 'cleaned' : 'cleanup_failed', result, { expectedProject: confirmation.CONNECTED_FIXTURE_PROJECT });
  if (!result.cleaned) throw new Error(`Cleanup incomplete: ${result.failures.join('; ')}`);
  console.log(`REMOTE_FIXTURE_CLEANUP_CONFIRMED run=${target.ledger.runId}`);
})().catch(error => {
  try { finishFixtureLedger(target.manifest, 'cleanup_failed', { error: error.message }, { expectedProject: confirmation.CONNECTED_FIXTURE_PROJECT }); } catch (_) {}
  console.error(`REMOTE_FIXTURE_CLEANUP_FAILED ${error.message}`); process.exitCode = 1;
});

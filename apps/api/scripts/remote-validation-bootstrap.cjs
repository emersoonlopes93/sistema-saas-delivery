const fs = require('node:fs');
const { createFixtureLedger } = require('./remote-fixture-ledger.cjs');
const { requireWriteConfirmation } = require('./connected-write-guard.cjs');

function bootstrapRemoteValidation({ args, root = process.cwd(), dependencies = {} } = {}) {
  const confirm = dependencies.requireWriteConfirmation || requireWriteConfirmation;
  const destination = dependencies.assertFixtureDestination;
  const ledgerFactory = dependencies.createFixtureLedger || createFixtureLedger;
  const readFile = dependencies.readFileSync || fs.readFileSync;
  if (typeof destination !== 'function') throw new Error('A validação de destino é obrigatória para iniciar fixtures remotas.');
  const confirmation = confirm(args || process.argv.slice(2));
  const vars = {};
  for (const line of readFile(`${root}/.env`, 'utf8').split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index > 0) vars[line.slice(0, index).trim()] = line.slice(index + 1).trim().replace(/^["']|["']$/g, '');
  }
  destination({ ...confirmation, SUPABASE_URL: vars.SUPABASE_URL });
  const ledger = ledgerFactory({ projectId: confirmation.CONNECTED_FIXTURE_PROJECT, root });
  return { confirmation, vars, ledger };
}

module.exports = { bootstrapRemoteValidation };

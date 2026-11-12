const project = 'zuysaglsyixtxszmrlex';
function requireWriteConfirmation(args) {
  if (!args.includes('--project') || args[args.indexOf('--project') + 1] !== project || !args.includes(`--confirm-write=${project}`) || !args.includes('--cleanup-fixtures')) {
    throw new Error(`Confirme escrita e cleanup: --project ${project} --confirm-write=${project} --cleanup-fixtures`);
  }
  return { CONNECTED_FIXTURE_PROJECT: project, CONNECTED_FIXTURE_CONFIRM: `WRITE_FIXTURES:${project}` };
}
module.exports = { requireWriteConfirmation };

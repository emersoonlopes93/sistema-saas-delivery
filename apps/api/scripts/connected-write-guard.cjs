const project = 'zuysaglsyixtxszmrlex';
function requireWriteConfirmation(args) {
  if (args.length !== 3 || args[0] !== '--project' || args[1] !== project || args[2] !== `--confirm-write=${project}`) {
    throw new Error(`Confirme explicitamente: --project ${project} --confirm-write=${project}`);
  }
  return { CONNECTED_FIXTURE_PROJECT: project, CONNECTED_FIXTURE_CONFIRM: `WRITE_FIXTURES:${project}` };
}
module.exports = { requireWriteConfirmation };

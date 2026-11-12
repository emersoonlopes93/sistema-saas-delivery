const { requireWriteConfirmation } = require('./connected-write-guard.cjs');
let confirmation;
try { confirmation = requireWriteConfirmation(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); }
console.error(`CONNECTED_TESTS_DISABLED project=${confirmation.CONNECTED_FIXTURE_PROJECT}: legacy DEV-writing suites are disabled pending replacement by disposable-environment coverage.`);
process.exit(1);

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const fixtureTypes = ['authUsers', 'tenants', 'stores', 'plans'];

function createFixtureLedger({ projectId, root, runId = `remote-${Date.now()}-${randomUUID()}` }) {
  const directory = path.join(root, 'test-results', 'remote-fixtures');
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${runId}.json`);
  const data = { version: 1, runId, projectId, createdAt: new Date().toISOString(), status: 'running', fixtures: Object.fromEntries(fixtureTypes.map(type => [type, []])), events: [] };
  const write = () => {
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, file);
  };
  const event = (kind, details = {}) => { data.events.push({ at: new Date().toISOString(), kind, ...details }); write(); };
  const track = (type, id) => {
    if (!fixtureTypes.includes(type)) throw new Error(`Unknown fixture type: ${type}`);
    if (typeof id !== 'string' || !id) throw new Error(`Invalid fixture id for ${type}`);
    if (!data.fixtures[type].includes(id)) data.fixtures[type].push(id);
    event('tracked', { type, id });
  };
  const finish = (status, details = {}) => { data.status = status; data.finishedAt = new Date().toISOString(); data.result = details; write(); };
  write();
  return { file, data, event, track, finish };
}

function readFixtureLedger(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!data || data.version !== 1 || typeof data.runId !== 'string' || !data.fixtures || !fixtureTypes.every(type => Array.isArray(data.fixtures[type]))) throw new Error('Invalid remote fixture ledger.');
  return data;
}

module.exports = { createFixtureLedger, readFixtureLedger };

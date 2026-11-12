const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const fixtureTypes = ['authUsers', 'tenants', 'stores', 'plans'];

function ledgerDirectory(root) {
  return path.resolve(root, 'test-results', 'remote-fixtures');
}

function assertManifestPath(file, root) {
  const directory = ledgerDirectory(root);
  const resolved = path.resolve(file);
  if (!resolved.startsWith(`${directory}${path.sep}`) || path.extname(resolved) !== '.json') throw new Error('Manifesto fora do diretório privado de fixtures; cleanup recusado.');
  return { directory, resolved };
}

function signingKey(directory) {
  const keyFile = path.join(directory, '.ledger-signing-key');
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('base64url'), { encoding: 'utf8', mode: 0o600 });
  return fs.readFileSync(keyFile, 'utf8').trim();
}

function signature(data, key) {
  return crypto.createHmac('sha256', key).update(JSON.stringify(data)).digest('base64url');
}

function writeLedger(file, data, root) {
  const { directory, resolved } = assertManifestPath(file, root);
  const key = signingKey(directory);
  const temporary = `${resolved}.${process.pid}.tmp`;
  const signatureFile = `${resolved}.sig`;
  const temporarySignature = `${signatureFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(temporarySignature, signature(data, key), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, resolved);
  fs.renameSync(temporarySignature, signatureFile);
}

function readFixtureLedger(file, { root = process.cwd(), expectedProject } = {}) {
  const { directory, resolved } = assertManifestPath(file, root);
  const data = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  const stored = fs.readFileSync(`${resolved}.sig`, 'utf8').trim();
  const expected = signature(data, signingKey(directory));
  if (Buffer.byteLength(stored) !== Buffer.byteLength(expected) || !crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(expected))) throw new Error('Manifesto de fixtures adulterado ou assinatura inválida.');
  if (!data || ![2, 3].includes(data.version) || typeof data.runId !== 'string' || !data.fixtures || !fixtureTypes.every(type => Array.isArray(data.fixtures[type]))) throw new Error('Manifesto de fixtures inválido.');
  if (data.version === 3 && !Array.isArray(data.pendingIntents)) throw new Error('Manifesto de fixtures inválido.');
  if (expectedProject && data.projectId !== expectedProject) throw new Error('Manifesto não pertence ao projeto autorizado.');
  return data;
}

function createFixtureLedger({ projectId, root = process.cwd(), runId = `remote-${Date.now()}-${crypto.randomUUID()}` }) {
  const directory = ledgerDirectory(root);
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${runId}.json`);
  const data = { version: 3, runId, projectId, createdAt: new Date().toISOString(), status: 'running', fixtures: Object.fromEntries(fixtureTypes.map(type => [type, []])), pendingIntents: [], events: [] };
  const write = () => writeLedger(file, data, root);
  const event = (kind, details = {}) => { data.events.push({ at: new Date().toISOString(), kind, ...details }); write(); };
  const intent = (type, details = {}) => {
    if (!fixtureTypes.includes(type)) throw new Error(`Unknown fixture type: ${type}`);
    const intentId = crypto.randomUUID();
    data.pendingIntents.push({ intentId, type, createdAt: new Date().toISOString(), ...details });
    event('creation_intent', { intentId, type, ...details });
    return intentId;
  };
  const track = (type, id, intentId) => {
    if (!fixtureTypes.includes(type)) throw new Error(`Unknown fixture type: ${type}`);
    if (typeof id !== 'string' || !id) throw new Error(`Invalid fixture id for ${type}`);
    if (!data.fixtures[type].includes(id)) data.fixtures[type].push(id);
    if (intentId) {
      const index = data.pendingIntents.findIndex(item => item.intentId === intentId && item.type === type);
      if (index < 0) throw new Error(`Unknown fixture intent for ${type}`);
      data.pendingIntents.splice(index, 1);
    }
    event('tracked', { type, id, ...(intentId ? { intentId } : {}) });
  };
  const finish = (status, details = {}) => { data.status = status; data.finishedAt = new Date().toISOString(); data.result = details; write(); };
  write();
  return { file, data, event, intent, track, finish };
}

function finishFixtureLedger(file, status, result, options = {}) {
  const data = readFixtureLedger(file, options);
  data.status = status;
  data.finishedAt = new Date().toISOString();
  data.result = result;
  data.events.push({ at: data.finishedAt, kind: status });
  writeLedger(file, data, options.root || process.cwd());
  return data;
}

module.exports = { createFixtureLedger, readFixtureLedger, finishFixtureLedger, assertManifestPath, fixtureTypes };

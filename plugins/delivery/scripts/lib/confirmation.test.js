// scripts/lib/confirmation.test.js — where a confirmation's transcript is found: through the capture
// cursors in the operator store (the git common dir for a git project) and, for a project that never
// moved there, in the legacy <project>/.delivery/operator.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const store = require('./operator-store.js');
const { findTranscript } = require('./confirmation.js');

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_TERMINAL_PROMPT = '0';

const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
function git(cwd, ...args) {
  const r = cp.spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

// a transcript outside the project and a cursor in dir naming it, as the capture writes one
function cursorFor(dir, name = 'session-1') {
  const transcript = path.join(mk('transcripts-'), `${name}.jsonl`);
  fs.writeFileSync(transcript, '{"uuid":"u1"}\n');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ transcript, line: 1 }));
  return transcript;
}

test('a git project: the transcript is found through a cursor in the operator store in the git common dir', () => {
  const root = mk('confirm-git-');
  git(root, 'init', '-q', '-b', 'main');
  const opDir = store.operatorDir(root);
  const common = path.resolve(root, git(root, 'rev-parse', '--git-common-dir').trim());
  assert.ok(opDir.startsWith(common + path.sep), `the store is under the git common dir (${opDir})`);
  const transcript = cursorFor(path.join(opDir, 'cursors'));
  assert.equal(fs.existsSync(path.join(root, '.delivery', 'operator', 'cursors')), false, 'no legacy cursors to fall back on');
  assert.equal(findTranscript(root, path.basename(transcript)), transcript);
  assert.equal(findTranscript(root, 'other-session.jsonl'), null, 'a transcript no cursor names is not found');
});

test('a project with only the legacy cursors directory still resolves', () => {
  const root = mk('confirm-legacy-');
  assert.equal(store._locate(root).git, false, 'not in a git repository');
  const transcript = cursorFor(path.join(root, '.delivery', 'operator', 'cursors'));
  assert.equal(findTranscript(root, path.basename(transcript)), transcript);
});

test('a git project whose store cannot be located falls back to the legacy cursors', () => {
  const root = mk('confirm-fallback-');
  git(root, 'init', '-q', '-b', 'main');
  const transcript = cursorFor(path.join(root, '.delivery', 'operator', 'cursors'));
  const real = store.operatorDir;
  store.operatorDir = () => { throw new Error('no store'); };
  try { assert.equal(findTranscript(root, path.basename(transcript)), transcript); } finally { store.operatorDir = real; }
});
